import { performance } from 'node:perf_hooks';
import { chalkStderr, type ChalkInstance } from 'chalk';
import ora, { type Ora } from 'ora';
import type { ArazzoRunnerEvent } from '@usearazzo/runner';

import { BRAND_COLOR } from '../../banner.ts';
import { operationLabel } from './exchange.ts';
import type Masking from './masking.ts';
import { sanitizeLine } from '../../terminal.ts';

// how often the seconds of the line are brought up to date
const TICK_MS = 250;

// --no-progress or USEARAZZO_PROGRESS=false turn the line off where it would show
export const shouldShowProgress = (
  option: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean => option !== false && env.USEARAZZO_PROGRESS !== 'false';

// a step in flight
interface Flight {
  readonly stepId: string;
  attempt: number;
  startedAt: number;
  // the request in flight, as method and path template
  operation?: string;
  // the wait out of a retry action's retryAfter, before the attempt it names
  waiting?: { readonly attempt: number; readonly until: number };
  // what a retry action references, while it runs
  reference?: string;
}

export interface LiveProgressOptions {
  // keeps the run's secrets out of the line
  masking: Masking;
  // draws the line: on stderr, and only where it is a terminal outside CI
  spinner?: Ora;
  // in milliseconds
  now?: () => number;
}

// the line of what is in flight: the document loading, or the innermost step with its
// request, how long it has run, or how long until its next attempt. A transient line on
// stderr, drawn while the report goes to stdout: ora clears it around every other write,
// and it is gone once the run has ended.
export default class LiveProgress {
  readonly #masking: Masking;
  readonly #spinner: Ora;
  readonly #now: () => number;
  readonly #style: ChalkInstance;
  // innermost last: a step that runs a workflow stays in flight while its steps run
  readonly #flights: Flight[] = [];
  // the documents loading, latest last: a load that fails settles with no event, and
  // ends with the step it was loaded for
  readonly #loading: string[] = [];
  #ticker?: NodeJS.Timeout;
  // once stopped, no event draws the line again: one may still come from a run that
  // is cancelled, between the stop and the end of the process
  #stopped = false;

  constructor({
    masking,
    // its colours come from a chalk of its own, which looks at stdout: none, and the
    // frames stay plain. stdin stays as it is: ora would put it in raw mode, where
    // Ctrl-C, Ctrl-Z and Ctrl-\ raise no signal, and re-send Ctrl-C only on a stdin
    // that is read, which the CLI's is not
    spinner = ora({ color: false, discardStdin: false }),
    now = () => performance.now(),
  }: LiveProgressOptions) {
    this.#masking = masking;
    this.#spinner = spinner;
    this.#now = now;
    // as the line is on stderr, the colours stderr supports: --no-color and NO_COLOR
    // turn them off with the report's, a stdout redirected to a file does not
    this.#style = chalkStderr;
  }

  // what an observer throws stops the run: a line that cannot be drawn is dropped instead
  readonly observer = (event: ArazzoRunnerEvent): void => {
    if (this.#stopped) return;
    try {
      if (this.#follow(event)) this.#draw();
    } catch {
      this.stop();
    }
  };

  // the line as it reads now, '' when nothing is in flight
  get text(): string {
    const flight = this.#flights.at(-1);
    const { bold, dim } = this.#style;
    const data = this.#style.hex(BRAND_COLOR);
    if (!flight) {
      const uri = this.#loading.at(-1);
      return uri === undefined ? '' : this.#masking.text(`Loading ${data(sanitizeLine(uri))}`);
    }
    // a step a retry action references runs within its step, and can run a workflow
    // whose steps follow it
    const ids = this.#flights.flatMap(({ stepId, reference }) =>
      reference === undefined ? [stepId] : [stepId, reference],
    );
    const parts = [`Step ${ids.map((id) => bold(sanitizeLine(id))).join(dim(' › '))}`];
    const now = this.#now();
    if (flight.waiting) {
      const seconds = Math.max(1, Math.ceil((flight.waiting.until - now) / 1000));
      parts.push(dim(`attempt ${flight.waiting.attempt} in ${seconds} s`));
    } else {
      if (flight.attempt > 1) parts.push(dim(`attempt ${flight.attempt}`));
      // a source description loads with the first step that needs it, before its request
      const uri = this.#loading.at(-1);
      if (uri !== undefined) parts.push(`${dim('loading')} ${data(sanitizeLine(uri))}`);
      else if (flight.operation !== undefined) parts.push(data(sanitizeLine(flight.operation)));
      const seconds = Math.floor((now - flight.startedAt) / 1000);
      if (seconds >= 1) parts.push(dim(`${seconds} s`));
    }
    return this.#masking.text(parts.join('  '));
  }

  // erases the line for good
  stop(): void {
    this.#stopped = true;
    this.#erase();
  }

  // erases the line until something is in flight again. ora also stops itself when it
  // cannot draw, and leaves its last frame: erased here whether it spins or not.
  #erase(): void {
    clearInterval(this.#ticker);
    this.#ticker = undefined;
    if (this.#spinner.isEnabled) this.#spinner.stop();
  }

  // whether the event changed what is in flight
  #follow(event: ArazzoRunnerEvent): boolean {
    const flight = this.#flights.at(-1);
    switch (event.type) {
      case 'document:load:start':
        this.#loading.push(event.uri);
        return true;
      case 'document:load:settled': {
        const index = this.#loading.lastIndexOf(event.uri);
        if (index !== -1) this.#loading.splice(index, 1);
        return true;
      }
      case 'step:start':
        this.#flights.push({ stepId: event.stepId, attempt: 1, startedAt: this.#now() });
        return true;
      case 'step:attempt':
        // a step a retry action references runs within this one, without a step:start
        if (!flight || flight.reference !== undefined) return false;
        flight.attempt = event.attempt;
        flight.startedAt = this.#now();
        flight.operation = undefined;
        flight.waiting = undefined;
        return true;
      case 'openapi:operation:request:start':
        if (!flight) return false;
        flight.operation = operationLabel(event);
        return true;
      case 'retry:wait':
        if (!flight) return false;
        flight.waiting = { attempt: event.attempt + 1, until: this.#now() + event.delayMs };
        return true;
      case 'retry:reference:start':
        if (!flight) return false;
        flight.reference = event.id;
        flight.startedAt = this.#now();
        flight.operation = undefined;
        flight.waiting = undefined;
        return true;
      case 'retry:reference:settled':
        if (!flight) return false;
        flight.reference = undefined;
        flight.startedAt = this.#now();
        flight.operation = undefined;
        return true;
      case 'step:settled':
        this.#flights.pop();
        this.#loading.length = 0;
        return true;
      default:
        return false;
    }
  }

  #draw(): void {
    const { text } = this;
    if (text === '') {
      this.#erase();
      return;
    }
    // ora disabled would print the line as a log line of its own
    if (!this.#spinner.isEnabled) return;
    if (this.#spinner.isSpinning) {
      this.#spinner.text = text;
      return;
    }
    clearInterval(this.#ticker);
    this.#spinner.start(text);
    // the seconds go on while no event comes; the timer does not keep the process alive
    this.#ticker = setInterval(() => {
      this.#spinner.text = this.text;
    }, TICK_MS).unref();
  }
}
