import ArazzoRunnerError from './ArazzoRunnerError.ts';

/**
 * A `SchemaValidator` rejects with this when the schema it was given cannot
 * be used to validate: it is not a valid schema of its dialect, it declares a
 * dialect the validator does not know, or a reference in it cannot be
 * resolved. What the validator's engine threw is the `cause`.
 *
 * Any other rejection of a validator is its own failure, not the schema's,
 * and the runner lets it through as it is.
 * @public
 */
class InvalidSchemaError extends ArazzoRunnerError {}

export default InvalidSchemaError;
