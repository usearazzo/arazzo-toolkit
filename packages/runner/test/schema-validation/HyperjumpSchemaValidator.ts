import { assert } from 'chai';

import { InvalidSchemaError, SchemaDialect } from '../../src/index.ts';
import {
  HyperjumpSchemaValidator,
  type Hyperjump,
  type HyperjumpErrors,
} from '../../src/schema-validation/hyperjump/index.ts';
import { loadHyperjump, loadHyperjumpErrors } from './hyperjump.ts';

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
  let hyperjumpErrors: HyperjumpErrors;
  let validator: HyperjumpSchemaValidator;

  before(async function () {
    hyperjump = await loadHyperjump();
    hyperjumpErrors = await loadHyperjumpErrors();
  });

  beforeEach(function () {
    validator = new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors);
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
          schemaLocations: ['#/required'],
          message: 'Missing required property: password',
        },
      ]);
    });

    specify('should still give a verdict without Set.prototype.intersection', async function () {
      const descriptor = Object.getOwnPropertyDescriptor(Set.prototype, 'intersection')!;
      Reflect.deleteProperty(Set.prototype, 'intersection');
      try {
        const passing = { username: 'u', password: 'p' };

        assert.deepEqual(await validator.validate(schema, passing, options), []);
        assert.deepEqual(await validator.validate(schema, { username: 'u' }, options), [
          {
            instanceLocation: '',
            schemaLocations: ['#/required'],
            message: 'Missing required property: password',
          },
        ]);
        // the one reason worded with the method
        assert.deepEqual(await validator.validate(schema, { username: 42 }, options), [
          {
            instanceLocation: '',
            schemaLocations: ['#'],
            message:
              'The value fails the schema (Set.prototype.intersection, in Node.js since 22, is needed to say why)',
          },
        ]);
      } finally {
        Object.defineProperty(Set.prototype, 'intersection', descriptor);
      }
    });

    specify('should report every violation, each where the schema fails', async function () {
      const violations = await validator.validate(schema, { username: 42 }, options);

      assert.sameDeepMembers(
        violations.map(({ instanceLocation, schemaLocations }) => [
          instanceLocation,
          schemaLocations,
        ]),
        [
          ['', ['#/required']],
          ['/username', ['#/properties/username/type']],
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
          schemaLocations: ['#/properties/paging/properties/limit/minimum'],
          message: 'Expected a number greater than or equal to 1',
        },
      ]);
    });

    specify('should say what the schema asks for, never the value', async function () {
      const secret = { type: 'string', minLength: 20, pattern: '^a', enum: ['x'], const: 'x' };

      const violations = await validator.validate(
        { properties: { limit: { type: 'integer' }, token: secret }, uniqueItems: true },
        { limit: 's3cret', token: 's3cret' },
        options,
      );

      assert.isNotEmpty(violations);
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
        { instanceLocation: '', schemaLocations: ['#'], message: 'A value is not allowed here' },
      ]);
    });

    specify('should report a failure the errors library has no words for', async function () {
      const violations = await validator.validate(
        { type: 'object', propertyNames: false },
        { anything: 1 },
        options,
      );

      assert.isNotEmpty(violations);
    });

    specify('should report every member additionalProperties rejects', async function () {
      const closed = { type: 'object', additionalProperties: false, properties: { a: {} } };

      const violations = await validator.validate(closed, { a: 1, b: 2, c: 3 }, options);

      assert.deepEqual(
        violations.map(({ instanceLocation, schemaLocations }) => [
          instanceLocation,
          schemaLocations,
        ]),
        [
          ['/b', ['#/additionalProperties']],
          ['/c', ['#/additionalProperties']],
        ],
      );
    });

    specify('should report a false property schema beside other failures', async function () {
      const violations = await validator.validate(
        { properties: { a: false, b: { type: 'string' } } },
        { a: 1, b: 2 },
        options,
      );

      assert.sameDeepMembers(
        violations.map(({ instanceLocation, schemaLocations }) => [
          instanceLocation,
          schemaLocations,
        ]),
        [
          ['/a', ['#/properties/a']],
          ['/b', ['#/properties/b/type']],
        ],
      );
    });

    specify(
      'should report one violation for what several keywords ask together',
      async function () {
        const violations = await validator.validate(
          { allOf: [{ required: ['a'] }, { required: ['b'] }] },
          {},
          options,
        );

        assert.deepEqual(violations, [
          {
            instanceLocation: '',
            schemaLocations: ['#/allOf/0/required', '#/allOf/1/required'],
            message: 'Missing required properties: a and b',
          },
        ]);
      },
    );

    specify('should report a failed contains once, at the array', async function () {
      const violations = await validator.validate(
        { type: 'array', contains: { type: 'string' } },
        [1, 2],
        options,
      );

      assert.lengthOf(violations, 1);
      assert.strictEqual(violations[0].instanceLocation, '');
      assert.deepEqual(violations[0].schemaLocations, ['#/contains']);
    });

    specify('should locate a property name that propertyNames rejects', async function () {
      const violations = await validator.validate(
        { propertyNames: { pattern: '^a' } },
        { b: 1 },
        options,
      );

      assert.deepEqual(
        violations.map(({ instanceLocation, schemaLocations }) => [
          instanceLocation,
          schemaLocations,
        ]),
        [['/b', ['#/propertyNames/pattern']]],
      );
    });

    specify(
      'should report a failed anyOf once, with why each alternative fails',
      async function () {
        const violations = await validator.validate(
          { properties: { a: { anyOf: [{ type: 'string' }, { type: 'integer' }] } } },
          { a: true },
          options,
        );

        assert.lengthOf(violations, 1);
        assert.strictEqual(violations[0].instanceLocation, '/a');
        assert.deepEqual(violations[0].schemaLocations, ['#/properties/a/anyOf']);
        assert.deepEqual(
          violations[0].alternatives?.map((alternative) =>
            alternative.map(({ schemaLocations, message }) => [schemaLocations, message]),
          ),
          [
            [[['#/properties/a/anyOf/0/type'], 'Expected a string']],
            [[['#/properties/a/anyOf/1/type'], 'Expected an integer']],
          ],
        );
      },
    );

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

    specify('should let a module that is not the library fail as it is', async function () {
      const error = await captureRejection(
        new HyperjumpSchemaValidator({} as never, hyperjumpErrors).validate({}, {}, options),
      );

      assert.instanceOf(error, TypeError);
      assert.isFalse(error instanceof InvalidSchemaError);
      // the error of the missing registerSchema, not of a missing unregisterSchema
      assert.match(error.message, /\bregisterSchema is not a function/);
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
      const recordingValidator = new HyperjumpSchemaValidator(recording, hyperjumpErrors);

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

      assert.strictEqual(firstViolations[0].message, 'Missing required property: a');
      assert.strictEqual(secondViolations[0].message, 'Missing required property: b');
    });

    specify(
      'should locate a keyword of a schema with a relative $id by that $id',
      async function () {
        const violations = await validator.validate(
          { $id: 'inputs', type: 'object', required: ['a'] },
          {},
          options,
        );

        assert.deepEqual(violations, [
          {
            instanceLocation: '',
            schemaLocations: ['inputs#/required'],
            message: 'Missing required property: a',
          },
        ]);
      },
    );

    specify(
      'should locate a keyword of a subschema with its own $id by that $id',
      async function () {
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

        assert.sameDeepMembers(
          violations.map(({ schemaLocations, message }) => [schemaLocations, message]),
          [
            [['https://example.com/embedded#/type'], 'Expected an integer'],
            [['nested/b#/type'], 'Expected a string'],
          ],
        );
      },
    );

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
