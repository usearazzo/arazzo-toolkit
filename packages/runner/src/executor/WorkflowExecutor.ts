import { toValue } from '@speclynx/apidom-core';
import { isPlainObject } from 'ramda-adjunct';
import ShortUniqueId from 'short-unique-id';
import {
  isArrayElement,
  isObjectElement,
  isStringElement,
  type Element,
} from '@speclynx/apidom-datamodel';
import {
  isFailureActionElement,
  isParameterElement,
  isStepElement,
  isSuccessActionElement,
  type WorkflowElement,
  type StepElement,
  type FailureActionElement,
  type FailureActionParametersElement,
  type SuccessActionParametersElement,
} from '@speclynx/apidom-ns-arazzo-1';

import type ArazzoDocument from '../document/ArazzoDocument.ts';
import type { DocumentLocation } from '../document/APIDocument.ts';
import type DocumentRegistry from '../registry/DocumentRegistry.ts';
import type { WorkflowId } from '../document/ArazzoWorkflowIndex.ts';
import type {
  RuntimeExpressionContext,
  RuntimeExpressionWorkflowContext,
} from '../expression/RuntimeExpressionContext.ts';
import RuntimeExpressionEvaluator from '../expression/RuntimeExpressionEvaluator.ts';
import ArazzoWorkflowExtractor from '../extractor/ArazzoWorkflowExtractor.ts';
import ArazzoWorkflowNormalizer from '../normalizer/ArazzoWorkflowNormalizer.ts';
import OutputResolver from '../resolver/OutputResolver.ts';
import WorkflowInputsResolver from '../resolver/WorkflowInputsResolver.ts';
import {
  SchemaDialect,
  type SchemaValidator,
  type SchemaViolation,
} from '../schema-validation/SchemaValidator.ts';
import WorkflowParameterResolver from '../resolver/WorkflowParameterResolver.ts';
import WorkflowExecutionState from '../state/WorkflowExecutionState.ts';
import StepExecutor, {
  STEP_TARGET_FIELDS,
  type CriterionEvaluationRecord,
  type StepAttemptOutcome,
} from './StepExecutor.ts';
import ArazzoWorkflowLocatorNormalizer, {
  type ArazzoWorkflowLocator,
} from './ArazzoWorkflowLocatorNormalizer.ts';
import type { OpenAPIOperationLocator } from './OpenAPIOperationLocatorNormalizer.ts';
import type { RequestContextStep } from './OpenAPIOperationExecutor.ts';
import StepRetryRunner from './StepRetryRunner.ts';
import WorkflowCallStack, { type WorkflowCallVia } from './WorkflowCallStack.ts';
import { traced } from '../observability/instrument.ts';
import StepTransitionInterpreter, {
  actionTargets,
  type StepTransition,
} from './StepTransitionInterpreter.ts';
import type { SelectedAction } from '../action/ActionResolver.ts';
import ExecutionError, { type ExecutionErrorReason } from '../errors/ExecutionError.ts';
import InvalidInputsError from '../errors/InvalidInputsError.ts';
import InvalidSchemaError from '../errors/InvalidSchemaError.ts';
import ResolverError from '../errors/ResolverError.ts';
import { throwIfAborted } from './abort.ts';
import EventChannel, { type UnstampedEvent } from '../observability/EventChannel.ts';
import type { ArazzoRunnerObserver } from '../observability/ArazzoRunnerEvent.ts';
import type {
  WorkflowExecutionDependency,
  WorkflowExecutionEvent,
} from '../observability/WorkflowExecutionEvent.ts';

/**
 * Options for the WorkflowExecutor.
 * @public
 */
export interface WorkflowExecutorOptions {
  /**
   * The entry Arazzo document holding the workflows to run; also the
   * `$components` / `$sourceDescriptions` base for every entry-document
   * workflow's expressions. A workflow reached through a cross-document
   * reference resolves against its own document instead — the document
   * follows the invocation, not this option.
   */
  readonly document: ArazzoDocument;
  /**
   * The document registry the source documents are acquired from — returned
   * from its cache, or loaded when an operation, a workflow or a
   * `$sourceDescriptions` expression first needs them.
   */
  readonly registry: DocumentRegistry;
  /**
   * The per-step engine every step is delegated to. Build it with the client
   * factory (or a deterministic stub in tests) and pass it in — the workflow
   * executor is agnostic to how a step reaches the live API.
   */
  readonly stepExecutor: StepExecutor;
  /**
   * Normalizes each workflow before it runs: dereferences it, which may fetch
   * externally referenced documents, and inherits its parameters and actions
   * into its steps. Defaults to a fresh {@link ArazzoWorkflowNormalizer}.
   */
  readonly workflowNormalizer?: ArazzoWorkflowNormalizer;
  /**
   * Validates the inputs each workflow is entered with against its `inputs`
   * schema, after the defaults are filled in and before any of its
   * prerequisites or steps run. Without one, inputs are not validated: the
   * runner brings no JSON Schema validator of its own.
   * `@usearazzo/runner/schema-validation/hyperjump` provides one.
   *
   * Named for what it validates: validators for other things a run could be
   * checked against would be options of their own, so each can be a different
   * validator, or left out.
   */
  readonly inputsValidator?: SchemaValidator;
  /**
   * Upper bound on the number of step attempts in a single run — every attempt
   * of every step counts, including each `retry` and each entry into a
   * sub-workflow step. Guards against a runaway `goto` loop, a runaway `retry`,
   * and a runaway tree of sub-workflow calls alike. Defaults to 1000.
   *
   * The budget is shared by the whole call tree, not granted afresh per
   * workflow: a sub-workflow spinning on its own `goto` must not escape the
   * ceiling the caller set.
   */
  readonly maxSteps?: number;
  /**
   * Upper bound on how deeply workflows may nest — a workflow entered while
   * this many are already in progress throws with reason `ExecutionError.WorkflowDepth`.
   * Bounds *legitimate* (acyclic) nesting; a genuine cycle is caught earlier and
   * separately by reason `ExecutionError.WorkflowCycle`. Defaults to 32.
   *
   * The count includes the workflow `execute` was called with, so `1` permits
   * that workflow and forbids all nesting; a value below 1 leaves no room for
   * even the top-level run.
   */
  readonly maxWorkflowDepth?: number;
  /**
   * Delays for the given number of milliseconds — awaited between a step's retry
   * attempts (`retryAfter`). Injected so tests pass a no-op and real runs delay;
   * defaults to a real timer.
   *
   * The run's {@link WorkflowExecuteOptions.signal} is forwarded to it, so the
   * default timer stops waiting when the run is cancelled; an injected sleep
   * that ignores it merely postpones the cancellation until its wait ends.
   */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Reads the current time in milliseconds, used for the `durationMs` of each
   * run and step. Injected so tests assert exact durations; defaults to
   * `performance.now`, which is monotonic — `Date.now` would yield a wrong or
   * negative duration if the system clock were adjusted mid-run.
   */
  readonly now?: () => number;
  /**
   * Receives the run's events, stamped with
   * {@link WorkflowExecutorOptions.now}: workflows, dependencies, steps,
   * attempts, criterion outcomes, selected actions, retry waits and retry
   * references, plus each workflow's normalization. See
   * {@link WorkflowExecutionEvent}, and {@link ArazzoRunnerObserver} for how
   * events are delivered.
   */
  readonly observer?: ArazzoRunnerObserver<WorkflowExecutionEvent>;
}

/**
 * Per-call options for {@link WorkflowExecutor.execute}.
 * @public
 */
export interface WorkflowExecuteOptions {
  /**
   * The workflow's inputs, read via `$inputs`. An input that is not given
   * takes the `default` its name has in the workflow's `inputs` schema, see
   * {@link WorkflowInputsResolver}.
   */
  readonly inputs?: Record<string, unknown>;
  /**
   * Whether to validate the inputs of every workflow the run enters against
   * its `inputs` schema, with the executor's
   * {@link WorkflowExecutorOptions.inputsValidator}. Defaults to `true`; it
   * changes nothing on an executor without a validator.
   *
   * Pass `false` to run a document whose `inputs` schema cannot be used. The
   * defaults of the schema are filled in either way.
   */
  readonly validateInputs?: boolean;
  /**
   * Execute options addressed to an API: keyed by the `name` of a source
   * description of the entry document, each entry the opaque client-specific
   * bag forwarded verbatim to {@link StepExecutor.execute} for the steps that
   * call an operation through that source description (e.g. a `server` to run
   * against, or the credentials of its security schemes).
   *
   * An entry configures a name, so two source descriptions pointing at the
   * same OpenAPI document can be configured apart. A step reaching its document
   * any other way — through a name without an entry, through a name of
   * another Arazzo document, or through a literal URL — gets the one entry
   * configuring that document; it gets nothing when no entry does, and throws
   * when several do, since nothing says which applies. That throw comes at the
   * step, so the steps before it have already run. Steps of an API without
   * an entry get no options.
   *
   * A key naming no source description, one naming a source description that
   * has no `url` or is not an OpenAPI document, and an entry that is not an
   * object all throw before the first request.
   */
  readonly executeOptions?: Record<string, Record<string, unknown>>;
  /**
   * Inputs for the workflows run implicitly to satisfy `dependsOn`, keyed by
   * the `dependsOn` entry as written — the bare workflowId for a
   * same-document dependency, the whole
   * `$sourceDescriptions.{name}.{workflowId}` expression for a
   * cross-document one; consulted for transitive dependencies too. A
   * dependency with no entry is given no inputs, and runs on the defaults of
   * its `inputs` schema.
   *
   * The Arazzo Specification gives `dependsOn` no input-mapping mechanism of its
   * own (unlike a sub-workflow *step*, which maps inputs through its
   * `parameters`), so this is the only channel by which a dependency that
   * requires inputs can receive them.
   */
  readonly dependencyInputs?: Record<string, Record<string, unknown>>;
  /**
   * Whether to run the workflows named by `dependsOn` before the workflow's own
   * steps. Defaults to `true`.
   *
   * Pass `false` to assert the dependencies were already satisfied out-of-band —
   * "MUST be completed before" does not mean *completed by this engine in this
   * run*, and re-running them may duplicate side effects. Opting out records no
   * `$workflows.{dependencyId}.outputs`, so expressions reading a dependency's
   * outputs then resolve to `undefined`.
   *
   * It applies to **the workflow named in this call only**. A sub-workflow it
   * calls still runs its own prerequisites: those are an implementation detail
   * the caller may not know exists, so skipping them on their behalf would run
   * that workflow against state nobody claimed to have prepared.
   */
  readonly runDependencies?: boolean;
  /**
   * Cancels the run. Observed before every step attempt — including each retry,
   * each sub-workflow step, and each `dependsOn` prerequisite — and during the
   * `retryAfter` waits between attempts, so an aborted run stops at the next
   * boundary rather than working its way to the end of the workflow.
   *
   * An aborted run throws {@link ExecutionError} with reason `ExecutionError.Aborted`,
   * naming the boundary it stopped at and carrying the signal's own `reason` as
   * the error's `cause`. It does not resolve as a `failed` result: cancellation
   * is not something the steps did, and the steps that never ran were not
   * decided against.
   *
   * The signal is also forwarded to the transport with every step's execute
   * options, so the request in flight when the abort lands is cancelled rather
   * than merely awaited. This option is the only way to cancel a run: a
   * `signal` in an `executeOptions` entry is dropped.
   */
  readonly signal?: AbortSignal;
}

