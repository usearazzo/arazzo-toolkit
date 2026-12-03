import { toValue } from '@speclynx/apidom-core';
import { isObjectElement, type Element, type MemberElement } from '@speclynx/apidom-datamodel';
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
 *   schema's own `default` wins over its members', a later member over an
 *   earlier one;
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
 * `default` behind a reference is found. A reference back into a schema it is
 * already inside is cut there by the normalizer, so in a schema that refers to
 * itself the defaults are filled in down to where it repeats, and a `default`
 * written beside such a reference is lost with it. Neither the schema nor the
 * given inputs are changed: an object that was given is copied only when a
 * default is filled into it.
 * @public
 */
class WorkflowInputsResolver {
  /**
   * Returns `inputs` with the defaults of `schema` filled in, and those
   * defaults on their own. A workflow without an `inputs` schema, or with one
   * that is not an object, gets its inputs back as given.
   */
  resolve(schema: unknown, inputs: Record<string, unknown>): ResolvedWorkflowInputs {
    return this.#withDefaults(this.#applicable(schema), inputs);
  }

  /**
   * The schemas that always apply to a value `schema` describes, the one
   * whose keywords win first: `schema` itself, then the members of its
   * `allOf` from the last to the first, each before its own.
   *
   * The schema is traversed in document order, into `allOf` only, and every
   * schema left is collected. One collected again moves to the end, so the
   * collection ends with the schema whose keywords win, and is returned from
   * that end.
   *
   * A dereferenced schema shares structure: a schema referenced in two places
   * is one subtree under two parents. The traversal walks such a subtree once
   * (`skipVisited`), or the walk would double with every level that repeats
   * its members. Where it meets the subtree again, the schemas the subtree
   * produced are collected again from `produced`, which moves them to that
   * later place: the one that counts for a schema that is a member twice.
   */
  #applicable(schema: unknown): JSONSchemaElement[] {
    if (!isJSONSchemaElement(schema)) return [];

    const collected = new Set<JSONSchemaElement>();
    const produced = new WeakMap<Element, JSONSchemaElement[]>();
    // one per node being walked, holding what its subtree has produced so far
    const walking: Set<JSONSchemaElement>[] = [];

    const collect = (found: JSONSchemaElement): void => {
      for (const schemas of [collected, ...walking]) {
        schemas.delete(found);
        schemas.add(found);
      }
    };
    const enter = (path: Path<Element>): void => {
      const again = produced.get(path.node);
      if (again === undefined) walking.push(new Set());
      else again.forEach(collect);
    };
    const leave = (path: Path<Element>): void => {
      if (produced.has(path.node)) return;
      if (isJSONSchemaElement(path.node)) collect(path.node);
      produced.set(path.node, [...(walking.pop() as Set<JSONSchemaElement>)]);
    };
    const isAllOf = (member: MemberElement): boolean => toValue(member.key) === 'allOf';

    traverse(
      schema,
      {
        // a schema written in the Arazzo document, or referenced from an
        // OpenAPI 2.0 or 3.0 one
        JSONSchemaElement: { enter, leave },
        // a schema referenced from an OpenAPI 3.1 document
        SchemaElement: { enter, leave },
        // the members of `allOf`
        ArrayElement: { enter, leave },
        MemberElement: {
          // every other keyword either describes a different value
          // (`properties`, `items`) or applies only to some values (`oneOf`,
          // `anyOf`, `if`)
          enter(path: Path<MemberElement>): void {
            if (isAllOf(path.node)) enter(path);
            else path.skip();
          },
          leave(path: Path<MemberElement>): void {
            if (isAllOf(path.node)) leave(path);
          },
        },
      },
      { skipVisited: 'enter-only' },
    );

    return [...collected].reverse();
  }

  /**
   * Fills the defaults `schemas` declare into `value`. `schemas` come as
   * {@link WorkflowInputsResolver.#applicable} orders them, so for each name
   * the first schema that carries a `default` is the one that wins.
   *
   * `filling` holds the given objects being filled, and leaves one that
   * contains itself as it is where it repeats.
   */
  #withDefaults(
    schemas: JSONSchemaElement[],
    value: Record<string, unknown>,
    filling: Set<object> = new Set(),
  ): ResolvedWorkflowInputs {
    if (filling.has(value)) return { inputs: value, defaults: {} };
    filling.add(value);

    const properties = new Map<string, JSONSchemaElement[]>();
    for (const schema of schemas) {
      if (!isObjectElement(schema.properties)) continue;
      schema.properties.forEach((property, key) => {
        const name = toValue(key) as string;
        const declared = properties.get(name) ?? [];
        declared.push(...this.#applicable(property));
        properties.set(name, declared);
      });
    }

    const inputs = { ...value };
    const defaults: Record<string, unknown> = {};
    for (const [name, propertySchemas] of properties) {
      const given = Object.hasOwn(value, name) ? value[name] : undefined;
      if (given === undefined) {
        const withDefault = propertySchemas.find((schema) => schema.default !== undefined);
        if (withDefault === undefined) continue;
        // read twice: each gets a value of its own, so changing one does not
        // change the other.
        this.#define(inputs, name, toValue(withDefault.default));
        this.#define(defaults, name, toValue(withDefault.default));
      } else if (this.#isPlainObject(given)) {
        const member = this.#withDefaults(propertySchemas, given, filling);
        // an object nothing was filled into stays the one that was given.
        if (Object.keys(member.defaults).length === 0) continue;
        this.#define(inputs, name, member.inputs);
        this.#define(defaults, name, member.defaults);
      }
    }

    filling.delete(value);
    return { inputs, defaults };
  }

  /**
   * Sets `target[name]` as an own property. Defined rather than assigned: a
   * name like `__proto__` hits the Object.prototype accessor on bracket
   * assignment, so no own property would be created.
   */
  #define(target: Record<string, unknown>, name: string, value: unknown): void {
    Object.defineProperty(target, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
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
