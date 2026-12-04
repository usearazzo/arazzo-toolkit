import { evaluate } from '@swaggerexpert/json-pointer';
import type { SchemaValidationOptions, SchemaValidator, SchemaViolation } from '@usearazzo/runner';

/**
 * The part of a hyperjump output unit this validator reads.
 */
interface OutputUnit {
  readonly keyword: string;
  readonly absoluteKeywordLocation: string;
  readonly instanceLocation: string;
  readonly errors?: readonly OutputUnit[];
}

/**
 * The part of `@hyperjump/json-schema/draft-2020-12` this validator uses.
 */
interface Hyperjump {
  registerSchema(schema: unknown, retrievalUri: string, contextDialectId: string): void;
  unregisterSchema(retrievalUri: string): void;
  validate(
    uri: string,
    value: unknown,
    outputFormat: 'DETAILED',
  ): Promise<{ readonly valid: boolean; readonly errors?: readonly OutputUnit[] }>;
}

// loaded by a name held in a variable, so the library's own declarations stay
// out of the type check: they do not pass the strict settings this package
// compiles with, and none of them reach this module's public types
const HYPERJUMP = '@hyperjump/json-schema/draft-2020-12';

/**
 * A {@link SchemaValidator} backed by `@hyperjump/json-schema`, which the
 * application installs itself: it is an optional peer dependency.
 *
 * - **Dialect.** JSON Schema 2020-12; a schema that declares another `$schema`
 *   is read under it only if the application has loaded that dialect of
 *   `@hyperjump/json-schema` as well.
 * - **`format`.** Not enforced, as 2020-12 has it by default: it is an
 *   annotation.
 * - **Violations.** One per keyword the value fails, at the deepest level:
 *   a failing `properties` is reported as the keywords of the member that
 *   fails, not as `properties` itself.
 * - **A schema that is not valid** makes `validate` reject with the library's
 *   error.
 *
 * `@hyperjump/json-schema` is an ES module, so it is loaded with `import()`
 * on first use; that works from the CommonJS build too.
 * @public
 */
class HyperjumpSchemaValidator implements SchemaValidator {
  async validate(
    schema: unknown,
    value: unknown,
    options: SchemaValidationOptions,
  ): Promise<readonly SchemaViolation[]> {
    const { registerSchema, unregisterSchema, validate } = (await import(HYPERJUMP)) as Hyperjump;
    // the library keeps schemas in a registry of the whole process, by URI: a
    // URI of this call's own, removed again whatever happens
    const uri = `https://usearazzo.com/schema-validation/${globalThis.crypto.randomUUID()}`;

    registerSchema(schema, uri, options.dialect);
    try {
      const output = await validate(uri, value, 'DETAILED');
      return this.#leaves(output.errors ?? []).map((unit) =>
        this.#violation(unit, schema, value, uri),
      );
    } finally {
      unregisterSchema(uri);
    }
  }

  /**
   * The output units that name a keyword the value fails by itself, without
   * the applicators (`properties`, `allOf`, ...) that only fail because
   * something under them does.
   */
  #leaves(units: readonly OutputUnit[]): OutputUnit[] {
    return units.flatMap((unit) =>
      unit.errors === undefined || unit.errors.length === 0 ? [unit] : this.#leaves(unit.errors),
    );
  }

  #violation(unit: OutputUnit, schema: unknown, value: unknown, uri: string): SchemaViolation {
    const keyword = unit.keyword.slice(unit.keyword.lastIndexOf('/') + 1);
    // the library writes locations as URI fragments: `#/paging/limit`
    const instanceLocation = decodeURIComponent(unit.instanceLocation.replace(/^#/, ''));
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
    } else if (expected !== undefined) {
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
  #expected(unit: OutputUnit, schema: unknown, uri: string): unknown {
    const [base, fragment = ''] = unit.absoluteKeywordLocation.split('#');
    const $id = this.#has(schema, '$id') ? (schema as { $id: unknown }).$id : undefined;
    if (base !== uri && base !== $id) return undefined;
    return this.#at(schema, decodeURIComponent(fragment));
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
