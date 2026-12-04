import chalk, { type ChalkInstance } from 'chalk';
import { mapObjIndexed, omit } from 'ramda';
import type {
  ActionSelectedEvent,
  ArazzoRunnerEvent,
  CriterionEvaluationRecord,
  OpenAPIOperationRequestStartEvent,
  WorkflowExecutionResult,
  WorkflowStartEvent,
} from '@usearazzo/runner';

import { brand as success, dataShade } from '../../banner.ts';
import { bodyPlaceholder, bodyValue, type Exchange } from './exchange.ts';
import { CENSOR, sanitize, sanitizeLine, type Mask, type Redact } from './output.ts';

export interface StylishReporterOptions {
  // the document as the user gave it, echoed in the header
  document: string;
  // masks credentials in everything printed from an event
  redact: Redact;
  // masks the configured credentials, whatever field they are in, in every line
  mask: Mask;
  // adds each step's request and response, the actions not taken and the output values
  verbose: boolean;
}

// an action of a step whose criteria were evaluated, or that was selected
interface ConsideredAction {
  readonly name: string;
  readonly criteria: CriterionEvaluationRecord[];
  // what the action did, when the step took it
  transition?: ActionSelectedEvent['transition'];
}

// an attempt at a step, printed when it settles
interface StepAttempt {
  readonly startedAt: number;
  // the steps settled before it, in #settled
  readonly settledBefore: number;
  exchange?: Exchange;
  readonly criteria: CriterionEvaluationRecord[];
  // by the JSON Pointer of the action, in the order of the document
  readonly actions: Map<string, ConsideredAction>;
}

// a retry that was selected, announced once it is known how long it waits
interface Retry {
  readonly attempt: number;
  // the attempts there can be, as the retry action limits them
  readonly limit: number;
  readonly criteria: CriterionEvaluationRecord[];
}

// a step in progress
interface StepFrame {
  readonly stepId: string;
  readonly depth: number;
  // the attempt in progress: none before the first one, and between two
  attempt?: StepAttempt;
  retry?: Retry;
  // the pointers of the retry actions taken so far
  readonly retriedBy: string[];
  // what a retry action references, while it runs
  reference?: string;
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

// a step that settled, as the summary counts it: by its last attempt
interface SettledStep {
  readonly successful: boolean;
  // whether each of its success criteria was met
  readonly criteria: boolean[];
  // a line for each thing that made it fail
  readonly failures: string[];
  // of a prerequisite that has completed: it does not run again, whatever is retried
  prerequisite: boolean;
}

interface Tally {
  total: number;
  failed: number;
}

const tallyOf = (passed: readonly boolean[]): Tally => ({
  total: passed.length,
  failed: passed.filter((item) => !item).length,
});

// as a test runner counts: what there is none of is left out, but never the total
const tallyText = ({ total, failed }: Tally): string => {
  const counts = [`${total} total`];
  if (failed > 0) counts.unshift(style.outcome(false)(`${failed} failed`));
  if (total > failed) counts.unshift(style.outcome(true)(`${total - failed} passed`));
  return counts.join(', ');
};

const actionText = (transition: ActionSelectedEvent['transition']): string => {
  switch (transition.kind) {
    case 'goto':
      return `go to step ${style.id(sanitizeLine(transition.stepId))}`;
    case 'transfer':
      return `go to workflow ${style.id(sanitizeLine(transition.workflowId))}`;
    default:
      return 'end the workflow';
  }
};

// the operation as its OpenAPI document has it, the path with its parameters, or the
// path of the URL for one written elsewhere than under `paths`
const operationText = ({ operation, request }: OpenAPIOperationRequestStartEvent): string => {
  const template = /^\/paths\/([^/]+)\/[^/]+$/.exec(operation.jsonPointer)?.[1];
  const path =
    template?.replaceAll('~1', '/').replaceAll('~0', '~') ??
    new URL(request.url, 'http://localhost').pathname;
  return style.data(sanitizeLine(`${request.method} ${path}`));
};

// JSON.stringify gives undefined for an output that resolved to nothing
const formatValue = (value: unknown): string =>
  sanitize(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value)));

