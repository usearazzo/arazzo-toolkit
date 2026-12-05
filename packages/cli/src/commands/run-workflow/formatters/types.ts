import type { ArazzoRunnerObserver, WorkflowExecutionResult } from '@usearazzo/runner';

import type { Mask, Redact } from '../output.ts';

export interface RunFormatterOptions {
  // the document as the user gave it
  document: string;
  // masks credentials in an event, or in what travels as one
  redact: Redact;
  // masks the configured credentials, whatever field they are in, in a line
  mask: Mask;
  // the requests and responses, the actions not taken and the output values
  verbose: boolean;
  // writes a warning to stderr, masked
  warn: (text: string) => void;
}

// what a run produced, as the runner returned it: a formatter masks what it prints
export interface RunReport {
  result: WorkflowExecutionResult;
  // the result with the outcome of each step as it settled (settledResult)
  settled: WorkflowExecutionResult;
}

// a format of the run-workflow output, in two phases: what the observer prints as the
// run goes on, then what format gives once it has finished. A run that does not
// finish (Ctrl-C, --timeout, an error) gets the first phase only.
export interface RunFormatter {
  // follows the run through the runner's events; a format printed at the end only
  // needs none, or one that only collects
  readonly observer?: ArazzoRunnerObserver;
  // the end of the output, without the final line break
  format(report: RunReport): string;
}

// one formatter per run: the observer keeps what it has seen
export type RunFormatterFactory = (options: RunFormatterOptions) => RunFormatter;
