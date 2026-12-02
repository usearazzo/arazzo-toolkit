import { assert } from 'chai';
import type { ArrayElement } from '@speclynx/apidom-datamodel';
import { refractJSONSchema } from '@speclynx/apidom-ns-arazzo-1';

import { WorkflowInputsResolver } from '../../src/index.ts';

describe('WorkflowInputsResolver', function () {
  let resolver: WorkflowInputsResolver;

  beforeEach(function () {
    resolver = new WorkflowInputsResolver();
  });

  context('resolve', function () {
    specify('should return the inputs as given without a schema', function () {
      assert.deepEqual(resolver.resolve(undefined, { a: 1 }), { a: 1 });
    });

    specify('should return the inputs as given for a boolean schema', function () {
      assert.deepEqual(resolver.resolve(refractJSONSchema(true), { a: 1 }), { a: 1 });
    });

    specify('should fill in a default and keep what was given', function () {
      const schema = refractJSONSchema({
        properties: { a: { default: 1 }, b: { default: 2 }, c: {} },
      });

      assert.deepEqual(resolver.resolve(schema, { b: 'given', d: true }), {
        b: 'given',
        d: true,
        a: 1,
      });
    });

    specify('should give each run its own copy of an object default', function () {
      const schema = refractJSONSchema({ properties: { a: { default: { list: [1] } } } });

      const first = resolver.resolve(schema, {});
      const second = resolver.resolve(schema, {});

      assert.deepEqual(first.a, { list: [1] });
      assert.notStrictEqual(first.a, second.a);
    });

    specify('should fill in a default of null or false', function () {
      const schema = refractJSONSchema({
        properties: { a: { default: null }, b: { default: false } },
      });

      assert.deepEqual(resolver.resolve(schema, {}), { a: null, b: false });
    });

    specify('should leave a given value that is not a plain object as it is', function () {
      const schema = refractJSONSchema({
        properties: { when: { properties: { zone: { default: 'UTC' } } }, list: { default: [] } },
      });
      const when = new Date(0);
      const list = [1];

      const result = resolver.resolve(schema, { when, list });

      assert.strictEqual(result.when, when);
      assert.strictEqual(result.list, list);
    });

    specify('should create an own property for an input named __proto__', function () {
      const schema = refractJSONSchema(
        JSON.parse('{"properties":{"__proto__":{"default":"value"}}}'),
      );

      const result = resolver.resolve(schema, {});

      assert.isTrue(Object.hasOwn(result, '__proto__'));
      assert.strictEqual(Object.getPrototypeOf(result), Object.prototype);
    });

    specify('should end on a schema that is its own allOf member', function () {
      // what a normalizer that keeps circular references leaves behind.
      const schema = refractJSONSchema({ allOf: [], properties: { a: { default: 1 } } });
      (schema.get('allOf') as ArrayElement).push(schema);

      assert.deepEqual(resolver.resolve(schema, {}), { a: 1 });
    });

    specify('should ignore an allOf or properties that is not well formed', function () {
      const schema = refractJSONSchema({ allOf: 'nope', properties: ['nope'] });

      assert.deepEqual(resolver.resolve(schema, { a: 1 }), { a: 1 });
    });
  });
});