const bodyLine = (text: string): string => style.data(sanitize(text));

// a body as the lines it prints as: JSON pretty-printed, text as it is, and for a
// body that is not text a placeholder
const bodyLines = (raw: unknown, redacted: unknown, size?: number): string[] => {
  const placeholder = bodyPlaceholder(raw, size);
  if (placeholder !== undefined) return [placeholder];
  const value = bodyValue(redacted);
  if (value === undefined) return [];
  if (typeof value === 'string') return value.split(/\r?\n/).map(bodyLine);
  return (JSON.stringify(value, null, 2) ?? String(value)).split('\n').map(bodyLine);
};

interface Block {
  readonly title: string;
  readonly note?: string;
  // the colour of its bar
  readonly bar: ChalkInstance;
  readonly lines: string[];
}

// a heading, set off by an empty line, over lines with a bar along them
const drawBlock = ({ title, note, bar, lines }: Block): string[] => [
  '',
  `${style.heading(title)}${note === undefined ? '' : `  ${style.note(note)}`}`,
  ...lines.map((line) => (line === '' ? bar('│') : `${bar('│')} ${line}`)),
];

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

const requestBlock = ({ sent }: Exchange, redact: Redact): Block => {
  const { request } = redact(sent);
  const startLine = style.data(sanitizeLine(`${request.method} ${request.url}`));
  const body = bodyLines(sent.request.body, request.body);
  return {
    title: 'Request',
    bar: style.note,
    lines: messageLines(startLine, request.headers, body),
  };
};

