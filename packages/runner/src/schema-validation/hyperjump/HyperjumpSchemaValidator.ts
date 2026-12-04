import { evaluate } from '@swaggerexpert/json-pointer';
import ShortUniqueId from 'short-unique-id';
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
 * One thing a value fails: the unit of the keyword it fails, and the unit
 * that says where.
 */
interface Failure {
  readonly by: HyperjumpOutputUnit;
  readonly at: HyperjumpOutputUnit;
}

// the name the library gives the unit of a boolean schema, which is no keyword
const BOOLEAN_SCHEMA = 'validate';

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
 *   of the member that fails. A failing `anyOf`, `oneOf`, `not` or `contains`
 *   is reported as that keyword, once, since it is failed as a whole. Each
 *   member a `false` schema rejects is reported at that member, by the
 *   keyword the schema sits under, e.g. `additionalProperties`.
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
  // the keywords a value fails as a whole: which of the schemas under one it
  // should have satisfied, or which item, is not for the validator to say
  static readonly #WHOLE: ReadonlySet<string> = new Set(['anyOf', 'oneOf', 'not', 'contains']);
  static readonly #IDS = new ShortUniqueId({ length: 16 });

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

      const output = compiled(value as never, 'DETAILED');
      const resources = this.#resources(schema, uri);
      return this.#failures(output.errors ?? []).map((failure) =>
        this.#violation(failure, resources, value),
      );
    } finally {
      this.#hyperjump.unregisterSchema(uri);
    }
  }

  /**
   * What the value fails, from the library's output: for each failure the
   * unit of the keyword that is failed (`by`) and the unit that says where
   * (`at`), which are the same unit except under a boolean schema.
   *
   * The deepest units are taken, without the applicators (`properties`,
   * `allOf`, ...) that only fail because something under them does. A unit is
   * not looked under when the value fails its keyword as a whole. A boolean
   * schema that says no has no keyword of its own, so it is failed by the
   * keyword it sits under: each property `additionalProperties: false`
   * rejects is a failure of `additionalProperties`, at that property.
   */
  #failures(units: readonly HyperjumpOutputUnit[], parent?: HyperjumpOutputUnit): Failure[] {
    return units.flatMap((unit) => {
      if (this.#keyword(unit) === BOOLEAN_SCHEMA) return [{ by: parent ?? unit, at: unit }];

      const under = unit.errors ?? [];
      const whole = HyperjumpSchemaValidator.#WHOLE.has(this.#keyword(unit));
      return under.length === 0 || whole ? [{ by: unit, at: unit }] : this.#failures(under, unit);
    });
  }

  /**
   * The name of a unit's keyword: the last segment of the URI the library
   * names it by.
   */
  #keyword(unit: HyperjumpOutputUnit): string {
    return unit.keyword.slice(unit.keyword.lastIndexOf('/') + 1);
  }

  #violation(
    { by, at }: Failure,
    resources: ReadonlyMap<string, unknown>,
    value: unknown,
  ): SchemaViolation {
    // a schema that is `false` altogether sits under no keyword
    const keyword = this.#keyword(by) === BOOLEAN_SCHEMA ? 'false' : this.#keyword(by);
    // the library writes locations as URI fragments, `#/paging/limit`, and
    // the name of a property as `#*/limit`
    const instanceLocation = decodeURIComponent(at.instanceLocation.replace(/^#\*?/, ''));
    const where = instanceLocation === '' ? 'the value' : `"${instanceLocation}"`;
    const expected = this.#expected(by, resources);

    let detail = '';
    if (keyword === 'required' && Array.isArray(expected)) {
      // the names that are missing, not every name the schema requires
      const instance = this.#at(value, instanceLocation);
      const missing = expected.filter(
        (name) => typeof name === 'string' && !this.#has(instance, name),
      );
      detail = `: missing ${missing.map((name) => JSON.stringify(name)).join(', ')}`;
    } else if (keyword !== 'false' && this.#isPlain(expected)) {
      detail = `: ${JSON.stringify(expected)}`;
    }

    return { instanceLocation, keyword, message: `${where} fails "${keyword}"${detail}` };
  }

  /**
   * What the schema asks for at the keyword that failed. The library names a
   * keyword by the schema resource it sits in and a JSON Pointer from there.
   */
  #expected(unit: HyperjumpOutputUnit, resources: ReadonlyMap<string, unknown>): unknown {
    const [base, fragment = ''] = unit.absoluteKeywordLocation.split('#');
    const resource = resources.get(this.#normalized(base));
    return resource === undefined ? undefined : this.#at(resource, decodeURIComponent(fragment));
  }

  /**
   * The schema resources of `schema`, by the URI the library knows each
   * under: `schema` itself under `uri`, and every schema with an `$id` under
   * that `$id`, resolved against the resource it sits in.
   */
  #resources(schema: unknown, uri: string, resources = new Map<string, unknown>()) {
    resources.set(this.#normalized(uri), schema);

    const walk = (node: unknown, base: string): void => {
      if (Array.isArray(node)) return node.forEach((item) => walk(item, base));
      if (typeof node !== 'object' || node === null) return;

      let within = base;
      const { $id } = node as { $id?: unknown };
      if (typeof $id === 'string' && URL.canParse($id, base)) {
        within = new URL($id, base).href.split('#')[0];
        resources.set(within, node);
      }
      Object.values(node).forEach((member) => walk(member, within));
    };
    walk(schema, uri);

    return resources;
  }

  #normalized(uri: string): string {
    return URL.canParse(uri) ? new URL(uri).href : uri;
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
