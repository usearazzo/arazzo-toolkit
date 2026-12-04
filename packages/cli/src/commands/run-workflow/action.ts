import { mergeDeepRight } from 'ramda';
import type { ArazzoRunner, ArazzoRunnerObserver, SchemaValidator } from '@usearazzo/runner';
import type { Hyperjump, HyperjumpErrors } from '@usearazzo/runner/schema-validation/hyperjump';

import { writeBanner } from '../../banner.ts';
import { loadConfig } from '../../config/index.ts';
import { errorMessage } from '../validate/action.ts';
import { readInputs } from './inputs.ts';
import { withServers, type ServerOption } from './servers.ts';
import StylishReporter from './reporter.ts';

export interface RunWorkflowActionOptions {
  workflowId?: string;
  inputs?: string;
  server?: ServerOption[];
  // --no-validate-inputs, under the name commander derives from the flag
  validateInputs?: boolean;
  verbose?: boolean;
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
// 128 + SIGINT, as a shell reports a process interrupted by Ctrl-C
const INTERRUPTED = 130;

// by a name held in a variable, so the libraries' own declarations stay out of
// the type check: they do not pass the strict settings this package compiles with
const DRAFT_2020_12 = '@hyperjump/json-schema/draft-2020-12';
const ERRORS = '@hyperjump/json-schema-errors';

const builtInInputsValidator = async (): Promise<SchemaValidator> => {
  const [{ HyperjumpSchemaValidator }, hyperjump, hyperjumpErrors] = await Promise.all([
    import('@usearazzo/runner/schema-validation/hyperjump'),
    import(DRAFT_2020_12) as Promise<Hyperjump>,
    import(ERRORS) as Promise<HyperjumpErrors>,
  ]);
  return new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors);
};

// the result is plain data except each step's selected `action`, the document's
// own ApiDOM element, which JSON.stringify would dump with its internals: it is
// written as the plain value it holds
const jsonReplacer = (key: string, value: unknown): unknown =>
  key === 'action' && typeof (value as { toValue?: unknown } | null)?.toValue === 'function'
    ? (value as { toValue(): unknown }).toValue()
    : value;

// the workflows the document has, named when the one asked for is missing or
// unknown, so the next attempt can pick one
const writeWorkflowIds = (runner: ArazzoRunner): void => {
  const ids = runner.document.listWorkflows().map((workflow) => workflow.workflowId);
  process.stderr.write(
    ids.length > 0
      ? `Workflows in the document: ${ids.join(', ')}\n`
      : 'The document has no workflows\n',
  );
};

const action = async (document: string, opts: RunWorkflowActionOptions): Promise<void> => {
  // --json prints the result only, at the end
  const format = opts.json ? 'json' : (opts.format ?? defaultFormat);
  // an error rather than an ignored flag: the json result has no requests and
  // responses in it. Checked here, as commander's conflicts() would also reject
  // an explicit --format stylish.
  if (opts.verbose && format !== 'stylish') {
    process.stderr.write('Error: --verbose applies to --format stylish\n');
    process.exitCode = COULD_NOT_RUN;
    return;
  }
  if (format === 'stylish') writeBanner();

  // Ctrl-C cancels the run, the request in flight included; a second one is
  // Node.js's default and ends the process at once
  const controller = new AbortController();
  const interrupt = (): void => controller.abort(new Error('interrupted'));
  process.once('SIGINT', interrupt);

  // the runner is a heavy import, loaded lazily so `--help` does not pay for it
  let runnerModule: typeof import('@usearazzo/runner') | undefined;
  let runner: ArazzoRunner | undefined;
  try {
    // precedence: the configuration file's `runner` section < command-line options
    const config = await loadConfig({ config: opts.config, allowJsConfig: opts.jsConfig });
    const { load = {}, execute = {} } = config.runner ?? {};
    const inputs = mergeDeepRight(
      execute.inputs ?? {},
      opts.inputs === undefined ? {} : readInputs(opts.inputs),
    ) as Record<string, unknown>;

    runnerModule = await import('@usearazzo/runner');
    const { ArazzoRunner, Redactor, combineObservers, settledResult } = runnerModule;

    const redactor = new Redactor();
    const reporter =
      format === 'stylish'
        ? new StylishReporter({ document, redactor, verbose: opts.verbose === true })
        : undefined;
    const observers = [load.observer, reporter?.observer].filter(
      (observer): observer is ArazzoRunnerObserver => observer !== undefined,
    );

    runner = await ArazzoRunner.load(document, {
      ...load,
      inputsValidator: load.inputsValidator ?? (await builtInInputsValidator()),
      // the verbose output shows the response bodies, which the events carry only
      // when asked to
      captureBodies: opts.verbose ? true : load.captureBodies,
      observer: observers.length > 0 ? combineObservers(...observers) : undefined,
    });
    // checked once the document has loaded, so the error can list its workflows
    const { workflowId } = opts;
    if (workflowId === undefined) {
      process.stderr.write('Error: a workflow id is required: give it with --workflow-id\n');
      writeWorkflowIds(runner);
      process.exitCode = COULD_NOT_RUN;
      return;
    }
    const result = await runner.execute(workflowId, {
      ...execute,
      inputs,
      executeOptions: withServers(runner.document, execute.executeOptions ?? {}, opts.server ?? []),
      // an absent --no-validate-inputs leaves the configuration's choice
      ...(opts.validateInputs === false ? { validateInputs: false } : {}),
      signal: controller.signal,
    });

    if (reporter) {
      reporter.summary(result, settledResult(result));
    } else {
      // masked as the stylish output masks the output and criterion values. The
      // Redactor masks events, so the result travels as the outputs of a settled
      // event: one walk masks every output and criterion value, at any depth
      // (dependencies, sub-workflows, transfers), and leaves the shape as it is
      const { outputs: masked } = redactor.event({
        type: 'workflow:settled',
        timestamp: 0,
        runId: '',
        workflowId: result.workflowId,
        path: [],
        status: result.status,
        settledStatus: result.settledStatus,
        outputs: { ...result },
      });
      process.stdout.write(`${JSON.stringify(masked, jsonReplacer, 2)}\n`);
    }
    // the exit code is set and the process left to exit naturally, so a piped
    // stdout drains in full
    process.exitCode = result.settledStatus === 'failed' ? FAILED : COMPLETED;
  } catch (error: unknown) {
    if (controller.signal.aborted) {
      process.stderr.write('Error: the run was interrupted\n');
      process.exitCode = INTERRUPTED;
      return;
    }
    if (runnerModule && error instanceof runnerModule.InvalidInputsError) {
      // one line per violation rather than the error's message, which joins them all
      process.stderr.write(
        `Error: the inputs of workflow "${error.workflowId}" fail its "inputs" schema\n`,
      );
      for (const violation of error.violations) {
        const location =
          violation.instanceLocation === '' ? '(inputs)' : violation.instanceLocation;
        process.stderr.write(`  ${location}  ${violation.message}\n`);
      }
    } else {
      process.stderr.write(`Error: ${errorMessage(error)}\n`);
      if (
        runner &&
        runnerModule &&
        error instanceof runnerModule.ExecutionError &&
        error.reason === runnerModule.ExecutionError.WorkflowNotFound &&
        !runner.document.workflowIndex.has(opts.workflowId ?? '')
      ) {
        writeWorkflowIds(runner);
      }
    }
    process.exitCode = COULD_NOT_RUN;
  } finally {
    process.removeListener('SIGINT', interrupt);
  }
};

export default action;
