/**
 * The JSON Schema dialects a {@link SchemaValidator} is asked to validate
 * under, by the URI that identifies each.
 * @public
 */
export const SchemaDialect = {
  /** JSON Schema 2020-12, the dialect of a workflow's `inputs`. */
  JSONSchema202012: 'https://json-schema.org/draft/2020-12/schema',
} as const;

/**
 * One of the {@link (SchemaDialect:variable)} URIs.
 * @public
 */
export type SchemaDialect = (typeof SchemaDialect)[keyof typeof SchemaDialect];

/**
 * One way a value fails a schema.
 * @public
 */
export interface SchemaViolation {
  /**
   * Where in the value, as a JSON Pointer: `''` for the value itself,
   * `/paging/limit` for a member of it.
   */
  readonly instanceLocation: string;
  /**
   * Where in the schema: the keywords, or the schemas, the value fails there,
   * each as a URI reference relative to the schema that was validated
   * against, e.g. `#/properties/limit/type`. More than one when the validator
   * reports several as one violation.
   */
  readonly schemaLocations: readonly string[];
  /**
   * Human-readable: what the schema asks for. Not the location, and never the
   * value itself, which may be a credential.
   */
  readonly message: string;
  /**
   * For a violation of a choice (`anyOf`, `oneOf`, ...): why each of the
   * alternatives fails, when the validator says.
   */
  readonly alternatives?: readonly (readonly SchemaViolation[])[];
}

/**
 * What a {@link SchemaValidator} is told about a validation.
 * @public
 */
export interface SchemaValidationOptions {
  /**
   * The dialect to read the schema under when the schema does not declare one
   * with `$schema`.
   */
  readonly dialect: SchemaDialect;
}

/**
 * Validates a value against a JSON Schema.
 *
 * The runner has no validator of its own: it calls the one it is given, and
 * validates nothing when given none. `@usearazzo/runner/schema-validation/hyperjump`
 * provides one.
 * @public
 */
export interface SchemaValidator {
  /**
   * Resolves with every way `value` fails `schema`, none when it passes.
   *
   * `schema` is a plain value, dereferenced: an object, or `true` / `false`.
   * Rejects with `InvalidSchemaError` when the schema itself cannot be used,
   * e.g. it is not a valid schema of its dialect.
   */
  validate(
    schema: unknown,
    value: unknown,
    options: SchemaValidationOptions,
  ): Promise<readonly SchemaViolation[]>;
}
