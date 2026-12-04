import { assert } from 'chai';

import { SchemaDialect } from '../../src/index.ts';
import { HyperjumpSchemaValidator } from '../../src/schema-validation/hyperjump/index.ts';

const options = { dialect: SchemaDialect.JSONSchema202012 };

const captureRejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  return assert.fail('expected promise to reject, but it resolved');
};

describe('HyperjumpSchemaValidator', function () {
  let validator: HyperjumpSchemaValidator;

  beforeEach(function () {
    validator = new HyperjumpSchemaValidator();
  });

  const schema = {
    type: 'object',
    required: ['username', 'password'],
    properties: {
      username: { type: 'string' },
      paging: { type: 'object', properties: { limit: { type: 'integer', minimum: 1 } } },
      when: { type: 'string', format: 'date-time' },
    },
  };

  context('validate', function () {
    specify('should resolve with no violations for a value that passes', async function () {
      const violations = await validator.validate(
        schema,
        { username: 'u', password: 'p' },
        options,
      );

      assert.deepEqual(violations, []);
    });

    specify('should name the inputs that are missing, not every required one', async function () {
      const violations = await validator.validate(schema, { username: 'u' }, options);

      assert.deepEqual(violations, [
        {
          instanceLocation: '',
          keyword: 'required',
          message: 'the value fails "required": missing "password"',
        },
      ]);
    });

    specify('should report every violation, each at the keyword that fails', async function () {
      const violations = await validator.validate(schema, { username: 42 }, options);

      assert.deepEqual(
        violations.map(({ instanceLocation, keyword }) => [instanceLocation, keyword]),
        [
          ['', 'required'],
          ['/username', 'type'],
        ],
      );
    });

    specify('should locate a violation inside a nested value', async function () {
      const violations = await validator.validate(
        schema,
        { username: 'u', password: 'p', paging: { limit: 0 } },
        options,
      );

      assert.deepEqual(violations, [
        {
          instanceLocation: '/paging/limit',
          keyword: 'minimum',
          message: '"/paging/limit" fails "minimum": 1',
        },
      ]);
    });

    specify('should say what the schema asks for, never the value', async function () {
      const violations = await validator.validate(
        schema,
        { username: 'u', password: 'p', paging: { limit: 's3cret' } },
        options,
      );

      assert.strictEqual(violations[0].message, '"/paging/limit" fails "type": "integer"');
      assert.notInclude(JSON.stringify(violations), 's3cret');
    });

    specify('should not enforce format', async function () {
      const violations = await validator.validate(
        schema,
        { username: 'u', password: 'p', when: 'yesterday' },
        options,
      );

      assert.deepEqual(violations, []);
    });

    specify('should validate against a boolean schema', async function () {
      assert.deepEqual(await validator.validate(true, { anything: 1 }, options), []);
      assert.lengthOf(await validator.validate(false, { anything: 1 }, options), 1);
    });

    specify('should reject for a schema that is not valid', async function () {
      const error = await captureRejection(validator.validate({ type: 'nope' }, {}, options));

      assert.match(error.message, /Invalid Schema/);
    });

    specify('should validate schemas that share an $id independently', async function () {
      const first = { $id: 'https://example.com/shared', type: 'object', required: ['a'] };
      const second = { $id: 'https://example.com/shared', type: 'object', required: ['b'] };

      const [firstViolations, secondViolations] = await Promise.all([
        validator.validate(first, {}, options),
        validator.validate(second, {}, options),
      ]);

      assert.strictEqual(firstViolations[0].message, 'the value fails "required": missing "a"');
      assert.strictEqual(secondViolations[0].message, 'the value fails "required": missing "b"');
    });

    specify('should accept the same schema again after it rejected', async function () {
      await captureRejection(validator.validate({ type: 'nope' }, {}, options));

      assert.deepEqual(await validator.validate({ type: 'object' }, {}, options), []);
    });

    specify('should reject for a schema that declares a dialect not loaded', async function () {
      const error = await captureRejection(
        validator.validate(
          { $schema: 'http://json-schema.org/draft-07/schema#', type: 'string' },
          1,
          options,
        ),
      );

      assert.match(error.message, /unknown dialect/);
    });
  });
});
