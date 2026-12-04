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

    specify('should hand over a bigint as a number', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(schema, { big: 10n }, 'w');

      assert.deepEqual(asked[0].value, { big: 10 });
    });

    specify('should hand over a hole in an array as null', async function () {
      const { validator, asked } = stubValidator();
      // eslint-disable-next-line no-sparse-arrays
      const list = ['a', , 'b'];

      await new WorkflowInputsValidator(validator).validate(schema, { list }, 'w');

      assert.deepEqual(asked[0].value, { list: ['a', null, 'b'] });
    });

    specify('should hand over a boxed primitive as the primitive', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(schema, { u: new String('u') }, 'w');

      assert.deepEqual(asked[0].value, { u: 'u' });
    });

    specify('should apply toJSON once, not to what it returns', async function () {
      const { validator, asked } = stubValidator();
      const inner = { toJSON: () => inner, a: 1 };
      const outer = { toJSON: () => inner };

      await new WorkflowInputsValidator(validator).validate(schema, { outer }, 'w');

      assert.deepEqual(asked[0].value, { outer: { a: 1 } });
    });

    specify('should leave out a member whose toJSON gives nothing', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(
        schema,
        { a: 1, gone: { toJSON: () => undefined } },
        'w',
      );

      assert.deepEqual(asked[0].value, { a: 1 });
    });

    specify('should hand over a Buffer as binary, not as its toJSON', async function () {
      const { validator, asked } = stubValidator();

      await new WorkflowInputsValidator(validator).validate(
        schema,
        { bytes: Buffer.from('x') },
        'w',
      );

      assert.deepEqual(asked[0].value, { bytes: '[binary]' });
    });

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

    specify('should say why each alternative of a violated choice fails', async function () {
      const { validator } = stubValidator([
        {
          instanceLocation: '/a',
          schemaLocations: ['#/properties/a/anyOf'],
          message: 'Expected the value to satisfy at least one of the following options',
          alternatives: [
            [
              {
                instanceLocation: '/a',
                schemaLocations: ['#/properties/a/anyOf/0/type'],
                message: 'Expected a string',
              },
            ],
            [
              {
                instanceLocation: '/a',
                schemaLocations: ['#/properties/a/anyOf/1/type'],
                message: 'Expected an integer',
              },
              {
                instanceLocation: '/a/b',
                schemaLocations: ['#/properties/a/anyOf/1/required'],
                message: 'Missing required property: c',
              },
            ],
          ],
        },
      ]);

      const error = await captureError(
        new WorkflowInputsValidator(validator).validate(schema, {}, 'w'),
      );

      assert.include(
        (error as InvalidInputsError).message,
        '"/a": Expected the value to satisfy at least one of the following options: ' +
          '(Expected a string) | (Expected an integer, "/a/b": Missing required property: c)',
      );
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
