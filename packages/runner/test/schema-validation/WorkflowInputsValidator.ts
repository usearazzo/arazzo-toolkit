import { assert } from 'chai';
import { refractJSONSchema } from '@speclynx/apidom-ns-arazzo-1';

import {
  ExecutionError,
  InvalidInputsError,
  InvalidSchemaError,
  SchemaDialect,
  type SchemaValidationOptions,
  type SchemaValidator,
  type SchemaViolation,
  WorkflowInputsValidator,
} from '../../src/index.ts';

interface Asked {
  readonly schema: unknown;
  readonly value: unknown;
  readonly options: SchemaValidationOptions;
}

/**
 * A schema validator that records what it is asked and answers with
 * `violations`, or rejects with `failure` when one is given.
 */
const stubValidator = (
  violations: readonly SchemaViolation[] = [],
  failure: Error | null = null,
): { validator: SchemaValidator; asked: Asked[] } => {
  const asked: Asked[] = [];
  const validator: SchemaValidator = {
    validate(schema, value, options) {
      asked.push({ schema, value, options });
      return failure === null ? Promise.resolve(violations) : Promise.reject(failure);
    },
  };
  return { validator, asked };
};

const captureError = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return assert.fail('expected the promise to reject');
};

describe('WorkflowInputsValidator', function () {
  const schema = refractJSONSchema({ type: 'object', required: ['a'] });

  context('validate', function () {
    specify('should not ask the schema validator without a schema', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(undefined, { a: 1 }, 'w');

      assert.lengthOf(asked, 0);
    });

    specify('should hand over the schema as a plain value, under 2020-12', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(schema, { a: 1 }, 'w');

      assert.deepEqual(asked[0].schema, { type: 'object', required: ['a'] });
      assert.deepEqual(asked[0].options, { dialect: SchemaDialect.JSONSchema202012 });
    });

    specify(
      'should hand over the JSON form of the inputs and leave them as they are',
      async function () {
        const { validator, asked } = stubValidator();
        const inputs = {
          when: new Date(0),
          file: new Blob(['x']),
          bytes: new Uint8Array(2),
          missing: undefined,
          list: ['a', undefined],
          set: new Set(['a']),
        };
        const given = { ...inputs };

        await new WorkflowInputsValidator(validator).validate(schema, inputs, 'w');

        assert.deepEqual(asked[0].value, {
          when: '1970-01-01T00:00:00.000Z',
          file: '[binary]',
          bytes: '[binary]',
          list: ['a', null],
          set: {},
        });
        assert.deepEqual(inputs, given);
      },
    );

    specify('should reject with InvalidInputsError carrying every violation', async function () {
      const violations = [
        { instanceLocation: '', schemaLocations: ['#/required'], message: 'first' },
        { instanceLocation: '/b', schemaLocations: ['#/properties/b/type'], message: 'second' },
      ];
      const { validator } = stubValidator(violations);

      const error = await captureError(
        new WorkflowInputsValidator(validator).validate(schema, {}, 'w'),
      );

      assert.instanceOf(error, InvalidInputsError);
      assert.strictEqual((error as InvalidInputsError).workflowId, 'w');
      assert.deepEqual((error as InvalidInputsError).violations, violations);
      assert.match((error as InvalidInputsError).message, /first; "\/b": second/);
    });

    specify('should turn an InvalidSchemaError into an ExecutionError', async function () {
      const cause = new InvalidSchemaError('no');
      const { validator } = stubValidator([], cause);

      const error = await captureError(
        new WorkflowInputsValidator(validator).validate(schema, {}, 'w'),
      );

      assert.instanceOf(error, ExecutionError);
      assert.strictEqual((error as ExecutionError).reason, 'invalid-inputs-schema');
      assert.strictEqual((error as ExecutionError).cause, cause);
    });

    specify('should let any other failure of the schema validator through', async function () {
      const failure = new Error('broken');
      const { validator } = stubValidator([], failure);

      const error = await captureError(
        new WorkflowInputsValidator(validator).validate(schema, {}, 'w'),
      );

      assert.strictEqual(error, failure);
    });
  });
});
