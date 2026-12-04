import chalk, { type ChalkInstance } from 'chalk';
import { isPlainObject } from 'ramda-adjunct';
import type {
  ActionSelectedEvent,
  ArazzoRunnerEvent,
  CriterionEvaluationRecord,
  OpenAPIOperationRequestSettledEvent,
  OpenAPIOperationRequestStartEvent,
  Redactor,
  WorkflowCallVia,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

import { brand as success, dataShade } from '../../banner.ts';
import { CENSOR, sanitize, sanitizeLine, type Mask } from './output.ts';

export interface StylishReporterOptions {
  // the document as the user gave it, echoed in the header
  document: string;
  // masks credentials in everything printed from an event
  redactor: Redactor;
  // masks the configured credentials, whatever field they are in, in every line
  mask: Mask;
  // adds each step's request and response, and the output values
  verbose: boolean;
}

// an action of a step whose criteria were evaluated, or that was selected
interface ConsideredAction {
  readonly name: string;
  readonly criteria: CriterionEvaluationRecord[];
}

// a step in progress: what its last attempt did, printed when it settles
interface StepFrame {
  readonly stepId: string;
  readonly depth: number;
  // the step:start reading, on the clock step:settled is read from
  readonly startedAt: number;
  // the masked request and response; the raw bodies are kept for their type and
  // size only, which tell a body that is not text, and are never printed
  request?: OpenAPIOperationRequestStartEvent['request'];
  rawRequestBody?: unknown;
  // the request's start reading, and the time from it to the response
  requestedAt: number;
  response?: OpenAPIOperationRequestSettledEvent['response'];
  responseMs: number;
  rawResponseBody?: unknown;
  criteria: CriterionEvaluationRecord[];
  // by the JSON Pointer of the action, in the order of the document
  actions: Map<string, ConsideredAction>;
  // the pointer of the action the step took, and what it did
  selected?: { readonly pointer: string; readonly transition: ActionSelectedEvent['transition'] };
  // while a retry action's reference runs
  inReference?: boolean;
}

// the colours of the stylish output, in one place: one green for data, whatever
// comes from the documents, the inputs or an API, so it stands apart from the CLI's
// own words; the brand green, yellow and red for outcomes. chalk turns them off when
// stdout is not a terminal, so none carries what the text does not say already.
const style = {
  data: dataShade,
  // of a workflow or a step
  id: dataShade.bold,
  outcome: (passed: boolean): ChalkInstance => (passed ? success : chalk.red),
  mark: (passed: boolean): string => style.outcome(passed)(passed ? '✔' : '✖'),
  heading: chalk.bold,
  // the CLI's own words that label or comment on what is next to them
  note: chalk.dim,
  // a client or a server error
  httpError: (status: number): ChalkInstance | undefined => {
    if (status >= 500) return chalk.red;
    return status >= 400 ? chalk.yellow : undefined;
  },
};

const indent = (depth: number): string => '  '.repeat(depth);

const pluralize = (word: string, count: number): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

interface Tally {
  total: number;
  failed: number;
}

// as a test runner counts: what there is none of is left out, but never the total
const tallyText = ({ total, failed }: Tally): string => {
  const counts = [`${total} total`];
  if (failed > 0) counts.unshift(style.outcome(false)(`${failed} failed`));
  if (total > failed) counts.unshift(style.outcome(true)(`${total - failed} passed`));
  return counts.join(', ');
};

// how a workflow other than the one asked for was entered
const enteredText: Record<Exclude<WorkflowCallVia, 'root'>, string> = {
  step: 'called by a step',
  dependsOn: 'required to run first',
  retry: 'called before a retry',
  goto: 'continued from a step',
};

const transitionText = (transition: ActionSelectedEvent['transition']): string => {
  switch (transition.kind) {
    case 'goto':
      return `goto step ${style.id(sanitizeLine(transition.stepId))}`;
    case 'transfer':
      return `goto workflow ${style.id(sanitizeLine(transition.workflowId))}`;
    default:
      return transition.kind;
  }
};

// JSON.stringify gives undefined for an output that resolved to nothing
const formatValue = (value: unknown): string =>
  sanitize(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value)));

const bodyLine = (text: string): string => style.data(sanitize(text));