/**
 * One run of a `retry` action's `stepId` / `workflowId` reference — "the
 * reference is executed and the context is returned, after which the current
 * step is retried". Fires once per firing of its action (i.e. once before every
 * attempt the action grants, not once for the whole retry chain).
 * @public
 */
export interface RetryReferenceRecord {
  /**
   * Which field the action carried: `stepId` runs one step of the current
   * workflow; `workflowId` runs another workflow to completion.
   */
  readonly kind: 'step' | 'workflow';
  /**
   * The referenced `stepId` or `workflowId`, as written — a cross-document
   * workflow reference stays in its
   * `$sourceDescriptions.{name}.{workflowId}` form.
   */
  readonly id: string;
  /**
   * Whether the reference completed successfully. For `kind: 'workflow'`, this
   * is whether the referenced run's transfer chain settled `status !== 'failed'`
   * — a reference to a workflow that transferred is judged by where control
   * ended up, not by the intermediate `'transferred'` status. Does not gate the
   * retry: the retry proceeds either way, since the spec speaks of the
   * reference's *completion*, not its success.
   */
  readonly successful: boolean;
  /**
   * The nested run, when the reference invoked a workflow — either directly
   * (`kind: 'workflow'`) or because the referenced step itself targets a
   * `workflowId` (`kind: 'step'`).
   */
  readonly subWorkflow?: WorkflowExecutionResult;
}

/**
 * The trace of a single step execution within a workflow run.
 * @public
 */
export interface StepRunRecord {
  readonly stepId: string;
  /**
   * Where the step is written.
   */
  readonly location: DocumentLocation;
  /**
   * Whether the step succeeded in its last attempt: every one of its
   * `successCriteria` was met and, for a step calling a workflow, that
   * workflow's run did not settle as failed (see
   * {@link WorkflowExecutionResult.settledStatus}). A step without
   * `successCriteria` asserts nothing, so its records are empty: one calling an
   * operation is then successful on any received response, whatever its status
   * code, and one calling a workflow unless that workflow's run settled as
   * failed.
   */
  readonly successful: boolean;
  readonly action: SelectedAction | undefined;
  /**
   * How many times the step ran — 1 with no retries, more when a `retry` action
   * fired. The final `successful` / `action` reflect the last attempt.
   */
  readonly attempts: number;
  /**
   * Elapsed time the step took, covering every attempt and the `retryAfter`
   * waits between them. Measured on a monotonic clock by default, so it may be
   * fractional and is unaffected by system clock changes.
   */
  readonly durationMs: number;
  /**
   * The outcome of each of the step's `successCriteria` in its last attempt, in
   * list order — why the step succeeded or failed.
   */
  readonly successCriteria: readonly CriterionEvaluationRecord[];
  /**
   * The outcome of each criterion of the actions the last attempt considered —
   * its `onSuccess` actions when it succeeded, its `onFailure` actions
   * otherwise — in list order: why an action matched or did not.
   */
  readonly actionCriteria: readonly CriterionEvaluationRecord[];
  /**
   * The sub-workflow runs this step produced, in attempt order — present only on
   * a step targeting a `workflowId`.
   *
   * A list rather than a single result because a retried sub-workflow step runs
   * its sub-workflow once per attempt, and each run is a trace of its own; the
   * last entry is the run this record's `successful` / `action` describe.
   */
  readonly subWorkflows?: readonly WorkflowExecutionResult[];
  /**
   * The `retry` reference runs this step's attempts produced, in firing order —
   * present only when a `retry` failure action that fired carried a `stepId` /
   * `workflowId` reference. Kept separate from {@link StepRunRecord.subWorkflows}
   * because a reference is a repair the *retry* invokes, not the step's own
   * target.
   */
  readonly retryReferences?: readonly RetryReferenceRecord[];
}

/**
 * The outcome of executing a workflow.
 *
 * `status` is `completed` when the steps ran to the end of the list, `ended`
 * when an `end` action stopped the run early, `failed` when a step failed and no
 * matching `onFailure` action redirected it (the break-and-return default) — or
 * when a `dependsOn` workflow did not complete — and `transferred` when a `goto`
 * action handed control one-way to another workflow: this run's own steps stop
 * at that point, and its `outputs` declaration is never evaluated, since the run
 * never reaches its own end. See {@link WorkflowExecutionResult.settledStatus}
 * for the success/failure verdict a `'transferred'` result defers to.
 * @public
 */
export interface WorkflowExecutionResult {
  readonly workflowId: string;
  /**
   * The inputs the workflow was not given and took from the `default` of its
   * `inputs` schema, in the shape of the inputs: a default filled into an
   * object that was given sits under that object's name. Present only when
   * at least one default was filled in.
   *
   * The inputs the workflow was given are not reported: they are the
   * caller's, and may hold credentials. A default is part of the document.
   */
  readonly inputDefaults?: Record<string, unknown>;
  readonly outputs: Record<string, unknown>;
  readonly steps: readonly StepRunRecord[];
  readonly status: 'completed' | 'ended' | 'failed' | 'transferred';
  /**
   * Where this run's outcome actually settled: `status` itself when it isn't
   * `'transferred'`, otherwise the terminal, non-`'transferred'` status at the
   * end of the {@link WorkflowExecutionResult.transferredTo} chain — computed
   * once, eagerly, when this result is built, so it costs nothing to read and
   * nothing to forget.
   *
   * `status` alone is not a success/failure verdict: `'transferred'` records
   * *where* control went, not whether the run succeeded, so comparing it
   * directly against `'failed'` — the natural thing to write — silently
   * misses a failure buried in the chain. `settledStatus` is that comparison,
   * already made, always present (even when `status` isn't `'transferred'`,
   * where it simply repeats `status`): prefer
   * `result.settledStatus === 'failed'` over `result.status === 'failed'`
   * for "did this run succeed", including on the top-level result
   * {@link WorkflowExecutor.execute} itself returns.
   */
  readonly settledStatus: 'completed' | 'ended' | 'failed';
  /**
   * Elapsed time the run took, including its dependencies, sub-workflows, and
   * retry waits — and, for a `'transferred'` run, the whole chain nested
   * under {@link WorkflowExecutionResult.transferredTo}, since running the
   * target is what this run's own time was spent on. Measured on a monotonic
   * clock by default, so it may be fractional and is unaffected by system
   * clock changes.
   */
  readonly durationMs: number;
  /**
   * The runs of the workflows named by `dependsOn`, in declaration order —
   * present only when the workflow declares dependencies and they were run.
   *
   * A dependency already completed earlier in the same run is not run again; its
   * one result is reported here for each dependent that declares it.
   */
  readonly dependencies?: readonly WorkflowExecutionResult[];
  /**
   * The target workflow's own run, present only when `status` is `transferred`.
   *
   * Nested rather than spliced in, like {@link WorkflowExecutionResult.dependencies}
   * — this run's `workflowId` stays the workflow that was called, not the one
   * control ended up in. If the target itself transfers onward, the chain is
   * reachable by following `transferredTo.transferredTo`, recursively; its own
   * `outputs` are the only place the transfer's actual output values live, since
   * this run's top-level `outputs` is always `{}`.
   */
  readonly transferredTo?: WorkflowExecutionResult;
}

/**
 * The result a transfer chain settled on: `result` itself when its `status`
 * isn't `'transferred'`, otherwise the terminal, non-`'transferred'` result at
 * the end of its `transferredTo` chain.
 *
 * For the success/failure verdict alone, prefer
 * {@link WorkflowExecutionResult.settledStatus} — every result already
 * carries it, computed eagerly, so no call is needed. Reach for this function
 * when the terminal result *itself* is wanted (its `outputs`, `steps`,
 * `workflowId`), not just where it landed. Iterative, not recursive: a
 * chain's length is bounded only by `maxWorkflowDepth`, and this must not add
 * a matching bound on call-stack depth.
 * @public
 */
export function settledResult(result: WorkflowExecutionResult): WorkflowExecutionResult {
  let current = result;
  while (current.transferredTo !== undefined) {
    current = current.transferredTo;
  }
  return current;
}

/**
 * How a `#run` invocation ended, handed to `#result` to assemble the final
 * {@link WorkflowExecutionResult} from.
 *
 * A discriminated union rather than a `status` string plus a separately-set
 * `transferredTo` — the shape this replaced, where nothing but convention
 * kept the two in sync. Here, `status: 'transferred'` with no
 * `transferredTo` (or the reverse) is not a state a caller of `#result` can
 * construct, not merely one they are expected not to.
 * @internal
 */
type RunOutcome =
  | { readonly kind: 'settled'; readonly status: 'completed' | 'ended' | 'failed' }
  | { readonly kind: 'transferred'; readonly transferredTo: WorkflowExecutionResult };

/**
 * How a step ran: its last attempt's outcome, the terminal action its retries
 * resolved to, how many attempts it took, and where the run goes next.
 * @internal
 */
interface StepRun {
  readonly outcome: StepAttemptOutcome;
  readonly action: SelectedAction | undefined;
  readonly attempts: number;
  readonly transition: StepTransition;
}

/**
 * One `executeOptions` entry and the canonical URI of the document its name
 * points at.
 */
interface ExecuteOptionsEntry {
  readonly uri: string;
  readonly options: Record<string, unknown>;
}

/**
 * The state shared by every workflow invocation of a single
 * {@link WorkflowExecutor.execute} call — the caller's per-run options plus the
 * two mutable ledgers that must span the whole call tree.
 */
interface RunScope {
  /**
   * Identifies the run on every event it emits.
   */
  readonly runId: string;
  /**
   * The execute options of a step, by the operation it was located to.
   */
  readonly executeOptions: (
    locator: OpenAPIOperationLocator,
    step: RequestContextStep,
  ) => Record<string, unknown>;
  readonly dependencyInputs: Record<string, Record<string, unknown>>;
  readonly runDependencies: boolean;
  /**
   * Whether the inputs of every workflow the run enters are validated.
   */
  readonly validateInputs: boolean;
  /**
   * The caller's cancellation, checked at every boundary in the call tree.
   */
  readonly signal: AbortSignal | undefined;
  /**
   * Step attempts spent so far, across every workflow in the tree.
   */
  readonly budget: { spent: number };
  /**
   * The `dependsOn` workflows already completed in this run, keyed by
   * `{documentURI}#{workflowId}` — a dependency reached again (a diamond) is
   * satisfied from here rather than run twice. Qualified because two
   * documents may each define a workflow of one id, and a run of one must
   * not satisfy a precondition naming the other. A later dependent may spell
   * the same dependency differently (the bare id inside the owning document,
   * the `$sourceDescriptions` expression outside it), and its own
   * `dependencyInputs` entry — keyed by that spelling — is not what the
   * remembered run received: what is recorded under `$workflows` is the
   * inputs that run ran with.
   */
  readonly dependencyRuns: Map<string, WorkflowExecutionResult>;
  /**
   * Workflows already extracted and normalized in this run, keyed by
   * `{documentURI}#{workflowId}`. Normalization dereferences the whole
   * workflow subtree, so a sub-workflow called from several places — or
   * retried — must not pay for it each time.
   */
  readonly workflows: Map<string, WorkflowElement>;
}

