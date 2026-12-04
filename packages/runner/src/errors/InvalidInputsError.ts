import type { ApiDOMErrorOptions } from '@speclynx/apidom-error';

import type { SchemaViolation } from '../schema-validation/SchemaValidator.ts';
import ArazzoRunnerError from './ArazzoRunnerError.ts';

/**
 * The inputs a workflow was entered with fail its `inputs` schema.
 *
 * Thrown before any of the workflow's prerequisites or steps run, by a runner
 * that was given an `inputsValidator`. It is the caller's inputs that are
 * wrong, or what a step passed to the workflow it calls: the document can be
 * run as written, which is what sets this apart from an `ExecutionError`.
 * @public
 */
class InvalidInputsError extends ArazzoRunnerError {
  /**
   * The workflow whose inputs these are: the one that was run, or one it
   * entered.
   */
  declare readonly workflowId: string;
  /**
   * Every way the inputs fail the schema.
   */
  declare readonly violations: readonly SchemaViolation[];

  constructor(
    message: string,
    options: ApiDOMErrorOptions & {
      readonly workflowId: string;
      readonly violations: readonly SchemaViolation[];
    },
  ) {
    super(message, options);
  }
}

export default InvalidInputsError;
