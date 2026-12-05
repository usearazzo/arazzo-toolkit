import type { WorkflowExecutionResult } from '@usearazzo/runner';

import { errorMessage } from '../../validate/action.ts';
import { ExchangeCollector } from '../exchange.ts';
import type { RunReporterFactory } from './types.ts';

// pretty-printed, with the control characters JSON allows as they are escaped: some
// terminals run them
export const toJSON = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(
    /[\x7f-\x9f]/g,
    (char) => `\\u00${char.charCodeAt(0).toString(16)}`,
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