// a body as the lines it prints as: JSON pretty-printed, text as it is, and for a
// body that is not text a placeholder. What kind of body it is comes from the raw
// body, which is never printed; what is printed comes from the masked one.
const bodyLines = (raw: unknown, masked: unknown, size?: number): string[] => {
  if (raw === undefined || raw === null || raw === '') return [];
  if (typeof raw === 'string') {
    const text = String(masked);
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === 'object' && value !== null) {
        return JSON.stringify(value, null, 2).split('\n').map(bodyLine);
      }
    } catch {
      // not JSON: printed as it is
    }
    return text.split(/\r?\n/).map(bodyLine);
  }
  const data: boolean = typeof raw !== 'object' || Array.isArray(raw) || isPlainObject(raw);
  if (data) {
    return (JSON.stringify(masked, null, 2) ?? String(masked)).split('\n').map(bodyLine);
  }
  if (raw instanceof FormData) return ['<multipart body>'];
  let bytes = size;
  if (raw instanceof Blob) bytes = raw.size;
  else if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) bytes = raw.byteLength;
  return [bytes === undefined ? '<binary body>' : `<binary body, ${bytes} bytes>`];
};

interface Block {
  readonly title: string;
  readonly note?: string;
  // the colour of its bar
  readonly bar: ChalkInstance;
  readonly lines: string[];
}

// how a block is drawn, and the only place that says so: a heading over the indented
// lines, or with a bar, set off by an empty line, along them
const drawBlock = ({ title, note, bar, lines }: Block, withBar: boolean): string[] => {
  const heading = `${style.heading(title)}${note === undefined ? '' : `  ${style.note(note)}`}`;
  if (!withBar) return [heading, ...lines.map((line) => `  ${line}`)];
  return ['', heading, ...lines.map((line) => (line === '' ? bar('│') : `${bar('│')} ${line}`))];
};

// a request and a response in the plain HTTP message shape: the request as in the
// `.http` file format (request line without an HTTP version, a line per header as
// sent, an empty line, the body); the response as a status line (the code and the
// reason phrase, which HTTP/2 does not send; the runner does not know the HTTP
// version), its headers, an empty line, the body
const messageLines = (
  startLine: string,
  headers: Readonly<Record<string, string>>,
  body: string[],
): string[] => [
  startLine,
  ...Object.entries(headers).map(
    ([name, value]) => `${style.note(`${sanitizeLine(name)}:`)} ${style.data(sanitizeLine(value))}`,
  ),
  ...(body.length > 0 ? ['', ...body] : []),
];

const requestBlocks = ({ request, rawRequestBody }: StepFrame): Block[] => {
  if (!request) return [];
  const startLine = style.data(sanitizeLine(`${request.method} ${request.url}`));
  const body = bodyLines(rawRequestBody, request.body);
  const lines = messageLines(startLine, request.headers, body);
  return [{ title: 'Request', bar: style.note, lines }];
};

const responseBlocks = ({ response, rawResponseBody, responseMs }: StepFrame): Block[] => {
  if (!response) return [];
  const { status, statusText, size } = response;
  const error = style.httpError(status);
  const startLine = (error ?? style.data).bold(sanitizeLine(`${status} ${statusText}`.trimEnd()));
  const body = bodyLines(rawResponseBody, response.body, size);
  return [
    {
      title: 'Response',
      note: `${Math.round(responseMs)} ms, ${pluralize('byte', size)}`,
      bar: error ?? style.note,
      lines: messageLines(startLine, response.headers, body),
    },
  ];
};

// what an unmet criterion saw, or why it could not be evaluated
const whyText = ({ met, diagnostic, values }: CriterionEvaluationRecord): string => {
  if (met) return '';
  if (diagnostic) return `${style.note('reason:')} ${sanitizeLine(diagnostic.message)}`;
  const seen = Object.entries(values).map(
    ([expression, value]) => [expression, JSON.stringify(value)] as const,
  );
  if (seen.length === 0) return '';
  if (seen.length === 1)
    return `${style.note('actual value:')} ${style.data(sanitizeLine(seen[0][1]))}`;
  const list = seen.map(([expression, value]) => `${expression} = ${value}`).join(', ');
  return `${style.note('actual values:')} ${style.data(sanitizeLine(list))}`;
};

// each criterion, and under an unmet one the reason
const criterionLines = (criteria: readonly CriterionEvaluationRecord[]): string[] =>
  criteria.flatMap((criterion) => {
    const condition = style.data(sanitizeLine(criterion.condition.trim()));
    const line = `${style.mark(criterion.met)} ${condition}`;
    const why = whyText(criterion);
    return why === '' ? [line] : [line, `    ${why}`];
  });

const criteriaBlocks = ({ criteria }: StepFrame): Block[] => {
  if (criteria.length === 0) return [];
  const bar = style.outcome(criteria.every((criterion) => criterion.met));
  return [{ title: 'Success criteria', bar, lines: criterionLines(criteria) }];
};

