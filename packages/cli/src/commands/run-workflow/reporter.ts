import chalk from 'chalk';
import type {
  ActionSelectedEvent,
  ArazzoRunnerEvent,
  CriterionEvaluationRecord,
  OpenAPIOperationRequestSettledEvent,
  OpenAPIOperationRequestStartEvent,
  Redactor,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

export interface StylishReporterOptions {
  // the document as the user gave it, echoed in the header
  document: string;
  // masks credentials in everything printed from an event
  redactor: Redactor;
  // adds each step's request and response, and the output values
  verbose: boolean;
}

// a step in progress: what its last attempt did, printed when it settles
interface StepFrame {
  readonly stepId: string;
  readonly depth: number;
  request?: OpenAPIOperationRequestStartEvent['request'];
  response?: OpenAPIOperationRequestSettledEvent['response'];
  criteria: CriterionEvaluationRecord[];
  transition?: ActionSelectedEvent['transition'];
}

const passMark = (passed: boolean): string => (passed ? chalk.green('✔') : chalk.red('✖'));

const indent = (depth: number): string => '  '.repeat(depth);

const pluralize = (word: string, count: number): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

const transitionText = (transition: StepFrame['transition']): string => {
  switch (transition?.kind) {
    case 'goto':
      return ` → goto step ${transition.stepId}`;
    case 'transfer':
      return ` → goto workflow ${transition.workflowId}`;
    case 'end':
      return ' → end';
    default:
      return '';
  }
};

// JSON.stringify gives undefined for an output that resolved to nothing
const formatValue = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value));

// "eslint-style" progress for a workflow run: a line per step as it settles, the
// step's declared success criteria under it, and a summary at the end. Built on
// the runner's events only, so it shows what ran, not what the document says.
// Colors come from chalk, which turns them off when stdout is not a terminal.
class StylishReporter {
  readonly #options: StylishReporterOptions;
  // the steps in progress, innermost last: a sub-workflow step stays open while
  // the steps of its workflow run, and a request belongs to the innermost step
  readonly #frames: StepFrame[] = [];
  #passed = 0;
  #failed = 0;

  constructor(options: StylishReporterOptions) {
    this.#options = options;
  }

  readonly observer = (event: ArazzoRunnerEvent): void => {
    const frame = this.#frames.at(-1);
    switch (event.type) {
      case 'workflow:start':
        if (event.via === 'root') {
          this.#write(`${chalk.bold(event.workflowId)} ${chalk.dim(this.#options.document)}`);
        } else {
          this.#write(
            `${indent(event.path.length - 1)}↳ ${event.via} workflow ${event.workflowId}`,
          );
        }
        break;
      case 'step:start':
        this.#frames.push({ stepId: event.stepId, depth: event.path.length, criteria: [] });
        break;
      case 'step:attempt':
        if (frame?.stepId === event.stepId) {
          frame.request = undefined;
          frame.response = undefined;
          frame.criteria = [];
        }
        break;
      case 'openapi:operation:request:start':
        if (frame) frame.request = this.#options.redactor.event(event).request;
        break;
      case 'openapi:operation:request:settled':
        if (frame) frame.response = this.#options.redactor.event(event).response;
        break;
      case 'criterion:evaluated':
        if (frame && event.kind === 'success') {
          frame.criteria.push(this.#options.redactor.event(event).criterion);
        }
        break;
      case 'action:selected':
        if (frame) frame.transition = event.transition;
        break;
      case 'step:settled':
        this.#frames.pop();
        if (frame) this.#settle(frame, event.successful, event.attempts);
        break;
      default:
        break;
    }
  };

  summary(result: WorkflowExecutionResult, settled: WorkflowExecutionResult): void {
    const passed = result.settledStatus !== 'failed';
    const counts = `${this.#passed} passed, ${this.#failed} failed, ${pluralize('step', this.#passed + this.#failed)}`;
    this.#write('');
    this.#write(
      `${passMark(passed)} ${result.settledStatus}  ${counts}  ${chalk.dim(`(${Math.round(result.durationMs)} ms)`)}`,
    );

    const names = Object.keys(settled.outputs);
    if (names.length === 0) return;
    if (!this.#options.verbose) {
      this.#write(`Outputs: ${names.join(', ')}`);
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
      outputs: settled.outputs,
    });
    this.#write('Outputs:');
    for (const [name, value] of Object.entries(outputs)) {
      this.#write(`  ${name}: ${formatValue(value).replaceAll('\n', '\n  ')}`);
    }
  }

  #settle(frame: StepFrame, successful: boolean, attempts: number): void {
    if (successful) this.#passed += 1;
    else this.#failed += 1;

    const pad = indent(frame.depth);
    const operation = frame.request
      ? `  ${chalk.dim(`${frame.request.method} ${frame.request.url}`)}`
      : '';
    const retried = attempts > 1 ? ` (${attempts} attempts)` : '';
    this.#write(
      `${pad}${passMark(successful)} ${frame.stepId}${operation}${retried}${transitionText(frame.transition)}`,
    );

    for (const criterion of frame.criteria) {
      this.#write(
        `${pad}    ${passMark(criterion.met)} ${criterion.condition}${this.#why(criterion)}`,
      );
    }

    if (this.#options.verbose) {
      this.#exchange(frame, `${pad}    `);
    }
  }

  // what an unmet criterion saw, or why it could not be evaluated
  #why(criterion: CriterionEvaluationRecord): string {
    if (criterion.met) return '';
    if (criterion.diagnostic) return chalk.dim(`  (${criterion.diagnostic.message})`);
    const values = Object.entries(criterion.values).map(
      ([expression, value]) => `${expression} = ${JSON.stringify(value)}`,
    );
    return values.length > 0 ? chalk.dim(`  (${values.join(', ')})`) : '';
  }

  #exchange(frame: StepFrame, pad: string): void {
    const { request, response } = frame;
    if (request) {
      this.#write(`${pad}→ ${request.method} ${request.url}`);
      this.#headers(request.headers, `${pad}  `);
    }
    if (response) {
      this.#write(`${pad}← ${response.status}`);
      this.#headers(response.headers, `${pad}  `);
      if (response.body !== undefined && response.body !== '') {
        this.#write(`${pad}  ${formatValue(response.body).replaceAll('\n', `\n${pad}  `)}`);
      }
    }
  }

  #headers(headers: Readonly<Record<string, string>>, pad: string): void {
    for (const [name, value] of Object.entries(headers)) {
      this.#write(`${pad}${chalk.dim(`${name}:`)} ${value}`);
    }
  }

  #write(line: string): void {
    process.stdout.write(`${line}\n`);
  }
}

export default StylishReporter;
