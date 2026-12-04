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
 * JSON form is what `JSON.stringify` writes, with two exceptions:
 *
 * - binary data (a `Blob`, a `File`, an `ArrayBuffer` or a view of one, a
 *   `Buffer` too) is shown as the string `[binary]`, without being read;
 * - a `bigint` is shown as a number.
 *
 * Any string keyword of the schema (`pattern`, `minLength`, ...) is checked
 * against that placeholder, so only `type` is meaningful for a binary input.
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
        .map((violation) => this.#describe(violation, ''))
        .join('; ')}`,
      { workflowId, violations },
    );
  }

  #describe(violation: SchemaViolation, parentLocation: string): string {
    const { instanceLocation, message, alternatives } = violation;
    const located =
      instanceLocation === parentLocation ? message : `"${instanceLocation}": ${message}`;
    if (alternatives === undefined || alternatives.length === 0) return located;

    // the message of a choice ends "...of the following options"
    return `${located}: ${alternatives
      .map(
        (alternative) =>
          `(${alternative.map((inner) => this.#describe(inner, instanceLocation)).join(', ')})`,
      )
      .join(' | ')}`;
  }

  #jsonForm(value: unknown): unknown {
    // `this[key]` is the value before its `toJSON`, so a `Buffer` is still
    // recognised as binary
    const replacer = function (this: unknown, key: string, current: unknown): unknown {
      const original = (this as Record<string, unknown>)[key];
      if (
        original instanceof Blob ||
        original instanceof ArrayBuffer ||
        ArrayBuffer.isView(original)
      ) {
        return '[binary]';
      }
      if (typeof current === 'bigint') return Number(current);
      return current;
    };
    const written = JSON.stringify(value, replacer);
    return written === undefined ? undefined : JSON.parse(written);
  }
}

export default WorkflowInputsValidator;
