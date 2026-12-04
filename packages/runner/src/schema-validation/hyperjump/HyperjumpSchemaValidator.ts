import { evaluate } from '@swaggerexpert/json-pointer';
import {
  InvalidSchemaError,
  type SchemaValidationOptions,
  type SchemaValidator,
  type SchemaViolation,
} from '@usearazzo/runner';

/**
 * The part of a hyperjump output unit this validator reads.
 * @public
 */
export interface HyperjumpOutputUnit {
  readonly keyword: string;
  readonly absoluteKeywordLocation: string;
  readonly instanceLocation: string;
  readonly errors?: readonly HyperjumpOutputUnit[];
}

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
  validate(uri: string): Promise<
    (
      value: never,
      outputFormat: 'DETAILED',
    ) => {
      readonly valid: boolean;
      readonly errors?: readonly HyperjumpOutputUnit[];
    }
  >;
}

/**
 * A {@link SchemaValidator} backed by `@hyperjump/json-schema`, which the
 * application installs and imports itself, and hands in:
 *
 * ```js
 * import * as hyperjump from '@hyperjump/json-schema/draft-2020-12';
 * import { HyperjumpSchemaValidator } from '@usearazzo/runner/schema-validation/hyperjump';
 *
 * const inputsValidator = new HyperjumpSchemaValidator(hyperjump);
 * ```
 *
 * The library is an ES module. A CommonJS module loads it with
 * `await import('@hyperjump/json-schema/draft-2020-12')`.
 *
 * - **Dialect.** The one of the module handed in knows the schemas it is
 *   given. A schema that declares another `$schema` is read under it only if
 *   the application has imported that dialect of the library as well.
 * - **`format`.** Enforced or not as the library is set up; by default it is
 *   not, as 2020-12 has it: `format` is an annotation.
 * - **Violations.** One per keyword the value fails, at the deepest level
 *   that says something: a failing `properties` is reported as the keywords
 *   of the member that fails; a failing `anyOf` or `oneOf` as that keyword,
 *   since any of its branches would have done.
 * - **A schema that cannot be used** (not a valid schema, an unknown dialect,
 *   a reference that cannot be resolved) makes `validate` reject with
 *   `InvalidSchemaError`, the library's error as its `cause`.
 * - **A value the library cannot validate** (one that is not JSON, such as a
 *   `Date` or a `Blob`) makes `validate` reject with the library's own error.
 * @public
 */
class HyperjumpSchemaValidator implements SchemaValidator {
  // the applicators a value fails as a whole: which branch it should have
  // satisfied is not for the validator to say
  static readonly #BRANCHING: ReadonlySet<string> = new Set(['anyOf', 'oneOf', 'not']);

  readonly #hyperjump: Hyperjump;

  constructor(hyperjump: Hyperjump) {
    this.#hyperjump = hyperjump;
  }