/**
 * One workflow invocation in progress: the values fixed for a single `#run` that
 * travel together into everything it delegates to.
 */
interface WorkflowInvocation {
  readonly workflowId: string;
  /**
   * The Arazzo document the workflow belongs to — the base its workflow
   * lookups, its steps' operations, and its `$components` /
   * `$sourceDescriptions` expressions all resolve against. Part of the
   * invocation rather than executor state: a cross-document reference makes
   * the next invocation's document a different one.
   */
  readonly document: ArazzoDocument;
  readonly state: WorkflowExecutionState;
  /**
   * The inputs the workflow took from the defaults of its `inputs` schema,
   * as its result reports them.
   */
  readonly inputDefaults: Record<string, unknown>;
  /**
   * The chain of workflows in progress, this one included — extended for each
   * workflow this invocation calls or depends on.
   */
  readonly callStack: WorkflowCallStack;
  /**
   * How this workflow was reached, which distinguishes the workflow the caller
   * named from the ones the run pulled in on its own.
   */
  readonly via: WorkflowCallVia;
  /**
   * The fields every event of this invocation carries.
   */
  readonly frame: WorkflowFrame;
}

/**
 * What every event of one workflow invocation shares.
 */
interface WorkflowFrame {
  readonly runId: string;
  readonly workflowId: string;
  readonly path: readonly string[];
}

/**
 * What every step-scoped event of one step shares.
 */
interface StepFrame extends WorkflowFrame {
  readonly stepId: string;
}

/**
 * Executes an Arazzo workflow: the stateful loop that turns "run one step" into
 * "run a workflow".
 *
 * It iterates a workflow's steps in list order, delegating each to
 * {@link StepExecutor}, records the resolved step outputs into a
 * {@link WorkflowExecutionState} so later steps read `$steps.{id}.outputs.{name}`,
 * and interprets the {@link SelectedAction} the step executor selects but does
 * not act on — advancing to the next step, jumping via `goto`, transferring
 * one-way to another workflow via a `goto` naming a `workflowId`, or stopping on
 * `end` / the failure break-default. After the loop it resolves the workflow's
 * `outputs` against the final state — unless the run transferred, in which case
 * it never reaches its own end and `outputs` stays `{}`.
 *
 * A step targeting a `workflowId` is a sub-workflow call the executor runs
 * itself, recursively; the workflows named by `dependsOn` are run to completion
 * before the workflow's own steps. Both recurse through one call tree, guarded
 * by a shared step budget, a nesting-depth ceiling, and cycle detection. A
 * `goto`'s transfer joins the same call tree, entered via `'goto'`, but is not
 * charged against the step budget: it fires once per step evaluation, unlike a
 * retry reference, which can fire repeatedly from the same frame.
 *
 * State is created fresh per {@link WorkflowExecutor.execute} call — and per
 * workflow invocation within it — and owned here; the returned result is
 * read-only. Authoring errors (missing workflow, unknown `goto` target, a cycle,
 * budget overflow) throw {@link ExecutionError}, as does a run the caller
 * cancels through {@link WorkflowExecuteOptions.signal}; a step that
 * legitimately fails and breaks, or a dependency that fails, is a normal
 * `status: 'failed'` result, not a throw — the same split {@link StepExecutor}
 * draws.
 *
 * A workflow reference — a sub-workflow step's `workflowId`, a `dependsOn`
 * entry, a `retry` action's reference, a `goto`'s transfer — may also name a
 * workflow of another Arazzo document, as
 * `$sourceDescriptions.{name}.{workflowId}`. The run then follows that
 * document for the foreign workflow: its id lookups, its steps' operations,
 * and its expressions all resolve against the document that owns it, while
 * the `$workflows.{workflowId}` run state stays keyed by the bare id — the
 * only form the runtime-expression grammar can express.
 * @public
 */
