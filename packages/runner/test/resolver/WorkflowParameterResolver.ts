import { assert } from 'chai';
import { StepParametersElement, refractParameter } from '@speclynx/apidom-ns-arazzo-1';

import {
  WorkflowParameterResolver,
  ResolverError,
  RuntimeExpressionEvaluator,
  type RuntimeExpressionResolver,
} from '../../src/index.ts';

const captureRejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return assert.fail('expected promise to reject, but it resolved');
};

describe('WorkflowParameterResolver', function () {
  const runtime = new RuntimeExpressionEvaluator(
    { inputs: { status: 'available', limit: 10 }, steps: { login: { outputs: { token: 'abc' } } } },
    { strict: false },
  );
  const resolve: RuntimeExpressionResolver = (expression) => runtime.evaluate(expression);
  const scope = { stepId: 'step1' };
  let resolver: WorkflowParameterResolver;

  beforeEach(function () {
    resolver = new WorkflowParameterResolver();
  });

  const parameters = (
    ...entries: { name: string; in?: string; value: unknown }[]
  ): StepParametersElement =>
    new StepParametersElement(entries.map((entry) => refractParameter(entry)));

  context('resolve', function () {
    specify('should resolve a whole runtime expression to its typed value', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'status', value: '$inputs.status' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { status: 'available' });
    });

    specify('should preserve the referenced type', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'limit', value: '$inputs.limit' }),
        resolve,
        scope,
      );

      assert.strictEqual(result.limit, 10);
    });

    specify('should resolve a step output expression', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'token', value: '$steps.login.outputs.token' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { token: 'abc' });
    });

    specify('should use a literal string as-is', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'q', value: 'available' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { q: 'available' });
    });

    specify('should use a literal number/boolean as-is', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'n', value: 42 }, { name: 'b', value: true }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { n: 42, b: true });
    });

    specify(
      'should not interpolate a non-expression string (no embedded expressions in 1.0.1)',
      async function () {
        // `{$inputs.x}` is a literal string in 1.0.1, not an embedded expression.
        const result = await resolver.resolve(
          parameters({ name: 'raw', value: '{$inputs.x}' }),
          resolve,
          scope,
        );

        assert.deepEqual(result, { raw: '{$inputs.x}' });
      },
    );

    specify('should use a literal object value as-is', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'obj', value: { a: 1, b: '$inputs.status' } }),
        resolve,
        scope,
      );

      // the object is a literal; its string members are not resolved in 1.0.1.
      assert.deepEqual(result, { obj: { a: 1, b: '$inputs.status' } });
    });

    specify('should resolve multiple parameters keyed by name', async function () {
      const result = await resolver.resolve(
        parameters(
          { name: 'status', value: '$inputs.status' },
          { name: 'limit', value: '$inputs.limit' },
          { name: 'page', value: 1 },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, { status: 'available', limit: 10, page: 1 });
    });

    specify('should return an empty object when parameters are absent', async function () {
      assert.deepEqual(await resolver.resolve(undefined, resolve, scope), {});
    });

    specify('should let the earlier of two same-named parameters win', async function () {
      // the list is ordered by precedence, most specific first — as the
      // normalizer leaves it once a step's own parameters have been merged with
      // the ones it inherits. Inputs are keyed by name alone, an inherited
      // location notwithstanding.
      const result = await resolver.resolve(
        parameters(
          { name: 'trace', in: 'query', value: 'from-step' },
          { name: 'trace', in: 'header', value: 'from-workflow' },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, { trace: 'from-step' });
    });

    specify('should store an input named __proto__ as an own property', async function () {
      // bracket assignment would hit the __proto__ accessor and never create
      // an own property — silently losing the input, and, for an object value
      // like this one, additionally polluting the prototype.
      const result = await resolver.resolve(
        parameters({ name: '__proto__', value: { polluted: true } }),
        resolve,
        scope,
      );

      assert.isTrue(Object.hasOwn(result, '__proto__'));
      assert.strictEqual(Object.getPrototypeOf(result), Object.prototype);
      assert.isUndefined(({} as Record<string, unknown>).polluted);
    });

    specify('should not mistake a parameter named after an Object property', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'toString', value: 'first' }, { name: 'toString', value: 'second' }),
        resolve,
        scope,
      );

      // `'toString' in {}` is true, so a naive presence check would drop the
      // first entry and let the second win.
      assert.deepEqual(result, { toString: 'first' });
    });

    specify(
      'should return undefined for an unresolvable expression (lenient resolver)',
      async function () {
        const result = await resolver.resolve(
          parameters({ name: 'x', value: '$inputs.missing' }),
          resolve,
          scope,
        );

        assert.deepEqual(result, { x: undefined });
      },
    );

    specify('should throw ResolverError for a present but non-list parameters', async function () {
      const error = await captureRejection(resolver.resolve('not-a-list' as never, resolve, scope));

      assert.instanceOf(error, ResolverError);
      assert.match(error.message, /is present but is not a list/);
      assert.strictEqual(error.reason, 'malformed-parameters');
      assert.strictEqual(error.stepId, scope.stepId);
    });

    specify(
      'should throw ResolverError for a $-prefixed value that is not a runtime expression',
      async function () {
        const error = await captureRejection(
          resolver.resolve(
            parameters({ name: 'orderId', value: '$steps.placeOrder.output.orderId' }),
            resolve,
            scope,
          ),
        );

        assert.instanceOf(error, ResolverError);
        assert.strictEqual((error as ResolverError).reason, 'invalid-expression');
        assert.strictEqual((error as ResolverError).target, 'orderId');
        assert.strictEqual((error as ResolverError).stepId, scope.stepId);
        assert.match((error as ResolverError).message, /Parameter "orderId"/);
      },
    );

    specify('should keep a constant starting with $ and no letter unchanged', async function () {
      const result = await resolver.resolve(
        parameters({ name: 'price', value: '$100' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { price: '$100' });
    });

    specify(
      'should keep a literal starting with $ inside a non-string value unchanged',
      async function () {
        const result = await resolver.resolve(
          parameters({ name: 'obj', value: { a: '$steps.placeOrder.output.orderId' } }),
          resolve,
          scope,
        );

        assert.deepEqual(result, { obj: { a: '$steps.placeOrder.output.orderId' } });
      },
    );
  });
});
