import { mergeDeepRight } from 'ramda';
import type {
  ArazzoRunner,
  ArazzoRunnerObserver,
  SchemaValidator,
  SchemaViolation,
} from '@usearazzo/runner';
import type { Hyperjump, HyperjumpErrors } from '@usearazzo/runner/schema-validation/hyperjump';

import { writeBanner } from '../../banner.ts';
import { loadConfig } from '../../config/index.ts';
import { COULD_NOT_RUN, FAILED, SUCCEEDED, errorMessage } from '../../errors.ts';
import type { FormatSpec } from '../../format/option.ts';
import FormatOutputs from '../../format/outputs.ts';
import { defaultFormat, formatters } from './formatters/index.ts';
import { readInputs } from './inputs.ts';
import Masking from './masking.ts';
import type LiveProgress from './progress.ts';
import { readServers, uncoveredSources, withServers } from './servers.ts';
import { sanitize, sanitizeLine } from '../../terminal.ts';

export interface RunWorkflowActionOptions {
  // every value given, of which there can be one only
  workflowId?: string[];
  inputs?: string[];
  server?: string[];
  // --no-validate-inputs, under the name commander derives from the flag
  validateInputs?: boolean;
  timeout?: number;
  maxSteps?: number;
  verbose?: boolean;
  // --no-progress, under the name commander derives from the flag
  progress?: boolean;
  // --no-mask-secrets, under the name commander derives from the flag
  maskSecrets?: boolean;
  format?: FormatSpec[];
  json?: boolean;
  config?: string;
  // --no-js-config, under the name commander derives from the flag
  jsConfig?: boolean;
}

// the longest delay a timer takes: a longer one would fire at once
const MAX_TIMEOUT = 2 ** 31 - 1;

// 128 + SIGINT, as a shell reports a process interrupted by Ctrl-C
const INTERRUPTED = 130;

// by a name held in a variable, so the libraries' own declarations stay out of
// the type check: they do not pass the strict settings this package compiles with
const DRAFT_2020_12 = '@hyperjump/json-schema/draft-2020-12';
const ERRORS = '@hyperjump/json-schema-errors';

// its packages are dependencies of the CLI: one that cannot be imported is a broken
// install, and the error says what failed and how to run without it
const builtInInputsValidator = async (): Promise<SchemaValidator> => {
  try {
    const { HyperjumpSchemaValidator } =
      await import('@usearazzo/runner/schema-validation/hyperjump');
    const [hyperjump, hyperjumpErrors] = await Promise.all([
      import(DRAFT_2020_12) as Promise<Hyperjump>,
      import(ERRORS) as Promise<HyperjumpErrors>,
    ]);
    return new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors);
  } catch (error: unknown) {
    throw new Error(
      `the built-in input validator could not be loaded: ${errorMessage(error)} (reinstall @usearazzo/cli, or run with --no-validate-inputs)`,
      { cause: error },
    );
  }
};

// the workflows the document has, named when the one asked for is missing or
// unknown, so the next attempt can pick one
const workflowIds = (runner: ArazzoRunner): string => {
  const ids = runner.document.listWorkflows().map((workflow) => workflow.workflowId);
  return ids.length > 0
    ? `Workflows in the document: ${ids.map(sanitizeLine).join(', ')}`
    : 'The document has no workflows';
};

// a line for the violation, and for that of a choice those of each alternative under it,
// which a dash starts
const violationLines = (violation: SchemaViolation): string[] => {
  const { instanceLocation, message, alternatives = [] } = violation;
  const location = instanceLocation === '' ? '(inputs)' : instanceLocation;
  return [
    `${sanitizeLine(location)}  ${sanitizeLine(message)}`,
    ...alternatives.flatMap((alternative) =>
      alternative
        .flatMap(violationLines)
        .map((line, index) => `${index === 0 ? '  - ' : '    '}${line}`),
    ),
  ];
};

// ora is parsed by Node.js since 20.10
const canParseOra = (): boolean => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 20 || (major === 20 && minor >= 10);
};

// @hyperjump/json-schema-errors words the reasons inputs are invalid with this method, in
// Node.js since 22. Added to the global Set, as the process is the CLI's own: the runner,
// a library, does without the reasons instead
const addSetIntersection = (): void => {
  if ('intersection' in Set.prototype) return;
  Object.defineProperty(Set.prototype, 'intersection', {
    value: function intersection(this: Set<unknown>, other: ReadonlySet<unknown>) {
      return new Set([...this].filter((item) => other.has(item)));
    },
    configurable: true,
    writable: true,
  });
};

