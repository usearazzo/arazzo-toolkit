import chalk from 'chalk';
import { isPlainObject } from 'ramda-adjunct';
import type {
  ActionSelectedEvent,
  ArazzoRunnerEvent,
  CriterionEvaluationRecord,
  OpenAPIOperationRequestSettledEvent,
  OpenAPIOperationRequestStartEvent,
  Redactor,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

import { brand as success } from '../../banner.ts';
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
  // while a retry action's reference runs
  inReference?: boolean;
  transition?: ActionSelectedEvent['transition'];
}

// the colours of the stylish output, in one place. chalk turns them off when
// stdout is not a terminal, so none carries what the text does not say already.
// Success is the brand green.
const style = {
  workflowId: success.bold,
  mark: (passed: boolean): string => (passed ? success('✔') : chalk.red('✖')),
  verdict: (passed: boolean, text: string): string =>
    passed ? success.bold(text) : chalk.red.bold(text),
  strong: chalk.bold,
  // the document, durations, transitions, attempts, sub-workflows, what an unmet
  // criterion saw
  note: chalk.dim,
  requestLine: chalk.bold,
  // colour is kept for outcomes: a client or a server error
  status: (status: number, text: string): string => {
    if (status >= 500) return chalk.red.bold(text);
    if (status >= 400) return chalk.yellow.bold(text);
    return chalk.bold(text);
  },
  headerName: chalk.dim,
  // the placeholder wherever it stands in a header value or a body line
  masked: (text: string): string => text.replaceAll(CENSOR, chalk.dim(CENSOR)),
};

const indent = (depth: number): string => '  '.repeat(depth);

const pluralize = (word: string, count: number): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

interface Tally {
  total: number;
  failed: number;
}

const tallyText = (word: string, { total, failed }: Tally): string =>
  `${pluralize(word, total)}${failed > 0 ? ` (${failed} failed)` : ''}`;

const transitionText = (transition: StepFrame['transition']): string => {
  switch (transition?.kind) {
    case 'goto':
      return style.note(` → goto step ${sanitizeLine(transition.stepId)}`);
    case 'transfer':
      return style.note(` → goto workflow ${sanitizeLine(transition.workflowId)}`);
    case 'end':
      return style.note(' → end');
    default:
      return '';
  }
};

// JSON.stringify gives undefined for an output that resolved to nothing
const formatValue = (value: unknown): string =>
  sanitize(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value)));

const bodyLine = (text: string): string => style.masked(sanitize(text));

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

// a request and a response in the plain HTTP message shape: the request in the
// core of the `.http` file format (request line without an HTTP version, a
// line per header as sent, an empty line, the body), so it pastes into one as it
// is; the response as a status line (the code and the reason phrase, which HTTP/2
// does not send; the runner does not know the HTTP version) with the time it took
// and the size of the body, its headers, an empty line, the body
const exchangeBlocks = (frame: StepFrame): string[][] => {
  const headerLines = (headers: Readonly<Record<string, string>>): string[] =>
    Object.entries(headers).map(
      ([name, value]) =>
        `${style.headerName(sanitizeLine(name))}: ${style.masked(sanitizeLine(value))}`,
    );
  const withBody = (head: string[], body: string[]): string[] =>
    body.length > 0 ? [...head, '', ...body] : head;

  const { request, response } = frame;
  const blocks: string[][] = [];
  if (request) {
    blocks.push(
      withBody(
        [
          style.requestLine(sanitizeLine(`${request.method} ${request.url}`)),
          ...headerLines(request.headers),
        ],
        bodyLines(frame.rawRequestBody, request.body),
      ),
    );
  }
  if (response) {
    const status = style.status(
      response.status,
      response.statusText === ''
        ? String(response.status)
        : `${response.status} ${sanitizeLine(response.statusText)}`,
    );
    const size = pluralize('byte', response.size);
    blocks.push(
      withBody(
        [
          `${status}  ${style.note(`(${Math.round(frame.responseMs)} ms, ${size})`)}`,
          ...headerLines(response.headers),
        ],
        bodyLines(frame.rawResponseBody, response.body, response.size),
      ),
    );
  }
  return blocks;
};

