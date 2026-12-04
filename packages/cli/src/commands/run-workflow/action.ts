import { mergeDeepRight } from 'ramda';
import { isPlainObject } from 'ramda-adjunct';
import type {
  ArazzoRunner,
  ArazzoRunnerObserver,
  SchemaValidator,
  SchemaViolation,
  WorkflowExecutionResult,
} from '@usearazzo/runner';
import type { Hyperjump, HyperjumpErrors } from '@usearazzo/runner/schema-validation/hyperjump';

import { writeBanner } from '../../banner.ts';
import { isModuleNotFound } from '../../config/hooks.ts';
import { loadConfig } from '../../config/index.ts';
import { errorMessage } from '../validate/action.ts';
import { ExchangeCollector } from './exchange.ts';
import { readInputs } from './inputs.ts';
import {
  maskSecrets,
  maskURLs,
  sanitize,
  sanitizeLine,
  secretsInURL,
  toMaskedJSON,
  type Mask,
  type Redact,
} from './output.ts';
import { readServers, uncoveredSources, withServers } from './servers.ts';
import StylishReporter from './reporter.ts';

export interface RunWorkflowActionOptions {
  workflowId?: string;
  inputs?: string;
  server?: string[];
  // --no-validate-inputs, under the name commander derives from the flag
  validateInputs?: boolean;
  timeout?: number;
  maxSteps?: number;
  verbose?: boolean;
  // --no-mask-secrets, under the name commander derives from the flag
  maskSecrets?: boolean;
  format?: string;
  json?: boolean;
  config?: string;
  // --no-js-config, under the name commander derives from the flag
  jsConfig?: boolean;
}

export const formatChoices = ['stylish', 'json'];

export const defaultFormat = 'stylish';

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

// the errors library calls Set.prototype.intersection, which Node.js has since 22
export const supportsBuiltInValidator = (set: object = Set.prototype): boolean =>
  'intersection' in set;

// the validator, or the reason there is none. Its packages are optional dependencies:
// on a Node.js they do not support, an installer may leave out any of them.
const builtInInputsValidator = async (): Promise<SchemaValidator | string> => {
  if (!supportsBuiltInValidator()) return 'the built-in validator needs Node.js 22 or newer';
  const { HyperjumpSchemaValidator } =
    await import('@usearazzo/runner/schema-validation/hyperjump');
  try {
    const [hyperjump, hyperjumpErrors] = await Promise.all([
      import(DRAFT_2020_12) as Promise<Hyperjump>,
      import(ERRORS) as Promise<HyperjumpErrors>,
    ]);
    return new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors);
  } catch (error: unknown) {
    if (!isModuleNotFound(error)) throw error;
    return `the packages of the built-in validator are not installed: ${errorMessage(error)}`;
  }
};

// the result without its undefined members: an output that was never set would
// otherwise be masked by its name and come out as a value
const withoutUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value as object)
      .filter(([, item]) => item !== undefined)
      .map(([name, item]) => [name, withoutUndefined(item)]),
  );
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

const action = async (document: string, opts: RunWorkflowActionOptions): Promise<void> => {
  // --json prints the result only, at the end
  const format = opts.json ? 'json' : (opts.format ?? defaultFormat);
  if (format === 'stylish') writeBanner();

  // Ctrl-C cancels the run, the request in flight included; a second one is
  // Node.js's default and ends the process at once
  const controller = new AbortController();
  const interrupted = new Error('the run was interrupted');
  const interrupt = (): void => controller.abort(interrupted);
  process.once('SIGINT', interrupt);
  // with the signal of the configuration, once that has loaded
  let { signal } = controller;

  // the runner is a heavy import, loaded lazily so `--help` does not pay for it
  let runnerModule: typeof import('@usearazzo/runner') | undefined;
  let runner: ArazzoRunner | undefined;
  const masked = opts.maskSecrets !== false;
  // nothing to mask until the configuration has loaded
  let mask: Mask = (text) => text;
  const writeError = (text: string): void => {
    process.stderr.write(`${mask(sanitize(text))}\n`);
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
    if (execute.signal) signal = AbortSignal.any([signal, execute.signal]);
    // the signal reaches the runner's execute only: until then, Ctrl-C takes
    // effect between the steps of loading
    signal.throwIfAborted();
    if (masked) mask = maskSecrets(execute.executeOptions ?? {});
    const inputs = mergeDeepRight(
      execute.inputs ?? {},
      opts.inputs === undefined ? {} : readInputs(opts.inputs),
    ) as Record<string, unknown>;

    runnerModule = await import('@usearazzo/runner');
    const { ArazzoRunner, Redactor, combineObservers, settledResult } = runnerModule;

    const redactor = new Redactor();
    const redact: Redact = masked ? (event) => redactor.event(event) : (event) => event;
    if (masked) {
      const maskKnown = maskSecrets(execute.executeOptions ?? {}, secretsInURL(document, redactor));
      const maskInURLs = maskURLs(redactor);
      mask = (text) => maskInURLs(maskKnown(text));
    }
    const reporter =
      format === 'stylish'
        ? new StylishReporter({ document, redact, mask, verbose: opts.verbose === true })
        : undefined;
    const exchanges = format === 'json' && opts.verbose ? new ExchangeCollector() : undefined;
    const observers = [load.observer, reporter?.observer, exchanges?.observer].filter(
      (observer): observer is ArazzoRunnerObserver => observer !== undefined,
    );

    // an absent --no-validate-inputs leaves the configuration's choice
    const validateInputs = opts.validateInputs === false ? false : execute.validateInputs;
    const inputsValidator =
      load.inputsValidator ??
      (validateInputs === false ? undefined : await builtInInputsValidator());
    signal.throwIfAborted();
    runner = await ArazzoRunner.load(document, {
      ...load,
      inputsValidator: typeof inputsValidator === 'string' ? undefined : inputsValidator,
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
    const servers = readServers(runner.document, opts.server ?? []);
    const uncovered = uncoveredSources(runner.document, servers);
    if (uncovered.length > 0) {
      writeError(
        `Warning: --server without source= covers the OpenAPI documents this document names: other OpenAPI documents used by workflows of ${uncovered.map(sanitizeLine).join(', ')} keep the servers they declare`,
      );
    }
    if (typeof inputsValidator === 'string') {
      writeError(`Warning: inputs are not validated: ${inputsValidator}`);
    }
    const result = await runner.execute(workflowId, {
      ...execute,
      inputs,
      executeOptions: withServers(runner.document, execute.executeOptions ?? {}, servers),
      validateInputs,
      signal,
    });

    if (reporter) {
      reporter.summary(result, settledResult(result));
    } else {
      // masked as the stylish output masks the output and criterion values. The
      // Redactor masks events, so the result travels as the outputs of a settled
      // event: one walk masks every output and criterion value, at any depth
      // (dependencies, sub-workflows, transfers), and leaves the shape as it is
      const { outputs: printed } = redact({
        type: 'workflow:settled',
        timestamp: 0,
        runId: '',
        workflowId: result.workflowId,
        path: [],
        status: result.status,
        settledStatus: result.settledStatus,
        outputs: withoutUndefined(result) as Record<string, unknown>,
      });
      try {
        // masked on their own, as the events they come from
        exchanges?.addTo(printed as unknown as WorkflowExecutionResult, redact);
      } catch (error: unknown) {
        writeError(`Warning: the result has no exchanges: ${errorMessage(error)}`);
      }
      process.stdout.write(`${toMaskedJSON(printed, mask)}\n`);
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
    clearTimeout(timer);
    clearImmediate(ending);
    process.removeListener('SIGINT', interrupt);
  }
};

export default action;
