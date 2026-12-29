import { assert } from 'chai';
import { StepParametersElement, refractParameter } from '@speclynx/apidom-ns-arazzo-1';

import {
  OpenAPIOperationParameterResolver,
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

describe('OpenAPIOperationParameterResolver', function () {
  const runtime = new RuntimeExpressionEvaluator(
    { inputs: { status: 'available' }, steps: { login: { outputs: { token: 'abc' } } } },
    { strict: false },
  );
  const resolve: RuntimeExpressionResolver = (expression) => runtime.evaluate(expression);
  const scope = { stepId: 'step1' };
  let resolver: OpenAPIOperationParameterResolver;

  beforeEach(function () {
    resolver = new OpenAPIOperationParameterResolver();
  });

  const parameters = (
    ...entries: { name: string; in?: string; value: unknown }[]
  ): StepParametersElement =>
    new StepParametersElement(entries.map((entry) => refractParameter(entry)));

  context('resolve', function () {
    specify('should let parameters differing only in their location coexist', async function () {
      // a parameter is unique by (name, in), so an operation may declare
      // `token` both as a header and as a query parameter — keying by bare
      // name would collapse them and silently drop one.
      const result = await resolver.resolve(
        parameters(
          { name: 'token', in: 'header', value: '$steps.login.outputs.token' },
          { name: 'token', in: 'query', value: 'legacy' },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, { 'header.token': 'abc', 'query.token': 'legacy' });
    });

    specify('should return an empty object when parameters are absent', async function () {
      assert.deepEqual(await resolver.resolve(undefined, resolve, scope), {});
    });

    specify('should let the earlier of two same-(name, in) parameters win', async function () {
      // the delivery key is exactly the (name, in) identity the normalizer
      // merges on, so only a genuinely same parameter can shadow another — and
      // the list leads with the most specific, the step's own.
      const result = await resolver.resolve(
        parameters(
          { name: 'trace', in: 'query', value: 'from-step' },
          { name: 'trace', in: 'query', value: 'from-workflow' },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, { 'query.trace': 'from-step' });
    });

    specify('should carry a dotted parameter name into the qualified key', async function () {
      // a query parameter genuinely named `filter.name` — the client looks the
      // key up verbatim (it builds '{in}.{name}' from the declared parameter
      // rather than splitting the key), so the dots in a name are safe.
      const result = await resolver.resolve(
        parameters({ name: 'filter.name', in: 'query', value: 'rex' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { 'query.filter.name': 'rex' });
    });

    specify('should qualify the querystring location like every other', async function () {
      // OpenAPI 3.2 declares `in: querystring`, which the patched client
      // addresses by its qualified key.
      const result = await resolver.resolve(
        parameters({ name: 'filter', in: 'querystring', value: 'x' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { 'querystring.filter': 'x' });
    });

    specify('should throw ResolverError for a parameter without a location', async function () {
      // a step targeting an operation requires `in`; delivering the value bare
      // instead would let it reach every declared location of that name, since
      // the client falls back to the bare name for each of them.
      const error = await captureRejection(
        resolver.resolve(parameters({ name: 'token', value: 'wf' }), resolve, scope),
      );

      assert.instanceOf(error, ResolverError);
      assert.match(error.message, /declares no location/);
    });

    specify('should throw ResolverError for a non-string location', async function () {
      const error = await captureRejection(
        resolver.resolve(
          parameters({ name: 'x', in: 1 as unknown as string, value: 'v' }),
          resolve,
          scope,
        ),
      );

      assert.instanceOf(error, ResolverError);
      assert.match(error.message, /non-string location/);
    });

    specify('should throw invalid-location for an in: body parameter', async function () {
      // Arazzo 1.0.1 removed `body` from the Parameter Object's locations; a
      // payload travels as the step's `requestBody`.
      const error = await captureRejection(
        resolver.resolve(parameters({ name: 'pet', in: 'body', value: { id: 7 } }), resolve, scope),
      );

      assert.instanceOf(error, ResolverError);
      assert.strictEqual(error.reason, 'invalid-location');
      assert.strictEqual(error.target, 'pet');
      assert.match(error.message, /Parameter "pet" has location "body"/);
    });

    specify('should throw invalid-location for an unknown location', async function () {
      const error = await captureRejection(
        resolver.resolve(parameters({ name: 'x', in: 'headers', value: 'v' }), resolve, scope),
      );

      assert.instanceOf(error, ResolverError);
      assert.strictEqual(error.reason, 'invalid-location');
      assert.strictEqual(error.target, 'x');
      assert.match(
        error.message,
        /has location "headers", which is not one of path, query, header, cookie, querystring/,
      );
    });

    specify('should not throw invalid-location for any defined location', async function () {
      const result = await resolver.resolve(
        parameters(
          { name: 'id', in: 'path', value: 1 },
          { name: 'q', in: 'query', value: 2 },
          { name: 'h', in: 'header', value: 3 },
          { name: 'c', in: 'cookie', value: 4 },
          { name: 'qs', in: 'querystring', value: 5 },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, {
        'path.id': 1,
        'query.q': 2,
        'header.h': 3,
        'cookie.c': 4,
        'querystring.qs': 5,
      });
    });

    specify(
      'should keep a querystring and a header parameter sharing a name apart',
      async function () {
        const result = await resolver.resolve(
          parameters(
            { name: 'token', in: 'querystring', value: 'qs' },
            { name: 'token', in: 'header', value: 'secret' },
          ),
          resolve,
          scope,
        );

        assert.deepEqual(result, { 'querystring.token': 'qs', 'header.token': 'secret' });
      },
    );

    specify('should throw ResolverError for a missing or non-string name', async function () {
      // as loud as a malformed location: a silently dropped parameter would
      // surface only as a downstream request failure with nothing pointing at
      // the cause.
      const error = await captureRejection(
        resolver.resolve(
          parameters({ name: 1 as unknown as string, in: 'query', value: 'v' }),
          resolve,
          scope,
        ),
      );

      assert.instanceOf(error, ResolverError);
      assert.match(error.message, /missing or non-string name/);
    });

    specify('should store a parameter named __proto__ under its qualified key', async function () {
      const result = await resolver.resolve(
        parameters({ name: '__proto__', in: 'querystring', value: 'x' }),
        resolve,
        scope,
      );

      assert.deepEqual(result, { 'querystring.__proto__': 'x' });
    });

    specify(
      'should keep a querystring parameter named like a location prefix apart',
      async function () {
        // no location contains a dot, so `querystring.header.X-Foo` cannot be
        // read as the key of the header `X-Foo`
        const result = await resolver.resolve(
          parameters(
            { name: 'header.X-Foo', in: 'querystring', value: 'q=1' },
            { name: 'X-Foo', in: 'header', value: 'h' },
          ),
          resolve,
          scope,
        );

        assert.deepEqual(result, { 'querystring.header.X-Foo': 'q=1', 'header.X-Foo': 'h' });
      },
    );

    specify('should throw ResolverError for a present but non-list parameters', async function () {
      // walking it would fail as a bare `TypeError: parameters is not iterable`
      // — raised by the language, naming an internal variable, and carrying
      // nothing a caller can branch on.
      const error = await captureRejection(resolver.resolve('not-a-list' as never, resolve, scope));

      assert.instanceOf(error, ResolverError);
      assert.match(error.message, /is present but is not a list/);
      assert.strictEqual(error.reason, 'malformed-parameters');
      assert.strictEqual(error.target, 'parameters');
      assert.strictEqual(error.stepId, scope.stepId);
    });

    specify(
      'should throw ResolverError for a $-prefixed value that is not a runtime expression',
      async function () {
        const error = await captureRejection(
          resolver.resolve(
            parameters({ name: 'orderId', in: 'path', value: '$steps.placeOrder.output.orderId' }),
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

    specify(
      'should keep a $-prefixed value that is a valid runtime expression resolved',
      async function () {
        const result = await resolver.resolve(
          parameters({ name: 'token', in: 'header', value: '$steps.login.outputs.token' }),
          resolve,
          scope,
        );

        assert.deepEqual(result, { 'header.token': 'abc' });
      },
    );

    specify(
      'should reject a mistyped root and leave the value out of the message',
      async function () {
        const error = await captureRejection(
          resolver.resolve(
            parameters({ name: 'status', in: 'query', value: '$input.status' }),
            resolve,
            scope,
          ),
        );

        assert.instanceOf(error, ResolverError);
        assert.strictEqual((error as ResolverError).reason, 'invalid-expression');
        assert.notInclude((error as ResolverError).message, '$input.status');
      },
    );

    specify('should keep a constant starting with $ and no letter unchanged', async function () {
      const result = await resolver.resolve(
        parameters(
          { name: 'price', in: 'query', value: '$100' },
          { name: 'hash', in: 'query', value: '$2b$10$abc' },
          { name: 'currency', in: 'query', value: '$' },
        ),
        resolve,
        scope,
      );

      assert.deepEqual(result, {
        'query.price': '$100',
        'query.hash': '$2b$10$abc',
        'query.currency': '$',
      });
    });
  });
});
