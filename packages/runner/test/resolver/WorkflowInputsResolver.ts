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
      assert.deepEqual(resolver.resolve(undefined, { a: 1 }), { inputs: { a: 1 }, defaults: {} });
    });

    specify('should return the inputs as given for a boolean schema', function () {
      assert.deepEqual(resolver.resolve(refractJSONSchema(true), { a: 1 }), {
        inputs: { a: 1 },
        defaults: {},
      });
    });

    specify('should fill in a default and keep what was given', function () {
      const schema = refractJSONSchema({
        properties: { a: { default: 1 }, b: { default: 2 }, c: {} },
      });

      const { inputs } = resolver.resolve(schema, { b: 'given', d: true });

      assert.deepEqual(inputs, { b: 'given', d: true, a: 1 });
    });

    specify('should report only the defaults it filled in', function () {
      const schema = refractJSONSchema({
        properties: { a: { default: 1 }, b: { default: 2 }, c: {} },
      });

      const { defaults } = resolver.resolve(schema, { b: 'given', d: true });

      assert.deepEqual(defaults, { a: 1 });
    });

    specify('should report a default filled into a given object under its name', function () {
      const schema = refractJSONSchema({
        properties: {
          paging: { properties: { limit: { default: 10 }, offset: { default: 0 } } },
          filter: { properties: { status: { default: 'available' } } },
        },
      });

      const { inputs, defaults } = resolver.resolve(schema, {
        paging: { limit: 5 },
        filter: { status: 'sold' },
      });

      assert.deepEqual(inputs, { paging: { limit: 5, offset: 0 }, filter: { status: 'sold' } });
      // nothing was filled into `filter`, so it is not reported.
      assert.deepEqual(defaults, { paging: { offset: 0 } });
    });

    specify('should give each run its own copy of an object default', function () {
      const schema = refractJSONSchema({ properties: { a: { default: { list: [1] } } } });

      const first = resolver.resolve(schema, {});
      const second = resolver.resolve(schema, {});

      assert.deepEqual(first.inputs.a, { list: [1] });
      assert.notStrictEqual(first.inputs.a, second.inputs.a);
    });

    specify('should not share an object default between inputs and defaults', function () {
      const schema = refractJSONSchema({ properties: { a: { default: { list: [1] } } } });

      const { inputs, defaults } = resolver.resolve(schema, {});

      assert.deepEqual(defaults.a, { list: [1] });
      assert.notStrictEqual(inputs.a, defaults.a);
    });

    specify('should fill in a default of null or false', function () {
      const schema = refractJSONSchema({
        properties: { a: { default: null }, b: { default: false } },
      });

      const { inputs, defaults } = resolver.resolve(schema, {});

      assert.deepEqual(inputs, { a: null, b: false });
      assert.deepEqual(defaults, { a: null, b: false });
    });

    specify('should leave a given value that is not a plain object as it is', function () {
      const schema = refractJSONSchema({
        properties: { when: { properties: { zone: { default: 'UTC' } } }, list: { default: [] } },
      });
      const when = new Date(0);
      const list = [1];

      const { inputs, defaults } = resolver.resolve(schema, { when, list });

      assert.strictEqual(inputs.when, when);
      assert.strictEqual(inputs.list, list);
      assert.deepEqual(defaults, {});
    });

    specify('should create an own property for an input named __proto__', function () {
      const schema = refractJSONSchema(
        JSON.parse('{"properties":{"__proto__":{"default":"value"}}}'),
      );

      const { inputs, defaults } = resolver.resolve(schema, {});

      assert.isTrue(Object.hasOwn(inputs, '__proto__'));
      assert.strictEqual(Object.getPrototypeOf(inputs), Object.prototype);
      assert.isTrue(Object.hasOwn(defaults, '__proto__'));
      assert.strictEqual(Object.getPrototypeOf(defaults), Object.prototype);
    });

    specify('should end on a schema that is its own allOf member', function () {
      // what a normalizer that keeps circular references leaves behind.
      const schema = refractJSONSchema({ allOf: [], properties: { a: { default: 1 } } });
      (schema.get('allOf') as ArrayElement).push(schema);

      assert.deepEqual(resolver.resolve(schema, {}).inputs, { a: 1 });
    });

    specify('should ignore an allOf or properties that is not well formed', function () {
      const schema = refractJSONSchema({ allOf: 'nope', properties: ['nope'] });

      assert.deepEqual(resolver.resolve(schema, { a: 1 }), { inputs: { a: 1 }, defaults: {} });
    });
  });
});
