import { isPlainObject } from 'ramda-adjunct';
import type {
  ArazzoRunnerEvent,
  OpenAPIOperationRequestSettledEvent,
  OpenAPIOperationRequestStartEvent,
  StepRunRecord,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

import type Masking from './masking.ts';

/**
 * A request of a step and its response, as the runner reported them: with
 * credentials, so only a redacted copy is ever printed.
 */
export interface Exchange {
  readonly sent: OpenAPIOperationRequestStartEvent;
  received?: OpenAPIOperationRequestSettledEvent;
}

/**
 * The operation of a request: its method and its path as the OpenAPI document has it,
 * with its parameters, or the path of the URL for one written elsewhere than under `paths`.
 */
export const operationLabel = ({
  operation,
  request,
}: OpenAPIOperationRequestStartEvent): string => {
  const template = /^\/paths\/([^/]+)\/[^/]+$/.exec(operation.jsonPointer)?.[1];
  const path =
    template?.replaceAll('~1', '/').replaceAll('~0', '~') ??
    new URL(request.url, 'http://localhost').pathname;
  return `${request.method} ${path}`;
};

/**
 * What stands for a body that is not text. Read from the raw body, as a redacted one
 * no longer tells its type. The runner reports a binary response without its body, so
 * only the size tells that there is one.
 */
export const bodyPlaceholder = (raw: unknown, size?: number): string | undefined => {
  const data: boolean =
    raw === undefined
      ? !size
      : typeof raw !== 'object' || raw === null || Array.isArray(raw) || isPlainObject(raw);
  if (data) return undefined;
  if (raw instanceof FormData) return '<multipart body>';
  let bytes = size;
  if (raw instanceof Blob) bytes = raw.size;
  else if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) bytes = raw.byteLength;
  return bytes === undefined ? '<binary body>' : `<binary body, ${bytes} bytes>`;
};

/**
 * The value of a redacted body: a JSON object or array, also one sent as text, as the
 * data it holds, anything else as it is, and undefined for an empty one.
 */
export const bodyValue = (redacted: unknown): unknown => {
  if (redacted === null || redacted === '') return undefined;
  if (typeof redacted === 'string') {
    try {
      const value: unknown = JSON.parse(redacted);
      if (typeof value === 'object' && value !== null) return value;
    } catch {
      // not JSON: the text as it is
    }
  }
  return redacted;
};

// an exchange as the JSON report has it
const exchangeRecord = ({ sent, received }: Exchange, masking: Masking) => {
  const { method, url, headers, body } = masking.event(sent).request;
  const request = {
    method,
    url,
    headers,
    body: bodyPlaceholder(sent.request.body) ?? bodyValue(body),
  };
  if (!received) return { request };
  const { response } = masking.event(received);
  return {
    request,
    response: {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      body: bodyPlaceholder(received.response.body, response.size) ?? bodyValue(response.body),
      size: response.size,
    },
    durationMs: received.timestamp - sent.timestamp,
  };
};

// the workflow runs and steps of the result, in the order the result has them
interface WorkflowTrace {
  readonly workflowId: string;
  readonly dependencies: WorkflowTrace[];
  readonly steps: StepTrace[];
  // one at most
  readonly transferredTo: WorkflowTrace[];
}

interface StepTrace {
  readonly stepId: string;
  readonly exchanges: Exchange[];
  readonly subWorkflows: WorkflowTrace[];
  // the workflows run by what the retry actions of the step reference
  readonly referenced: WorkflowTrace[];
  // while such a reference runs
  inReference: boolean;
}

interface Identified {
  readonly workflowId?: string;
  readonly stepId?: string;
}

// the workflow runs or steps of the result, each with the trace at its place
const pair = <R extends Identified, T extends Identified>(
  reported: readonly R[] = [],
  traces: readonly T[] = [],
): [R, T][] => {
  const matches = ({ workflowId, stepId }: R, index: number): boolean =>
    workflowId === traces[index].workflowId && stepId === traces[index].stepId;
  if (reported.length !== traces.length || !reported.every(matches)) {
    throw new Error('the events of the run do not match its result');
  }
  return reported.map((item, index) => [item, traces[index]]);
};

