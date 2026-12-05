import { STATUS_CODES } from 'node:http';
import chalk, { type ChalkInstance } from 'chalk';
import { mapObjIndexed, omit } from 'ramda';
import type {
  ActionSelectedEvent,
  ArazzoRunnerEvent,
  CriterionEvaluationRecord,
  WorkflowExecutionResult,
  WorkflowStartEvent,
} from '@usearazzo/runner';

import { brand } from '../../../banner.ts';
import { bodyPlaceholder, bodyValue, type Exchange } from '../exchange.ts';
import Masking from '../masking.ts';
import { sanitize, sanitizeLine } from '../terminal.ts';
import type { RunReport, RunReporter, RunReporterFactory, RunReporterOptions } from './types.ts';

// an action of a step whose criteria were evaluated, or that was selected
interface ConsideredAction {
  readonly name: string;
  readonly criteria: CriterionEvaluationRecord[];
  // what the action did, when the step took it
  transition?: ActionSelectedEvent['transition'];
}

// an attempt at a step, printed when it settles
interface StepAttempt {
  // starting at 1
  readonly number: number;
  readonly startedAt: number;
  // the steps settled before it, in #settled
  readonly settledBefore: number;
  exchange?: Exchange;
  readonly criteria: CriterionEvaluationRecord[];
  // by the JSON Pointer of the action, in the order of the document
  readonly actions: Map<string, ConsideredAction>;
}

// what stands under one bar: the steps of a workflow, or what happened to a step
interface Block {
  // of each of its lines, the bars included
  readonly prefix: string;
  // whether its last item has lines under it: undefined before the first one
  lastHasLines?: boolean;
}

// an item of a block, with the lines under it
interface Item {
  readonly line: string;
  readonly under: string[];
}

// a step in progress
interface StepFrame {
  readonly stepId: string;
  readonly depth: number;
  // the attempt in progress: none before the first one, and between two
  attempt?: StepAttempt;
  // what stands under the step: from the start for one that runs a workflow, and once
  // the first attempt has settled for one that is retried
  block?: Block;
  // what a retry action references, while it runs
  reference?: string;
}

// the colours of the stylish output, in one place: names stand out in bold, the brand
// green is for data, whatever comes from the documents, the inputs or an API, and for
// what went well, yellow and red for what did not. chalk turns them off when stdout is
// not a terminal, so none carries what the text does not say already.
const style = {
  data: brand,
  // of a workflow, a step or an action, and the value an unmet criterion got
  name: chalk.bold,
  outcome: (passed: boolean): ChalkInstance => (passed ? brand : chalk.red),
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

const nameText = (name: unknown): string => style.name(sanitizeLine(name));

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
      return `go to step ${nameText(transition.stepId)}`;
    case 'transfer':
      return `go to workflow ${nameText(transition.workflowId)}`;
    default:
      return 'end the workflow';
  }
};

