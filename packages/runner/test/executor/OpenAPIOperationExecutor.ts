import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';

import {
  DocumentRegistry,
  ArazzoDocument,
  OpenAPIOperationExecutor,
  OpenAPIOperationExtractor,
  OpenAPIOperationNormalizer,
  OpenAPIDocumentAssembler,
  OpenAPIOperationLocatorNormalizer,
  ExtractionError,
  ClientError,
  type HTTPClient,
  type OpenAPIOperationRequest,
  type OpenAPIOperationExecuteOptionsBag,
  type RequestInterceptor,
  type OpenAPIOperationExecutorOptions,
  type RequestContext,
  type OpenAPIOperationLocator,
  type OpenAPIDocument,
} from '../../src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, '..', 'fixtures');
const entryPath = path.join(fixturesPath, 'petstore-order-workflow.arazzo.yaml');

/**
 * Creates a canned JSON response the stub transport resolves with.
 */
const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    ...init,
  });

/**
 * Builds an executor wired to a stub HTTPClient that records every request it
 * is asked to send and resolves with a canned response — deterministic, no
 * network.
 */
const makeExecutor = (
  options: Omit<OpenAPIOperationExecutorOptions, 'httpClient'> & {
    respond?: (request: OpenAPIOperationRequest) => Response | Promise<Response>;
  } = {},
): { executor: OpenAPIOperationExecutor; requests: OpenAPIOperationRequest[] } => {
  const { respond, ...executorOptions } = options;
  const requests: OpenAPIOperationRequest[] = [];
  const httpClient: HTTPClient = async (request) => {
    requests.push(request);
    return respond ? respond(request) : jsonResponse([{ id: 7 }]);
  };
  const executor = new OpenAPIOperationExecutor({ ...executorOptions, httpClient });
  return { executor, requests };
};

/**
 * Asserts a promise rejects with the given error type — a local stand-in for
 * chai-as-promised, which the package does not depend on. Returns the thrown
 * error for further assertions.
 */
const rejects = async (
  promise: Promise<unknown>,
  errorType?: typeof ExtractionError | typeof ClientError,
): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    if (errorType !== undefined) assert.instanceOf(error, errorType);
    return error;
  }
  return assert.fail('expected promise to reject, but it resolved');
};

/**
 * The locator of the operation an OpenAPI document indexes under `operationId`.
 */
const locatorFor = (document: OpenAPIDocument, operationId: string): OpenAPIOperationLocator => ({
  document,
  jsonPointer: document.operationIndex.get(operationId)!,
});

