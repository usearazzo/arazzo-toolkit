import { isPlainObject } from 'ramda-adjunct';
import type { WorkflowExecutionResult } from '@usearazzo/runner';

import { errorMessage } from '../../validate/action.ts';
import { ExchangeCollector } from '../exchange.ts';
import { toMaskedJSON } from '../output.ts';
import type { RunFormatterFactory } from './types.ts';

// the result without its undefined members: an output that was never set would
// otherwise be masked by its name and come out as a value
const withoutUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value as object)
      .filter(([, item]) => item !== undefined)
      .map(([name, item]) => [name, withoutUndefined(item)]),
  );
};

// the runner's result as one JSON document, at the end: nothing while the workflow
// runs, as a JSON document cannot be printed in parts. With --verbose, the observer
// collects the requests and responses for the result's exchanges.
const json: RunFormatterFactory = ({ redact, mask, verbose, warn }) => {
  const exchanges = verbose ? new ExchangeCollector() : undefined;
  return {
    observer: exchanges?.observer,
    format: ({ result }) => {
      // masked as the stylish output masks the output and criterion values. The
      // Redactor masks events, so the result travels as the outputs of a settled
      // event: one walk masks every output and criterion value, at any depth
      // (dependencies, sub-workflows, transfers), and leaves the shape as it is
      const { outputs: printed } = redact({
        type: 'workflow:settled',
        timestamp: 0,
        runId: '',
        workflowId: result.workflowId,
        path: [],
        status: result.status,
        settledStatus: result.settledStatus,
        outputs: withoutUndefined(result) as Record<string, unknown>,
      });
      try {
        // masked on their own, as the events they come from
        exchanges?.addTo(printed as unknown as WorkflowExecutionResult, redact);
      } catch (error: unknown) {
        warn(`Warning: the result has no exchanges: ${errorMessage(error)}`);
      }
      return toMaskedJSON(printed, mask);
    },
  };
};

export default json;