const responseBlocks = ({ sent, received }: Exchange, redact: Redact): Block[] => {
  if (!received) return [];
  const { response } = redact(received);
  const { status, statusText, size } = response;
  const error = style.httpError(status);
  const startLine = (error ?? style.data).bold(sanitizeLine(`${status} ${statusText}`.trimEnd()));
  const body = bodyLines(received.response.body, response.body, size);
  return [
    {
      title: 'Response',
      note: `${Math.round(received.timestamp - sent.timestamp)} ms, ${pluralize('byte', size)}`,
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
    ([expression, value]) => [expression, JSON.stringify(value) ?? 'not set'] as const,
  );
  if (seen.length === 0) return '';
  if (seen.length === 1)
    return `${style.note('actual value:')} ${style.data(sanitizeLine(seen[0][1]))}`;
  const list = seen.map(([expression, value]) => `${expression} = ${value}`).join(', ');
  return `${style.note('actual values:')} ${style.data(sanitizeLine(list))}`;
};

const conditionText = ({ condition, met }: CriterionEvaluationRecord): string =>
  (met ? style.data : style.outcome(false))(sanitizeLine(condition.trim()));

// each criterion, after what it is of, and under an unmet one the reason
const criterionLines = (criteria: readonly CriterionEvaluationRecord[], label = ''): string[] =>
  criteria.flatMap((criterion) => {
    const line = `${style.mark(criterion.met)} ${style.note(label)}${conditionText(criterion)}`;
    const why = whyText(criterion);
    return why === '' ? [line] : [line, `    ${why}`];
  });

const criteriaBlocks = (criteria: readonly CriterionEvaluationRecord[]): Block[] => {
  if (criteria.length === 0) return [];
  const bar = style.outcome(criteria.every((criterion) => criterion.met));
  return [{ title: 'Success criteria', bar, lines: criterionLines(criteria) }];
};

// the action at a JSON Pointer, added when it is new. The runner also runs an action
// without the name it should have: it goes by its position then.
const actionAt = (attempt: StepAttempt, pointer: string, name: unknown): ConsideredAction => {
  const key = pointer.slice(pointer.lastIndexOf('/') + 1);
  const position = /^\d+$/.test(key) ? Number(key) + 1 : key;
  const action = attempt.actions.get(pointer) ?? { name: String(name ?? position), criteria: [] };
  attempt.actions.set(pointer, action);
  return action;
};

// the progress of a workflow run as a story, in the order things happen: a line per
// attempt at a step as it settles, with its success criteria under it, a sentence for
// each action taken and each workflow entered, and a summary at the end. Built on the
// runner's events only, so it shows what ran, not what the document says.
// Colors come from chalk, which turns them off when stdout is not a terminal.
class StylishReporter {
  readonly #options: StylishReporterOptions;
  // the steps in progress, innermost last: a sub-workflow step stays open while
  // the steps of its workflow run, and a request belongs to the innermost step
  readonly #frames: StepFrame[] = [];
  readonly #settled: SettledStep[] = [];
  // how many of them there were when each prerequisite in progress started
  readonly #prerequisites: number[] = [];
  // the origins the requests went to
  readonly #servers = new Set<string>();
  // the workflow whose prerequisites run
  #dependent = '';
  // whether more was printed since a step failed
  #wentOn = false;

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
    // a retry that waits says so in the event right after the one that selected it
    if (frame?.retry) {
      const { retry } = frame;
      frame.retry = undefined;
      this.#writeRetry(frame, retry, event.type === 'retry:wait' ? event.delayMs : 0);
    }
    // a retry action's step reference runs a step within this one, without a
    // step:start: its request and criteria are not this step's. It runs between two
    // attempts of this step, so there is none to add them to.
    const attempt = frame?.attempt;
    switch (event.type) {
      case 'workflow:start':
        this.#writeWorkflow(event, frame);
        break;
      case 'dependency:start':
        this.#dependent = event.workflowId;
        this.#prerequisites.push(this.#settled.length);
        break;
      case 'dependency:settled': {
        const settled = this.#settled.slice(this.#prerequisites.pop());
        if (event.settledStatus !== 'failed') {
          for (const step of settled) step.prerequisite = true;
        }
        break;
      }
      case 'step:start':
        this.#frames.push({
          stepId: event.stepId,
          depth: event.path.length - 1,
          retriedBy: [],
        });
        break;
      case 'step:attempt':
        if (frame && frame.reference === undefined) {
          frame.attempt = {
            startedAt: event.timestamp,
            settledBefore: this.#settled.length,
            criteria: [],
            actions: new Map(),
          };
        }
        break;
      case 'openapi:operation:request:start':
        if (URL.canParse(event.request.url)) this.#servers.add(new URL(event.request.url).origin);
        if (attempt) attempt.exchange = { sent: event };
        break;
      case 'openapi:operation:request:settled':
        if (attempt?.exchange) attempt.exchange.received = event;
        break;
      case 'criterion:evaluated':
        if (attempt) {
          const { criterion } = this.#options.redact(event);
          // a value that is not set is none to mask
          const values = mapObjIndexed(
            (value, expression) =>
              event.criterion.values[expression] === undefined ? undefined : value,
            criterion.values,
          );
          const record = { ...criterion, values };
          if (event.kind === 'success') {
            attempt.criteria.push(record);
          } else {
            const pointer = (event.location.jsonPointer ?? '').replace(/\/criteria\/\d+$/, '');
            actionAt(attempt, pointer, criterion.actionName).criteria.push(record);
          }
        }
        break;
      case 'action:selected':
        if (frame && attempt && event.action) {
          const pointer = event.location?.jsonPointer ?? '';
          const action = actionAt(attempt, pointer, event.action.name?.toValue());
          action.transition = event.transition;
          if (event.transition.kind === 'retry') {
            frame.retriedBy.push(pointer);
            // the runner retries once when the action sets no limit
            const retryLimit =
              'retryLimit' in event.action ? event.action.retryLimit?.toValue() : undefined;
            const left =
              (typeof retryLimit === 'number' ? retryLimit : 1) -
              frame.retriedBy.filter((retriedBy) => retriedBy === pointer).length;
            frame.retry = {
              attempt: event.attempt + 1,
              limit: event.attempt + 1 + left,
              criteria: action.criteria,
            };
            frame.attempt = undefined;
            // what ran within the attempt runs again within the next one
            const within = this.#settled.splice(attempt.settledBefore);
            this.#settled.push(...within.filter(({ prerequisite }) => prerequisite));
            this.#wentOn = false;
            this.#writeAttempt(frame, attempt, false, event.timestamp);
          }
        }
        break;
      case 'retry:reference:start':
        if (frame) frame.reference = event.id;
        break;
      case 'retry:reference:settled':
        if (frame) frame.reference = undefined;
        break;
      case 'step:settled':
        this.#frames.pop();
        // none when the step threw before an attempt, or between two
        if (frame && attempt) {
          const unmet = attempt.criteria.filter((criterion) => !criterion.met);
          const failures: string[] = [];
          this.#settled.push({
            successful: event.successful,
            criteria: attempt.criteria.map(({ met }) => met),
            failures,
            prerequisite: false,
          });
          this.#writeAttempt(frame, attempt, event.successful, event.timestamp);
          if (!event.successful) {
            const workflow =
              frame.depth > 0 ? ` of workflow ${style.id(sanitizeLine(event.workflowId))}` : '';
            const step = `${style.mark(false)} Step ${style.id(sanitizeLine(frame.stepId))}${workflow}`;
            const reasons = unmet.map((criterion) =>
              [step, conditionText(criterion), whyText(criterion)].filter(Boolean).join('  '),
            );
            failures.push(...(reasons.length > 0 ? reasons : [step]));
          }
        }
        break;
      default:
        break;
    }
  }

  summary(result: WorkflowExecutionResult, settled: WorkflowExecutionResult): void {
    // nobody has to scroll back to a failure the run went on from
    if (this.#wentOn) {
      this.#write('');
      this.#write(style.heading('Failed'));
      for (const failure of this.#settled.flatMap(({ failures }) => failures)) {
        this.#write(`  ${failure}`);
      }
    }
    const status = style.outcome(result.settledStatus !== 'failed').bold(result.settledStatus);
    this.#write('');
    this.#write(style.heading('Summary'));
    this.#writeRow('Workflow', [`${style.id(sanitizeLine(result.workflowId))} ${status}`]);
    if (this.#servers.size > 0) {
      this.#writeRow('Server', [style.data(sanitizeLine([...this.#servers].join(', ')))]);
    }
    const steps = tallyOf(this.#settled.map(({ successful }) => successful));
    this.#writeRow('Steps', [tallyText(steps)]);
    const criteria = tallyOf(this.#settled.flatMap(({ criteria }) => criteria));
    if (criteria.total > 0) this.#writeRow('Criteria', [tallyText(criteria)]);
    this.#writeRow('Time', [`${Math.round(result.durationMs)} ms`]);
    // a workflow that declares no outputs has no Outputs row
    if (Object.keys(settled.outputs).length > 0) {
      this.#writeRow('Outputs', this.#outputLines(settled));
    }
  }

  #outputLines(settled: WorkflowExecutionResult): string[] {
    // an output whose value is undefined was never set (the run failed before its
    // step), and is left out before anything is masked: there is nothing to mask
    const isSet = ([, value]: [string, unknown]): boolean => value !== undefined;
    const set = Object.fromEntries(Object.entries(settled.outputs).filter(isSet));
    const names = (outputs: Record<string, unknown>): string =>
      Object.keys(outputs)
        .map((name) => style.data(sanitizeLine(name)))
        .join(', ');
    const unset = omit(Object.keys(set), settled.outputs);
    const unsetLines =
      Object.keys(unset).length > 0 ? [`${style.note('not set:')} ${names(unset)}`] : [];
    if (Object.keys(set).length === 0) return ['none', ...unsetLines];
    if (!this.#options.verbose) return [names(set), ...unsetLines];
    // events are what is redacted, so the outputs travel as the settled event of the
    // workflow they belong to
    const { outputs } = this.#options.redact({
      type: 'workflow:settled',
      timestamp: 0,
      runId: '',
      workflowId: settled.workflowId,
      path: [],
      status: settled.status,
      settledStatus: settled.settledStatus,
      outputs: set,
    });
    return Object.entries(outputs)
      .flatMap(([name, value]) =>
        `${style.data(sanitizeLine(name))} = ${style.data(formatValue(value))}`.split('\n'),
      )
      .concat(unsetLines);
  }

  // how a workflow was entered, before its steps. A workflow that an action continues
  // with has been announced by the action.
  #writeWorkflow({ via, workflowId, path }: WorkflowStartEvent, frame?: StepFrame): void {
    const workflow = `workflow ${style.id(sanitizeLine(workflowId))}`;
    if (via === 'root') {
      this.#write(`Running ${workflow}`);
      this.#write(`${style.note('from')} ${style.data(sanitizeLine(this.#options.document))}`);
      return;
    }
    if (via === 'goto') return;
    const sentences = {
      dependsOn: `Workflow ${style.id(sanitizeLine(this.#dependent))} first needs ${workflow}`,
      step: `Step ${style.id(sanitizeLine(frame?.reference ?? frame?.stepId))} runs ${workflow}`,
      retry: `The retry of step ${style.id(sanitizeLine(frame?.stepId))} first runs ${workflow}`,
    };
    this.#write('');
    this.#write(`${indent(path.length - 2)}${sentences[via]}`);
  }

  #writeAttempt(
    { stepId, depth }: StepFrame,
    { startedAt, exchange, criteria, actions }: StepAttempt,
    successful: boolean,
    settledAt: number,
  ): void {
    const { redact, verbose } = this.#options;
    const pad = indent(depth);
    const operation = exchange ? `  ${operationText(exchange.sent)}` : '';
    const duration = style.note(`(${Math.round(settledAt - startedAt)} ms)`);
    this.#write('');
    this.#write(
      `${pad}${style.mark(successful)} Step ${style.id(sanitizeLine(stepId))}${operation}  ${duration}`,
    );

    // verbose mode shows the exchange first and the criteria after it, as the
    // verdict on the response; a step that made no request (a sub-workflow step)
    // prints as in normal mode
    const lines =
      verbose && exchange
        ? [
            requestBlock(exchange, redact),
            ...responseBlocks(exchange, redact),
            ...criteriaBlocks(criteria),
          ].flatMap(drawBlock)
        : criterionLines(criteria, 'success criterion  ');
    for (const line of lines) this.#write(line === '' ? '' : `${pad}    ${line}`);

    // a step considers the actions of its outcome only. The one taken comes last, next
    // to what it leads to; a retry is announced on its own.
    const kind = successful ? 'Success action' : 'Failure action';
    const considered = [...actions.values()];
    for (const { name, criteria: when, transition } of considered) {
      if (verbose && !transition) {
        const text = `${kind} ${style.data(sanitizeLine(name))}: ${style.note('not taken')}`;
        this.#writeSentence(depth, text, when);
      }
    }
    const taken = considered.find(({ transition }) => transition);
    if (taken?.transition && taken.transition.kind !== 'retry') {
      const text = `→ ${kind} ${style.data(sanitizeLine(taken.name))}: ${actionText(taken.transition)}`;
      this.#writeSentence(depth, text, taken.criteria);
    }
  }

  #writeRetry({ stepId, depth }: StepFrame, retry: Retry, delayMs: number): void {
    const delay = delayMs > 0 ? ` after ${Math.round(delayMs)} ms` : '';
    const count = style.note(`(attempt ${retry.attempt} of ${retry.limit})`);
    const text = `↻ Retrying step ${style.id(sanitizeLine(stepId))}${delay} ${count}`;
    this.#writeSentence(depth, text, retry.criteria);
  }

  // what an action does, and the criteria it does it by
  #writeSentence(depth: number, text: string, criteria: CriterionEvaluationRecord[]): void {
    this.#write('');
    this.#write(`${indent(depth)}${text}`);
    for (const line of criterionLines(criteria, 'when ')) {
      this.#write(`${indent(depth)}    ${line}`);
    }
  }

  // a row of the summary, its further lines aligned under the first
  #writeRow(label: string, lines: string[]): void {
    lines.forEach((line, index) => {
      this.#write(`  ${style.note((index === 0 ? label : '').padEnd(10))}${line}`);
    });
  }

  #write(line: string): void {
    this.#wentOn ||= this.#settled.some(({ failures }) => failures.length > 0);
    const masked = this.#options.mask(line).replaceAll(CENSOR, chalk.dim(CENSOR));
    process.stdout.write(`${masked}\n`);
  }
}

export default StylishReporter;