describe('OpenAPIOperationExecutor', function () {
  let registry: DocumentRegistry;
  let entry: ArazzoDocument;
  let locatorNormalizer: OpenAPIOperationLocatorNormalizer;
  let locator: OpenAPIOperationLocator;

  before(async function () {
    registry = new DocumentRegistry();
    entry = await registry.acquireEntryDocument(entryPath);
    locatorNormalizer = new OpenAPIOperationLocatorNormalizer(registry);
    // resolve a real locator the same way the step executor does.
    locator = await locatorNormalizer.normalizeOperationId('findPetsByStatus', entry);
  });

  context('request building', function () {
    specify('should execute the located operation and return its response', async function () {
      const { executor, requests } = makeExecutor();

      const response = await executor.execute(locator, { parameters: { status: 'available' } });

      assert.strictEqual(response.status, 200);
      assert.isTrue(response.ok);
      assert.deepEqual(response.body, [{ id: 7 }]);
      assert.strictEqual(requests.length, 1);
    });

    specify('should build the request URL from the assembled operation', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { status: 'available' },
        contextUrl: 'https://petstore3.swagger.io',
      });

      assert.include(requests[0].url, 'https://petstore3.swagger.io/api/v3/pet/findByStatus');
      assert.strictEqual(requests[0].method, 'GET');
    });

    specify('should serialize parameters into the request', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, { parameters: { status: 'available' } });

      assert.include(requests[0].url, 'status=available');
    });

    specify('should serialize path parameters into the URL', async function () {
      const petLocator = await locatorNormalizer.normalizeOperationId('getPetById', entry);
      const { executor, requests } = makeExecutor();

      await executor.execute(petLocator, {
        parameters: { petId: 42 },
        contextUrl: 'https://petstore3.swagger.io',
      });

      assert.include(requests[0].url, 'https://petstore3.swagger.io/api/v3/pet/42');
    });

    specify('should select a server the document declares', async function () {
      const { executor, requests } = makeExecutor();

      // the fixture declares servers: [{ url: '/api/v3' }], so naming it
      // selects it and it resolves against the contextUrl as usual.
      await executor.execute(locator, {
        parameters: { status: 'available' },
        server: '/api/v3',
        contextUrl: 'https://petstore3.swagger.io',
      });

      assert.include(requests[0].url, 'https://petstore3.swagger.io/api/v3/pet/findByStatus');
    });

    specify(
      'should treat a server the document does not declare as an override',
      async function () {
        const { executor, requests } = makeExecutor();

        // no silent fallback to the first declared server: the URL named is the
        // URL called, replacing the declared base path along with the host.
        await executor.execute(locator, {
          parameters: { status: 'available' },
          server: 'https://staging.internal.test/api',
          contextUrl: 'https://petstore3.swagger.io',
        });

        assert.include(requests[0].url, 'https://staging.internal.test/api/pet/findByStatus');
        assert.notInclude(requests[0].url, 'petstore3.swagger.io');
        assert.notInclude(requests[0].url, '/api/v3');
      },
    );

    specify('should JSON-encode a plain-object request body', async function () {
      const orderLocator = await locatorNormalizer.normalizeOperationId('placeOrder', entry);
      const { executor, requests } = makeExecutor();

      await executor.execute(orderLocator, {
        requestBody: { petId: 42, quantity: 1 },
        requestContentType: 'application/json',
      });

      assert.strictEqual(requests[0].method, 'POST');
      // the plain-object body is JSON-encoded before it reaches the transport,
      // exactly as swagger-client's execute() does.
      assert.isString(requests[0].body);
      assert.deepEqual(JSON.parse(requests[0].body as string), { petId: 42, quantity: 1 });
    });

    specify('should match a media type carrying parameters on its base type', async function () {
      const orderLocator = await locatorNormalizer.normalizeOperationId('placeOrder', entry);
      const { executor, requests } = makeExecutor();

      // the operation declares `application/json`; swagger-client would match
      // that key exactly and drop both header and body for anything else.
      await executor.execute(orderLocator, {
        requestBody: { petId: 42, quantity: 1 },
        requestContentType: 'application/json; charset=utf-8',
      });

      assert.deepEqual(JSON.parse(requests[0].body as string), { petId: 42, quantity: 1 });
      // the authored media type survives, parameters included
      assert.strictEqual(requests[0].headers['Content-Type'], 'application/json; charset=utf-8');
    });

    specify('should match a media type regardless of case', async function () {
      const orderLocator = await locatorNormalizer.normalizeOperationId('placeOrder', entry);
      const { executor, requests } = makeExecutor();

      // media type names are case-insensitive, so this names the declared
      // `application/json` even though the spelling differs.
      await executor.execute(orderLocator, {
        requestBody: { petId: 42, quantity: 1 },
        requestContentType: 'Application/JSON',
      });

      assert.deepEqual(JSON.parse(requests[0].body as string), { petId: 42, quantity: 1 });
      assert.strictEqual(requests[0].headers['Content-Type'], 'Application/JSON');
    });

    specify('should throw when the operation declares no request body', async function () {
      // updatePetWithForm takes form parameters and declares no requestBody, so
      // there is no content to match and the payload would silently vanish.
      const formLocator = await locatorNormalizer.normalizeOperationId('updatePetWithForm', entry);
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(formLocator, {
          parameters: { petId: 42 },
          requestBody: { name: 'fido' },
          requestContentType: 'application/json',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /declares no request body content/);
      // the way out is to drop the content type, so the error has to say so
      assert.match((thrown as ClientError).message, /Omit the content type/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should accept a declared media range covering the requested type', async function () {
      // `*/*` is what several generators emit by default; treating it as
      // undeclared would abort a workflow that previously worked.
      const rangeRegistry = new DocumentRegistry();
      const rangeDoc = (await rangeRegistry.acquire(
        path.join(fixturesPath, 'petstore.openapi-media-range.json'),
      )) as OpenAPIDocument;
      const rangeLocator = {
        document: rangeDoc,
        jsonPointer: rangeDoc.operationIndex.get('addPet'),
      } as OpenAPIOperationLocator;
      const { executor, requests } = makeExecutor();

      await executor.execute(rangeLocator, {
        requestBody: { name: 'fido' },
        requestContentType: 'application/json',
      });

      assert.deepEqual(JSON.parse(requests[0].body as string), { name: 'fido' });
      assert.strictEqual(requests[0].headers['Content-Type'], 'application/json');
    });

    specify('should refuse to match a form media type against a range', async function () {
      // buildRequest form-encodes the body only for an exactly declared form
      // type, so matching one against `*/*` would send JSON under a form header.
      const rangeRegistry = new DocumentRegistry();
      const rangeDoc = (await rangeRegistry.acquire(
        path.join(fixturesPath, 'petstore.openapi-media-range.json'),
      )) as OpenAPIDocument;
      const rangeLocator = {
        document: rangeDoc,
        jsonPointer: rangeDoc.operationIndex.get('addPet'),
      } as OpenAPIOperationLocator;
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(rangeLocator, {
          requestBody: { name: 'fido' },
          requestContentType: 'application/x-www-form-urlencoded',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /must be declared by the operation exactly/);
      assert.strictEqual(requests.length, 0);
    });

    describe('given media types declared with parameters', function () {
      let parametersDoc: OpenAPIDocument;

      const parametersLocator = (operationId: string) =>
        ({
          document: parametersDoc,
          jsonPointer: parametersDoc.operationIndex.get(operationId),
        }) as OpenAPIOperationLocator;

      before(async function () {
        parametersDoc = (await new DocumentRegistry().acquire(
          path.join(fixturesPath, 'petstore.openapi-media-parameters.json'),
        )) as OpenAPIDocument;
      });

      specify('should match a declared parameter the requested type omits', async function () {
        const { executor, requests } = makeExecutor();

        // the declared `charset=utf-8` describes the content, so a plain
        // `application/json` still names it
        await executor.execute(parametersLocator('addPet'), {
          requestBody: { name: 'fido' },
          requestContentType: 'application/json',
        });

        assert.deepEqual(JSON.parse(requests[0].body as string), { name: 'fido' });
        assert.strictEqual(requests[0].headers['Content-Type'], 'application/json');
      });

      specify('should match a parameter value differing only in charset case', async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(parametersLocator('addPet'), {
          requestBody: { name: 'fido' },
          requestContentType: 'application/json; charset=UTF-8',
        });

        assert.deepEqual(JSON.parse(requests[0].body as string), { name: 'fido' });
        assert.strictEqual(requests[0].headers['Content-Type'], 'application/json; charset=UTF-8');
      });

      specify('should match the declaration whose parameters agree', async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(parametersLocator('updatePet'), {
          requestBody: { name: 'fido' },
          requestContentType: 'application/vnd.pet+json;version=2',
        });

        assert.strictEqual(requests[0].method, 'PUT');
        assert.strictEqual(
          requests[0].headers['Content-Type'],
          'application/vnd.pet+json;version=2',
        );
      });

      specify('should throw ClientError when the parameters conflict', async function () {
        const { executor, requests } = makeExecutor();

        const thrown = await rejects(
          executor.execute(parametersLocator('updatePet'), {
            requestBody: { name: 'fido' },
            requestContentType: 'application/vnd.pet+json; version=3',
          }),
          ClientError,
        );

        assert.match((thrown as ClientError).message, /is not declared by the operation/);
        assert.strictEqual(requests.length, 0);
      });
    });

    specify('should throw ClientError for a malformed media type', async function () {
      const orderLocator = await locatorNormalizer.normalizeOperationId('placeOrder', entry);
      const { executor, requests } = makeExecutor();

      // a parameter without a value is not a media type, and guessing the
      // author meant `application/json` would hide the mistake
      const thrown = await rejects(
        executor.execute(orderLocator, {
          requestBody: { petId: 42 },
          requestContentType: 'application/json; charset',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /is not a valid media type/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should not double the slash when a server ends with one', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { status: 'available' },
        server: 'https://staging.internal.test/api/',
      });

      assert.include(requests[0].url, 'https://staging.internal.test/api/pet/findByStatus');
      assert.notInclude(requests[0].url, '//pet');
    });

    specify('should throw ClientError for an undeclared media type', async function () {
      const orderLocator = await locatorNormalizer.normalizeOperationId('placeOrder', entry);
      const { executor, requests } = makeExecutor();

      // sending an empty body under a media type the operation never declared
      // is never what the author meant.
      const thrown = await rejects(
        executor.execute(orderLocator, {
          requestBody: { petId: 42 },
          requestContentType: 'application/vnd.custom+json',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /is not declared by the operation/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should derive the operation target from the locator alone', async function () {
      const { executor, requests } = makeExecutor();

      // the operationId/operationPath passthroughs cannot hijack the operation:
      // the locator's JSON Pointer selects the operation in the assembled doc.
      await executor.execute(locator, {
        parameters: { status: 'available' },
        operationId: 'HIJACK',
        operationPath: '/paths/~1hijacked/get',
      });

      assert.include(requests[0].url, '/pet/findByStatus');
    });

    specify('should reject a locator whose pointer is not a JSON Pointer', async function () {
      const { executor, requests } = makeExecutor();
      const badLocator = { document: locator.document, jsonPointer: 'pet/findByStatus' };

      const thrown = await rejects(executor.execute(badLocator, {}), ExtractionError);

      assert.match((thrown as ExtractionError).message, /Invalid JSON Pointer/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should reject a pointer that does not name an operation', async function () {
      // a valid JSON Pointer that addresses a response would otherwise resolve
      // to the operation's legacy id and silently execute it.
      const { executor, requests } = makeExecutor();
      const responseLocator = {
        document: locator.document,
        jsonPointer: '/paths/~1pet~1findByStatus/get/responses/200',
      };

      const thrown = await rejects(executor.execute(responseLocator, {}), ExtractionError);

      assert.match((thrown as ExtractionError).message, /expected \/paths\/\{path\}\/\{method\}/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should reject a Path Item pointer with ExtractionError', async function () {
      const { executor, requests } = makeExecutor();
      const pathItemLocator = {
        document: locator.document,
        jsonPointer: '/paths/~1pet~1findByStatus',
      };

      const thrown = await rejects(executor.execute(pathItemLocator, {}), ExtractionError);

      assert.match((thrown as ExtractionError).message, /expected \/paths/);
      assert.strictEqual(requests.length, 0);
    });

    specify(
      'should reject a pointer to a nonexistent path with ExtractionError',
      async function () {
        const { executor, requests } = makeExecutor();
        const missingLocator = { document: locator.document, jsonPointer: '/paths/~1nope/get' };

        await rejects(executor.execute(missingLocator, {}), ExtractionError);
        assert.strictEqual(requests.length, 0);
      },
    );

    specify('should throw ClientError when the request cannot be built', async function () {
      const { executor, requests } = makeExecutor();

      // findPetsByStatus declares status as a required parameter — buildRequest
      // enforces it, and the failure surfaces as a ClientError before any
      // request is sent.
      const thrown = await rejects(executor.execute(locator), ClientError);
      assert.match(((thrown as ClientError).cause as Error).message, /Required parameter/);
      assert.strictEqual(requests.length, 0);
    });
  });

  context('given servers on several levels', function () {
    const servers = {
      ownServers: 'https://operation.example.com/own',
      pathItemServers: 'https://path-item.example.com/own',
      rootServers: 'https://root.example.com/inherited',
    };

    for (const version of ['3-0', '3-1']) {
      specify(
        `should use the closest ones in OpenAPI ${version.replace('-', '.')}`,
        async function () {
          const document = (await registry.acquire(
            path.join(fixturesPath, `servers.openapi-${version}.yaml`),
          )) as OpenAPIDocument;

          for (const [operationId, url] of Object.entries(servers)) {
            const { executor, requests } = makeExecutor();
            await executor.execute(locatorFor(document, operationId));

            assert.strictEqual(requests[0].url, url);
          }
        },
      );
    }
  });

  context('parameter names that spell another parameter key', function () {
    let document: OpenAPIDocument;

    before(async function () {
      document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'key-shaped-names.openapi.yaml'),
      )) as OpenAPIDocument;
    });

    specify(
      'should keep an undeclared querystring named like a header key apart',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'plain'), {
          parameters: { 'querystring.header.X-Foo': 'q=1', 'header.X-Foo': 'h' },
        });

        assert.strictEqual(requests[0].url, 'https://api.example.com/plain?q=1');
        assert.strictEqual(requests[0].headers['X-Foo'], 'h');
      },
    );

    specify(
      'should keep an undeclared query parameter named like a header key apart',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'plain'), {
          parameters: { 'query.header.X-Foo': 'q', 'header.X-Foo': 'h' },
        });

        assert.strictEqual(requests[0].url, 'https://api.example.com/plain?header.X-Foo=q');
        assert.strictEqual(requests[0].headers['X-Foo'], 'h');
      },
    );

    specify('should keep a declared header named like a query key apart', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'declared'), {
        parameters: { 'header.query.id': 'h', 'query.id': '7' },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/declared?id=7');
      assert.strictEqual(requests[0].headers['query.id'], 'h');
    });

    specify(
      'should not hand a declared header named like a query key its value',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'declared'), {
          parameters: { 'query.id': '7' },
        });

        assert.strictEqual(requests[0].url, 'https://api.example.com/declared?id=7');
        assert.notProperty(requests[0].headers, 'query.id');
      },
    );
  });

  context('requests a builder can get wrong', function () {
    let document: OpenAPIDocument;
    let document2: OpenAPIDocument;

    before(async function () {
      const documents = new DocumentRegistry();
      document = (await documents.acquire(
        path.join(fixturesPath, 'request-building.openapi.yaml'),
      )) as OpenAPIDocument;
      document2 = (await documents.acquire(
        path.join(fixturesPath, 'request-building.openapi-2-0.yaml'),
      )) as OpenAPIDocument;
    });

    const send = async (
      target: OpenAPIDocument,
      operationId: string,
      options: Record<string, unknown> = {},
    ): Promise<OpenAPIOperationRequest> => {
      const { executor, requests } = makeExecutor();
      await executor.execute(locatorFor(target, operationId), options);
      return requests[0];
    };

    const refuses = async (
      operationId: string,
      message: RegExp,
      options: Record<string, unknown> = {},
    ): Promise<void> => {
      const { executor, requests } = makeExecutor();
      const error = await rejects(
        executor.execute(locatorFor(document, operationId), options),
        ClientError,
      );
      const { message: reported, cause } = error as ClientError;
      assert.match(cause instanceof Error ? cause.message : reported, message);
      assert.isEmpty(requests);
    };

    specify('should send a declared form string as written, JSON or not', async function () {
      for (const note of ['["a","b"]', '[]', '{ "a": 1 }']) {
        const { body } = await send(document, 'form', {
          requestBody: { note },
          requestContentType: 'application/x-www-form-urlencoded',
        });

        assert.strictEqual(new URLSearchParams(body as string).get('note'), note);
      }
    });

    specify('should send a pair for each item of a form array', async function () {
      const { body } = await send(document, 'form', {
        requestBody: { tags: ['a', 'b,c'], name: 'x' },
        requestContentType: 'application/x-www-form-urlencoded',
      });

      assert.deepEqual(
        [...new URLSearchParams(body as string)],
        [
          ['tags', 'a'],
          ['tags', 'b,c'],
          ['name', 'x'],
        ],
      );
    });

    specify('should send a part for each item of a multipart array', async function () {
      const { body } = await send(document, 'form', {
        requestBody: { tags: ['a', 'b'] },
        requestContentType: 'multipart/form-data',
      });

      assert.deepEqual((body as FormData).getAll('tags'), ['a', 'b']);
    });

    specify('should send nothing for an empty form array', async function () {
      const { body } = await send(document, 'form', {
        requestBody: { tags: [], name: 'x' },
        requestContentType: 'application/x-www-form-urlencoded',
      });

      assert.strictEqual(body, 'name=x');
    });

    specify('should send form strings as written', async function () {
      const written = { version: '1.10', id: '9007199254740993', zip: '1e3', flag: 'true' };

      const { body } = await send(document, 'form', {
        requestBody: written,
        requestContentType: 'application/x-www-form-urlencoded',
      });

      assert.deepEqual(Object.fromEntries(new URLSearchParams(body as string)), written);
    });

    specify('should take a form string holding a JSON object as that object', async function () {
      const { body } = await send(document, 'form', {
        requestBody: { filter: '{ "a": 1 }' },
        requestContentType: 'application/x-www-form-urlencoded',
      });

      assert.strictEqual(new URLSearchParams(body as string).get('filter'), '{"a":1}');
    });

    specify('should send a body of 0 or false', async function () {
      for (const target of [document, document2]) {
        for (const requestBody of [0, false]) {
          const request = await send(target, 'json', { requestBody });

          assert.strictEqual(request.body, requestBody);
          assert.strictEqual(request.headers['Content-Type'], 'application/json');
        }
      }
    });

    specify('should send a JSON text body as written', async function () {
      const request = await send(document, 'json', { requestBody: '{"a": 1}' });

      assert.strictEqual(request.body, '{"a": 1}');
    });

    specify('should label a JSON body when the operation declares any type', async function () {
      for (const target of [document, document2]) {
        for (const requestBody of [{ a: 1 }, [1], 0, false]) {
          const request = await send(target, 'any', { requestBody });

          assert.strictEqual(request.headers['Content-Type'], 'application/json');
        }
      }
    });

    specify('should label OpenAPI 2.0 form fields as a form', async function () {
      const { headers, body } = await send(document2, 'anyForm', { requestBody: { note: 'x' } });

      assert.strictEqual(headers['Content-Type'], 'application/x-www-form-urlencoded');
      assert.strictEqual(body, 'note=x');
    });

    specify('should label a JSON body when the range has a parameter', async function () {
      const { headers } = await send(document, 'anyCharset', { requestBody: { a: 1 } });

      assert.strictEqual(headers['Content-Type'], 'application/json');
    });

    specify('should label a body with a type declared after a range', async function () {
      for (const target of [document, document2]) {
        const { headers } = await send(target, 'textOrJSON', { requestBody: { a: 1 } });

        assert.strictEqual(headers['Content-Type'], 'application/json');
      }
    });

    specify(
      'should send a body without fields as given when a form type follows',
      async function () {
        const text = await send(document, 'anyOrForm', { requestBody: '<a/>' });
        assert.strictEqual(text.body, '<a/>');
        assert.notProperty(text.headers, 'Content-Type');

        const fields = await send(document, 'anyOrForm', { requestBody: { a: 1 } });
        assert.strictEqual(fields.body, 'a=1');
        assert.strictEqual(fields.headers['Content-Type'], 'application/x-www-form-urlencoded');
      },
    );

    specify('should leave a content type an interceptor sets, in any case', async function () {
      const { headers } = await send(document, 'any', {
        requestBody: { a: 1 },
        requestInterceptor: (request: OpenAPIOperationRequest) => {
          request.headers['content-type'] = 'application/vnd.x+json';
          return request;
        },
      });

      assert.strictEqual(headers['content-type'], 'application/vnd.x+json');
      assert.notProperty(headers, 'Content-Type');
    });

    specify('should leave labelling any other body to the transport', async function () {
      assert.notProperty(
        (await send(document, 'any', { requestBody: '<a/>' })).headers,
        'Content-Type',
      );
      assert.notProperty(
        (await send(document, 'image', { requestBody: new Blob(['x'], { type: 'image/png' }) }))
          .headers,
        'Content-Type',
      );
    });

    specify('should send an empty query value', async function () {
      assert.strictEqual(
        (await send(document, 'search', { parameters: { 'query.q': '' } })).url,
        'https://api.example.com/v1/search?q=',
      );
      assert.strictEqual(
        (await send(document, 'search', { parameters: { 'query.text': '' } })).url,
        'https://api.example.com/v1/search?text=',
      );
      const { url } = await send(document2, 'search', { parameters: { 'query.q': '' } });
      assert.strictEqual(new URL(url).searchParams.get('q'), '');
    });

    specify('should send an empty OpenAPI 2.0 form value', async function () {
      const { body } = await send(document2, 'form', { requestBody: { note: '' } });

      assert.strictEqual(body, 'note=');
    });

    specify(
      'should send an OpenAPI 2.0 default only for a required parameter not given',
      async function () {
        assert.strictEqual(
          (await send(document2, 'search')).url,
          'https://api.example.com/search?version=v1',
        );
      },
    );

    specify('should send the default of a path parameter not marked required', async function () {
      assert.strictEqual(
        (await send(document2, 'versioned')).url,
        'https://api.example.com/v1/items',
      );
    });

    specify('should refuse a malformed path', async function () {
      for (const operationId of ['noSlash', 'twoSlashes', 'backslash', 'trailingSpace']) {
        await refuses(operationId, /is not a valid path template/);
      }
    });

    specify('should encode what an OpenAPI 2.0 path value leaves unencoded', async function () {
      for (const [name, sent] of [
        ['a%2Fb', 'a%2Fb'],
        ['50%25 off', '50%25%20off'],
        ['%41?x=1', '%41%3Fx%3D1'],
      ]) {
        const { url } = await send(document2, 'file', {
          parameters: { 'path.dir': 'q[0]', 'path.name': name },
        });

        assert.isTrue(url.endsWith(`/files/q%5B0%5D/${sent}`));
      }
    });

    specify('should encode the names a path value is sent with', async function () {
      const { url } = await send(document, 'parts', {
        parameters: { 'path.id': { 'first name': 'Al', 'a/b?': 1 } },
      });
      assert.strictEqual(url, 'https://api.example.com/v1/items/first%20name,Al,a%2Fb%3F,1/parts');

      for (const [operationId, name, sent] of [
        ['size', 'größe', 'sizes/;gr%C3%B6%C3%9Fe=5'],
        ['encodedSize', 'gr%C3%B6%C3%9Fe', 'sizes/encoded/;gr%C3%B6%C3%9Fe=5'],
        ['numberedSize', '1', 'sizes/numbered/;1=5'],
      ]) {
        const { url: matrix } = await send(document, operationId, {
          parameters: { [`path.${name}`]: '5' },
        });
        assert.strictEqual(matrix, `https://api.example.com/v1/${sent}`);
      }
    });

    specify('should separate label style values with dots only when exploded', async function () {
      const list = ['blue', 'black', 'brown'];
      const object = { R: 100, G: 200, B: 150 };

      for (const [operationId, color, sent] of [
        ['color', 'blue', 'colors/.blue'],
        ['color', list, 'colors/.blue,black,brown'],
        ['color', object, 'colors/.R,100,G,200,B,150'],
        ['explodedColor', list, 'colors/exploded/.blue.black.brown'],
        ['explodedColor', object, 'colors/exploded/.R=100.G=200.B=150'],
      ] as const) {
        const { url } = await send(document, operationId, { parameters: { 'path.color': color } });

        assert.strictEqual(url, `https://api.example.com/v1/${sent}`);
      }
    });

    specify('should refuse a path that leaves the base path of the server', async function () {
      await refuses('escapes', /does not lead to the operation/);
      await refuses('escapesEncoded', /does not lead to the operation/);
      for (const value of ['1', '']) {
        await refuses('escapesAfterName', /does not lead to the operation/, {
          parameters: { 'path.x?': value },
        });
      }
    });

    specify('should refuse a path parameter without a value', async function () {
      for (const id of ['', null]) {
        await refuses('parts', /does not lead to the operation/, { parameters: { 'path.id': id } });
      }
    });

    specify('should refuse a path parameter that is a dot segment', async function () {
      for (const id of ['.', '..']) {
        await refuses('parts', /does not lead to the operation/, { parameters: { 'path.id': id } });
      }

      const { executor, requests } = makeExecutor();
      const error = await rejects(
        executor.execute(locatorFor(document2, 'file'), {
          parameters: { 'path.dir': '%2e%2e', 'path.name': 'a' },
        }),
        ClientError,
      );
      assert.match(
        ((error as ClientError).cause as Error).message,
        /does not lead to the operation/,
      );
      assert.isEmpty(requests);
    });

    specify('should send dots that are not a segment of their own', async function () {
      const { url } = await send(document, 'parts', { parameters: { 'path.id': '../..x' } });

      assert.strictEqual(url, 'https://api.example.com/v1/items/..%2F..x/parts');
    });

    specify('should leave dot segments of the server to whoever names it', async function () {
      const { url } = await send(document, 'search', { server: 'https://example.com/a/../b' });

      assert.strictEqual(url, 'https://example.com/a/../b/search');
    });

    specify('should send to a server URL that ends in a query', async function () {
      const { url } = await send(document, 'search', { server: 'https://example.com/?route=' });

      assert.strictEqual(url, 'https://example.com/?route=%2Fsearch');
    });
  });

  context('security schemes', function () {
    let document: OpenAPIDocument;

    before(async function () {
      document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'security-scheme-ref.openapi-3-0.yaml'),
      )) as OpenAPIDocument;
    });

    specify(
      'should apply a Security Scheme component given as a Reference Object',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'refd'), {
          securities: { authorized: { key: 'K' } },
        });

        assert.strictEqual(requests[0].headers['X-Key'], 'K');
      },
    );

    context('given root-level security an operation inherits', function () {
      let inheriting: OpenAPIDocument;

      before(async function () {
        inheriting = (await new DocumentRegistry().acquire(
          path.join(fixturesPath, 'openapi-3-2', 'inherited-security.openapi.yaml'),
        )) as OpenAPIDocument;
      });

      specify(
        'should apply an inherited Security Scheme given as a Reference Object',
        async function () {
          const { executor, requests } = makeExecutor();

          await executor.execute(locatorFor(inheriting, 'inheritedSecurity'), {
            securities: { authorized: { refKey: 'R' } },
          });

          assert.strictEqual(requests[0].headers['X-Ref-Key'], 'R');
        },
      );

      specify('should apply an inherited security scheme a URI key names', async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(inheriting, 'inheritedSecurity'), {
          securities: {
            authorized: { 'auth.openapi.yaml#/components/securitySchemes/apiKey': 'SECRET' },
          },
        });

        assert.strictEqual(requests[0].headers['X-API-Key'], 'SECRET');
      });
    });

    specify('should apply a security scheme inherited from the document root', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'inherited'), {
        securities: { authorized: { rootKey: 'R' } },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/inherited?root_key=R');
    });
  });

  context('given an undeclared querystring on OpenAPI 2.0 and 3.0', function () {
    // neither version has an `in: querystring` location, so an Arazzo
    // querystring parameter is always undeclared there and sent as written

    specify('should send it on an OpenAPI 2.0 operation', async function () {
      const document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'petstore.openapi-2-0.json'),
      )) as OpenAPIDocument;
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'getPetById'), {
        parameters: { 'path.petId': 7, 'querystring.raw': 'a=1&b=2' },
      });

      assert.strictEqual(requests[0].url, 'https://petstore.swagger.io/v2/pet/7?a=1&b=2');
    });

    specify('should send it on an OpenAPI 3.0 operation', async function () {
      const document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'petstore.openapi.json'),
      )) as OpenAPIDocument;
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'getInventory'), {
        parameters: { 'querystring.raw': 'a=1&b=2' },
        contextUrl: 'https://petstore3.swagger.io',
      });

      assert.strictEqual(
        requests[0].url,
        'https://petstore3.swagger.io/api/v3/store/inventory?a=1&b=2',
      );
    });
  });

  context('OpenAPI 3.2', function () {
    let document: OpenAPIDocument;

    before(async function () {
      document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'openapi-3-2', 'api.openapi.yaml'),
      )) as OpenAPIDocument;
    });

    specify('should send the query method field as QUERY', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'queryPets'), {
        requestBody: { species: 'dog' },
        requestContentType: 'application/json',
      });

      assert.strictEqual(requests[0].method, 'QUERY');
      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/pets');
      assert.deepEqual(JSON.parse(requests[0].body as string), { species: 'dog' });
    });

    specify('should send an additionalOperations method found by operationId', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'searchPets'), {
        parameters: { 'query.limit': 5 },
        requestBody: { species: 'cat' },
        requestContentType: 'application/json',
      });

      assert.strictEqual(requests[0].method, 'SEARCH');
      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/pets?limit=5');
      assert.deepEqual(JSON.parse(requests[0].body as string), { species: 'cat' });
    });

    specify('should send an additionalOperations method found by pointer', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute({
        document,
        jsonPointer: '/paths/~1pets/additionalOperations/SEARCH',
      });

      assert.strictEqual(requests[0].method, 'SEARCH');
    });

    specify(
      'should declare an undeclared query parameter on an additional method',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(
          { document, jsonPointer: '/paths/~1pets/additionalOperations/SEARCH' },
          {
            parameters: { 'query.sort': 'name' },
          },
        );

        assert.strictEqual(requests[0].url, 'https://api.example.com/v1/pets?sort=name');
      },
    );

    specify('should send an additional method of a $ref path item', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'purgePet'), {
        parameters: { 'path.petId': 7 },
      });

      assert.strictEqual(requests[0].method, 'PURGE');
      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/pets/7');
    });

    specify('should encode a form querystring by its Encoding Objects', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'formQuerystring'), {
        parameters: {
          'querystring.filter': {
            species: 'dog',
            tags: ['a', 'b'],
            piped: ['x', 'y'],
            joined: [1, 2],
            nested: { age: 3 },
            items: [{ id: 1 }, { id: 2 }],
          },
        },
      });

      assert.strictEqual(
        requests[0].url,
        'https://api.example.com/v1/form?species=dog&tags=a&tags=b&piped=x|y&joined=1,2' +
          '&nested=%7B%22age%22%3A3%7D&items=%7B%22id%22%3A1%7D&items=%7B%22id%22%3A2%7D',
      );
    });

    specify('should leave undefined values out of a form querystring', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'formQuerystring'), {
        parameters: {
          'querystring.filter': { species: 'dog', page: undefined, tags: ['a', undefined] },
        },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/form?species=dog&tags=a');
    });

    specify('should send a form querystring string as written', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'formQuerystring'), {
        parameters: { 'querystring.filter': 'foo=a+%2B+b&bar=true' },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/form?foo=a+%2B+b&bar=true');
    });

    specify('should percent-encode a JSON querystring next to a query API key', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'jsonQuerystring'), {
        parameters: { 'querystring.q': { numbers: [1, 2], flag: null } },
        securities: { authorized: { key: 'K' } },
      });

      assert.strictEqual(
        requests[0].url,
        'https://api.example.com/v1/json?api_key=K&%7B%22numbers%22%3A%5B1%2C2%5D%2C%22flag%22%3Anull%7D',
      );
    });

    specify('should percent-encode a querystring of another media type', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'jsonPathQuerystring'), {
        parameters: { 'querystring.selector': '$.a.b[1:1]' },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/jsonpath?%24.a.b%5B1%3A1%5D');
    });

    specify('should JSON-encode a querystring of a +json media type', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'vndJSONQuerystring'), {
        parameters: { 'querystring.filter': { status: 'active' } },
      });

      assert.strictEqual(
        requests[0].url,
        'https://api.example.com/v1/vnd?%7B%22status%22%3A%22active%22%7D',
      );
    });

    specify('should JSON-encode a query parameter of a +json media type', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'vndJSONQuery'), {
        parameters: { 'query.filter': { status: 'active' } },
      });

      assert.strictEqual(
        requests[0].url,
        'https://api.example.com/v1/vnd-query?filter=%7B%22status%22%3A%22active%22%7D',
      );
    });

    specify(
      'should deliver a querystring to the declared one whatever its name',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'jsonQuerystring'), {
          parameters: { 'querystring.filterParams': '{"a":1}' },
        });

        assert.strictEqual(requests[0].url, 'https://api.example.com/v1/json?%7B%22a%22%3A1%7D');
      },
    );

    specify('should apply a security scheme a requirement names by URI', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'securedByURI'), {
        securities: { authorized: { '#/components/securitySchemes/key': 'K' } },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/secured?api_key=K');
    });

    specify(
      'should apply a security scheme a URI key names in another document',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'securedElsewhere'), {
          securities: {
            authorized: { 'auth.openapi.yaml#/components/securitySchemes/apiKey': 'SECRET' },
          },
        });

        assert.strictEqual(requests[0].headers['X-API-Key'], 'SECRET');
      },
    );

    specify(
      'should skip an unresolvable security scheme for another alternative',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor(document, 'securedMissing'), {
          securities: { authorized: { key: 'K' } },
        });

        assert.strictEqual(requests[0].url, 'https://api.example.com/v1/secured-missing?api_key=K');
      },
    );

    specify(
      'should throw ClientError for credentials of an unresolvable scheme',
      async function () {
        const { executor, requests } = makeExecutor();

        const thrown = await rejects(
          executor.execute(locatorFor(document, 'securedMissing'), {
            securities: {
              authorized: { 'missing.openapi.yaml#/components/securitySchemes/apiKey': 'SECRET' },
            },
          }),
          ClientError,
        );

        assert.match((thrown as Error).message, /resolves to no Security Scheme Object/);
        assert.strictEqual(requests.length, 0);
      },
    );

    context('given a sequential media type response', function () {
      const respondWith = (body: string, contentType: string) => () =>
        new Response(body, { status: 200, headers: { 'content-type': contentType } });

      specify('should read application/jsonl as an array of its lines', async function () {
        const { executor } = makeExecutor({
          respond: respondWith('{"id":1}\n{"id":2}\n', 'application/jsonl'),
        });

        const response = await executor.execute(locatorFor(document, 'streamItems'));

        assert.deepEqual(response.body, [{ id: 1 }, { id: 2 }]);
      });

      specify('should read application/json-seq as an array of its records', async function () {
        const { executor } = makeExecutor({
          respond: respondWith('\u001e{"id":1}\n\u001e{"id":2}\n', 'application/json-seq'),
        });

        const response = await executor.execute(locatorFor(document, 'streamRecords'));

        assert.deepEqual(response.body, [{ id: 1 }, { id: 2 }]);
      });

      specify('should skip a JSON Lines line that is not valid JSON', async function () {
        const { executor } = makeExecutor({
          respond: respondWith('{"id":1}\nnot json\n{"id":2}\n', 'application/jsonl'),
        });

        const response = await executor.execute(locatorFor(document, 'streamItems'));

        assert.deepEqual(response.body, [{ id: 1 }, { id: 2 }]);
      });

      specify('should skip a truncated JSON text sequence record', async function () {
        const { executor } = makeExecutor({
          respond: respondWith(
            '\u001e{"id":1}\n\u001e{"id":\n\u001e{"id":2}\n',
            'application/json-seq',
          ),
        });

        const response = await executor.execute(locatorFor(document, 'streamRecords'));

        assert.deepEqual(response.body, [{ id: 1 }, { id: 2 }]);
      });

      specify('should read text/event-stream as an array of its parsed events', async function () {
        const { executor } = makeExecutor({
          respond: respondWith(
            ': comment\nevent: update\nid: 7\ndata: first\ndata: second\n\nretry: 3000\ndata: {"done":true}\n\n',
            'text/event-stream',
          ),
        });

        const response = await executor.execute(locatorFor(document, 'streamEvents'));

        assert.deepEqual(response.body, [
          { event: 'update', id: '7', data: 'first\nsecond' },
          { retry: 3000, data: '{"done":true}' },
        ]);
      });
    });

    specify('should send an undeclared querystring string as written', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor(document, 'listPets'), {
        parameters: { 'querystring.raw': 'a=1&b=2' },
      });

      assert.strictEqual(requests[0].url, 'https://api.example.com/v1/pets?a=1&b=2');
    });

    specify('should throw ClientError for an undeclared querystring object', async function () {
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(locatorFor(document, 'listPets'), {
          parameters: { 'querystring.raw': { a: 1 } },
        }),
        ClientError,
      );

      assert.match(((thrown as ClientError).cause as Error).message, /must be a string/);
      assert.strictEqual(requests.length, 0);
    });
  });

  context('pipeline', function () {
    specify('should propagate a synchronous extraction failure', async function () {
      const { executor, requests } = makeExecutor();

      // a locator pointing at no operation: extraction fails before any request
      // is built, and the error surfaces from execute.
      await rejects(
        executor.execute({ document: locator.document, jsonPointer: '/paths/~1nope/get' }),
        ExtractionError,
      );
      assert.strictEqual(requests.length, 0);
    });

    specify('should propagate an asynchronous normalization failure', async function () {
      const operationNormalizer = new OpenAPIOperationNormalizer();
      // the sole awaited pipeline collaborator: a rejection here must surface
      // from execute, and no request should be sent.
      operationNormalizer.normalize = async () => {
        throw new Error('normalize failed');
      };
      const { executor, requests } = makeExecutor({ operationNormalizer });

      await rejects(executor.execute(locator));
      assert.strictEqual(requests.length, 0);
    });

    specify(
      'should run the injected collaborators in extract → normalize → assemble → send order',
      async function () {
        const order: string[] = [];

        const operationExtractor = new OpenAPIOperationExtractor();
        const originalExtract = operationExtractor.extractByPointer.bind(operationExtractor);
        operationExtractor.extractByPointer = (document, pointer) => {
          order.push('extract');
          return originalExtract(document, pointer);
        };

        const operationNormalizer = new OpenAPIOperationNormalizer();
        const originalNormalize = operationNormalizer.normalize.bind(operationNormalizer);
        operationNormalizer.normalize = async (operation, document) => {
          order.push('normalize');
          return originalNormalize(operation, document);
        };

        const documentAssembler = new OpenAPIDocumentAssembler();
        const originalAssemble = documentAssembler.assemble.bind(documentAssembler);
        documentAssembler.assemble = (operation, document) => {
          order.push('assemble');
          return originalAssemble(operation, document);
        };

        const { executor } = makeExecutor({
          operationExtractor,
          operationNormalizer,
          documentAssembler,
          respond: () => {
            order.push('send');
            return jsonResponse([{ id: 7 }]);
          },
        });

        await executor.execute(locator, { parameters: { status: 'available' } });

        assert.deepEqual(order, ['extract', 'normalize', 'assemble', 'send']);
      },
    );
  });

  context('non-2xx and transport failures', function () {
    specify('should return a non-2xx response instead of throwing', async function () {
      // a non-2xx is a valid Arazzo outcome (judged by a step's successCriteria),
      // so it is returned as data rather than thrown.
      const { executor } = makeExecutor({
        respond: () =>
          jsonResponse({ message: 'boom' }, { status: 500, statusText: 'Internal Server Error' }),
      });

      const response = await executor.execute(locator, { parameters: { status: 'available' } });

      assert.strictEqual(response.status, 500);
      assert.isFalse(response.ok);
      assert.deepEqual(response.body, { message: 'boom' });
    });

    specify('should throw ClientError on a transport failure', async function () {
      const cause = new Error('network down');
      const { executor } = makeExecutor({
        respond: () => {
          throw cause;
        },
      });

      const thrown = await rejects(
        executor.execute(locator, { parameters: { status: 'available' } }),
        ClientError,
      );
      assert.strictEqual((thrown as ClientError).cause, cause);
      // with the operation path, the document's URI locates the operation.
      assert.strictEqual((thrown as ClientError).operationPath, locator.jsonPointer);
      assert.strictEqual((thrown as ClientError).uri, locator.document.uri);
    });

    specify('should throw ClientError when the response body fails mid-read', async function () {
      // the transport resolves once the headers are in, so a connection lost
      // while the body streams fails the read, not the request.
      const cause = new TypeError('terminated');
      const { executor } = makeExecutor({
        respond: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"partial":'));
                controller.error(cause);
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      });

      const thrown = await rejects(
        executor.execute(locator, { parameters: { status: 'available' } }),
        ClientError,
      );
      assert.strictEqual((thrown as ClientError).cause, cause);
      assert.strictEqual((thrown as ClientError).operationPath, locator.jsonPointer);
      assert.strictEqual((thrown as ClientError).uri, locator.document.uri);
      // told apart from a request that never got a response by its message.
      assert.strictEqual(
        (thrown as ClientError).message,
        'OpenAPI operation response could not be read',
      );
    });
  });

  context('redirects', function () {
    const key = 'api-key-secret';
    const securities = { authorized: { headerKey: key } };
    const elsewhere = 'https://other.example/moved';
    let document: OpenAPIDocument;

    const redirectTo = (address: string, status = 302): Response =>
      new Response(null, { status, headers: { location: address } });

    /**
     * Asserts that a request was refused after it was sent once, with an error that
     * says how to allow the redirect and keeps the key to itself.
     */
    const refuses = async (
      operationId: string,
      respond: () => Response,
      options: OpenAPIOperationExecuteOptionsBag = { securities },
      owner = document,
    ): Promise<ClientError> => {
      const { executor, requests } = makeExecutor({ respond });
      const target = locatorFor(owner, operationId);

      const error = (await rejects(executor.execute(target, options), ClientError)) as ClientError;

      assert.lengthOf(requests, 1);
      assert.strictEqual(requests[0].redirect, 'manual');
      assert.strictEqual(error.operationPath, target.jsonPointer);
      assert.strictEqual(error.uri, owner.uri);
      assert.include(error.message, "request.redirect = 'follow'");
      assert.notInclude(error.message, key);
      return error;
    };

    /**
     * Asserts that a request was sent once with the given redirect mode, and that
     * its response was handed back.
     */
    const resolves = async (
      operationId: string,
      respond: () => Response,
      options: OpenAPIOperationExecuteOptionsBag,
      redirect: string | undefined,
    ): Promise<void> => {
      const { executor, requests } = makeExecutor({ respond });

      const response = await executor.execute(locatorFor(document, operationId), options);

      assert.strictEqual(response.status, respond().status);
      assert.lengthOf(requests, 1);
      assert.strictEqual(requests[0].redirect, redirect);
    };

    before(async function () {
      document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'api-key-redirects.openapi-3-0.yaml'),
      )) as OpenAPIDocument;
    });

    context('given an API key from securities in a header', function () {
      for (const status of [301, 302, 303, 307, 308]) {
        specify(`should refuse a ${status} to another host`, async function () {
          const { message } = await refuses('header', () => redirectTo(elsewhere, status));

          assert.include(message, `"${elsewhere}"`);
        });
      }

      specify('should refuse a redirect to the same host', async function () {
        const address = 'https://api.example.com/v1/header/';

        const { message } = await refuses('header', () => redirectTo(address));

        assert.include(message, `"${address}"`);
      });

      specify('should resolve a relative address against that of the request', async function () {
        const { message } = await refuses('header', () => redirectTo('moved'));

        assert.include(message, '"https://api.example.com/v1/moved"');
      });

      specify('should name the address without its secrets', async function () {
        const { message } = await refuses('header', () =>
          redirectTo('https://user:pass@other.example/a?token=t#f'),
        );

        assert.include(message, '"https://other.example/a"');
        for (const secret of ['user', 'pass', 'token=t', '#f']) assert.notInclude(message, secret);
      });

      specify('should name no address when it cannot be read', async function () {
        const { message } = await refuses('header', () => redirectTo('http://['));

        assert.notInclude(message, 'http:');
      });

      specify('should cancel the body of the redirect', async function () {
        let cancelled = false;
        const body = new ReadableStream({
          cancel() {
            cancelled = true;
          },
        });

        await refuses(
          'header',
          () => new Response(body, { status: 302, headers: { location: elsewhere } }),
        );

        assert.isTrue(cancelled);
      });

      specify('should refuse when the body is a Node.js stream', async function () {
        await refuses('header', () =>
          // as the Response of node-fetch has it
          Object.defineProperty(redirectTo(elsewhere), 'body', { value: Readable.from(['moved']) }),
        );
      });

      specify('should refuse the opaque redirect of a browser', async function () {
        const { message } = await refuses('header', () =>
          // what fetch resolves with there; no Response can be constructed like it
          Object.defineProperties(new Response(null), {
            type: { value: 'opaqueredirect' },
            status: { value: 0 },
          }),
        );

        assert.notInclude(message, 'http');
      });

      for (const [name, respond] of [
        ['a 304', () => new Response(null, { status: 304 })],
        ['a 300', () => redirectTo(elsewhere, 300)],
        ['a 302 without Location', () => new Response(null, { status: 302 })],
        ['a 200', () => jsonResponse([])],
      ] as const) {
        specify(`should hand back ${name}`, async function () {
          await resolves('header', respond, { securities }, 'manual');
        });
      }

      for (const redirect of ['follow', 'manual', 'error']) {
        specify(`should leave redirect: '${redirect}' of an interceptor alone`, async function () {
          const requestInterceptor: RequestInterceptor = (request) => {
            request.redirect = redirect;
          };

          await resolves(
            'header',
            () => redirectTo(elsewhere),
            { securities, requestInterceptor },
            redirect,
          );
        });
      }

      specify('should refuse every time when an interceptor reuses its request', async function () {
        const reused: OpenAPIOperationRequest = {
          url: 'https://api.example.com/v1/header',
          method: 'GET',
          headers: {},
        };
        const options = { securities, requestInterceptor: () => reused };

        await refuses('header', () => redirectTo(elsewhere), options);
        await refuses('header', () => redirectTo(elsewhere), options);
      });

      specify('should refuse when only the document requires the key', async function () {
        await refuses('inherited', () => redirectTo(elsewhere));
      });

      specify('should refuse when the key is one of several credentials', async function () {
        await refuses('several', () => redirectTo(elsewhere), {
          securities: { authorized: { bearer: 'token', headerKey: key } },
        });
      });

      context('given OpenAPI 2.0', function () {
        let swagger: OpenAPIDocument;

        before(async function () {
          swagger = (await new DocumentRegistry().acquire(
            path.join(fixturesPath, 'api-key-redirects.openapi-2-0.yaml'),
          )) as OpenAPIDocument;
        });

        specify('should refuse', async function () {
          await refuses('header', () => redirectTo(elsewhere), { securities }, swagger);
        });

        specify('should refuse when `in` is mistyped, as the key is sent', async function () {
          const options = { securities: { authorized: { mistypedKey: key } } };

          await refuses('mistyped', () => redirectTo(elsewhere), options, swagger);
        });
      });
    });

    specify('should refuse for an API key from securities in a cookie', async function () {
      await refuses('cookie', () => redirectTo(elsewhere), {
        securities: { authorized: { cookieKey: key } },
      });
    });

    for (const [name, operationId, options] of [
      ['an operation without security', 'public', { securities }],
      ['an operation that requires another scheme', 'bearer', { securities }],
      ['an empty key', 'header', { securities: { authorized: { headerKey: '' } } }],
      ['a key missing from securities', 'header', { securities: { authorized: { bearer: key } } }],
      [
        'an API key sent as Authorization',
        'authorization',
        { securities: { authorized: { authorizationKey: key } } },
      ],
      ['an API key in the query', 'query', { securities: { authorized: { queryKey: key } } }],
      ['a bearer token', 'bearer', { securities: { authorized: { bearer: key } } }],
      ['a key given as a parameter', 'header', { parameters: { 'header.X-Api-Key': key } }],
    ] as const) {
      specify(`should leave the redirect to the client for ${name}`, async function () {
        await resolves(operationId, () => redirectTo(elsewhere), options, undefined);
      });
    }
  });

  context('request interceptors and capture', function () {
    specify('should expose the sent request on the response', async function () {
      const { executor, requests } = makeExecutor();

      const response = await executor.execute(locator, {
        parameters: { status: 'available' },
        contextUrl: 'https://petstore3.swagger.io',
      });

      assert.isDefined(response.request);
      assert.strictEqual(response.request!.url, requests[0].url);
      assert.strictEqual(response.request!.method, 'GET');
      assert.strictEqual(response.url, requests[0].url);
    });

    specify('should capture the request even on a non-2xx response', async function () {
      const { executor } = makeExecutor({
        respond: () => jsonResponse('boom', { status: 500, statusText: 'Internal Server Error' }),
      });

      const response = await executor.execute(locator, { parameters: { status: 'available' } });

      assert.strictEqual(response.status, 500);
      assert.isDefined(response.request);
      assert.strictEqual(response.request!.method, 'GET');
    });

    specify(
      'should snapshot headers so a transport mutation cannot rewrite them',
      async function () {
        const { executor } = makeExecutor({
          respond: (request) => {
            // a transport that mutates the request after the capture point — the
            // recorded request must keep reflecting what was actually sent.
            request.headers['x-mutated'] = 'yes';
            return jsonResponse([{ id: 7 }]);
          },
        });

        const response = await executor.execute(locator, { parameters: { status: 'available' } });

        assert.notProperty(response.request!.headers, 'x-mutated');
      },
    );

    specify('should run the executor-level requestInterceptor on every request', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          request.headers['x-trace'] = 'abc';
        },
      });

      const response = await executor.execute(locator, { parameters: { status: 'available' } });

      assert.strictEqual(requests[0].headers['x-trace'], 'abc');
      assert.strictEqual(response.request!.headers['x-trace'], 'abc');
    });

    specify(
      'should run the per-call requestInterceptor after the executor-level one',
      async function () {
        const order: string[] = [];
        const { executor, requests } = makeExecutor({
          requestInterceptor: (request) => {
            order.push('executor');
            request.headers['x-trace'] = 'executor';
          },
        });

        await executor.execute(locator, {
          parameters: { status: 'available' },
          requestInterceptor: (request) => {
            order.push('call');
            request.headers['x-trace'] = 'call';
          },
        });

        assert.deepEqual(order, ['executor', 'call']);
        assert.strictEqual(requests[0].headers['x-trace'], 'call');
      },
    );

    specify('should hand both interceptors the operation context', async function () {
      const contexts: RequestContext[] = [];
      const { executor } = makeExecutor({
        requestInterceptor: (_request, context) => {
          contexts.push(context);
        },
      });

      await executor.execute(locator, {
        parameters: { status: 'available' },
        requestInterceptor: (_request, context) => {
          contexts.push(context);
        },
      });

      assert.lengthOf(contexts, 2);
      assert.deepEqual(contexts[0], {
        operation: {
          documentURI: locator.document.uri,
          jsonPointer: '/paths/~1pet~1findByStatus/get',
          operationId: 'findPetsByStatus',
          sourceDescription: { name: 'petstoreAPI', documentURI: entry.uri },
        },
      });
      assert.strictEqual(contexts[1], contexts[0]);
    });

    specify('should omit the source description a hand-built locator lacks', async function () {
      const contexts: RequestContext[] = [];
      const { executor } = makeExecutor({
        requestInterceptor: (_request, context) => {
          contexts.push(context);
        },
      });

      await executor.execute(
        { document: locator.document, jsonPointer: locator.jsonPointer },
        { parameters: { status: 'available' } },
      );

      assert.notProperty(contexts[0].operation, 'sourceDescription');
    });

    specify('should hand the interceptors the step passed in the options', async function () {
      const contexts: RequestContext[] = [];
      const { executor } = makeExecutor({
        requestInterceptor: (_request, context) => {
          contexts.push(context);
        },
      });

      const step = { stepId: 'findPets', workflowId: 'linear' };

      await executor.execute(locator, { parameters: { status: 'available' }, step });

      assert.deepEqual(contexts[0].step, { stepId: 'findPets', workflowId: 'linear' });
      assert.notStrictEqual(contexts[0].step, step);
    });

    specify('should not attach userFetch or responseInterceptor to the request', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { status: 'available' },
        userFetch: () => assert.fail('userFetch must not be used'),
        responseInterceptor: () => assert.fail('responseInterceptor must not be used'),
      });

      assert.notProperty(requests[0], 'userFetch');
      assert.notProperty(requests[0], 'responseInterceptor');
    });

    specify('should capture the edits of an async replacing interceptor', async function () {
      // an async interceptor that returns a replacement request — the captured
      // request must reflect the awaited result, not a pending promise.
      const { executor, requests } = makeExecutor();

      const response = await executor.execute(locator, {
        parameters: { status: 'available' },
        requestInterceptor: async (request) => ({
          ...request,
          headers: { ...request.headers, 'x-trace': 'abc' },
        }),
      });

      assert.strictEqual(requests[0].headers['x-trace'], 'abc');
      assert.strictEqual(response.request!.headers['x-trace'], 'abc');
    });

    specify('should thread an AbortSignal through to the transport', async function () {
      const controller = new AbortController();
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { status: 'available' },
        signal: controller.signal,
      });

      assert.strictEqual(requests[0].signal, controller.signal);
    });
  });

  context('given a multipart/form-data request body', function () {
    let multipartLocator: OpenAPIOperationLocator;

    before(async function () {
      const document = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'multipart.openapi.json'),
      )) as OpenAPIDocument;
      multipartLocator = {
        document,
        jsonPointer: document.operationIndex.get('uploadFile')!,
      };
    });

    const contentTypeOf = (request: OpenAPIOperationRequest): string | undefined =>
      request.headers['Content-Type'] ?? request.headers['content-type'];

    // the form fields a server reads from the request, encoded as fetch would
    const formFieldsOf = async (request: OpenAPIOperationRequest): Promise<unknown> =>
      Object.fromEntries(await new Request(request.url, request as RequestInit).formData());

    specify('should leave the content type to the transport', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.isUndefined(contentTypeOf(requests[0]));
      assert.deepEqual(await formFieldsOf(requests[0]), { name: 'report' });
    });

    specify('should keep a content type an interceptor gave a boundary', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          request.body =
            '--X\r\nContent-Disposition: form-data; name="name"\r\n\r\nreport\r\n--X--\r\n';
          request.headers['Content-Type'] = 'multipart/form-data; boundary=X';
        },
      });

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.strictEqual(contentTypeOf(requests[0]), 'multipart/form-data; boundary=X');
      assert.deepEqual(await formFieldsOf(requests[0]), { name: 'report' });
    });

    specify('should match the boundary regardless of case', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          request.body = '--X--\r\n';
          request.headers['Content-Type'] = 'Multipart/Form-Data; BOUNDARY=X';
        },
      });

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.strictEqual(contentTypeOf(requests[0]), 'Multipart/Form-Data; BOUNDARY=X');
    });

    specify('should find the content type under any spelling', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          delete request.headers['Content-Type'];
          request.headers['Content-type'] = 'multipart/form-data';
        },
      });

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.notProperty(requests[0].headers, 'Content-type');
    });

    specify('should drop a boundary the FormData body does not use', async function () {
      // the step authored a boundary, but the body is still the FormData the
      // transport encodes with a boundary of its own
      const { executor, requests } = makeExecutor();

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data; boundary=abc',
      });

      assert.instanceOf(requests[0].body, FormData);
      assert.isUndefined(contentTypeOf(requests[0]));
      assert.deepEqual(await formFieldsOf(requests[0]), { name: 'report' });
    });

    specify(
      'should leave the content type of a Swagger 2.0 form to the transport',
      async function () {
        const document = (await new DocumentRegistry().acquire(
          path.join(fixturesPath, 'multipart.openapi-2-0.json'),
        )) as OpenAPIDocument;
        const { executor, requests } = makeExecutor();

        await executor.execute(
          { document, jsonPointer: document.operationIndex.get('uploadFile')! },
          {
            parameters: { 'formData.name': 'report' },
            requestContentType: 'multipart/form-data; boundary=abc',
          },
        );

        assert.instanceOf(requests[0].body, FormData);
        assert.isUndefined(contentTypeOf(requests[0]));
        assert.deepEqual(await formFieldsOf(requests[0]), { name: 'report' });
      },
    );

    specify('should leave a content type that is not a string alone', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          // what a JavaScript interceptor can do despite the type
          (request.headers as Record<string, unknown>)['Content-Type'] = 42;
        },
      });

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.strictEqual(requests[0].headers['Content-Type'] as unknown, 42);
    });

    specify('should check the content type under every spelling', async function () {
      const { executor, requests } = makeExecutor({
        requestInterceptor: (request) => {
          // the built Content-Type stays; this adds a second one
          request.headers['content-type'] = 'multipart/form-data';
        },
      });

      await executor.execute(multipartLocator, {
        requestBody: { name: 'report' },
        requestContentType: 'multipart/form-data',
      });

      assert.notProperty(requests[0].headers, 'Content-Type');
      assert.notProperty(requests[0].headers, 'content-type');
    });

    for (const contentType of [
      'multipart/form-data; boundary=""',
      'multipart/form-data; boundary=" "',
      'multipart/form-data; boundary',
    ]) {
      specify(`should drop ${contentType} even for a body it did not encode`, async function () {
        // a string body, so only the boundary decides: a FormData one is dropped anyway
        const { executor, requests } = makeExecutor({
          requestInterceptor: (request) => {
            request.body = '--X--\r\n';
            request.headers['Content-Type'] = contentType;
          },
        });

        await executor.execute(multipartLocator, {
          requestBody: { name: 'report' },
          requestContentType: 'multipart/form-data',
        });

        assert.isUndefined(contentTypeOf(requests[0]));
      });
    }
  });

  context('given parameters the operation does not declare', function () {
    let undeclaredDoc: OpenAPIDocument;
    const locatorFor = (operationId: string): OpenAPIOperationLocator =>
      ({
        document: undeclaredDoc,
        jsonPointer: undeclaredDoc.operationIndex.get(operationId),
      }) as OpenAPIOperationLocator;

    before(async function () {
      undeclaredDoc = (await new DocumentRegistry().acquire(
        path.join(fixturesPath, 'petstore.openapi-undeclared-parameters.json'),
      )) as OpenAPIDocument;
    });

    specify('should send undeclared header parameters as authored', async function () {
      // the spec's own login-then-call example: a token from an earlier step
      // travels in an Authorization header the operation does not declare.
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: {
          'query.status': 'available',
          'header.Authorization': 'Bearer s3cr3t',
          'header.X-Request-Id': 'abc-123',
        },
      });

      assert.strictEqual(requests[0].headers.Authorization, 'Bearer s3cr3t');
      assert.strictEqual(requests[0].headers['X-Request-Id'], 'abc-123');
    });

    specify(
      'should send a declared Authorization header that OpenAPI 3 ignores',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor('listPets'), {
          parameters: { 'header.Authorization': 'Bearer s3cr3t', 'query.status': 'sold' },
        });

        assert.strictEqual(requests[0].headers.Authorization, 'Bearer s3cr3t');
        assert.include(requests[0].url, 'status=sold');
      },
    );

    specify('should let a header parameter replace the default Accept', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { 'query.status': 'available', 'header.accept': 'application/xml' },
      });

      const accept = Object.entries(requests[0].headers).filter(
        ([name]) => name.toLowerCase() === 'accept',
      );
      assert.deepEqual(accept, [['accept', 'application/xml']]);
    });

    specify('should serialize undeclared query parameters into the URL', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: { 'query.status': 'available', 'query.tag name': 'a&b c' },
      });

      // the fixture's server is relative, so the built URL is too
      const url = new URL(requests[0].url, 'https://petstore3.swagger.io');
      assert.strictEqual(url.searchParams.get('status'), 'available');
      assert.strictEqual(url.searchParams.get('tag name'), 'a&b c');
    });

    specify('should send undeclared cookie parameters in the Cookie header', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locator, {
        parameters: {
          'query.status': 'available',
          'cookie.session': 'xyz',
          'cookie.theme': 'dark',
        },
      });

      assert.strictEqual(requests[0].headers.Cookie, 'session=xyz; theme=dark');
    });

    specify('should substitute an undeclared path parameter the path templates', async function () {
      const { executor, requests } = makeExecutor({ respond: () => jsonResponse({ id: 42 }) });

      await executor.execute(locatorFor('getPet'), { parameters: { 'path.petId': 'a/b' } });

      assert.strictEqual(requests[0].url, 'https://petstore3.swagger.io/api/v3/pet/a%2Fb');
    });

    specify('should throw for an undeclared path parameter the path lacks', async function () {
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(locator, { parameters: { 'query.status': 'sold', 'path.petId': 42 } }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /Path parameter "petId" is not declared/);
      assert.strictEqual(requests.length, 0);
    });

    specify(
      'should deliver nothing for an unresolved or null undeclared parameter',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locator, {
          parameters: {
            'query.status': 'available',
            'header.X-Trace': undefined,
            'header.X-Null': null,
            'cookie.session': null,
          },
        });

        assert.notProperty(requests[0].headers, 'X-Trace');
        assert.notProperty(requests[0].headers, 'X-Null');
        assert.notProperty(requests[0].headers, 'Cookie');
      },
    );

    specify(
      'should add undeclared cookies to the declared ones, percent-encoded',
      async function () {
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor('listPets'), {
          parameters: { 'cookie.session': 'abc', 'cookie.theme': 'x; admin=1' },
        });

        assert.strictEqual(requests[0].headers.Cookie, 'session=abc; theme=x%3B%20admin=1');
      },
    );

    specify(
      'should serialize array and object values the way declared ones are',
      async function () {
        // OpenAPI's default for headers and cookies (simple / form, not
        // exploded): `session` is declared, `theme` is not, same value.
        const { executor, requests } = makeExecutor();

        await executor.execute(locatorFor('listPets'), {
          parameters: {
            'header.X-Tags': ['a', 'b'],
            'header.X-Filter': { k: 1, j: 2 },
            'cookie.session': ['a', 'b'],
            'cookie.theme': ['a', 'b'],
          },
        });

        assert.strictEqual(requests[0].headers['X-Tags'], 'a,b');
        assert.strictEqual(requests[0].headers['X-Filter'], 'k,1,j,2');
        assert.strictEqual(requests[0].headers.Cookie, 'session=a%2Cb; theme=a%2Cb');
      },
    );

    specify('should treat a path-level declaration as declared', async function () {
      const { executor, requests } = makeExecutor();

      await executor.execute(locatorFor('listPets'), { parameters: { 'query.limit': 5 } });

      assert.strictEqual(requests[0].url.match(/limit=/g)?.length, 1);
      assert.include(requests[0].url, 'limit=5');
    });

    specify(
      'should send undeclared headers and cookies to an OpenAPI 2.0 operation',
      async function () {
        const registry2 = new DocumentRegistry();
        const entry2 = await registry2.acquireEntryDocument(
          path.join(fixturesPath, 'petstore-order-workflow-2-0.arazzo.yaml'),
        );
        const petLocator = await new OpenAPIOperationLocatorNormalizer(
          registry2,
        ).normalizeOperationId('getPetById', entry2);
        const { executor, requests } = makeExecutor({ respond: () => jsonResponse({ id: 42 }) });

        await executor.execute(petLocator, {
          parameters: {
            'path.petId': 42,
            'header.Authorization': 'Bearer s3cr3t',
            'cookie.session': 'xyz',
            'query.verbose': true,
          },
        });

        assert.include(requests[0].url, '/pet/42');
        assert.include(requests[0].url, 'verbose=true');
        assert.strictEqual(requests[0].headers.Authorization, 'Bearer s3cr3t');
        assert.strictEqual(requests[0].headers.Cookie, 'session=xyz');
      },
    );
  });

  context('given a Swagger 2.0 source description', function () {
    let entry2: ArazzoDocument;
    let locatorNormalizer2: OpenAPIOperationLocatorNormalizer;

    before(async function () {
      const registry2 = new DocumentRegistry();
      entry2 = await registry2.acquireEntryDocument(
        path.join(fixturesPath, 'petstore-order-workflow-2-0.arazzo.yaml'),
      );
      locatorNormalizer2 = new OpenAPIOperationLocatorNormalizer(registry2);
    });

    specify('should send a request body as the declared body parameter', async function () {
      // Swagger 2.0 has no request body concept — the payload travels as the
      // operation's `in: body` parameter, whose name the executor looks up.
      const orderLocator = await locatorNormalizer2.normalizeOperationId('placeOrder', entry2);
      const { executor, requests } = makeExecutor();

      await executor.execute(orderLocator, {
        requestBody: { petId: 42, quantity: 1 },
        requestContentType: 'application/json',
      });

      assert.deepEqual(JSON.parse(requests[0].body as string), { petId: 42, quantity: 1 });
      // 2.0 declares no requestBody content to match against, so the content
      // type passes straight through to the header rather than being checked.
      assert.strictEqual(requests[0].headers['Content-Type'], 'application/json');
    });

    specify(
      'should spread a formData payload alongside qualified parameter keys',
      async function () {
        // the operation declares petId BOTH in path and in formData (legal —
        // uniqueness is (name, in)), with different values supplied to each.
        // The payload travels under qualified 'formData.{name}' keys next to
        // the caller's other '{in}.{name}' keys, so each petId reaches its own
        // place; the old bare spread would have captured the path parameter
        // and built /pet/7/form.
        const formLocator = await locatorNormalizer2.normalizeOperationId(
          'updatePetWithForm',
          entry2,
        );
        const { executor, requests } = makeExecutor();

        await executor.execute(formLocator, {
          parameters: { 'path.petId': 42, 'header.x-trace': 'abc' },
          requestBody: { name: 'Rex', status: 'sold', petId: 7 },
          requestContentType: 'application/x-www-form-urlencoded',
        });

        assert.include(requests[0].url, '/pet/42/form');
        assert.strictEqual(requests[0].headers['x-trace'], 'abc');
        // the payload keys matched the declared formData parameters and were
        // form-encoded into the body, the colliding name included.
        const body = new URLSearchParams(requests[0].body as string);
        assert.strictEqual(body.get('name'), 'Rex');
        assert.strictEqual(body.get('status'), 'sold');
        assert.strictEqual(body.get('petId'), '7');
      },
    );

    specify('should reject a bare caller entry that would displace the payload', async function () {
      // a bare `orderId` entry occupies the name the body payload is
      // delivered under; the client would silently drop it in favor of the
      // payload's qualified key — reported instead of resolved either way.
      const orderLocator = await locatorNormalizer2.normalizeOperationId('updateOrder', entry2);
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(orderLocator, {
          parameters: { orderId: 1, 'header.x-trace': 'abc' },
          requestBody: { petId: 7, quantity: 2 },
          requestContentType: 'application/json',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /would displace the payload/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should reject a bare caller entry colliding with a formData field', async function () {
      const formLocator = await locatorNormalizer2.normalizeOperationId(
        'updatePetWithForm',
        entry2,
      );
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(formLocator, {
          parameters: { 'path.petId': 42, name: 'bare-entry' },
          requestBody: { name: 'Rex' },
          requestContentType: 'application/x-www-form-urlencoded',
        }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /would displace the payload/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should throw when the 2.0 operation declares no parameters at all', async function () {
      // an operation declaring none leaves `parameters` absent rather than
      // empty, which must still reach the "nothing can carry it" error.
      const bareRegistry = new DocumentRegistry();
      const bareDoc = (await bareRegistry.acquire(
        path.join(fixturesPath, 'petstore.openapi-2-0-no-schemes.json'),
      )) as OpenAPIDocument;
      const bareLocator = {
        document: bareDoc,
        jsonPointer: bareDoc.operationIndex.get('getInventory'),
      } as OpenAPIOperationLocator;
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(bareLocator, { requestBody: { a: 1 } }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /declares no "body" or "formData" parameter/);
      assert.strictEqual(requests.length, 0);
    });

    specify('should honor a server override, which 2.0 otherwise ignores', async function () {
      // swagger-client's Swagger 2.0 path builds its base URL from
      // schemes/host/basePath and ignores `server` entirely; routing an
      // unmatched value through baseURL makes it work here too.
      const orderLocator = await locatorNormalizer2.normalizeOperationId('placeOrder', entry2);
      const { executor, requests } = makeExecutor();

      await executor.execute(orderLocator, {
        requestBody: { petId: 42, quantity: 1 },
        requestContentType: 'application/json',
        server: 'https://staging.internal.test/v2',
      });

      assert.include(requests[0].url, 'https://staging.internal.test/v2/store/order');
      assert.notInclude(requests[0].url, 'petstore.swagger.io');
    });

    specify('should fall back to http for a document declaring no schemes', async function () {
      // Swagger 2.0 derives the scheme from the context URL when the document
      // declares none, so a locally loaded document must still yield an http
      // URL — never one carrying the scheme the document was loaded with.
      const fileRegistry = new DocumentRegistry();
      const openapiDoc = (await fileRegistry.acquire(
        path.join(fixturesPath, 'petstore.openapi-2-0-no-schemes.json'),
      )) as OpenAPIDocument;
      const fileLocator = {
        document: openapiDoc,
        jsonPointer: openapiDoc.operationIndex.get('getPetById'),
      } as OpenAPIOperationLocator;
      const { executor, requests } = makeExecutor();

      await executor.execute(fileLocator, { parameters: { petId: 42 } });

      assert.include(requests[0].url, 'http://petstore.swagger.io/v2/pet/42');
      assert.notInclude(requests[0].url, 'file:');
    });

    specify('should throw ClientError when no parameter can carry the body', async function () {
      // getPetById declares only a path parameter, so the payload has nowhere
      // to go — better a named failure than a request sent without its body.
      const petLocator = await locatorNormalizer2.normalizeOperationId('getPetById', entry2);
      const { executor, requests } = makeExecutor();

      const thrown = await rejects(
        executor.execute(petLocator, { parameters: { petId: 42 }, requestBody: { nope: true } }),
        ClientError,
      );

      assert.match((thrown as ClientError).message, /declares no "body" or "formData" parameter/);
      assert.strictEqual(requests.length, 0);
    });
  });
});