// every step of a workflow run, at any depth
const pairSteps = ([result, trace]: [WorkflowExecutionResult, WorkflowTrace]): [
  StepRunRecord,
  StepTrace,
][] => {
  const steps = pair(result.steps, trace.steps);
  const workflows = [
    ...pair(result.dependencies, trace.dependencies),
    ...pair(result.transferredTo && [result.transferredTo], trace.transferredTo),
    ...steps.flatMap(([step, { subWorkflows, referenced }]) => [
      ...pair(step.subWorkflows, subWorkflows),
      // a reference to a step that sends a request has no workflow in the result
      ...pair(
        step.retryReferences?.flatMap(({ subWorkflow }) => subWorkflow ?? []),
        referenced,
      ),
    ]),
  ];
  return [...steps, ...workflows.flatMap(pairSteps)];
};

/**
 * Collects the exchanges of a run for the JSON report. The result carries no ids to
 * match events by, so the events are nested the way the runner nests the result, and
 * each step of it then finds its exchanges at its own place. What does not match is
 * an error once the run is over, never one that stops it.
 */
export class ExchangeCollector {
  // the workflows in progress, innermost last
  readonly #open: WorkflowTrace[] = [];
  // the workflow that settled last: once the run is over, the one asked for
  #settled?: WorkflowTrace;
  // a prerequisite runs once, and is in the result of every workflow that needs it
  readonly #dependencies = new Map<string, WorkflowTrace>();

  // what made an event impossible to place: an error thrown by an observer stops the run
  #error?: unknown;

  readonly observer = (event: ArazzoRunnerEvent): void => {
    try {
      this.#collect(event);
    } catch (error: unknown) {
      this.#error ??= error;
    }
  };

  #collect(event: ArazzoRunnerEvent): void {
    const workflow = this.#open.at(-1);
    const step = workflow?.steps.at(-1);
    switch (event.type) {
      case 'workflow:start': {
        const started: WorkflowTrace = {
          workflowId: event.workflowId,
          dependencies: [],
          steps: [],
          transferredTo: [],
        };
        if (event.via === 'goto') workflow!.transferredTo.push(started);
        if (event.via === 'step' || event.via === 'retry') {
          (step!.inReference ? step!.referenced : step!.subWorkflows).push(started);
        }
        this.#open.push(started);
        break;
      }
      case 'workflow:settled':
        this.#settled = this.#open.pop();
        break;
      case 'dependency:settled': {
        const id = JSON.stringify([event.dependency.documentURI, event.dependency.workflowId]);
        if (!event.memoized) this.#dependencies.set(id, this.#settled!);
        workflow!.dependencies.push(this.#dependencies.get(id)!);
        break;
      }
      case 'step:start':
        workflow!.steps.push({
          stepId: event.stepId,
          exchanges: [],
          subWorkflows: [],
          referenced: [],
          inReference: false,
        });
        break;
      case 'retry:reference:start':
        step!.inReference = true;
        break;
      case 'retry:reference:settled':
        step!.inReference = false;
        break;
      case 'openapi:operation:request:start':
        if (!step!.inReference) step!.exchanges.push({ sent: event });
        break;
      case 'openapi:operation:request:settled':
        if (!step!.inReference) step!.exchanges.at(-1)!.received = event;
        break;
      default:
        break;
    }
  }

  /**
   * Adds its `exchanges` to each step of the result, at every depth, or to none of
   * them.
   *
   * @throws Error - When what was collected does not match the result
   */
  addTo(result: WorkflowExecutionResult, masking: Masking): void {
    if (this.#error) throw this.#error;
    const steps = pair([result], this.#settled && [this.#settled])
      .flatMap(pairSteps)
      .map(([step, { exchanges }]) => ({
        step,
        // masked by field name as the events they come from, then every string
        exchanges: exchanges.map((exchange) => masking.value(exchangeRecord(exchange, masking))),
      }));
    for (const { step, exchanges } of steps) Object.assign(step, { exchanges });
  }
}