// the operation as its OpenAPI document has it, the path with its parameters, or the
// path of the URL for one written elsewhere than under `paths`
const operationText = (exchange?: Exchange): string => {
  if (!exchange) return '';
  const { operation, request } = exchange.sent;
  const template = /^\/paths\/([^/]+)\/[^/]+$/.exec(operation.jsonPointer)?.[1];
  const path =
    template?.replaceAll('~1', '/').replaceAll('~0', '~') ??
    new URL(request.url, 'http://localhost').pathname;
  return `  ${style.data(sanitizeLine(`${request.method} ${path}`))}`;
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

// a heading over indented lines
const section = (heading: string, lines: string[], note = ''): Item => ({
  line: `${style.heading(heading)}${note === '' ? '' : `  ${style.note(note)}`}`,
  under: lines.map((line) => (line === '' ? '' : `  ${line}`)),
});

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

const requestItem = ({ sent }: Exchange, masking: Masking): Item => {
  const { request } = masking.event(sent);
  const startLine = style.data(sanitizeLine(`${request.method} ${request.url}`));
  const body = bodyLines(sent.request.body, request.body);
  return section('Request', messageLines(startLine, request.headers, body));
};

const responseItems = ({ sent, received }: Exchange, masking: Masking): Item[] => {
  if (!received) return [];
  const { response } = masking.event(received);
  const { status, statusText, size } = response;
  const error = style.httpError(status);
  // HTTP/2 has no reason phrase: show the standard one, as the JSON result keeps what was sent
  const reason = statusText || STATUS_CODES[status] || '';
  const startLine = (error ?? style.data).bold(sanitizeLine(`${status} ${reason}`.trimEnd()));
  const body = bodyLines(received.response.body, response.body, size);
  const note = `${Math.round(received.timestamp - sent.timestamp)} ms, ${pluralize('byte', size)}`;
  return [section('Response', messageLines(startLine, response.headers, body), note)];
};

// what an unmet criterion saw, or why it could not be evaluated
const whyText = ({ met, diagnostic, values }: CriterionEvaluationRecord): string => {
  if (met) return '';
  if (diagnostic) return sanitizeLine(diagnostic.message);
  const seen = Object.entries(values).map(
    ([expression, value]) => [expression, JSON.stringify(value) ?? 'not set'] as const,
  );
  if (seen.length === 0) return '';
  if (seen.length === 1) return `${style.note('got ')}${style.name(sanitizeLine(seen[0][1]))}`;
  const list = seen.map(([expression, value]) => `${expression} = ${value}`).join(', ');
  return `${style.note('got ')}${style.name(sanitizeLine(list))}`;
};

const conditionText = ({ condition, met }: CriterionEvaluationRecord): string =>
  (met ? style.data : style.outcome(false))(sanitizeLine(condition.trim()));

const criterionText = (criterion: CriterionEvaluationRecord): string =>
  [conditionText(criterion), whyText(criterion)].filter(Boolean).join('  ');

const markedCriterion = (criterion: CriterionEvaluationRecord): string =>
  `${style.mark(criterion.met)} ${criterionText(criterion)}`;

// lines with a label in the column before them, which further lines leave empty
const labelled = (label: string, lines: string[]): Item[] =>
  lines.map((line, index) => ({
    line: `${style.note((index === 0 ? label : '').padEnd(17))} ${line}`,
    under: [],
  }));

// the action at a JSON Pointer, added when it is new. The runner also runs an action
// without the name it should have: it goes by its position then.
const actionAt = (attempt: StepAttempt, pointer: string, name: unknown): ConsideredAction => {
  const key = pointer.slice(pointer.lastIndexOf('/') + 1);
  const position = /^\d+$/.test(key) ? Number(key) + 1 : key;
  const action = attempt.actions.get(pointer) ?? { name: String(name ?? position), criteria: [] };
  attempt.actions.set(pointer, action);
  return action;
};

// the progress of a workflow run: a line per step, and under it whatever happened to it,
// printed by the observer as it happens, then a summary that format gives at the end.
// Built on the runner's events only, so it shows what ran, not what the document says.
// Colors come from chalk, which turns them off when stdout is not a terminal.
class StylishReporter implements RunReporter {
  readonly #options: RunReporterOptions;
  // the steps in progress, innermost last: a sub-workflow step stays open while
  // the steps of its workflow run, and a request belongs to the innermost step
  readonly #frames: StepFrame[] = [];
  // where the steps of each workflow in progress stand, innermost last
  readonly #blocks: Block[] = [];
  readonly #settled: SettledStep[] = [];
  // how many of them there were when each prerequisite in progress started
  readonly #prerequisites: number[] = [];
  // the origins the requests went to
  readonly #servers = new Set<string>();
  // the workflow whose prerequisites run
  #dependent = '';
  // whether more was printed since a step failed
  #wentOn = false;
  // where format collects its lines; the observer's are written as they come
  #collected?: string[];

  constructor(options: RunReporterOptions) {
    this.#options = options;
  }

  // an error thrown by an observer stops the run, and what cannot be printed is no
  // reason to leave the requests of a workflow half sent
  readonly observer = (event: ArazzoRunnerEvent): void => {
    try {
      this.#report(event);
    } catch (error: unknown) {
      this.#options.warn(`Warning: part of the output is missing: ${String(error)}`);
    }
  };

  #report(event: ArazzoRunnerEvent): void {
    const frame = this.#frames.at(-1);
    // a retry action's step reference runs a step within this one, without a
    // step:start: its request and criteria are not this step's. It runs between two
    // attempts of this step, so there is none to add them to.
    const attempt = frame?.attempt;
    switch (event.type) {
      case 'workflow:start':
        this.#blocks.push(this.#openWorkflow(event, frame));
        break;
      case 'workflow:settled':
        this.#blocks.pop();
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
        });
        break;
      case 'step:attempt':
        if (frame && frame.reference === undefined) {
          frame.attempt = {
            number: event.attempt,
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
          const { criterion } = this.#options.masking.event(event);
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
            frame.attempt = undefined;
            // what ran within the attempt runs again within the next one
            const within = this.#settled.splice(attempt.settledBefore);
            this.#settled.push(...within.filter(({ prerequisite }) => prerequisite));
            this.#wentOn = false;
            this.#writeRetried(frame, attempt);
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
          this.#writeSettled(frame, attempt, event.successful, event.timestamp);
          if (!event.successful) {
            const workflow = frame.depth > 0 ? ` of workflow ${nameText(event.workflowId)}` : '';
            const step = `${style.mark(false)} Step ${nameText(frame.stepId)}${workflow}`;
            const reasons = unmet.map((criterion) => `${step}  ${criterionText(criterion)}`);
            failures.push(...(reasons.length > 0 ? reasons : [step]));
          }
        }
        break;
      default:
        break;
    }
  }

  format({ result, settled }: RunReport): string {
    this.#collected = [];
    this.#writeSummary(result, settled);
    const lines = this.#collected;
    this.#collected = undefined;
    return lines.join('\n');
  }

  #writeSummary(result: WorkflowExecutionResult, settled: WorkflowExecutionResult): void {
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
    this.#writeRow('Workflow', [`${nameText(result.workflowId)} ${status}`]);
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
    const { outputs } = this.#options.masking.event({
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

  // says why a workflow runs, and gives the block its steps stand in
  #openWorkflow({ via, workflowId }: WorkflowStartEvent, frame?: StepFrame): Block {
    const workflow = `workflow ${nameText(workflowId)}`;
    const current = this.#blocks.at(-1);
    if (!current) {
      this.#write(`Running ${workflow}`);
      this.#write(`${style.note('from')} ${style.data(sanitizeLine(this.#options.document))}`);
      return { prefix: '', lastHasLines: true };
    }
    // the action that goes to a workflow has said so
    if (via === 'goto') return current;
    if (via === 'dependsOn' || !frame) {
      const dependent = nameText(this.#dependent);
      return this.#writeHeader(
        current,
        `▸ Workflow ${nameText(workflowId)}  runs first, as workflow ${dependent} depends on it`,
      );
    }
    // what a retry action references stands between two attempts of the retried step
    if (frame.reference !== undefined) {
      const header =
        via === 'retry'
          ? `▸ Workflow ${nameText(workflowId)}  runs before the next attempt`
          : `▸ Step ${nameText(frame.reference)}  runs ${workflow} before the next attempt`;
      return this.#writeHeader(frame.block ?? current, header);
    }
    frame.block ??= this.#writeHeader(
      current,
      `▸ Step ${nameText(frame.stepId)}  runs ${workflow}`,
    );
    return frame.block;
  }

  // an attempt that another one follows
  #writeRetried(frame: StepFrame, attempt: StepAttempt): void {
    frame.block ??= this.#writeHeader(
      this.#blocks.at(-1)!,
      `↻ Step ${nameText(frame.stepId)}${operationText(attempt.exchange)}`,
    );
    this.#writeItems(frame.block, this.#attemptItems(attempt, false, true));
    // an attempt with more than its own line, requests or steps, is set off from the next
    if (this.#options.verbose || !attempt.exchange) frame.block.lastHasLines = true;
  }

  #writeSettled(
    { stepId, block }: StepFrame,
    attempt: StepAttempt,
    successful: boolean,
    settledAt: number,
  ): void {
    const items = this.#attemptItems(attempt, successful, attempt.number > 1);
    if (block && (successful || attempt.number > 1)) {
      this.#writeItems(block, items);
      return;
    }
    const current = this.#blocks.at(-1)!;
    // the line that closes the workflow a step ran stands right under it, and is set off
    // from what follows with it
    if (block) current.lastHasLines = undefined;
    const what = block ? `  ${style.outcome(false)('failed')}` : operationText(attempt.exchange);
    const duration = style.note(`(${Math.round(settledAt - attempt.startedAt)} ms)`);
    const line = `${style.mark(successful)} Step ${nameText(stepId)}${what}  ${duration}`;
    if (items.length > 0) this.#writeItems(this.#writeHeader(current, line), items);
    else this.#writeItems(current, [{ line, under: [] }]);
    if (block) current.lastHasLines = true;
  }

  // what stands under a step for an attempt at it: one of several, or the only one
  #attemptItems(
    { number, exchange, criteria, actions }: StepAttempt,
    successful: boolean,
    oneOfSeveral: boolean,
  ): Item[] {
    const { masking, verbose } = this.#options;
    const items: Item[] = [];
    // verbose mode has the criteria in a section of their own, as the verdict on the
    // response
    const checked = verbose ? [] : criteria.map(markedCriterion);
    // a step can fail for another reason than its criteria
    const explained = successful || criteria.some(({ met }) => !met);
    if (oneOfSeveral) {
      const passed = criteria.length > 0 ? 'all criteria met' : 'succeeded';
      const result = `${style.mark(successful)} ${successful ? passed : 'failed'}`;
      const lines = checked.length > 0 && explained ? checked : [...checked, result];
      items.push(...labelled(`attempt ${number}`, lines));
    } else {
      items.push(...labelled('success criteria', checked));
    }
    if (verbose && exchange) {
      items.push(requestItem(exchange, masking), ...responseItems(exchange, masking));
    }
    if (verbose && criteria.length > 0) {
      items.push(section('Success criteria', criteria.map(markedCriterion)));
    }

    // a step considers the actions of its outcome only
    const kind = successful ? 'success action' : 'failure action';
    const considered = [...actions.values()];
    if (verbose) {
      const notTaken = considered.filter(({ transition }) => !transition);
      const lines = notTaken.flatMap(({ name, criteria: when }) =>
        when.map((criterion) => `${kind} ${nameText(name)}: ${markedCriterion(criterion)}`),
      );
      items.push(...labelled('not taken', lines));
    }
    const taken = considered.find(({ transition }) => transition);
    // the next attempt says that a step is retried
    if (taken?.transition && taken.transition.kind !== 'retry') {
      const conditions = taken.criteria.map(conditionText).join(' and ');
      const when = conditions === '' ? '' : `, when ${conditions}`;
      const text = `${kind} ${nameText(taken.name)}: ${actionText(taken.transition)}${when}`;
      items.push(...labelled('then', [text]));
    }
    return items;
  }

  // a line that others follow under a bar of their own: gives the block for them
  #writeHeader(block: Block, line: string): Block {
    this.#separate(block, true);
    this.#write(`${block.prefix}${line}`);
    return { prefix: `${block.prefix}  ${style.note('│')} ` };
  }

  #writeItems(block: Block, items: readonly Item[]): void {
    for (const { line, under } of items) {
      this.#separate(block, under.length > 0);
      for (const text of [line, ...under]) {
        this.#write(text === '' ? block.prefix.trimEnd() : `${block.prefix}${text}`);
      }
    }
  }

  // an empty line between two items when either has lines under it
  #separate(block: Block, hasLines: boolean): void {
    if (block.lastHasLines || (hasLines && block.lastHasLines === false)) {
      this.#write(block.prefix.trimEnd());
    }
    block.lastHasLines = hasLines;
  }

  // a row of the summary, its further lines aligned under the first
  #writeRow(label: string, lines: string[]): void {
    lines.forEach((line, index) => {
      this.#write(`  ${style.note((index === 0 ? label : '').padEnd(10))}${line}`);
    });
  }

  #write(line: string): void {
    this.#wentOn ||= this.#settled.some(({ failures }) => failures.length > 0);
    const { CENSOR } = Masking;
    const masked = this.#options.masking.text(line).replaceAll(CENSOR, chalk.dim(CENSOR));
    if (this.#collected) this.#collected.push(masked);
    else this.#options.write(`${masked}\n`);
  }
}

const stylish: RunReporterFactory = (options) => new StylishReporter(options);

export default stylish;
