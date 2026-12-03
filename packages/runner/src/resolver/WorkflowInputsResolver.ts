import { toValue } from '@speclynx/apidom-core';
import { isArrayElement, isObjectElement, type ObjectElement } from '@speclynx/apidom-datamodel';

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
 * itself the defaults are filled in down to where it repeats. Neither the
 * schema nor the given inputs are changed.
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
   * The schemas that always apply to a value `schema` describes: the members
   * of its `allOf`, flattened and in order, then `schema` itself. So the last
   * one that carries a keyword is the one that wins.
   *
   * `path` holds the schemas being walked, and stops at one that is its own
   * member: a normalizer configured to keep circular references leaves a
   * schema that refers to itself as a cycle of elements. Only the path, not
   * every schema met: one that is a member in two places applies in both, and
   * its later place is the one that counts.
   */
  #applicable(schema: unknown, path: Set<ObjectElement> = new Set()): ObjectElement[] {
    if (!isObjectElement(schema) || path.has(schema)) return [];
    path.add(schema);
    const allOf = schema.get('allOf');
    const members = isArrayElement(allOf)
      ? [...allOf].flatMap((member) => this.#applicable(member, path))
      : [];
    path.delete(schema);
    return [...members, schema];
  }

  #withDefaults(schemas: ObjectElement[], value: Record<string, unknown>): ResolvedWorkflowInputs {
    const properties = new Map<string, ObjectElement[]>();
    for (const schema of schemas) {
      const declared = schema.get('properties');
      if (!isObjectElement(declared)) continue;
      declared.forEach((property, key) => {
        const name = toValue(key) as string;
        properties.set(name, [...(properties.get(name) ?? []), ...this.#applicable(property)]);
      });
    }

    const inputs = { ...value };
    const defaults: Record<string, unknown> = {};
    for (const [name, propertySchemas] of properties) {
      const given = Object.hasOwn(value, name) ? value[name] : undefined;
      if (given === undefined) {
        const withDefault = propertySchemas.findLast((schema) => schema.hasKey('default'));
        if (withDefault === undefined) continue;
        // read twice: each gets a value of its own, so changing one does not
        // change the other.
        this.#define(inputs, name, toValue(withDefault.get('default')));
        this.#define(defaults, name, toValue(withDefault.get('default')));
      } else if (this.#isPlainObject(given)) {
        const member = this.#withDefaults(propertySchemas, given);
        this.#define(inputs, name, member.inputs);
        if (Object.keys(member.defaults).length > 0) {
          this.#define(defaults, name, member.defaults);
        }
      }
    }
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