class WorkflowExecutor {
  static readonly #DEFAULT_MAX_STEPS = 1000;
  static readonly #DEFAULT_MAX_WORKFLOW_DEPTH = 32;
  static readonly #DEFAULT_NOW = (): number => performance.now();
  /**
   * Generates each run's `runId`: random rather than counted, so the events
   * of runs in different processes stay apart once collected in one place.
   * It needs no Web Crypto, which browsers offer only on secure pages.
   */
  static readonly #RUN_IDS = new ShortUniqueId({ length: 12 });
  static readonly #EXECUTE_OPTION_KEYS: ReadonlySet<string> = new Set([
    'inputs',
    'validateInputs',
    'executeOptions',
    'dependencyInputs',
    'runDependencies',
    'signal',
  ]);

  readonly #document: ArazzoDocument;
  readonly #registry: DocumentRegistry;
  readonly #maxSteps: number;
  readonly #maxWorkflowDepth: number;
  readonly #now: () => number;
  readonly #extractor = new ArazzoWorkflowExtractor();
  readonly #normalizer: ArazzoWorkflowNormalizer;
  readonly #outputResolver = new OutputResolver();
  readonly #parameterResolver = new WorkflowParameterResolver();
  readonly #inputsResolver = new WorkflowInputsResolver();
  readonly #inputsValidator: SchemaValidator | undefined;
  // the inputs each workflow run ran with, defaults filled in, by its result:
  // what a caller records under `$workflows.{id}.inputs`. Beside the result
  // and not on it, since the events a trace is rebuilt from carry no inputs.
  readonly #inputsByResult = new WeakMap<WorkflowExecutionResult, Record<string, unknown>>();
  readonly #stepExecutor: StepExecutor;
  readonly #retryRunner: StepRetryRunner;
  readonly #interpreter = new StepTransitionInterpreter();
  readonly #workflowLocatorNormalizer: ArazzoWorkflowLocatorNormalizer;
  // emits only while `hasObservers`, so an unobserved block builds no events
  readonly #events: EventChannel<WorkflowExecutionEvent>;

  constructor(options: WorkflowExecutorOptions) {
    this.#document = options.document;
    this.#registry = options.registry;
    this.#workflowLocatorNormalizer = new ArazzoWorkflowLocatorNormalizer(options.registry);
    this.#normalizer = options.workflowNormalizer ?? new ArazzoWorkflowNormalizer();
    this.#inputsValidator = options.inputsValidator;
    this.#maxSteps = options.maxSteps ?? WorkflowExecutor.#DEFAULT_MAX_STEPS;
    this.#maxWorkflowDepth =
      options.maxWorkflowDepth ?? WorkflowExecutor.#DEFAULT_MAX_WORKFLOW_DEPTH;
    this.#now = options.now ?? WorkflowExecutor.#DEFAULT_NOW;
    this.#events = new EventChannel({ observer: options.observer, now: this.#now });
    this.#stepExecutor = options.stepExecutor;
    this.#retryRunner = new StepRetryRunner({ sleep: options.sleep });
  }

  /**
   * Runs the named workflow to completion, returning its outcome.
   *
   * The workflows the target names in `dependsOn` are run first (see
   * {@link WorkflowExecuteOptions.runDependencies}), then its own steps.
   *
   * All run-scoped state — the execution state, the step trace, the control-flow
   * position, the call stack, the step budget, and the completed-dependency
   * ledger — is local to this call, so concurrent `execute` calls on one executor
   * do not interfere.
   */
  async execute(
    workflowId: WorkflowId,
    options: WorkflowExecuteOptions = {},
  ): Promise<WorkflowExecutionResult> {
    this.#rejectUnknownOptions(options);

    const { signal } = options;
    const executeOptions = this.#executeOptionsByName(options.executeOptions ?? {});
    const runId = `run-${WorkflowExecutor.#RUN_IDS.randomUUID()}`;
    const scope: RunScope = {
      runId,
      // the signal is put into every step's opaque bag, because that bag is
      // how anything reaches the transport: the executor's own checks stop the
      // run at the next boundary, and this is what cancels the request already
      // in flight. Set even when absent, so a `signal` in an entry never
      // stands in for it: that one would cancel the steps of a single API and
      // leave the run walking on.
      executeOptions: (locator, step) => ({
        ...this.#executeOptionsFor(executeOptions, locator, step),
        signal,
        // set over any entry's own, like the signal: it names this run.
        runId,
      }),
      dependencyInputs: options.dependencyInputs ?? {},
      runDependencies: options.runDependencies ?? true,
      validateInputs: options.validateInputs ?? true,
      signal,
      budget: { spent: 0 },
      dependencyRuns: new Map(),
      workflows: new Map(),
    };
    return this.#run(
      { document: this.#document, workflowId },
      options.inputs ?? {},
      scope,
      new WorkflowCallStack({
        maxDepth: this.#maxWorkflowDepth,
        entryDocumentURI: this.#document.uri,
      }),
      'root',
    );
  }

  /**
   * Resolves each `executeOptions` entry to the canonical URI of the document
   * its name points at, keyed by name.
   *
   * Every way an entry can fail to name an OpenAPI document throws here,
   * before the run starts: sent to no API, its options would be missing with
   * nothing to show for it until a request failed.
   */
  #executeOptionsByName(
    executeOptions: Record<string, Record<string, unknown>>,
  ): Map<string, ExecuteOptionsEntry> {
    const byName = new Map<string, ExecuteOptionsEntry>();
    const fail = (name: string, problem: string, reason: ExecutionErrorReason): never => {
      throw new ExecutionError(
        `executeOptions is keyed by source description name, and "${name}" ${problem}`,
        { reason },
      );
    };

    for (const [name, options] of Object.entries(executeOptions)) {
      const uri = this.#document.resolveSourceDescriptionURI(name);

      if (uri === undefined) {
        return fail(
          name,
          `names no source description with a url in the Arazzo document at "${this.#document.uri}"`,
          ExecutionError.SourceDescriptionNotFound,
        );
      }
      if (this.#document.resolveSourceDescriptionField(name, 'type') === 'arazzo') {
        fail(name, 'names an Arazzo document', ExecutionError.SourceDescriptionNotOpenAPI);
      }
      if (!isPlainObject(options)) {
        fail(name, 'is not given an object of options', ExecutionError.UnknownExecuteOption);
      }

      byName.set(name, { uri, options });
    }

    return byName;
  }

  /**
   * The entry for the step's operation: the entry of the name the step reached
   * it through, when that is a name of the entry document with an entry;
   * otherwise the one entry configuring the operation's document, if any.
   */
  #executeOptionsFor(
    entries: Map<string, ExecuteOptionsEntry>,
    locator: OpenAPIOperationLocator,
    step: RequestContextStep,
  ): Record<string, unknown> | undefined {
    const source = locator.sourceDescription;
    const named = source?.documentURI === this.#document.uri ? entries.get(source.name) : undefined;
    if (named !== undefined) return named.options;

    const configuring = [...entries].filter(([, entry]) => entry.uri === locator.document.uri);
    if (configuring.length > 1) {
      const names = configuring.map(([name]) => `"${name}"`).join(', ');
      throw new ExecutionError(
        `Step "${step.stepId}" has no executeOptions entry of its own, and ${names} all configure "${locator.document.uri}", the document it calls`,
        { ...step, reason: ExecutionError.AmbiguousExecuteOptions },
      );
    }
    return configuring[0]?.[1].options;
  }

  /**
   * Rejects an options bag carrying keys this method does not recognize.
   *
   * `execute` used to take `inputs` as its second positional argument, and that
   * bag is now the options object — so the old call reaches here as an object of
   * unrecognized keys. Left unchecked it would run with no inputs at all, and
   * every `$inputs.*` would resolve to `undefined` under lenient evaluation:
   * a completed run issuing wrong requests. A typo in an option name fails the
   * same silent way. Both are worth a loud error.
   */
  #rejectUnknownOptions(options: WorkflowExecuteOptions): void {
    const unknown = Object.keys(options).filter(
      (key) => !WorkflowExecutor.#EXECUTE_OPTION_KEYS.has(key),
    );
    if (unknown.length === 0) return;

    throw new ExecutionError(
      `execute received unknown option(s) ${unknown.join(', ')}; it takes (workflowId, { inputs, validateInputs, executeOptions, dependencyInputs, runDependencies, signal }) — workflow inputs go under "inputs"`,
      { reason: ExecutionError.UnknownExecuteOption },
    );
  }

  /**
   * Runs one workflow invocation — the recursive worker every entry point funnels
   * through: the public {@link WorkflowExecutor.execute}, a sub-workflow step,
   * and a `dependsOn` prerequisite alike, each entering the caller's call stack
   * with its own edge.
   */
  async #run(
    locator: ArazzoWorkflowLocator,
    inputs: Record<string, unknown>,
    scope: RunScope,
    callStack: WorkflowCallStack,
    via: WorkflowCallVia,
  ): Promise<WorkflowExecutionResult> {
    const startedAt = this.#now();
    const { workflowId } = locator;
    // entering yields a new stack rather than mutating the caller's, so leaving is
    // implicit — and a cycle or over-deep nesting throws here, before any of this
    // workflow's own work begins. The entry is identified by the owning
    // document's URI as well as the id, so a foreign document's reference
    // back into the entry document closes a detectable cycle, and two
    // documents' workflows sharing an id do not falsely form one.
    const nested = callStack.enter(workflowId, via, locator.document.uri);
    // the workflow boundary, checked in its own right and not only per step: a
    // run cancelled before any step — or between a prerequisite and the workflow
    // that needed it — must not go on to normalize and enter a workflow nobody
    // is waiting for.
    throwIfAborted(scope.signal, { workflowId, callStack: nested });

    const frame: WorkflowFrame = { runId: scope.runId, workflowId, path: nested.path };
    // extracted before `workflow:start`: a workflow its document does not
    // define never starts, and the event can say where the one it runs is.
    const extracted = this.#extractWorkflow(locator);
    const location = locator.document.locationOf(extracted);
    // without its state: the inputs it runs with are known only once the
    // workflow is normalized, which happens inside `workflow:start`.
    const entered: Omit<WorkflowInvocation, 'state' | 'inputDefaults'> = {
      workflowId,
      document: locator.document,
      callStack: nested,
      via,
      frame,
    };

    // traced from its `workflow:start` to its `workflow:settled`, so a span an
    // instrumentation opens around it is active for all of its events.
    return traced(
      () => ({ kind: 'workflow', ...frame, via, location }),
      async () => {
        // a started workflow always settles, a throwing one included (an
        // observer throwing on its start too), so an observer holding it open
        // (a span, a stream consumer) can close it.
        let result: WorkflowExecutionResult;
        try {
          // emitted before normalization, so its events nest inside this workflow's.
          if (this.#events.hasObservers) {
            this.#events.emit({ type: 'workflow:start', ...frame, via, location }, startedAt);
          }
          result = await this.#runInvocation(locator, extracted, entered, inputs, scope, startedAt);
        } catch (error: unknown) {
          this.#settleThrown({
            type: 'workflow:settled',
            ...frame,
            status: 'failed',
            settledStatus: 'failed',
            outputs: {},
            error,
          });
          throw error;
        }
        if (this.#events.hasObservers) {
          this.#events.emit(
            {
              type: 'workflow:settled',
              ...frame,
              status: result.status,
              settledStatus: result.settledStatus,
              ...(result.inputDefaults === undefined
                ? {}
                : { inputDefaults: result.inputDefaults }),
              outputs: result.outputs,
            },
            startedAt + result.durationMs,
          );
        }
        return result;
      },
    );
  }

  /**
   * The part of {@link WorkflowExecutor.#run} after `workflow:start`:
   * normalizes the workflow, checks its definition, runs its dependencies
   * and its steps, and builds its result.
   */
  async #runInvocation(
    locator: ArazzoWorkflowLocator,
    extracted: WorkflowElement,
    entered: Omit<WorkflowInvocation, 'state' | 'inputDefaults'>,
    inputs: Record<string, unknown>,
    scope: RunScope,
    startedAt: number,
  ): Promise<WorkflowExecutionResult> {
    const { workflowId, callStack: nested, frame } = entered;
    const workflow = await this.#resolveWorkflow(locator, extracted, scope, frame);
    // the defaults of the workflow's `inputs` schema, read from the normalized
    // workflow so that one behind a reference is found.
    const resolved = this.#inputsResolver.resolve(workflow.inputs, inputs);
    // the inputs the workflow would run with, defaults included: a default
    // that fails its own schema is the document's mistake, and shows here.
    await this.#validateInputs(workflow, resolved.inputs, workflowId, scope);
    const invocation: WorkflowInvocation = {
      ...entered,
      state: new WorkflowExecutionState({ inputs: resolved.inputs }),
      inputDefaults: resolved.defaults,
    };

    // validated before any prerequisite runs: a malformed `steps` is an
    // authoring error, and discovering it only after the dependencies have
    // fired would mean live side effects on the way to a throw.
    const steps = this.#orderedSteps(workflow, workflowId);
    // same reasoning extends to `outputs`: a workflow that cannot possibly
    // produce them is unrunnable from the start, and only a shape check is
    // needed to know that — no run state is required for it. Checking now, not
    // at `#result` where it used to be resolved, means the throw lands before
    // the first request rather than after the last.
    this.#validateWorkflowOutputsShape(workflow, workflowId);
    // and to every step's `successCriteria`, a step calling a workflow
    // included: an unreadable assertion found at step three must not cost the
    // run the requests of steps one and two.
    for (const step of steps) this.#stepExecutor.assertSuccessCriteria(step, workflowId);
    // and to every action's `parameters`, for the same reason: an `in` the
    // specification forbids must not cost the run the requests before the
    // step whose action carries it.
    // the workflow's own default actions too: one every step overrides by
    // name never reaches a step's list, yet the validator still reports it.
    this.#assertActionParameters([workflow.successActions, workflow.failureActions], workflowId);
    for (const step of steps) {
      const stepId = toValue(step.stepId) as string;
      this.#assertActionParameters([step.onSuccess, step.onFailure], workflowId, stepId);
    }

    const dependencies = await this.#runDependencies(workflow, invocation, scope);
    if (dependencies.some((dependency) => this.#settledFailed(dependency))) {
      // a declared prerequisite did not complete, so this workflow cannot be
      // processed. That is a runtime failure like any failing step — a `failed`
      // result carrying the dependency trace, not a throw — and none of its own
      // steps run. Unless the run was cancelled, in which case the prerequisite
      // did not fail on its own terms either.
      throwIfAborted(scope.signal, { workflowId, callStack: nested });
      return this.#result(
        invocation,
        workflow,
        [],
        { kind: 'settled', status: 'failed' },
        dependencies,
        startedAt,
      );
    }

    const trace: StepRunRecord[] = [];
    let index = 0;
    // named distinctly from each step's own `outcome` (a StepAttemptOutcome,
    // destructured fresh every iteration below) — the two are unrelated
    // values that happen to share a natural name.
    let runOutcome: RunOutcome = { kind: 'settled', status: 'completed' };

    stepLoop: while (index < steps.length) {
      const step = steps[index];
      const stepId = toValue(step.stepId) as string;
      const { outcome, action, transition } = await traced(
        () => ({ kind: 'step', ...frame, stepId, location: invocation.document.locationOf(step) }),
        () => this.#runStep(step, stepId, steps, invocation, scope, trace),
      );

      switch (transition.kind) {
        case 'next':
          index += 1;
          break;
        case 'goto':
          index = this.#interpreter.indexOfStep(steps, transition.stepId, workflowId, {
            reason: ExecutionError.GotoTargetNotFound,
            label: 'goto target',
          });
          break;
        case 'transfer': {
          // a one-way transfer: this run ends here, and the target's run is
          // nested rather than spliced into this one. Checked for cancellation
          // before running the target — same boundary convention as every
          // other nested call — ahead of the reference helper's own
          // resolution, so an aborted run reports `aborted` rather than
          // whatever resolving the target (a malformed reference, a missing
          // source) would have thrown.
          throwIfAborted(scope.signal, { workflowId, stepId, callStack: nested });
          const transferredTo = await this.#runReferencedWorkflow(
            transition.workflowId,
            stepId,
            invocation,
            scope,
            'goto',
            await this.#actionInputs(action?.parameters, outcome, invocation, stepId),
          );
          runOutcome = { kind: 'transferred', transferredTo };
          break stepLoop;
        }
        case 'end':
          runOutcome = { kind: 'settled', status: 'ended' };
          break stepLoop;
        case 'break':
          runOutcome = { kind: 'settled', status: 'failed' };
          break stepLoop;
        default: {
          // exhaustiveness guard: a StepTransition kind added above without a case
          // here would otherwise fall through silently instead of failing
          // loudly — `transition` is provably `never` once every kind above
          // has its own case, which TypeScript checks at compile time.
          const unreachable: never = transition;
          throw new ExecutionError(
            `step "${stepId}" in workflow "${workflowId}" produced an unrecognized transition ${JSON.stringify(unreachable)}`,
            { workflowId, stepId, reason: ExecutionError.UnknownTransitionKind },
          );
        }
      }
    }

    // the closing boundary. Nothing follows the last step, so without a check
    // here a run abandoned while that step was in flight would resolve as though
    // the caller had waited for it — and whether it did would depend on the
    // transport, since one honoring the signal fails the request instead.
    // Cancellation must not be the one outcome that reads differently for the
    // last step than for every step before it.
    throwIfAborted(scope.signal, { workflowId, callStack: nested });

    return this.#result(invocation, workflow, trace, runOutcome, dependencies, startedAt);
  }

  /**
   * Emits the settled event of a workflow or step that threw. An observer
   * throwing on it is ignored: the error that failed the operation is the one
   * to report.
   */
  #settleThrown(event: UnstampedEvent<WorkflowExecutionEvent>): void {
    if (!this.#events.hasObservers) return;
    try {
      this.#events.emit(event);
    } catch {
      // the operation's own error is rethrown by the caller
    }
  }

  /**
   * Runs one step of a workflow invocation, from its `step:start` to its
   * `step:settled`, recording it in `trace` and its outputs in the state. A
   * step that throws still settles, so an observer holding it open can close
   * it.
   */
  async #runStep(
    step: StepElement,
    stepId: string,
    steps: readonly StepElement[],
    invocation: WorkflowInvocation,
    scope: RunScope,
    trace: StepRunRecord[],
  ): Promise<StepRun> {
    const { workflowId, frame, state } = invocation;
    const stepStartedAt = this.#now();
    // the sub-workflow runs this step produces — one per attempt, so a retried
    // sub-workflow step keeps every attempt's trace rather than only the last.
    const subWorkflows: WorkflowExecutionResult[] = [];
    // the retry reference runs this step's attempts produced, one per firing —
    // separate from `subWorkflows` because a reference belongs to the retry
    // that invoked it, not to the step's own target.
    const retryReferences: RetryReferenceRecord[] = [];
    const stepFrame: StepFrame = { ...frame, stepId };
    // the attempt reached, once past its boundary checks and before its
    // step:attempt: an attempt announced is an attempt counted
    let attempted = 0;
    const countAttempt =
      (runAttempt: (attempt: number) => Promise<StepAttemptOutcome>) =>
      (attempt: number): Promise<StepAttemptOutcome> => {
        attempted = attempt;
        return runAttempt(attempt);
      };
    let settled: StepRun & { readonly settledAt: number };
    try {
      if (this.#events.hasObservers) {
        this.#events.emit(
          { type: 'step:start', ...stepFrame, location: invocation.document.locationOf(step) },
          stepStartedAt,
        );
      }
      const attempt = this.#chargedAttempt(
        countAttempt(
          this.#observedAttempt(
            this.#stepAttempt(step, stepId, invocation, scope, subWorkflows),
            stepFrame,
          ),
        ),
        invocation,
        scope,
        stepId,
      );

      // the retry runner settles any `retry` actions, so `action` is the terminal
      // action a retry chain resolved to and `attempts` is how many times the step
      // ran.
      const { outcome, action, attempts } = await this.#retryRunner.run(attempt, {
        stepId,
        workflowId,
        signal: scope.signal,
        runReference: this.#retryReference(steps, stepFrame, invocation, scope, retryReferences),
        onRetry: (retry, delayMs, attempt) => {
          const decided = { ...stepFrame, attempt };
          if (this.#events.hasObservers) {
            this.#events.emit({
              type: 'action:selected',
              ...decided,
              action: retry,
              transition: { kind: 'retry' },
              location: invocation.document.locationOf(retry),
            });
          }
          if (delayMs > 0 && this.#events.hasObservers) {
            this.#events.emit({ type: 'retry:wait', ...decided, delayMs });
          }
        },
      });
      const transition = this.#interpreter.interpret(action, outcome.successful, {
        workflowId,
        stepId,
      });
      if (this.#events.hasObservers) {
        this.#events.emit({
          type: 'action:selected',
          ...stepFrame,
          attempt: attempts,
          action,
          transition,
          location: action === undefined ? undefined : invocation.document.locationOf(action),
        });
      }
      state.setStepOutputs(outcome.stepId, outcome.outputs);
      const stepSettledAt = this.#now();
      trace.push({
        stepId: outcome.stepId,
        location: invocation.document.locationOf(step),
        successful: outcome.successful,
        action,
        attempts,
        durationMs: stepSettledAt - stepStartedAt,
        successCriteria: outcome.successCriteria,
        actionCriteria: outcome.actionCriteria,
        ...(subWorkflows.length > 0 ? { subWorkflows } : {}),
        ...(retryReferences.length > 0 ? { retryReferences } : {}),
      });
      settled = { outcome, action, transition, attempts, settledAt: stepSettledAt };
    } catch (error: unknown) {
      this.#settleThrown({
        type: 'step:settled',
        ...stepFrame,
        successful: false,
        attempts: attempted,
        error,
      });
      throw error;
    }
    if (this.#events.hasObservers) {
      this.#events.emit(
        {
          type: 'step:settled',
          ...stepFrame,
          successful: settled.outcome.successful,
          attempts: settled.attempts,
        },
        settled.settledAt,
      );
    }
    return settled;
  }

  /**
   * Assembles the run's result from how it ended, resolving the workflow's
   * `outputs` against the final state (unless it transferred) and stamping
   * the elapsed time. `dependencies` is reported only when the workflow
   * actually had some.
   *
   * `outcome` is the single source every derived field reads from — `status`,
   * `settledStatus`, whether `outputs` gets resolved at all, whether
   * `transferredTo` is present — so there is no second place any of them
   * could drift from it. A `'transferred'` run never reaches its own end, so
   * its `outputs` declaration is never evaluated — `{}` is the only honest
   * value; the target's own outputs live at `transferredTo.outputs`. Skipping
   * resolution loses no validation:
   * {@link WorkflowExecutor.#validateWorkflowOutputsShape} already checked
   * the shape up front, independent of resolving it.
   */
  async #result(
    invocation: WorkflowInvocation,
    workflow: WorkflowElement,
    steps: readonly StepRunRecord[],
    outcome: RunOutcome,
    dependencies: readonly WorkflowExecutionResult[],
    startedAt: number,
  ): Promise<WorkflowExecutionResult> {
    const settledAt = this.#now();
    const shared = {
      workflowId: invocation.workflowId,
      ...(Object.keys(invocation.inputDefaults).length > 0
        ? { inputDefaults: invocation.inputDefaults }
        : {}),
      steps,
      durationMs: settledAt - startedAt,
      ...(dependencies.length > 0 ? { dependencies } : {}),
    };
    const result: WorkflowExecutionResult =
      outcome.kind === 'transferred'
        ? {
            ...shared,
            outputs: {},
            status: 'transferred',
            // computed once, here, rather than left for a caller to chase via
            // `settledResult` — `transferredTo` already carries its own
            // `settledStatus`, itself computed the same way when it was built,
            // so this is O(1) per hop rather than a walk of the whole chain.
            settledStatus: outcome.transferredTo.settledStatus,
            transferredTo: outcome.transferredTo,
          }
        : {
            ...shared,
            outputs: await this.#resolveWorkflowOutputs(workflow, invocation),
            status: outcome.status,
            settledStatus: outcome.status,
          };
    this.#inputsByResult.set(result, invocation.state.inputs);
    return result;
  }

  /**
   * Whether a nested run's transfer chain settled on `'failed'` — reading
   * {@link WorkflowExecutionResult.settledStatus} directly, which every
   * result already carries, rather than walking `transferredTo` itself.
   */
  #settledFailed(result: WorkflowExecutionResult): boolean {
    return result.settledStatus === 'failed';
  }

  /**
   * Charges one step attempt to the run-wide budget, throwing when it is spent.
   *
   * This is what bounds a runaway `retry`, a runaway `goto` loop, and a runaway
   * tree of sub-workflow calls alike. The budget spans the whole call tree, so a
   * sub-workflow cannot start afresh; the error carries the chain in progress,
   * because the leaf that happened to spend the last unit is rarely the workflow
   * that is looping.
   */
  #chargeBudget(scope: RunScope, invocation: WorkflowInvocation, stepId: string): void {
    if (++scope.budget.spent <= this.#maxSteps) return;

    throw new ExecutionError(
      `workflow "${invocation.workflowId}" exceeded its budget of ${this.#maxSteps} step attempts (a goto loop, excessive retries, or runaway sub-workflow calls)`,
      {
        workflowId: invocation.workflowId,
        stepId,
        reason: ExecutionError.StepBudget,
        path: invocation.callStack.path,
      },
    );
  }

  /**
   * Wraps a step-attempt thunk with the checks every attempt needs at its
   * boundary: charge the run-wide budget, and check for cancellation both
   * before the attempt runs and, if it throws, again on the way out — a
   * cancellation noticed inside the attempt (StepExecutor is handed no
   * workflow or call chain) is re-raised here with both attached, which keeps
   * an abort surfacing mid-request as informative as one caught between two
   * attempts.
   *
   * Shared by the step's own attempts and a `retry` action's `stepId`
   * reference, which is itself one more step attempt against this same run.
   */
  #chargedAttempt(
    runAttempt: (attempt: number) => Promise<StepAttemptOutcome>,
    invocation: WorkflowInvocation,
    scope: RunScope,
    stepId: string,
  ): (attempt: number) => Promise<StepAttemptOutcome> {
    const { workflowId, callStack } = invocation;
    return async (attempt) => {
      throwIfAborted(scope.signal, { workflowId, stepId, callStack });
      this.#chargeBudget(scope, invocation, stepId);
      try {
        return await runAttempt(attempt);
      } catch (error: unknown) {
        throwIfAborted(scope.signal, { workflowId, stepId, callStack });
        throw error;
      }
    };
  }

  /**
   * Wraps a step-attempt thunk with the events of an attempt: `step:attempt`
   * as it begins, then a `criterion:evaluated` for each criterion it
   * evaluated, success criteria first.
   */
  #observedAttempt(
    runAttempt: () => Promise<StepAttemptOutcome>,
    stepFrame: StepFrame,
  ): (attempt: number) => Promise<StepAttemptOutcome> {
    // observers read per attempt, so hooks added mid-step apply from its next one
    return async (attempt) => {
      const attemptFrame = { ...stepFrame, attempt };
      if (this.#events.hasObservers) this.#events.emit({ type: 'step:attempt', ...attemptFrame });
      const outcome = await runAttempt();
      if (!this.#events.hasObservers) return outcome;
      for (const criterion of outcome.successCriteria) {
        this.#events.emit({
          type: 'criterion:evaluated',
          ...attemptFrame,
          kind: 'success',
          criterion,
          location: criterion.location,
        });
      }
      for (const criterion of outcome.actionCriteria) {
        this.#events.emit({
          type: 'criterion:evaluated',
          ...attemptFrame,
          kind: 'action',
          criterion,
          location: criterion.location,
        });
      }
      return outcome;
    };
  }

  /**
   * Builds the {@link StepRetryRunContext.runReference} callback a `retry`
   * action's `stepId` / `workflowId` reference is run through.
   *
   * The runner that calls this back owns *when* — once per firing, after the
   * `retryAfter` wait, before the step is re-run; this owns *how*. A retry
   * action naming both fields is malformed — the same mutual-exclusivity
   * `#subWorkflowId` enforces for a step's own target — rejected before either
   * branch below runs, rather than silently preferring one.
   *
   * - a `workflowId` reference runs that workflow to completion through
   *   `#run`, on the same shared budget, call stack, and cycle/depth guards
   *   as a sub-workflow step — entered via `'retry'` so a loop closed through
   *   it is named a call cycle, not a dependency one, and charged one unit
   *   for entering the reference itself, matching the "1 for the step itself
   *   plus whatever its sub-run spends" convention a sub-workflow step
   *   already follows (without it, a reference to a one-step workflow would
   *   cost no more than that step to fire). Its inputs are the
   *   action's `parameters` (`#115`), resolved again on every firing
   *   against the attempt that fired it — `{}` without them. Its outputs are
   *   recorded via `state.setWorkflow`, which *is* "context transfers back",
   *   together with the inputs it ran with, the defaults of its `inputs`
   *   schema included. That holds without `parameters` too, where the
   *   reference runs on those defaults alone: the recorded inputs and
   *   outputs then describe the same run, and an earlier run sharing the id
   *   (a `dependsOn` prerequisite, a sub-workflow step) is replaced whole.
   * - a `stepId` reference must name a step of the current workflow (checked
   *   lazily, at fire time, via the same lookup a `goto` target uses) and
   *   runs as one more attempt at that step, through
   *   {@link WorkflowExecutor.#stepAttempt} and
   *   {@link WorkflowExecutor.#chargedAttempt} — so a step referencing a
   *   `workflowId` itself is handled the normal way, and the reference counts
   *   against the same budget. Its outputs are recorded via
   *   `state.setStepOutputs` — that recording *is* "context transfers back".
   *
   * Neither kind's own `onSuccess` / `onFailure` (or, for a step reference, its
   * `successCriteria`-derived action) is acted on: "context transfers back upon
   * completion" makes a reference a call, not a redirect, and a failed
   * reference does not break the retry chain — the spec speaks of the
   * reference's *completion*, not its success, and a retry that turns out
   * futile is bounded by `retryLimit` regardless.
   */
  #retryReference(
    steps: readonly StepElement[],
    stepFrame: StepFrame,
    invocation: WorkflowInvocation,
    scope: RunScope,
    retryReferences: RetryReferenceRecord[],
  ): (action: FailureActionElement, outcome: StepAttemptOutcome, attempt: number) => Promise<void> {
    const { workflowId, state, callStack } = invocation;
    const { stepId } = stepFrame;

    return async (action, outcome, attempt) => {
      throwIfAborted(scope.signal, { workflowId, stepId, callStack });

      const { hasStepId, hasWorkflowId } = actionTargets(action);
      if (hasWorkflowId && hasStepId) {
        throw new ExecutionError(
          `retry action on step "${stepId}" in workflow "${workflowId}" declares both a stepId and a workflowId (mutually exclusive)`,
          { stepId, workflowId, reason: ExecutionError.AmbiguousTarget },
        );
      }

      if (hasWorkflowId) {
        const reference = toValue(action.workflowId) as string;
        // resolved before the budget is charged, so an authoring error in them
        // costs no budget unit.
        const inputs = await this.#actionInputs(action.parameters, outcome, invocation, stepId);
        this.#chargeBudget(scope, invocation, stepId);
        const referenceFrame = {
          ...stepFrame,
          attempt,
          kind: 'workflow',
          id: reference,
        } as const;
        if (this.#events.hasObservers) {
          this.#events.emit({
            type: 'retry:reference:start',
            ...referenceFrame,
            location: invocation.document.locationOf(action),
          });
        }
        const result = await this.#runReferencedWorkflow(
          reference,
          stepId,
          invocation,
          scope,
          'retry',
          inputs,
        );
        // the result's workflowId is the bare id the reference resolved to —
        // the key run state is recorded under, whichever document owns it.
        const refId = result.workflowId;
        state.setWorkflow(refId, {
          inputs: this.#inputsByResult.get(result),
          outputs: result.outputs,
        });
        const successful = !this.#settledFailed(result);
        retryReferences.push({ kind: 'workflow', id: reference, successful, subWorkflow: result });
        if (this.#events.hasObservers) {
          this.#events.emit({
            type: 'retry:reference:settled',
            ...referenceFrame,
            successful,
          });
        }
        return;
      }

      const refStepId = toValue(action.stepId) as string;
      const refIndex = this.#interpreter.indexOfStep(steps, refStepId, workflowId, {
        reason: ExecutionError.RetryTargetNotFound,
        label: 'retry reference',
      });
      const refStep = steps[refIndex];

      const refSubWorkflows: WorkflowExecutionResult[] = [];
      const referenceFrame = {
        ...stepFrame,
        attempt,
        kind: 'step',
        id: refStepId,
      } as const;
      if (this.#events.hasObservers) {
        this.#events.emit({
          type: 'retry:reference:start',
          ...referenceFrame,
          location: invocation.document.locationOf(action),
        });
      }
      // the referenced step's attempt is observed like any other, under its
      // own stepId and with a count of its own.
      const refOutcome = await this.#chargedAttempt(
        this.#observedAttempt(
          this.#stepAttempt(refStep, refStepId, invocation, scope, refSubWorkflows),
          { ...stepFrame, stepId: refStepId },
        ),
        invocation,
        scope,
        refStepId,
      )(1);
      state.setStepOutputs(refOutcome.stepId, refOutcome.outputs);
      retryReferences.push({
        kind: 'step',
        id: refStepId,
        successful: refOutcome.successful,
        ...(refSubWorkflows.length > 0 ? { subWorkflow: refSubWorkflows[0] } : {}),
      });
      if (this.#events.hasObservers) {
        this.#events.emit({
          type: 'retry:reference:settled',
          ...referenceFrame,
          successful: refOutcome.successful,
        });
      }
    };
  }

  /**
   * Runs the workflows this workflow `dependsOn`, in declaration order, before
   * any of its own steps — the Arazzo "MUST be completed before this workflow can
   * be processed" precondition, satisfied on demand.
   *
   * Each dependency's outputs are recorded into the dependent's state so
   * `$workflows.{id}.outputs` resolves; they are not merged into the dependent's
   * own outputs. Runs stop at the first dependency that fails — the dependent
   * cannot be processed, so running the rest would be pointless work with live
   * side effects.
   *
   * Only workflows run *as prerequisites* are remembered as satisfying later
   * ones. A workflow that already ran in this tree as a sub-workflow **step**
   * target does not settle a later `dependsOn` on the same id, and runs again:
   * a step call is an explicit invocation carrying that step's parameters as
   * inputs, whereas a prerequisite runs with whatever the caller supplied in
   * `dependencyInputs`. Treating one as having discharged the other would
   * silently accept a run made with different inputs than the precondition asks
   * for.
   */
  async #runDependencies(
    workflow: WorkflowElement,
    invocation: WorkflowInvocation,
    scope: RunScope,
  ): Promise<WorkflowExecutionResult[]> {
    const { state, callStack, via } = invocation;
    // `runDependencies: false` is the caller vouching for the prerequisites of
    // the workflow they named. It stops there: a sub-workflow's own `dependsOn`
    // is an implementation detail the caller may not know exists, so skipping it
    // on their behalf would run that workflow against state nobody claimed to
    // have prepared — silently producing a wrong-but-`completed` result.
    if (via === 'root' && !scope.runDependencies) return [];
    if (!workflow.hasKey('dependsOn')) return [];

    // every entry is validated before the first one runs: an authoring error
    // found halfway down the list would otherwise be raised only after earlier
    // prerequisites had already fired live requests.
    const dependencyRefs = await this.#dependencyRefs(workflow, invocation);

    const { frame } = invocation;
    const results: WorkflowExecutionResult[] = [];
    for (const dependency of dependencyRefs) {
      const qualifiedId = this.#qualifiedId(dependency.locator);
      const target: WorkflowExecutionDependency = {
        reference: dependency.inputsKey,
        workflowId: dependency.locator.workflowId,
        documentURI: dependency.locator.document.uri,
      };
      if (this.#events.hasObservers) {
        this.#events.emit({
          type: 'dependency:start',
          ...frame,
          dependency: target,
          location: invocation.document.locationOf(dependency.entry),
        });
      }
      // a dependency already completed in this run is satisfied, not repeated: a
      // precondition holds once met, and a diamond (two dependents sharing one
      // dependency) must not duplicate its live side effects. Every dependent
      // still reports and reads that one run — including the inputs the run
      // ran with, not whatever this dependent's own `dependencyInputs` entry
      // would have supplied had it run it.
      const memoized = scope.dependencyRuns.get(qualifiedId);
      const result =
        memoized ??
        (await this.#run(
          dependency.locator,
          scope.dependencyInputs[dependency.inputsKey] ?? {},
          scope,
          callStack,
          'dependsOn',
        ));
      results.push(result);
      // recorded whether or not it completed: a failed prerequisite still
      // resolved (possibly partial) outputs, and the parent resolves its own
      // outputs against this state on its way out, so `$workflows.{id}` is
      // uniformly readable for every dependency that ran. `outputs` is the
      // dependency's own (`{}` when it transferred) — never the settled
      // workflow's, which would misattribute values to a declaration that
      // never ran. Keyed by the bare id even for a cross-document dependency:
      // `$workflows.{id}` is the only form an expression can read it back by.
      state.setWorkflow(dependency.locator.workflowId, {
        inputs: this.#inputsByResult.get(result),
        outputs: result.outputs,
      });
      if (this.#events.hasObservers) {
        this.#events.emit({
          type: 'dependency:settled',
          ...frame,
          dependency: target,
          memoized: memoized !== undefined,
          settledStatus: result.settledStatus,
        });
      }
      if (this.#settledFailed(result)) return results;

      // only a dependency whose chain settled non-`failed` is remembered as
      // satisfied — a failure, transferred or not, must never let a later
      // dependent skip running it.
      scope.dependencyRuns.set(qualifiedId, result);
    }
    return results;
  }

  /**
   * The workflows a workflow declares in `dependsOn`, each resolved to its
   * locator, with every entry checked before any of them is run: the list
   * must be a list of strings, and each entry — a plain id or a
   * cross-document `$sourceDescriptions.{name}.{workflowId}` reference —
   * must name a workflow its document defines.
   *
   * Checking the whole list up front is the point. These are authoring errors,
   * and validating them one at a time as they are run would let a bad entry
   * halfway down the list throw only after the entries before it had already
   * made live requests.
   *
   * `inputsKey` is the entry as written, the key
   * {@link WorkflowExecuteOptions.dependencyInputs} addresses the dependency
   * by.
   */
  async #dependencyRefs(
    workflow: WorkflowElement,
    invocation: WorkflowInvocation,
  ): Promise<{ locator: ArazzoWorkflowLocator; inputsKey: string; entry: Element }[]> {
    const { workflowId, document } = invocation;
    const dependsOn = workflow.dependsOn;
    if (!isArrayElement(dependsOn)) {
      throw new ExecutionError(`workflow "${workflowId}" has a non-list "dependsOn"`, {
        workflowId,
        reason: ExecutionError.MalformedDependsOn,
      });
    }

    const entries = [...dependsOn].map((entry, index) => {
      if (!isStringElement(entry)) {
        throw new ExecutionError(
          `workflow "${workflowId}" has a non-string entry at dependsOn[${index}]`,
          { workflowId, reason: ExecutionError.MalformedDependsOn },
        );
      }
      return entry;
    });

    const refs: { locator: ArazzoWorkflowLocator; inputsKey: string; entry: Element }[] = [];
    for (const entry of entries) {
      const reference = toValue(entry) as string;
      const locator = await this.#workflowLocatorNormalizer.normalize(reference, document, {
        workflowId,
      });
      refs.push({ locator, inputsKey: reference, entry });
    }
    return refs;
  }

  /**
   * Builds the thunk that runs one attempt at a step, hiding which kind of step
   * it is from the retry loop.
   *
   * An operation step is delegated to {@link StepExecutor}. A step targeting a
   * `workflowId` is a sub-workflow call this executor runs itself — the case
   * StepExecutor refuses — mapping the step's `parameters` to the sub-workflow's
   * inputs, recording the sub-run under `$workflows`, then resolving the step's
   * own `outputs` and selecting its actions against that updated state. Because
   * both reduce to a {@link StepAttemptOutcome}, `retry` on a sub-workflow step
   * works as it does on an operation step: each attempt re-runs the sub-workflow
   * — its steps, that is — charged against the same budget. Prerequisites it
   * already completed stay satisfied and are not run again, since a completed
   * `dependsOn` workflow is memoized for the whole run; a retry re-runs the
   * work, not the preconditions.
   */
  #stepAttempt(
    step: StepElement,
    stepId: string,
    invocation: WorkflowInvocation,
    scope: RunScope,
    subWorkflows: WorkflowExecutionResult[],
  ): () => Promise<StepAttemptOutcome> {
    const { workflowId, document, state, callStack } = invocation;
    if (!isStringElement(step.workflowId)) {
      return () =>
        this.#stepExecutor
          .forDocument(document)
          .execute(step, state, scope.executeOptions, workflowId);
    }

    const reference = this.#subWorkflowReference(step, stepId, workflowId);
    const stepScope = { workflowId, stepId };
    // the reference resolves to the same locator on every attempt, so it is
    // resolved once for the whole retry chain, on the first attempt; that
    // same first-attempt moment — before this call has written anything —
    // is when this call's own $workflows entry is pinned (typically absent,
    // but a legitimate value when an earlier, different step already called
    // the same workflowId), held fixed across every attempt below so a retry
    // never sees this call's *own* prior-attempt output. Everything else is
    // read live per attempt.
    let locator: ArazzoWorkflowLocator | undefined;
    let priorWorkflowEntry: Readonly<RuntimeExpressionWorkflowContext> | undefined;

    return async () => {
      if (locator === undefined) {
        locator = await this.#workflowLocatorNormalizer.normalize(reference, document, {
          workflowId,
          stepId,
        });
        priorWorkflowEntry = state.getWorkflow(locator.workflowId);
      }
      const subWorkflowId = locator.workflowId;

      // the sub-workflow's inputs come from the step's parameters, mapped by
      // bare name — per the specification, "all parameters map to workflow
      // inputs" for such a step. That includes an inherited parameter that
      // carries an `in` (the step's own carry none): it still arrives as an
      // input under its name, not under the '{in}.{name}' key an operation
      // step would deliver it by.
      //
      // Resolved fresh on every attempt, not once outside this thunk: a
      // `retry` action's reference can now mutate `$steps` / `$workflows`
      // between attempts (a repair a retried step's own parameters should
      // see), and freezing inputs once would hide that. The one thing that
      // must NOT drift attempt to attempt is this call's own target —
      // `#inputContext` pins `subWorkflowId`'s entry back to
      // `priorWorkflowEntry` so a parameter reading `$workflows.{subWorkflowId}`
      // sees the same (usually absent) value on every attempt, not the
      // previous attempt's own result.
      const preContext = this.#inputContext(state, subWorkflowId, priorWorkflowEntry);
      const inputs = await this.#parameterResolver.resolve(
        step.parameters,
        (expression) => this.#evaluate(preContext, expression, document),
        stepScope,
      );

      const result = await this.#run(locator, inputs, scope, callStack, 'step');
      subWorkflows.push(result);
      state.setWorkflow(subWorkflowId, {
        inputs: this.#inputsByResult.get(result),
        outputs: result.outputs,
      });

      // resolved after the sub-run is recorded, so the step's outputs can map
      // out of `$workflows.{subWorkflowId}.outputs`. The called workflow is the
      // step's result: `$outputs` names its outputs — the enclosing workflow's
      // own outputs do not exist until it ends, so that reading could never
      // resolve here — and, the step having made no HTTP call, `calledWorkflow`
      // makes `$statusCode`, `$response` and the other HTTP-exchange roots
      // authoring errors rather than silent misses.
      const context: RuntimeExpressionContext = {
        ...state.toContext(),
        outputs: result.outputs,
        calledWorkflow: { stepId, workflowId: subWorkflowId },
      };
      const outputs = await this.#outputResolver.resolve(
        step.outputs,
        (expression) => this.#evaluate(context, expression, document),
        stepScope,
      );
      // an `end`ed sub-workflow returned to its caller with outputs, so it took
      // the success path like a completed one; only a chain settling `failed` is
      // a failure — a sub-workflow that transferred is judged by where its
      // chain settled, via `#settledFailed`, not by the intermediate
      // `'transferred'` status itself. The step's own `successCriteria` still
      // apply on top — they are the author's assertion about this step, and
      // dropping them because the step happens to target a workflow would
      // silently discard it. They see the sub-run's own outputs (`{}` when it
      // transferred) through `$outputs` and `$workflows`, and are evaluated
      // even when the sub-run failed, so the record explains them either way.
      // the criteria and actions are the *calling* step's, so they are
      // evaluated by the parent document's step executor — only the sub-run
      // itself switched documents.
      const stepExecutor = this.#stepExecutor.forDocument(document);
      const successCriteria = await stepExecutor.evaluateCriteria(step, context, workflowId);
      const successful =
        !this.#settledFailed(result) && successCriteria.every((criterion) => criterion.met);
      const { matchedActions, actionCriteria } = await stepExecutor.selectActions(
        step,
        successful,
        context,
        workflowId,
      );

      return {
        stepId,
        successful,
        outputs,
        action: matchedActions[0],
        matchedActions,
        successCriteria,
        actionCriteria,
        actionContext: stepExecutor.actionContext(context, stepId, outputs),
      };
    };
  }

  /**
   * The live run context, with `workflowId`'s own `$workflows` entry pinned to
   * `entry` rather than whatever `state` holds right now.
   *
   * Used to resolve a sub-workflow step's inputs on a retry: every other path
   * (`$steps`, every *other* `$workflows` entry, `$inputs`) must be read live,
   * so a `retry` reference's repair between attempts is visible — but this
   * call's own target must not, or a retried attempt would read its own
   * previous attempt's output instead of the value it had before this step's
   * retry chain began. `toContext` builds a fresh plain object per call, so
   * overriding one key here never touches `state` itself.
   */
  #inputContext(
    state: WorkflowExecutionState,
    workflowId: string,
    entry: Readonly<RuntimeExpressionWorkflowContext> | undefined,
  ): RuntimeExpressionContext {
    const context = state.toContext();
    const { [workflowId]: _current, ...workflows } = context.workflows ?? {};
    return {
      ...context,
      workflows: entry === undefined ? workflows : { ...workflows, [workflowId]: entry },
    };
  }

  /**
   * The reference a sub-workflow step targets, as written — a plain
   * workflowId of the current document, or a cross-document
   * `$sourceDescriptions.{name}.{workflowId}` runtime expression.
   */
  #subWorkflowReference(step: StepElement, stepId: string, workflowId: string): string {
    // a step names its target once: declaring any other target alongside a
    // workflow is malformed and has no defined resolution. StepExecutor makes
    // the same check, but a sub-workflow step never reaches it — so both read
    // the one list of target fields, and a target added to the specification
    // cannot be rejected by one and silently accepted by the other.
    const conflicting = STEP_TARGET_FIELDS.filter(
      (field) => field !== 'workflowId' && isStringElement(step[field]),
    );
    if (conflicting.length > 0) {
      throw new ExecutionError(
        `step "${stepId}" in workflow "${workflowId}" declares a workflowId alongside ${conflicting.join(', ')} (mutually exclusive)`,
        { stepId, workflowId, reason: ExecutionError.AmbiguousTarget },
      );
    }

    return toValue(step.workflowId) as string;
  }

  /**
   * Runs a workflow an action references directly — a retry's `workflowId`
   * reference or a goto's transfer, plain id or cross-document expression —
   * with the inputs its action's `parameters` resolved to (`#115`), `{}`
   * without them.
   *
   * Shared rather than duplicated by its two callers, which otherwise repeat
   * the identical "resolve the reference, then run it" sequence.
   * A target its document does not define is rejected by the normalizer,
   * attributed to the calling workflow and `stepId`.
   */
  async #runReferencedWorkflow(
    reference: string,
    stepId: string,
    invocation: WorkflowInvocation,
    scope: RunScope,
    via: WorkflowCallVia,
    inputs: Record<string, unknown>,
  ): Promise<WorkflowExecutionResult> {
    const locator = await this.#workflowLocatorNormalizer.normalize(
      reference,
      invocation.document,
      { workflowId: invocation.workflowId, stepId },
    );
    return this.#run(locator, inputs, scope, invocation.callStack, via);
  }

  /**
   * The inputs a `goto` / `retry` action naming a `workflowId` passes its
   * target: the action's own `parameters`, mapped by name and resolved against
   * the context of the attempt that fired it — `$statusCode`, `$response.*`
   * and the rest of that step outcome, plus the outputs it just produced.
   * Resolved against the calling invocation's document, so its `$components`
   * apply, never the target's. No `parameters` gives `{}`. Their shape was
   * checked before the workflow's first request, by
   * {@link WorkflowExecutor.#assertActionParameters}.
   */
  #actionInputs(
    parameters: SuccessActionParametersElement | FailureActionParametersElement | undefined,
    outcome: StepAttemptOutcome,
    invocation: WorkflowInvocation,
    stepId: string,
  ): Promise<Record<string, unknown>> {
    const { workflowId, document } = invocation;
    return this.#parameterResolver.resolve(
      parameters,
      (expression) => this.#evaluate(outcome.actionContext, expression, document),
      { workflowId, stepId },
    );
  }

  /**
   * Throws {@link ResolverError} unless every action in `lists` — a step's
   * `onSuccess` / `onFailure`, or the workflow's own `successActions` /
   * `failureActions` — has an absent `parameters` or a list free of inline `in`:
   * `malformed-parameters` for one that is present but not a list,
   * `action-parameter-location` for a Parameter Object that declares `in`. The
   * specification says outright that "The `in` field MUST NOT be used" on
   * them. An `in` arriving through a `$components.parameters` Reusable Object
   * is not inline — a shared component carries `in` for the operation steps
   * that use it — and the dereferencer marks the transcluded copy with
   * `ref-fields`.
   *
   * Checked for every action, `workflowId` or not, before any step of the
   * workflow runs: both are authoring errors the validator reports, so a run
   * must not make requests on the way to discovering them. Valid `parameters`
   * on an action naming no `workflowId` are still ignored, as the validator
   * only warns about them. A list that is not an array is skipped here and left
   * for the code that reads it to report. `stepId` is absent for the
   * workflow's own lists, and the error then names the workflow alone.
   */
  #assertActionParameters(lists: readonly unknown[], workflowId: string, stepId?: string): void {
    const owner =
      stepId === undefined
        ? `workflow "${workflowId}"`
        : `step "${stepId}" in workflow "${workflowId}"`;
    for (const actions of lists) {
      if (!isArrayElement(actions)) continue;

      for (const action of actions) {
        if (!isSuccessActionElement(action) && !isFailureActionElement(action)) continue;
        if (!action.hasKey('parameters')) continue;

        const scope = {
          workflowId,
          ...(stepId === undefined ? {} : { stepId }),
          target: 'parameters',
        };
        const { parameters } = action;
        if (!isArrayElement(parameters)) {
          throw new ResolverError('`parameters` is present but is not a list', {
            ...scope,
            reason: ResolverError.MalformedParameters,
          });
        }
        const inline = [...parameters].some(
          (parameter) =>
            isParameterElement(parameter) &&
            parameter.hasKey('in') &&
            !parameter.meta.hasKey('ref-fields'),
        );
        if (inline) {
          throw new ResolverError(
            `An action parameter of ${owner} declares an \`in\`; action parameters map to the target workflow's inputs by name`,
            { ...scope, reason: ResolverError.ActionParameterLocation },
          );
        }
      }
    }
  }

  /**
   * Extracts the workflow a locator names. A workflow its document does not
   * define is the executor-level `workflow-not-found` authoring error, raised
   * here rather than leaking the extractor's `ExtractionError`. Only the root
   * {@link WorkflowExecutor.execute} id reaches this check unvalidated — every
   * reference position goes through the locator normalizer, which already
   * rejects a missing workflow with the referencing context attached — so the
   * error's `workflowId` is the missing id itself.
   */
  #extractWorkflow({ document, workflowId }: ArazzoWorkflowLocator): WorkflowElement {
    if (!document.workflowIndex.has(workflowId)) {
      throw new ExecutionError(
        `workflow "${workflowId}" not found in Arazzo document at "${document.uri}"`,
        { workflowId, reason: ExecutionError.WorkflowNotFound },
      );
    }
    return this.#extractor.extract(document, workflowId);
  }

  /**
   * Validates the inputs a workflow is entered with against its `inputs`
   * schema, throwing {@link InvalidInputsError} with every violation when
   * they fail it. Nothing is validated without a validator, without a schema,
   * or when the run opted out.
   *
   * The validator is handed the schema as the normalizer left it,
   * dereferenced, as a plain value, and the inputs in their JSON form (see
   * {@link WorkflowExecutor.#jsonForm}). It rejects with {@link InvalidSchemaError} when it cannot
   * use the schema, which is `ExecutionError.InvalidInputsSchema`; anything
   * else it rejects with is the validator's own failure and is not caught.
   */
  async #validateInputs(
    workflow: WorkflowElement,
    inputs: Record<string, unknown>,
    workflowId: string,
    scope: RunScope,
  ): Promise<void> {
    if (this.#inputsValidator === undefined || !scope.validateInputs) return;
    if (workflow.inputs === undefined) return;

    let violations: readonly SchemaViolation[];
    try {
      violations = await this.#inputsValidator.validate(
        toValue(workflow.inputs),
        this.#jsonForm(inputs),
        { dialect: SchemaDialect.JSONSchema202012 },
      );
    } catch (error: unknown) {
      // by name too: a validator loaded from the other build of this package
      // (CommonJS beside ES modules) throws that build's class
      const invalidSchema =
        error instanceof InvalidSchemaError ||
        (error instanceof Error && error.name === InvalidSchemaError.name);
      if (!invalidSchema) throw error;
      throw new ExecutionError(
        `the "inputs" schema of workflow "${workflowId}" cannot be used to validate its inputs`,
        { workflowId, reason: ExecutionError.InvalidInputsSchema, cause: error },
      );
    }
    if (violations.length === 0) return;

    throw new InvalidInputsError(
      `the inputs of workflow "${workflowId}" fail its "inputs" schema: ${violations
        .map((violation) => violation.message)
        .join('; ')}`,
      { workflowId, violations },
    );
  }

  /**
   * The form of `value` a schema validator is shown: a JSON Schema describes
   * JSON values, and inputs may hold more than that. The workflow itself runs
   * with the inputs as they are.
   *
   * It is what `JSON.stringify` would write, without the writing:
   *
   * - a member that is `undefined`, a function or a symbol is left out, and
   *   is `null` as an array item: an input that resolves to nothing is not
   *   given;
   * - a value with a `toJSON` method, a `Date` above all, is shown as that
   *   method gives it;
   * - any other object is shown as its own enumerable members.
   *
   * With one exception: binary data (a `Blob`, a `File`, an `ArrayBuffer` or a
   * view of one) is shown as the string `[binary]`, without being read. A
   * schema can say it is a string, and nothing about its content can be
   * checked.
   */
  #jsonForm(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => (this.#isLeftOut(item) ? null : this.#jsonForm(item)));
    }
    if (typeof value !== 'object' || value === null) return value;
    if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return '[binary]';
    }
    if ('toJSON' in value && typeof value.toJSON === 'function') {
      return this.#jsonForm((value as { toJSON(): unknown }).toJSON());
    }

    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => !this.#isLeftOut(member))
        .map(([name, member]) => [name, this.#jsonForm(member)]),
    );
  }

  #isLeftOut(value: unknown): boolean {
    return value === undefined || typeof value === 'function' || typeof value === 'symbol';
  }

  /**
   * Normalizes an extracted workflow, once per run for each workflow.
   */
  async #resolveWorkflow(
    locator: ArazzoWorkflowLocator,
    extracted: WorkflowElement,
    scope: RunScope,
    frame: WorkflowFrame,
  ): Promise<WorkflowElement> {
    const qualifiedId = this.#qualifiedId(locator);
    const cached = scope.workflows.get(qualifiedId);
    if (cached !== undefined) return cached;

    const location = locator.document.locationOf(extracted);
    if (this.#events.hasObservers) {
      this.#events.emit({ type: 'workflow:normalize:start', ...frame, location });
    }
    const workflow = await this.#normalizer.normalize(extracted, locator.document);
    if (this.#events.hasObservers) {
      this.#events.emit({ type: 'workflow:normalize:settled', ...frame, location });
    }
    scope.workflows.set(qualifiedId, workflow);
    return workflow;
  }

  /**
   * The run-wide identity of the workflow a locator names —
   * `{documentURI}#{workflowId}`, the key the normalized-workflow cache and
   * the dependency ledger share (the call stack compares the same pair,
   * unformatted). Qualified because a bare workflowId is only unique within
   * its own document.
   */
  #qualifiedId(locator: ArazzoWorkflowLocator): string {
    return `${locator.document.uri}#${locator.workflowId}`;
  }

  /**
   * The workflow's steps as an array in list order. `steps` is a REQUIRED field
   * holding at least one step, and the validator reports an absent or empty one
   * as an Error, so neither runs as a completed no-op. Those, like a `steps`
   * that is not a list or holds a non-step entry, are authoring errors and
   * throw rather than being silently treated as empty or partial.
   *
   * Checked when the workflow is entered, before any of its own prerequisites
   * or steps. A workflow another one only references (a `goto` target, a retry
   * reference) is therefore rejected when the run reaches it, after the
   * requests sent on the way there.
   */
  #orderedSteps(workflow: WorkflowElement, workflowId: string): StepElement[] {
    if (!workflow.hasKey('steps')) {
      throw new ExecutionError(`workflow "${workflowId}" has no "steps"`, {
        workflowId,
        reason: ExecutionError.MalformedSteps,
      });
    }

    const steps = workflow.steps;
    if (!isArrayElement(steps)) {
      throw new ExecutionError(`workflow "${workflowId}" has a non-list "steps"`, {
        workflowId,
        reason: ExecutionError.MalformedSteps,
      });
    }
    if (steps.isEmpty) {
      throw new ExecutionError(`workflow "${workflowId}" has an empty "steps"`, {
        workflowId,
        reason: ExecutionError.MalformedSteps,
      });
    }

    return [...steps].map((step, index) => {
      if (!isStepElement(step)) {
        throw new ExecutionError(
          `workflow "${workflowId}" has a non-step entry at steps[${index}]`,
          { workflowId, reason: ExecutionError.MalformedSteps },
        );
      }
      return step;
    });
  }

  /**
   * Checks that the workflow's `outputs`, if present, is a map — without
   * resolving any of its values. The same check {@link OutputResolver.resolve}
   * makes on its way to actually resolving them, run here early instead: the
   * shape needs no run state, so this can — and, to keep a malformed `outputs`
   * from costing the run its live side effects, must — happen alongside
   * {@link WorkflowExecutor.#orderedSteps}, before any prerequisite or step of
   * the workflow runs.
   */
  #validateWorkflowOutputsShape(workflow: WorkflowElement, workflowId: string): void {
    if (!workflow.hasKey('outputs')) return;

    const outputs = workflow.outputs;
    if (isObjectElement(outputs)) return;

    throw new ResolverError('`outputs` is present but is not a map', {
      workflowId,
      target: 'outputs',
      reason: ResolverError.MalformedOutputs,
    });
  }

  /**
   * Resolves the workflow's `outputs` declaration against the final run state,
   * mirroring how {@link StepExecutor} resolves a step's outputs.
   */
  #resolveWorkflowOutputs(
    workflow: WorkflowElement,
    invocation: WorkflowInvocation,
  ): Promise<Record<string, unknown>> {
    const context = invocation.state.toContext();
    return this.#outputResolver.resolve(
      workflow.outputs,
      (expression) => this.#evaluate(context, expression, invocation.document),
      { workflowId: toValue(workflow.workflowId) as string },
    );
  }

  /**
   * Resolves a runtime expression leniently against a context, forwarding
   * `$components` / `$sourceDescriptions` resolution to the given document —
   * the invocation's, so a foreign workflow's expressions resolve against
   * the document that owns it — and the registry; the workflow-scoped
   * counterpart of {@link StepExecutor}'s bridge.
   */
  #evaluate(
    context: RuntimeExpressionContext,
    expression: string,
    document: ArazzoDocument,
  ): Promise<unknown> {
    return new RuntimeExpressionEvaluator(context, {
      strict: false,
      document,
      registry: this.#registry,
    }).evaluate(expression);
  }
}

export default WorkflowExecutor;