// the action the step took, then those it considered and did not take. A step
// considers the actions of its outcome only, and where they are written tells which:
// in the step, inherited from the workflow, or in the components.
const actionBlocks = ({ actions, selected }: StepFrame): Block[] => {
  const pointers = [...actions.keys()].sort(
    (a, b) => Number(b === selected?.pointer) - Number(a === selected?.pointer),
  );
  if (pointers.length === 0) return [];
  const onSuccess = /\/(onSuccess|successActions)\/[^/]+$/.test(pointers[0]);
  const lines = pointers.flatMap((pointer) => {
    const { name, criteria } = actions.get(pointer)!;
    const label = style.data(sanitizeLine(name));
    return [
      pointer === selected?.pointer
        ? `→ ${label}  ${transitionText(selected.transition)}`
        : `${label}  ${style.note('not taken')}`,
      ...criterionLines(criteria).map((line) => `    ${line}`),
    ];
  });
  return [{ title: onSuccess ? 'Success actions' : 'Failure actions', bar: style.note, lines }];
};

// the action at a JSON Pointer, added when it is new. The runner also runs an action
// without the name it should have: it goes by its position then.
const actionAt = (frame: StepFrame, pointer: string, name: unknown): ConsideredAction => {
  const key = pointer.slice(pointer.lastIndexOf('/') + 1);
  const position = /^\d+$/.test(key) ? `action ${Number(key) + 1}` : key;
  const action = frame.actions.get(pointer) ?? { name: String(name ?? position), criteria: [] };
  frame.actions.set(pointer, action);
  return action;
};

// "eslint-style" progress for a workflow run: a line per step as it settles, its
// success criteria and actions under it, and a summary at the end. Built on the
// runner's events only, so it shows what ran, not what the document says.
// Colors come from chalk, which turns them off when stdout is not a terminal.
class StylishReporter {
  readonly #options: StylishReporterOptions;
  // the steps in progress, innermost last: a sub-workflow step stays open while
  // the steps of its workflow run, and a request belongs to the innermost step
  readonly #frames: StepFrame[] = [];
  readonly #steps: Tally = { total: 0, failed: 0 };
  // the success criteria evaluated in the last attempt of those steps
  readonly #criteria: Tally = { total: 0, failed: 0 };

  constructor(options: StylishReporterOptions) {
    this.#options = options;
  }

  // an error thrown by an observer stops the run, and what cannot be printed is no
  // reason to leave the requests of a workflow half sent
  readonly observer = (event: ArazzoRunnerEvent): void => {
    try {
      this.#report(event);
    } catch (error: unknown) {
      const warning = `Warning: part of the output is missing: ${String(error)}`;
      process.stderr.write(`${this.#options.mask(sanitize(warning))}\n`);
    }
  };

