import { toValue } from '@speclynx/apidom-core';
import {
  isObjectElement,
  type MemberElement,
  type ObjectElement,
} from '@speclynx/apidom-datamodel';
import { isJSONSchemaElement, type JSONSchemaElement } from '@speclynx/apidom-ns-arazzo-1';
import { type Path, traverse } from '@speclynx/apidom-traverse';

/**
 * The inputs a workflow runs with, as {@link WorkflowInputsResolver} resolves
 * them.
 * @public
 */
export interface ResolvedWorkflowInputs {
  /**
   * The inputs that were given, with the defaults filled in.
   */
  readonly inputs: Record<string, unknown>;
  /**
   * The members of `inputs` that came from a default and were not given, in
   * the shape of `inputs`: a default filled into an object that was given
   * sits under that object's name. Empty when no default was filled in.
   */
  readonly defaults: Record<string, unknown>;
}

/**
 * Resolves the inputs a workflow runs with: the inputs it was given, with the
 * `default` of its `inputs` schema filled in for every input it was not given.
 *
 * JSON Schema makes `default` an annotation and leaves applying it to the
 * application, so the rule is the runner's own:
 *
 * - an input is not given when its name is absent or its value is `undefined`;
 *   an explicit `null` is given. That holds for an input a step or an action
 *   maps too: a parameter whose expression resolves to nothing, such as an
 *   optional input passed on, leaves the default in place;
 * - its default is the `default` of the schema its name has under
 *   `properties`, looked up through `allOf`, whose members always apply. The
 *   schema's own `default` wins over its members', an earlier member over a
 *   later one;
 * - an object that was given has the defaults of its own missing members
 *   filled in the same way. One that was not given is not created to hold
 *   them;
 * - a `default` under `oneOf`, `anyOf`, `if`, `then`, `else` or `not` is not
 *   applied: which branch holds depends on the value, so picking one would be
 *   a guess;
 * - a `default` of the `inputs` schema itself is not applied: a run always has
 *   an inputs object, if an empty one.
 *
 * The schema is read as the workflow normalizer leaves it, dereferenced, so a
 * `default` behind a reference is found. Two things follow from how it
 * dereferences:
 *
 * - a keyword written beside a reference replaces the same keyword of the
 *   schema referenced, so `properties` beside a reference hide the
 *   `properties` behind it, and their defaults with them;
 * - a reference back into a schema it is already inside is cut there, so in a
 *   schema that refers to itself the defaults are filled in down to where it
 *   repeats, and a `default` written beside such a reference is lost with it.
 *
 * Neither the schema nor the given inputs are changed. Inputs no default is
 * filled into come back as the object that was given, and so does an object
 * among them; one a default is filled into is copied. A given object that
 * contains itself is not supported.
 * @public
 */
class WorkflowInputsResolver {
  /**
   * Returns `inputs` with the defaults of `schema` filled in, and those
   * defaults on their own. A workflow without an `inputs` schema, or with one
   * that is not an object, gets its inputs back as given.
   */
  resolve(schema: unknown, inputs: Record<string, unknown>): ResolvedWorkflowInputs {
    const defaults = this.#defaults(this.#applicable(schema), inputs);
    return { inputs: this.#filled(inputs, defaults), defaults };
  }

  /**
   * The schemas that always apply to a value `schema` describes, the one
   * whose keywords win first: `schema` itself, then the members of its
   * `allOf` as written, each before its own.
   *
   * The traversal goes into `allOf` only: every other keyword either
   * describes a different value (`properties`, `items`) or applies only to
   * some values (`oneOf`, `anyOf`, `if`). It takes each schema once
   * (`skipVisited`), where it is first met: a dereferenced schema shares
   * structure, and a schema referenced in two places would otherwise be walked
   * again at each of them.
   */
  #applicable(schema: unknown): JSONSchemaElement[] {
    if (!isJSONSchemaElement(schema)) return [];

    const applicable: JSONSchemaElement[] = [];
    const collect = (path: Path<JSONSchemaElement>): void => {
      applicable.push(path.node);
    };

    traverse(
      schema,
      {
        // a schema written in the Arazzo document, or referenced from an
        // OpenAPI 2.0 or 3.0 one
        JSONSchemaElement: collect,
        // a schema referenced from an OpenAPI 3.1 document
        SchemaElement: collect,
        MemberElement(path: Path<MemberElement>): void {
          if (toValue(path.node.key) !== 'allOf') path.skip();
        },
      },
      { skipVisited: 'skip' },
    );

    return applicable;
  }

  /**
   * The defaults `schemas` declare for what `value` was not given, in the
   * shape of `value`: the default of an input that is missing, and, for an
   * object that was given, the defaults of its own missing members under its
   * name. `schemas` come as {@link WorkflowInputsResolver.#applicable} orders
   * them, so the first one that declares a default for a name wins.
   */
  #defaults(schemas: JSONSchemaElement[], value: Record<string, unknown>): Record<string, unknown> {
    const names = new Set(
      schemas.flatMap((schema) => (this.#properties(schema)?.keys() ?? []) as string[]),
    );

    const defaults: [string, unknown][] = [];
    for (const name of names) {
      // each once: schemas dereferenced from one reference share their
      // `properties`, and would bring the same property schema once each.
      const propertySchemas = [
        ...new Set(
          schemas.flatMap((schema) => this.#applicable(this.#properties(schema)?.get(name))),
        ),
      ];

      if (!this.#isGiven(value, name)) {
        const declaring = propertySchemas.find((schema) => schema.default !== undefined);
        if (declaring !== undefined) defaults.push([name, toValue(declaring.default)]);
      } else if (this.#isPlainObject(value[name])) {
        const members = this.#defaults(propertySchemas, value[name]);
        if (Object.keys(members).length > 0) defaults.push([name, members]);
      }
    }
    // an entry list, so a name like `__proto__` becomes an own property.
    return Object.fromEntries(defaults);
  }

  /**
   * `value` with `defaults` filled in: `value` itself when there are none,
   * otherwise a copy of it that has them. A default is copied too, so the
   * result shares nothing with `defaults`, and an object that was given is
   * replaced by one that has its members' defaults.
   */
  #filled(
    value: Record<string, unknown>,
    defaults: Record<string, unknown>,
  ): Record<string, unknown> {
    if (Object.keys(defaults).length === 0) return value;

    const filled = Object.entries(defaults).map(([name, found]) => [
      name,
      this.#isGiven(value, name)
        ? this.#filled(value[name] as Record<string, unknown>, found as Record<string, unknown>)
        : structuredClone(found),
    ]);
    // spread, so a name like `__proto__` stays an own property; the copy
    // keeps the prototype of what was given, which may be none.
    return Object.setPrototypeOf(
      { ...value, ...Object.fromEntries(filled) },
      Object.getPrototypeOf(value) as object | null,
    ) as Record<string, unknown>;
  }

  /**
   * The `properties` of `schema`, when it declares them as a map.
   */
  #properties(schema: JSONSchemaElement): ObjectElement | undefined {
    return isObjectElement(schema.properties) ? schema.properties : undefined;
  }

  /**
   * Whether `value` was given an input of that name: present, and not
   * `undefined`.
   */
  #isGiven(value: Record<string, unknown>, name: string): boolean {
    return Object.hasOwn(value, name) && value[name] !== undefined;
  }

  /**
   * Whether `value` is an object written as a literal or parsed from JSON or
   * YAML. Anything else an input can hold (an array, a `Date`, a `Blob`) is
   * left as given: it has no members a schema's `properties` describes.
   */
  #isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }
}

export default WorkflowInputsResolver;
