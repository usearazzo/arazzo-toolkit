import { toValue } from '@speclynx/apidom-core';
import { isElement } from '@speclynx/apidom-datamodel';

import ExecutionError from '../errors/ExecutionError.ts';
import InvalidInputsError from '../errors/InvalidInputsError.ts';
import InvalidSchemaError from '../errors/InvalidSchemaError.ts';
import { SchemaDialect, type SchemaValidator, type SchemaViolation } from './SchemaValidator.ts';

/**
 * Validates the inputs a workflow is entered with against its `inputs`
 * schema, with the {@link SchemaValidator} it is constructed with.
 *
 * The schema validator is handed the schema as the workflow normalizer left
 * it, dereferenced, as a plain value, and the inputs in their JSON form: a
 * JSON Schema describes JSON values, and inputs may hold more than that. The
 * JSON form is what `JSON.stringify` would write, without the writing:
 *
 * - a member that is `undefined`, a function or a symbol is left out, and is
 *   `null` as an array item: an input that resolves to nothing is not given;
 * - a value with a `toJSON` method, a `Date` above all, is shown as that
 *   method gives it;
 * - any other object is shown as its own enumerable members.
 *
 * With one exception: binary data (a `Blob`, a `File`, an `ArrayBuffer` or a
 * view of one) is shown as the string `[binary]`, without being read. A
 * schema can say it is a string, and nothing about its content can be
 * checked.
 *
 * The inputs themselves are not changed.
 * @public
 */
class WorkflowInputsValidator {
  readonly #schemaValidator: SchemaValidator;

  constructor(schemaValidator: SchemaValidator) {
    this.#schemaValidator = schemaValidator;
  }

  /**
   * Resolves when `inputs` satisfy `schema`, the `inputs` schema of workflow
   * `workflowId`, or when the workflow has none. Rejects with:
   *
   * - {@link InvalidInputsError}, with every violation, when they fail it;
   * - `ExecutionError.InvalidInputsSchema` when the schema validator cannot
   *   use the schema, i.e. rejects with {@link InvalidSchemaError};
   * - anything else the schema validator rejects with, as it is: that is its
   *   own failure.
   */
  async validate(
    schema: unknown,
    inputs: Record<string, unknown>,
    workflowId: string,
  ): Promise<void> {
    if (!isElement(schema)) return;

    let violations: readonly SchemaViolation[];
    try {
      violations = await this.#schemaValidator.validate(toValue(schema), this.#jsonForm(inputs), {
        dialect: SchemaDialect.JSONSchema202012,
      });
    } catch (error: unknown) {
      if (!(error instanceof InvalidSchemaError)) throw error;
      throw new ExecutionError(
        `the "inputs" schema of workflow "${workflowId}" cannot be used to validate its inputs`,
        { workflowId, reason: ExecutionError.InvalidInputsSchema, cause: error },
      );
    }
    if (violations.length === 0) return;

    throw new InvalidInputsError(
      `the inputs of workflow "${workflowId}" fail its "inputs" schema: ${violations
        .map(({ instanceLocation, message }) =>
          instanceLocation === '' ? message : `"${instanceLocation}": ${message}`,
        )
        .join('; ')}`,
      { workflowId, violations },
    );
  }

  #jsonForm(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => (this.#isLeftOut(item) ? null : this.#jsonForm(item)));
    }
    if (typeof value !== 'object' || value === null) return value;
    if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return '[binary]';
    }
    if ('toJSON' in value && typeof value.toJSON === 'function') {
      return this.#jsonForm((value as { toJSON(): unknown }).toJSON());
    }

    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => !this.#isLeftOut(member))
        .map(([name, member]) => [name, this.#jsonForm(member)]),
    );
  }

  #isLeftOut(value: unknown): boolean {
    return value === undefined || typeof value === 'function' || typeof value === 'symbol';
  }
}

export default WorkflowInputsValidator;
