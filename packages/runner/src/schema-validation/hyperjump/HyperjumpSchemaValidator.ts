import ShortUniqueId from 'short-unique-id';
import {
  InvalidSchemaError,
  type SchemaValidationOptions,
  type SchemaValidator,
  type SchemaViolation,
} from '@usearazzo/runner';

/**
 * The part of a `@hyperjump/json-schema` dialect module this validator uses,
 * e.g. of `@hyperjump/json-schema/draft-2020-12`.
 *
 * Declared here, with parameters as wide as they go, so that the module can
 * be handed in without its own declarations taking part in the type check of
 * this package or of yours.
 * @public
 */
export interface Hyperjump {
  registerSchema(schema: never, retrievalUri: string, contextDialectId: string): void;
  unregisterSchema(retrievalUri: string): void;
  validate(
    uri: string,
  ): Promise<(value: never, outputFormat: 'BASIC') => { readonly valid: boolean }>;
}

/**
 * One error as `@hyperjump/json-schema-errors` describes it.
 * @public
 */
export interface HyperjumpError {
  readonly message: string;
  readonly instanceLocation: string;
  readonly schemaLocations: readonly string[];
  readonly alternatives?: readonly (readonly HyperjumpError[])[];
}

/**
 * The part of `@hyperjump/json-schema-errors` this validator uses.
 * @public
 */
export interface HyperjumpErrors {
  jsonSchemaErrors(
    output: never,
    schemaUri: string,
    instance: never,
  ): Promise<readonly HyperjumpError[]>;
}

/**
 * A {@link SchemaValidator} backed by `@hyperjump/json-schema`, with its
 * violations worded by `@hyperjump/json-schema-errors`. The application
 * installs and imports both itself, and hands them in:
 *
 * ```js
 * import * as hyperjump from '@hyperjump/json-schema/draft-2020-12';
 * import * as hyperjumpErrors from '@hyperjump/json-schema-errors';
 * import { HyperjumpSchemaValidator } from '@usearazzo/runner/schema-validation/hyperjump';
 *
 * const inputsValidator = new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors);
 * ```
 *
 * Both libraries are ES modules. A CommonJS module loads them with
 * `await import(...)`.
 *
 * - **Dialect.** The one of the module handed in knows the schemas it is
 *   given. A schema that declares another `$schema` is read under it only if
 *   the application has imported that dialect of the library as well.
 * - **`format`.** Enforced or not as the library is set up; by default it is
 *   not, as 2020-12 has it: `format` is an annotation.
 * - **Violations.** What `@hyperjump/json-schema-errors` reports, in its
 *   words, with the locations made relative to the schema that was given.
 * - **A schema that cannot be used** (not a valid schema, an unknown dialect,
 *   a reference that cannot be resolved) makes `validate` reject with
 *   `InvalidSchemaError`, the library's error as its `cause`.
 * - **A value the library cannot validate** (one that is not JSON) makes
 *   `validate` reject with the library's own error. The runner shows its
 *   validators the JSON form of the inputs, so a `Date` or a file among them
 *   does not come to that.
 * @public
 */
class HyperjumpSchemaValidator implements SchemaValidator {
  static readonly #IDS = new ShortUniqueId({ length: 16 });

  readonly #hyperjump: Hyperjump;
  readonly #hyperjumpErrors: HyperjumpErrors;

  constructor(hyperjump: Hyperjump, hyperjumpErrors: HyperjumpErrors) {
    this.#hyperjump = hyperjump;
    this.#hyperjumpErrors = hyperjumpErrors;
  }

  async validate(
    schema: unknown,
    value: unknown,
    options: SchemaValidationOptions,
  ): Promise<readonly SchemaViolation[]> {
    // the library keeps schemas in a registry of the whole process, by URI: a
    // URI of this call's own, removed again whatever happens. Of a scheme
    // nothing can retrieve, so a relative reference left in the schema fails
    // here instead of going out as a request; with a path, so a relative
    // `$id` resolves against it.
    const uri = `usearazzo://schema-validation/${HyperjumpSchemaValidator.#IDS.randomUUID()}/`;

    try {
      let compiled: Awaited<ReturnType<Hyperjump['validate']>>;
      try {
        this.#hyperjump.registerSchema(schema as never, uri, options.dialect);
        compiled = await this.#hyperjump.validate(uri);
      } catch (error: unknown) {
        throw new InvalidSchemaError('The schema cannot be used to validate', { cause: error });
      }

      const output = compiled(value as never, 'BASIC');
      if (output.valid) return [];

      // while the schema is still registered: the errors are worded from it
      const errors = await this.#hyperjumpErrors.jsonSchemaErrors(
        output as never,
        uri,
        value as never,
      );
      return errors.map((error) => this.#violation(error, uri));
    } finally {
      this.#hyperjump.unregisterSchema(uri);
    }
  }

  #violation(error: HyperjumpError, uri: string): SchemaViolation {
    return {
      // the library writes it as a URI fragment, "#/paging/limit", and the
      // name of a property with a star after the hash
      instanceLocation: decodeURIComponent(error.instanceLocation.replace(/^#\*?/, '')),
      // without the URI of this call, which means nothing to anyone else
      schemaLocations: error.schemaLocations.map((location) =>
        location.startsWith(uri) ? location.slice(uri.length) : location,
      ),
      message: error.message,
      ...(error.alternatives && {
        alternatives: error.alternatives.map((alternative) =>
          alternative.map((inner) => this.#violation(inner, uri)),
        ),
      }),
    };
  }
}

export default HyperjumpSchemaValidator;
