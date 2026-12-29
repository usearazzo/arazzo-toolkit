import type { ArazzoRunnerObserver, WorkflowExecutionResult } from '@usearazzo/runner';

import type Masking from '../masking.ts';

export interface RunFormatterOptions {
  // the document as the user gave it
  document: string;
  // keeps the run's secrets out of what is written
  masking: Masking;
  // the requests and responses, the actions not taken and the output values
  verbose: boolean;
  // writes a warning to stderr, masked
  warn: (text: string) => void;
  // writes to where the format goes: stdout, or a file
  write: (text: string) => void;
}

// what a run produced, as the runner returned it: a formatter masks what it writes
export interface RunReport {
  result: WorkflowExecutionResult;
  // the result with the outcome of each step as it settled (settledResult)
  settled: WorkflowExecutionResult;
}

// a formatter of a run, in two phases: what the observer writes as the run goes on,
// then what end writes once it has finished. A run that does not finish (Ctrl-C,
// --timeout, an error) gets the first phase only.
export interface RunFormatter {
  // follows the run through the runner's events; a formatter that writes at the end
  // only needs none, or one that only collects
  readonly observer?: ArazzoRunnerObserver;
  // writes the end of the report
  end(report: RunReport): void;
}

// one formatter per run: the observer keeps what it has seen
export type RunFormatterFactory = (options: RunFormatterOptions) => RunFormatter;
