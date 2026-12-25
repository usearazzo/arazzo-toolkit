import fs from 'node:fs';
import path from 'node:path';
import { mergeDeepRight } from 'ramda';
import type {
  ArazzoRunner,
  ArazzoRunnerObserver,
  SchemaValidator,
  SchemaViolation,
} from '@usearazzo/runner';
import type { Hyperjump, HyperjumpErrors } from '@usearazzo/runner/schema-validation/hyperjump';

import { writeBanner } from '../../banner.ts';
import { CONFIG_FILENAMES } from '../../config/discovery.ts';
import { loadConfig } from '../../config/index.ts';
import { destination, errorMessage, toInputPath, wouldOverwriteInput } from '../../output.ts';
import { reporters, type ReporterSpec } from './reporters/index.ts';
import { readInputs } from './inputs.ts';
import Masking from './masking.ts';
import type LiveProgress from './progress.ts';
import { readServers, uncoveredSources, withServers } from './servers.ts';
import { sanitize, sanitizeLine } from '../../terminal.ts';

export interface RunWorkflowActionOptions {
  workflowId?: string;
  inputs?: string;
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
  json?: boolean;
  reporter?: ReporterSpec[];
  config?: string;
  // --no-js-config, under the name commander derives from the flag
  jsConfig?: boolean;
}

// exit codes: the workflow completed, it ran and failed, or it could not run
// (usage, configuration, inputs, the document, any error the runner throws)
const COMPLETED = 0;
const FAILED = 1;
export const COULD_NOT_RUN = 2;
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

// the local path of the document, if it has one: a file: URL the platform cannot map
// to a path is left to the loading of the document to report
const documentPath = (document: string): string | undefined => {
  try {
    return toInputPath(document);
  } catch {
    return undefined;
  }
};

// why the reporter files cannot be written as given, if they cannot: a file for one
// reporter only, and never a file the run reads: the document, the inputs file, the
// configuration file named with --config, or one in the working directory, which is
// found there whether it is the one used or one ignored
const reportersProblem = (
  specs: readonly ReporterSpec[],
  { document, inputs, config }: RunWorkflowActionOptions & { document: string },
): string | undefined => {
  const files = specs.flatMap(({ file }) => (file === undefined ? [] : [path.resolve(file)]));
  const repeated = files.find((file, index) => files.indexOf(file) !== index);
  if (repeated !== undefined) return `${repeated} is the file of more than one reporter`;
  const read: [string, string | undefined][] = [
    ['document', documentPath(document)],
    [
      'inputs file',
      inputs?.trimStart().startsWith('{') === false ? path.resolve(inputs) : undefined,
    ],
    ['configuration file', config === undefined ? undefined : path.resolve(config)],
    ...CONFIG_FILENAMES.map((name): [string, string] => [
      'configuration file',
      path.resolve(name),
    ]).filter(([, configPath]) => fs.existsSync(configPath)),
  ];
  for (const [what, readPath] of read) {
    if (readPath !== undefined && files.some((file) => wouldOverwriteInput(file, readPath))) {
      return `a reporter file must differ from the ${what}`;
    }
  }
  return undefined;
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
  // stdout has stylish, or the result as JSON at the end; each --reporter adds a file
  const files = opts.reporter ?? [];
  const problem = reportersProblem(files, { ...opts, document });
  if (problem !== undefined) {
    process.stderr.write(`Error: ${sanitize(problem)}\n`);
    process.exitCode = COULD_NOT_RUN;
    return;
  }
  const specs: ReporterSpec[] = [{ name: opts.json ? 'json' : 'stylish' }, ...files];
  if (!opts.json) writeBanner();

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
  const masked = opts.maskSecrets !== false;
  // nothing to mask until the configuration has loaded
  let masking = Masking.off();
  // the line of what is in flight, on a terminal; erased before anything ends the process
  let progress: LiveProgress | undefined;
  const writeError = (text: string): void => {
    process.stderr.write(`${masking.text(sanitize(text))}\n`);
  };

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
      opts.inputs === undefined ? {} : readInputs(opts.inputs),
    ) as Record<string, unknown>;

    runnerModule = await import('@usearazzo/runner');
    const { ArazzoRunner, Redactor, combineObservers, settledResult } = runnerModule;

    if (masked) masking = new Masking({ executeOptions, document, redactor: new Redactor() });
    const running = specs.map(({ name, file }) =>
      reporters[name]({
        document,
        masking,
        verbose: opts.verbose === true,
        warn: writeError,
        write: destination(file, (message) => writeError(`Warning: ${message}`)),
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
    const { workflowId } = opts;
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
    for (const reporter of running) {
      // a report that fails leaves the others and the exit code as they are
      try {
        reporter.end(report);
      } catch (error: unknown) {
        writeError(`Warning: ${errorMessage(error)}`);
      }
    }
    // the exit code is set and the process left to exit naturally, so a piped
    // stdout drains in full
    process.exitCode = result.settledStatus === 'failed' ? FAILED : COMPLETED;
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
        !runner.document.workflowIndex.has(opts.workflowId ?? '')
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