  async validate(
    schema: unknown,
    value: unknown,
    options: SchemaValidationOptions,
  ): Promise<readonly SchemaViolation[]> {
    // the library keeps schemas in a registry of the whole process, by URI: a
    // URI of this call's own, removed again whatever happens. A URN, so a
    // relative reference left in the schema names nothing that can be
    // retrieved, and fails here instead of going out as a request.
    const uri = `urn:uuid:${globalThis.crypto.randomUUID()}`;

    try {
      let compiled: Awaited<ReturnType<Hyperjump['validate']>>;
      try {
        this.#hyperjump.registerSchema(schema as never, uri, options.dialect);
        compiled = await this.#hyperjump.validate(uri);
      } catch (error: unknown) {
        throw new InvalidSchemaError('The schema cannot be used to validate', { cause: error });
      }

      const output = compiled(value as never, 'DETAILED');
      return this.#telling(output.errors ?? []).map((unit) =>
        this.#violation(unit, schema, value, uri),
      );
    } finally {
      this.#hyperjump.unregisterSchema(uri);
    }
  }

  /**
   * The output units that say what the value fails: the deepest ones, without
   * the applicators (`properties`, `allOf`, ...) that only fail because
   * something under them does. A unit is not looked under when it branches,
   * or when all that is under it is a boolean schema saying no, as for a
   * property that `additionalProperties: false` rejects.
   */
  #telling(units: readonly HyperjumpOutputUnit[]): HyperjumpOutputUnit[] {
    return units.flatMap((unit) => {
      const under = unit.errors ?? [];
      const says =
        under.length === 0 ||
        HyperjumpSchemaValidator.#BRANCHING.has(this.#keyword(unit)) ||
        under.every((child) => this.#keyword(child) === 'validate');
      return says ? [unit] : this.#telling(under);
    });
  }

  /**
   * The name of a unit's keyword: the last segment of the URI the library
   * names it by. A boolean schema has none, and comes as `validate`.
   */
  #keyword(unit: HyperjumpOutputUnit): string {
    return unit.keyword.slice(unit.keyword.lastIndexOf('/') + 1);
  }

  #violation(
    unit: HyperjumpOutputUnit,
    schema: unknown,
    value: unknown,
    uri: string,
  ): SchemaViolation {
    const keyword = this.#keyword(unit);
    // where the boolean schema under this unit said no, when that is all
    // there is under it: the member `additionalProperties: false` rejects
    const [rejected] = unit.errors ?? [];
    const located =
      rejected !== undefined && this.#keyword(rejected) === 'validate' ? rejected : unit;
    // the library writes locations as URI fragments, `#/paging/limit`, and
    // the name of a property as `#*/limit`
    const instanceLocation = decodeURIComponent(located.instanceLocation.replace(/^#\*?/, ''));
    const where = instanceLocation === '' ? 'the value' : `"${instanceLocation}"`;
    const expected = this.#expected(unit, schema, uri);

    let detail = '';
    if (keyword === 'required' && Array.isArray(expected)) {
      // the names that are missing, not every name the schema requires
      const instance = this.#at(value, instanceLocation);
      const missing = expected.filter(
        (name) => typeof name === 'string' && !this.#has(instance, name),
      );
      detail = `: missing ${missing.map((name) => JSON.stringify(name)).join(', ')}`;
    } else if (this.#isPlain(expected)) {
      detail = `: ${JSON.stringify(expected)}`;
    }

    return { instanceLocation, keyword, message: `${where} fails "${keyword}"${detail}` };
  }

  /**
   * What the schema asks for at the keyword that failed, when the keyword sits
   * in the schema that was validated against, which is where every keyword of
   * a dereferenced schema sits. A schema is known to the library by its `$id`
   * when it has one.
   */
  #expected(unit: HyperjumpOutputUnit, schema: unknown, uri: string): unknown {
    const [base, fragment = ''] = unit.absoluteKeywordLocation.split('#');
    const $id = this.#has(schema, '$id') ? (schema as { $id: unknown }).$id : undefined;
    if (base !== uri && base !== $id) return undefined;
    return this.#at(schema, decodeURIComponent(fragment));
  }

  /**
   * Whether what a keyword asks for reads well in a message: a value that is
   * not a schema, or a list of such values.
   */
  #isPlain(expected: unknown): boolean {
    if (expected === undefined) return false;
    if (Array.isArray(expected)) return expected.every((item) => typeof item !== 'object');
    return typeof expected !== 'object' || expected === null;
  }

  /**
   * The value a JSON Pointer names in `document`, or `undefined` when it names
   * none.
   */
  #at(document: unknown, pointer: string): unknown {
    try {
      return evaluate(document, pointer);
    } catch {
      return undefined;
    }
  }

  #has(value: unknown, name: string): boolean {
    return typeof value === 'object' && value !== null && Object.hasOwn(value, name);
  }
}

export default HyperjumpSchemaValidator;
