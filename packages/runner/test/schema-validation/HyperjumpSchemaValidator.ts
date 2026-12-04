import { assert } from 'chai';

import { InvalidSchemaError, SchemaDialect } from '../../src/index.ts';
import {
  HyperjumpSchemaValidator,
  type Hyperjump,
} from '../../src/schema-validation/hyperjump/index.ts';
import { loadHyperjump } from './hyperjump.ts';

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
  let hyperjump: Hyperjump;
  let validator: HyperjumpSchemaValidator;

  before(async function () {
    hyperjump = await loadHyperjump();
  });

  beforeEach(function () {
    validator = new HyperjumpSchemaValidator(hyperjump);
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
      assert.deepEqual(await validator.validate(false, { anything: 1 }, options), [
        { instanceLocation: '', keyword: 'false', message: 'the value fails "false"' },
      ]);
    });

    specify(
      'should report the member additionalProperties rejects, by that keyword',
      async function () {
        const closed = {
          type: 'object',
          additionalProperties: false,
          properties: { a: { type: 'string' } },
        };

        const violations = await validator.validate(closed, { a: 'x', b: 1 }, options);

        assert.deepEqual(violations, [
          {
            instanceLocation: '/b',
            keyword: 'additionalProperties',
            message: '"/b" fails "additionalProperties": false',
          },
        ]);
      },
    );

    specify('should report every member additionalProperties rejects', async function () {
      const closed = { type: 'object', additionalProperties: false, properties: { a: {} } };

      const violations = await validator.validate(closed, { a: 1, b: 2, c: 3 }, options);

      assert.deepEqual(
        violations.map(({ instanceLocation, keyword }) => [instanceLocation, keyword]),
        [
          ['/b', 'additionalProperties'],
          ['/c', 'additionalProperties'],
        ],
      );
    });

    specify(
      'should report a false property schema by properties, beside other failures',
      async function () {
        const violations = await validator.validate(
          { properties: { a: false, b: { type: 'string' } } },
          { a: 1, b: 2 },
          options,
        );

        assert.deepEqual(
          violations.map(({ instanceLocation, keyword }) => [instanceLocation, keyword]),
          [
            ['/a', 'properties'],
            ['/b', 'type'],
          ],
        );
      },
    );

    specify('should report a failed contains once, at the array', async function () {
      const violations = await validator.validate(
        { type: 'array', contains: { type: 'string' } },
        [1, 2],
        options,
      );

      assert.deepEqual(violations, [
        { instanceLocation: '', keyword: 'contains', message: 'the value fails "contains"' },
      ]);
    });

    specify('should locate a property name that propertyNames rejects', async function () {
      const violations = await validator.validate(
        { propertyNames: { pattern: '^a' } },
        { b: 1 },
        options,
      );

      assert.deepEqual(
        violations.map(({ instanceLocation, keyword }) => [instanceLocation, keyword]),
        [['/b', 'pattern']],
      );
    });

    specify('should report a failed anyOf once, not each of its branches', async function () {
      const violations = await validator.validate(
        { properties: { a: { anyOf: [{ type: 'string' }, { type: 'integer' }] } } },
        { a: true },
        options,
      );

      assert.deepEqual(violations, [
        { instanceLocation: '/a', keyword: 'anyOf', message: '"/a" fails "anyOf"' },
      ]);
    });

    specify(
      'should reject with InvalidSchemaError for a schema that is not valid',
      async function () {
        const error = await captureRejection(validator.validate({ type: 'nope' }, {}, options));

        assert.instanceOf(error, InvalidSchemaError);
        assert.match((error.cause as Error).message, /Invalid Schema/);
      },
    );

    specify('should fail on a relative reference without retrieving anything', async function () {
      const error = await captureRejection(
        validator.validate(
          { properties: { tenant: { $ref: './schemas/tenant.yaml#/Tenant' } } },
          { tenant: 'main' },
          options,
        ),
      );

      assert.instanceOf(error, InvalidSchemaError);
      // resolved against a URI of a scheme nothing can fetch
      assert.match((error.cause as Error).message, /Unable to load resource 'usearazzo:/);
    });

    specify('should reject with the library error for a value that is not JSON', async function () {
      const error = await captureRejection(
        validator.validate({ type: 'object' }, { when: new Date(0) }, options),
      );

      assert.isFalse(error instanceof InvalidSchemaError);
      assert.match(error.message, /Not a JSON compatible type/);
    });

    specify('should leave nothing in the library registry', async function () {
      const registered: string[] = [];
      const recording: Hyperjump = {
        ...hyperjump,
        registerSchema: (schema, uri, dialect) => {
          registered.push(uri);
          hyperjump.registerSchema(schema, uri, dialect);
        },
        unregisterSchema: (uri) => {
          registered.splice(registered.indexOf(uri), 1);
          hyperjump.unregisterSchema(uri);
        },
      };
      const recordingValidator = new HyperjumpSchemaValidator(recording);

      await recordingValidator.validate({ type: 'object' }, {}, options);
      await captureRejection(recordingValidator.validate({ type: 'nope' }, {}, options));

      assert.deepEqual(registered, []);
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

    specify('should say what a schema with a relative $id asks for', async function () {
      const violations = await validator.validate(
        { $id: 'inputs', type: 'object', required: ['a'] },
        {},
        options,
      );

      assert.strictEqual(violations[0].message, 'the value fails "required": missing "a"');
    });

    specify('should say what a subschema with its own $id asks for', async function () {
      const violations = await validator.validate(
        {
          properties: {
            a: { $id: 'https://example.com/embedded', type: 'integer' },
            b: { $id: 'nested/b', type: 'string' },
          },
        },
        { a: 'x', b: 1 },
        options,
      );

      assert.deepEqual(
        violations.map(({ message }) => message),
        ['"/a" fails "type": "integer"', '"/b" fails "type": "string"'],
      );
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

      assert.instanceOf(error, InvalidSchemaError);
      assert.match((error.cause as Error).message, /unknown dialect/);
    });
  });
});
