import type { WorkflowExecutionResult } from '@usearazzo/runner';

import { errorMessage } from '../../validate/action.ts';
import { ExchangeCollector } from '../exchange.ts';
import { maskValue, redactResult } from '../output.ts';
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
const json: RunReporterFactory = ({ redact, mask, verbose, warn }) => {
  const exchanges = verbose ? new ExchangeCollector() : undefined;
  return {
    observer: exchanges?.observer,
    format: ({ result }) => {
      const printed = redactResult(result, redact);
      try {
        // masked on their own, as the events they come from
        exchanges?.addTo(printed as unknown as WorkflowExecutionResult, redact);
      } catch (error: unknown) {
        warn(`Warning: the result has no exchanges: ${errorMessage(error)}`);
      }
      return toJSON(maskValue(printed, mask));
    },
  };
};

export default json;
