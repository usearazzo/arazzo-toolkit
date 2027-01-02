import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';

import {
  ClientError,
  DocumentRegistry,
  OpenAPIOperationExecutor,
  type OpenAPIDocument,
  type OpenAPIOperationExecuteOptionsBag,
  type OpenAPIOperationResponse,
} from '../../src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, '..', 'fixtures');

const listen = (server: http.Server): Promise<string> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });

const stop = (server: http.Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

describe('OpenAPIOperationExecutor redirects over HTTP', function () {
  const securities = { authorized: { headerKey: 'api-key-secret' } };
  let document: OpenAPIDocument;
  let api: http.Server;
  let other: http.Server;
  let apiOrigin: string;
  let otherOrigin: string;
  let received: http.IncomingHttpHeaders[];

  const execute = (options: OpenAPIOperationExecuteOptionsBag): Promise<OpenAPIOperationResponse> =>
    new OpenAPIOperationExecutor().execute(
      { document, jsonPointer: document.operationIndex.get('header')! },
      { server: apiOrigin, ...options },
    );

  before(async function () {
    document = (await new DocumentRegistry().acquire(
      path.join(fixturesPath, 'api-key-redirects.openapi-3-0.yaml'),
    )) as OpenAPIDocument;
  });

  beforeEach(async function () {
    received = [];
    other = http.createServer((request, response) => {
      received.push(request.headers);
      response.end();
    });
    otherOrigin = await listen(other);
    api = http.createServer((_request, response) => {
      response.writeHead(307, { location: `${otherOrigin}/moved` }).end();
    });
    apiOrigin = await listen(api);
  });

  afterEach(async function () {
    await stop(api);
    await stop(other);
  });

  specify('should not reach the other host with an API key from securities', async function () {
    let error: unknown;
    try {
      await execute({ securities });
    } catch (caught) {
      error = caught;
    }

    assert.instanceOf(error, ClientError);
    assert.include((error as ClientError).message, `"${otherOrigin}/moved"`);
    assert.isEmpty(received);
  });

  specify('should reach the other host without securities', async function () {
    const response = await execute({});

    assert.strictEqual(response.status, 200);
    assert.lengthOf(received, 1);
  });

  specify('should send the key along when an interceptor allows the redirect', async function () {
    await execute({
      securities,
      requestInterceptor: (request) => {
        request.redirect = 'follow';
      },
    });

    assert.lengthOf(received, 1);
    assert.strictEqual(received[0]['x-api-key'], 'api-key-secret');
  });
});
