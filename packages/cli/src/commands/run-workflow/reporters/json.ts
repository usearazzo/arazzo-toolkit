import type { WorkflowExecutionResult } from '@usearazzo/runner';

import { errorMessage } from '../../validate/action.ts';
import { ExchangeCollector } from '../exchange.ts';
import { DECEPTIVE, unicodeEscape } from '../../../terminal.ts';
import type { RunReporterFactory } from './types.ts';

// pretty-printed, with the characters JSON allows as they are escaped: the control
// characters some terminals run, and those that make text read as other than it is
export const toJSON = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(
    new RegExp(`[\\x7f-\\x9f]|${DECEPTIVE.source}`, 'g'),
    unicodeEscape,
  );

// the runner's result as one JSON document, at the end: nothing while the workflow
// runs, as a JSON document cannot be printed in parts. With --verbose, the observer
// collects the requests and responses for the result's exchanges.
const json: RunReporterFactory = ({ masking, verbose, warn, write }) => {
  const exchanges = verbose ? new ExchangeCollector() : undefined;
  return {
    observer: exchanges?.observer,
    end: ({ result }) => {
      const printed = masking.result(result);
      try {
        exchanges?.addTo(printed as unknown as WorkflowExecutionResult, masking);
      } catch (error: unknown) {
        warn(`Warning: the result has no exchanges: ${errorMessage(error)}`);
      }
      write(`${toJSON(printed)}\n`);
    },
  };
};

export default json;