  #report(event: ArazzoRunnerEvent): void {
    const frame = this.#frames.at(-1);
    // a retry action's step reference runs a step within this one, without a
    // step:start: its request and criteria are not this step's. Told by the
    // reference's own events, as a step can reference itself under the same stepId.
    const ownFrame = frame?.inReference ? undefined : frame;
    switch (event.type) {
      case 'workflow:start':
        if (event.via === 'root') {
          this.#write(`Running workflow ${style.id(sanitizeLine(event.workflowId))}`);
          this.#write(`${style.note('from')} ${style.data(sanitizeLine(this.#options.document))}`);
        } else {
          this.#write('');
          this.#write(
            `${indent(event.path.length - 2)}↳ Running workflow ${style.id(sanitizeLine(event.workflowId))} ${style.note(`(${enteredText[event.via]})`)}`,
          );
        }
        break;
      case 'step:start':
        this.#frames.push({
          stepId: event.stepId,
          depth: event.path.length - 1,
          startedAt: event.timestamp,
          requestedAt: 0,
          responseMs: 0,
          criteria: [],
          actions: new Map(),
        });
        break;
      case 'step:attempt':
        if (ownFrame?.stepId === event.stepId) {
          ownFrame.request = undefined;
          ownFrame.rawRequestBody = undefined;
          ownFrame.response = undefined;
          ownFrame.rawResponseBody = undefined;
          ownFrame.criteria = [];
          ownFrame.actions = new Map();
          ownFrame.selected = undefined;
        }
        break;
      case 'openapi:operation:request:start':
        if (ownFrame) {
          ownFrame.request = this.#options.redactor.event(event).request;
          ownFrame.rawRequestBody = event.request.body;
          ownFrame.requestedAt = event.timestamp;
        }
        break;
      case 'openapi:operation:request:settled':
        if (ownFrame) {
          ownFrame.response = this.#options.redactor.event(event).response;
          ownFrame.rawResponseBody = event.response.body;
          ownFrame.responseMs = event.timestamp - ownFrame.requestedAt;
        }
        break;
      case 'criterion:evaluated':
        if (ownFrame) {
          const { criterion } = this.#options.redactor.event(event);
          if (event.kind === 'success') {
            ownFrame.criteria.push(criterion);
          } else {
            const pointer = (event.location.jsonPointer ?? '').replace(/\/criteria\/\d+$/, '');
            actionAt(ownFrame, pointer, criterion.actionName).criteria.push(criterion);
          }
        }
        break;
      case 'action:selected':
        if (frame && event.action) {
          const pointer = event.location?.jsonPointer ?? '';
          actionAt(frame, pointer, event.action.name?.toValue());
          frame.selected = { pointer, transition: event.transition };
        }
        break;
      case 'retry:reference:start':
        if (frame) frame.inReference = true;
        break;
      case 'retry:reference:settled':
        if (frame) frame.inReference = false;
        break;
      case 'step:settled':
        this.#frames.pop();
        if (frame) {
          this.#settle(frame, event.successful, event.attempts, event.timestamp - frame.startedAt);
        }
        break;
      default:
        break;
    }
  }

  summary(result: WorkflowExecutionResult, settled: WorkflowExecutionResult): void {
    const status = style.outcome(result.settledStatus !== 'failed').bold(result.settledStatus);
    this.#write('');
    this.#write(style.heading('Summary'));
    this.#writeRow('Workflow', [`${style.id(sanitizeLine(result.workflowId))} ${status}`]);
    this.#writeRow('Steps', [tallyText(this.#steps)]);
    if (this.#criteria.total > 0) this.#writeRow('Criteria', [tallyText(this.#criteria)]);
    this.#writeRow('Time', [`${Math.round(result.durationMs)} ms`]);
    // a workflow that declares no outputs has no Outputs row
    if (Object.keys(settled.outputs).length > 0) {
      this.#writeRow('Outputs', this.#outputLines(settled));
    }
  }

  #outputLines(settled: WorkflowExecutionResult): string[] {
    // an output whose value is undefined was never set (the run failed before its
    // step), and is left out before anything is masked: there is nothing to mask
    const set = Object.fromEntries(
      Object.entries(settled.outputs).filter(([, value]) => value !== undefined),
    );
    const names = Object.keys(set);
    if (names.length === 0) return ['none'];
    if (!this.#options.verbose)
      return [names.map((name) => style.data(sanitizeLine(name))).join(', ')];
    // the Redactor masks events, so the outputs travel as the settled event of the
    // workflow they belong to
    const { outputs } = this.#options.redactor.event({
      type: 'workflow:settled',
      timestamp: 0,
      runId: '',
      workflowId: settled.workflowId,
      path: [],
      status: settled.status,
      settledStatus: settled.settledStatus,
      outputs: set,
    });
    return Object.entries(outputs).flatMap(([name, value]) =>
      `${style.data(sanitizeLine(name))} = ${style.data(formatValue(value))}`.split('\n'),
    );
  }

  #settle(frame: StepFrame, successful: boolean, attempts: number, durationMs: number): void {
    this.#steps.total += 1;
    if (!successful) this.#steps.failed += 1;
    this.#criteria.total += frame.criteria.length;
    this.#criteria.failed += frame.criteria.filter((criterion) => !criterion.met).length;

    const pad = indent(frame.depth);
    this.#write('');
    const operation = frame.request
      ? `  ${style.data(sanitizeLine(`${frame.request.method} ${frame.request.url}`))}`
      : '';
    const retried = attempts > 1 ? style.note(` (${attempts} attempts)`) : '';
    const duration = style.note(`(${Math.round(durationMs)} ms)`);
    this.#write(
      `${pad}${style.mark(successful)} Step ${style.id(sanitizeLine(frame.stepId))}${operation}${retried}  ${duration}`,
    );

    // verbose mode shows the exchange first and the criteria after it, as the
    // verdict on the response; a step that made no request (a sub-workflow step)
    // prints as in normal mode
    const verbose = this.#options.verbose && frame.request !== undefined;
    const blocks = [
      ...(verbose ? [...requestBlocks(frame), ...responseBlocks(frame)] : []),
      ...criteriaBlocks(frame),
      ...actionBlocks(frame),
    ];
    for (const line of blocks.flatMap((block) => drawBlock(block, verbose))) {
      this.#write(line === '' ? '' : `${pad}    ${line}`);
    }
  }

  // a row of the summary, its further lines aligned under the first
  #writeRow(label: string, lines: string[]): void {
    lines.forEach((line, index) => {
      this.#write(`  ${style.note((index === 0 ? label : '').padEnd(10))}${line}`);
    });
  }

  #write(line: string): void {
    const masked = this.#options.mask(line).replaceAll(CENSOR, chalk.dim(CENSOR));
    process.stdout.write(`${masked}\n`);
  }
}

export default StylishReporter;