// "eslint-style" progress for a workflow run: a line per step as it settles, the
// step's declared success criteria under it, and a summary at the end. Built on
// the runner's events only, so it shows what ran, not what the document says.
// Colors come from chalk, which turns them off when stdout is not a terminal.
class StylishReporter {
  readonly #options: StylishReporterOptions;
  // the steps in progress, innermost last: a sub-workflow step stays open while
  // the steps of its workflow run, and a request belongs to the innermost step
  readonly #frames: StepFrame[] = [];
  readonly #steps: Tally = { total: 0, failed: 0 };
  // the success criteria evaluated in the last attempt of those steps
  readonly #checks: Tally = { total: 0, failed: 0 };
  // whether the last line written is empty, so the summary does not add a second
  #blank = false;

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
          this.#write(
            `${style.workflowId(sanitizeLine(event.workflowId))} ${style.note(sanitizeLine(this.#options.document))}`,
          );
        } else {
          this.#write(
            `${indent(event.path.length - 1)}${style.note(`↳ ${event.via} workflow ${sanitizeLine(event.workflowId)}`)}`,
          );
        }
        break;
      case 'step:start':
        this.#frames.push({
          stepId: event.stepId,
          depth: event.path.length,
          startedAt: event.timestamp,
          requestedAt: 0,
          responseMs: 0,
          criteria: [],
        });
        break;
      case 'step:attempt':
        if (ownFrame?.stepId === event.stepId) {
          ownFrame.request = undefined;
          ownFrame.rawRequestBody = undefined;
          ownFrame.response = undefined;
          ownFrame.rawResponseBody = undefined;
          ownFrame.criteria = [];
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
        if (ownFrame && event.kind === 'success') {
          ownFrame.criteria.push(this.#options.redactor.event(event).criterion);
        }
        break;
      case 'action:selected':
        if (frame) frame.transition = event.transition;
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
    const passed = result.settledStatus !== 'failed';
    const steps = tallyText('step', this.#steps);
    const counts = this.#checks.total > 0 ? `${steps}, ${tallyText('check', this.#checks)}` : steps;
    if (!this.#blank) this.#write('');
    this.#write(
      `${style.verdict(passed, `${passed ? '✔' : '✖'} ${result.settledStatus}`)}  ${counts}  ${style.note(`(${Math.round(result.durationMs)} ms)`)}`,
    );

    // a workflow that declares no outputs prints no Outputs line
    if (Object.keys(settled.outputs).length === 0) return;
    // an output whose value is undefined was never set (the run failed before its
    // step), and is left out before anything is masked: there is nothing to mask
    const set = Object.fromEntries(
      Object.entries(settled.outputs).filter(([, value]) => value !== undefined),
    );
    const names = Object.keys(set);
    if (names.length === 0) {
      this.#write(`${style.strong('Outputs:')} none`);
      return;
    }
    if (!this.#options.verbose) {
      this.#write(`${style.strong('Outputs:')} ${names.map(sanitizeLine).join(', ')}`);
      return;
    }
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
    this.#write(style.strong('Outputs:'));
    for (const [name, value] of Object.entries(outputs)) {
      this.#write(`  ${sanitizeLine(name)}: ${formatValue(value).replaceAll('\n', '\n  ')}`);
    }
  }

  #settle(frame: StepFrame, successful: boolean, attempts: number, durationMs: number): void {
    this.#steps.total += 1;
    if (!successful) this.#steps.failed += 1;
    this.#checks.total += frame.criteria.length;
    this.#checks.failed += frame.criteria.filter((criterion) => !criterion.met).length;

    const pad = indent(frame.depth);
    const operation = frame.request
      ? `  ${sanitizeLine(`${frame.request.method} ${frame.request.url}`)}`
      : '';
    const retried = attempts > 1 ? style.note(` (${attempts} attempts)`) : '';
    const duration = style.note(`(${Math.round(durationMs)} ms)`);
    this.#write(
      `${pad}${style.mark(successful)} ${style.strong(sanitizeLine(frame.stepId))}${operation}${retried}${transitionText(frame.transition)}  ${duration}`,
    );

    // verbose mode shows the exchange first and the criteria after it, as the
    // verdict on the response, each block set off by an empty line; a step that
    // made no request (a sub-workflow step) prints as in normal mode
    const exchange = this.#options.verbose ? exchangeBlocks(frame) : [];
    const criteria = frame.criteria.map(
      (criterion) =>
        `${style.mark(criterion.met)} ${sanitizeLine(criterion.condition.trim())}${this.#why(criterion)}`,
    );
    const blocks = [...exchange, criteria].filter((block) => block.length > 0);
    for (const block of blocks) {
      if (exchange.length > 0) this.#write('');
      for (const line of block) this.#write(line === '' ? '' : `${pad}    ${line}`);
    }
    // the exchange is set off from whatever follows: the next step or the summary
    if (exchange.length > 0) this.#write('');
  }

  // what an unmet criterion saw, or why it could not be evaluated
  #why(criterion: CriterionEvaluationRecord): string {
    if (criterion.met) return '';
    if (criterion.diagnostic)
      return style.note(`  (${sanitizeLine(criterion.diagnostic.message)})`);
    const values = Object.entries(criterion.values).map(
      ([expression, value]) => `${expression} = ${JSON.stringify(value)}`,
    );
    return values.length > 0 ? style.note(`  (${sanitizeLine(values.join(', '))})`) : '';
  }

  #write(line: string): void {
    this.#blank = line === '';
    process.stdout.write(`${this.#options.mask(line)}\n`);
  }
}

export default StylishReporter;