// aborts the controller with the signal and its reason. By hand, as AbortSignal.any is in
// Node.js only since 18.17 and 20.3
const follow = (signal: AbortSignal, controller: AbortController): void => {
  const abort = (): void => controller.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
};

const action = async (document: string, opts: RunWorkflowActionOptions): Promise<void> => {
  addSetIntersection();
  const masked = opts.maskSecrets !== false;
  // nothing to mask until the configuration has loaded
  let masking = Masking.off();
  const writeError = (text: string): void => {
    process.stderr.write(`${masking.text(sanitize(text))}\n`);
  };

  // given at most once: making them repeatable later (several workflows, merged inputs)
  // then breaks nobody, while "the last one wins" turning into something else would
  const { workflowId: workflowIdValues = [], inputs: inputsValues = [] } = opts;
  for (const [name, values] of [
    ['--workflow-id', workflowIdValues],
    ['--inputs', inputsValues],
  ] as const) {
    if (values.length > 1) {
      writeError(`Error: ${name} can be given only once`);
      process.exitCode = COULD_NOT_RUN;
      return;
    }
  }
  const [workflowId] = workflowIdValues;
  const [inputsValue] = inputsValues;

  let outputs: FormatOutputs;
  try {
    outputs = new FormatOutputs(opts.format ?? [], {
      json: opts.json,
      defaultFormat,
      reads: {
        document,
        inputs: inputsValue?.trimStart().startsWith('{') ? undefined : inputsValue,
        config: opts.config,
      },
      onFailure: (message) => writeError(`Error: ${message}`),
    });
  } catch (error: unknown) {
    writeError(`Error: ${errorMessage(error)}`);
    process.exitCode = COULD_NOT_RUN;
    return;
  }
  if (outputs.printed === 'stylish') writeBanner();

  // Ctrl-C cancels the run, the request in flight included; a second one is
  // Node.js's default and ends the process at once
  const controller = new AbortController();
  const interrupted = new Error('the run was interrupted');
  const interrupt = (): void => controller.abort(interrupted);
  process.once('SIGINT', interrupt);
  // follows the signal of the configuration too, once that has loaded
  const { signal } = controller;

  // the runner is a heavy import, loaded lazily so `--help` does not pay for it
  let runnerModule: typeof import('@usearazzo/runner') | undefined;
  let runner: ArazzoRunner | undefined;
  // the line of what is in flight, on a terminal; erased before anything ends the process
  let progress: LiveProgress | undefined;

  // the timeout cancels the run as Ctrl-C does. Loading a document takes no signal, so
  // what has not ended once the event loop turns is ended with the process.
  const timedOut = new Error(`the run timed out after ${opts.timeout} ms`);
  let ending: NodeJS.Immediate | undefined;
  const timer =
    opts.timeout === undefined
      ? undefined
      : setTimeout(
          () => {
            controller.abort(timedOut);
            ending = setImmediate(() => {
              progress?.stop();
              writeError(`Error: ${timedOut.message}`);
              // after what stdout still holds has been written
              process.stdout.write('', () => process.exit(COULD_NOT_RUN));
            });
          },
          Math.min(opts.timeout, MAX_TIMEOUT),
        );
  try {
    // precedence: the configuration file's `runner` section < command-line options
    const config = await loadConfig({ config: opts.config, allowJsConfig: opts.jsConfig });
    const { load = {}, execute = {} } = config.runner ?? {};
    if (execute.signal) follow(execute.signal, controller);
    // the signal reaches the runner's execute only: until then, Ctrl-C takes
    // effect between the steps of loading
    signal.throwIfAborted();
    const executeOptions = execute.executeOptions ?? {};
    // the configured credentials, until the runner's Redactor has loaded
    if (masked) masking = new Masking({ executeOptions });
    const inputs = mergeDeepRight(
      execute.inputs ?? {},
      inputsValue === undefined ? {} : readInputs(inputsValue),
    ) as Record<string, unknown>;

    runnerModule = await import('@usearazzo/runner');
    const { ArazzoRunner, Redactor, combineObservers, settledResult } = runnerModule;

    if (masked) masking = new Masking({ executeOptions, document, redactor: new Redactor() });
    const running = [...outputs].map(({ name, write }) =>
      formatters[name]({
        document,
        masking,
        verbose: opts.verbose === true,
        warn: writeError,
        write,
      }),
    );
    // an older Node.js runs the workflow without the line
    if (canParseOra()) {
      const { default: Progress, shouldShowProgress } = await import('./progress.ts');
      if (shouldShowProgress(opts.progress)) progress = new Progress({ masking });
    }
    const observers = [
      load.observer,
      progress?.observer,
      ...running.map(({ observer }) => observer),
    ].filter((observer): observer is ArazzoRunnerObserver => observer !== undefined);

    // an absent --no-validate-inputs leaves the configuration's choice
    const validateInputs = opts.validateInputs === false ? false : execute.validateInputs;
    const inputsValidator =
      load.inputsValidator ??
      (validateInputs === false ? undefined : await builtInInputsValidator());
    signal.throwIfAborted();
    runner = await ArazzoRunner.load(document, {
      ...load,
      inputsValidator,
      maxSteps: opts.maxSteps ?? load.maxSteps,
      // the verbose output shows the response bodies, which the events carry only
      // when asked to
      captureBodies: opts.verbose ? true : load.captureBodies,
      observer: observers.length > 0 ? combineObservers(...observers) : undefined,
    });
    signal.throwIfAborted();
    // checked once the document has loaded, so the error can list its workflows
    if (workflowId === undefined) {
      writeError('Error: a workflow id is required: give it with --workflow-id');
      writeError(workflowIds(runner));
      process.exitCode = COULD_NOT_RUN;
      return;
    }
    // the inputs schema as the runner reads it: one behind a reference included
    if (masked) {
      try {
        const { ArazzoWorkflowExtractor, ArazzoWorkflowNormalizer } = runnerModule;
        const extracted = new ArazzoWorkflowExtractor().extract(runner.document, workflowId);
        const workflow = await new ArazzoWorkflowNormalizer().normalize(extracted, runner.document);
        masking.addSecretInputs(workflow.inputs?.toValue(), inputs);
      } catch {
        // a workflow that cannot be read fails the run, which says why
      }
    }
    const servers = readServers(runner.document, opts.server ?? []);
    const uncovered = uncoveredSources(runner.document, servers);
    if (uncovered.length > 0) {
      writeError(
        `Warning: --server without source= covers the OpenAPI documents this document names: other OpenAPI documents used by workflows of ${uncovered.map(sanitizeLine).join(', ')} keep the servers they declare`,
      );
    }
    const result = await runner.execute(workflowId, {
      ...execute,
      inputs,
      executeOptions: withServers(runner.document, executeOptions, servers),
      validateInputs,
      signal,
    });

    const report = { result, settled: settledResult(result) };
    for (const formatter of running) {
      try {
        formatter.end(report);
      } catch (error: unknown) {
        outputs.fail(errorMessage(error));
      }
    }
    // the exit code is set and the process left to exit naturally, so a piped
    // stdout drains in full
    if (result.settledStatus === 'failed') process.exitCode = FAILED;
    else process.exitCode = outputs.failed ? COULD_NOT_RUN : SUCCEEDED;
  } catch (error: unknown) {
    if (signal.aborted) {
      const { reason } = signal;
      const message = errorMessage(reason);
      writeError(
        reason === timedOut || reason === interrupted
          ? `Error: ${message}`
          : `Error: the signal of the configuration (runner.execute.signal) cancelled the run: ${message}`,
      );
      process.exitCode = reason === interrupted ? INTERRUPTED : COULD_NOT_RUN;
      return;
    }
    if (runnerModule && error instanceof runnerModule.InvalidInputsError) {
      // one line per violation rather than the error's message, which joins them all
      writeError(
        `Error: the inputs of workflow "${sanitizeLine(error.workflowId)}" fail its "inputs" schema`,
      );
      for (const line of error.violations.flatMap(violationLines)) writeError(`  ${line}`);
    } else {
      writeError(`Error: ${errorMessage(error)}`);
      if (
        runner &&
        runnerModule &&
        error instanceof runnerModule.ExecutionError &&
        error.reason === runnerModule.ExecutionError.WorkflowNotFound &&
        !runner.document.workflowIndex.has(workflowId ?? '')
      ) {
        writeError(workflowIds(runner));
      }
    }
    process.exitCode = COULD_NOT_RUN;
  } finally {
    progress?.stop();
    clearTimeout(timer);
    clearImmediate(ending);
    process.removeListener('SIGINT', interrupt);
  }
};

export default action;
