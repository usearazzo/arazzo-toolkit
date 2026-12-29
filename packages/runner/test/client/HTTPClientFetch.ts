import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { assert } from 'chai';

import { httpClientFetch, type OpenAPIOperationRequest } from '../../src/index.ts';

interface ReceivedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * A server that redirects `/{status}?to={url}` to the URL, redirects `/loop`
 * to itself, answers any other request with its path, and records what it receives.
 */
const startServer = async (): Promise<{
  server: Server;
  origin: string;
  received: ReceivedRequest[];
}> => {
  const received: ReceivedRequest[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push({ method: request.method!, url: request.url!, headers: request.headers, body });

    const { pathname, searchParams } = new URL(request.url!, 'http://localhost');
    const status = Number(pathname.slice(1));
    if (status >= 300 && status < 400) {
      const location = searchParams.get('to');
      response.writeHead(status, location === null ? {} : { location });
    }
    if (pathname === '/loop') response.writeHead(302, { location: '/loop' });
    response.end(pathname);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
  };
};

describe('httpClientFetch', function () {
  let api: Awaited<ReturnType<typeof startServer>>;
  let other: Awaited<ReturnType<typeof startServer>>;

  const redirect = (status: number, to: string): string =>
    `${api.origin}/${status}?to=${encodeURIComponent(to)}`;
  const request = (
    method: string,
    url: string,
    rest: Partial<OpenAPIOperationRequest> = {},
  ): OpenAPIOperationRequest => ({
    url,
    method,
    headers: {
      Accept: 'application/json',
      'X-Api-Key': 'SECRET',
      Authorization: 'Bearer SECRET',
      Cookie: 'session=SECRET',
    },
    ...rest,
  });
  const post = (url: string, rest: Partial<OpenAPIOperationRequest> = {}) => {
    const { headers, ...init } = request('POST', url, { body: '{"a":1}', ...rest });
    return { ...init, headers: { ...headers, 'Content-Type': 'application/json' } };
  };
  const rejects = async (promise: Promise<unknown>): Promise<Error> => {
    try {
      await promise;
    } catch (error) {
      return error as Error;
    }
    return assert.fail('expected promise to reject, but it resolved');
  };

  beforeEach(async function () {
    [api, other] = await Promise.all([startServer(), startServer()]);
  });

  afterEach(function () {
    for (const { server } of [api, other]) {
      server.closeAllConnections();
      server.close();
    }
  });

  context('given a redirect to the same origin', function () {
    for (const status of [307, 308]) {
      specify(`should send the whole request again for ${status}`, async function () {
        const response = await httpClientFetch(post(redirect(status, '/end')));

        assert.strictEqual(response.url, `${api.origin}/end`);
        const [first, second] = api.received;
        assert.deepEqual({ ...second, url: first.url }, first);
      });
    }

    for (const status of [301, 302, 303]) {
      specify(`should turn a POST into a GET for ${status}`, async function () {
        await httpClientFetch(post(redirect(status, '/end')));

        const [, second] = api.received;
        assert.strictEqual(second.method, 'GET');
        assert.strictEqual(second.body, '');
        assert.strictEqual(second.headers['x-api-key'], 'SECRET');
        assert.notProperty(second.headers, 'content-type');
      });
    }

    specify('should keep the method of a PUT for 301', async function () {
      await httpClientFetch(post(redirect(301, '/end'), { method: 'PUT' }));

      assert.strictEqual(api.received[1].method, 'PUT');
      assert.strictEqual(api.received[1].body, '{"a":1}');
    });
  });

  context('given a redirect to another origin', function () {
    for (const [method, status] of [
      ['GET', 301],
      ['GET', 302],
      ['GET', 307],
      ['GET', 308],
      ['POST', 301],
      ['POST', 302],
      ['POST', 303],
    ] as const) {
      specify(`should follow a ${method} without its headers for ${status}`, async function () {
        const url = redirect(status, `${other.origin}/end`);

        const response = await httpClientFetch(method === 'GET' ? request(method, url) : post(url));

        assert.strictEqual(await response.text(), '/end');
        const [{ headers, ...received }] = other.received;
        assert.deepEqual(received, { method: 'GET', url: '/end', body: '' });
        assert.strictEqual(headers.accept, 'application/json');
        assert.notInclude(JSON.stringify(headers), 'SECRET');
        assert.notProperty(headers, 'content-type');
      });
    }

    for (const [method, status] of [
      ['POST', 307],
      ['POST', 308],
      ['PUT', 302],
    ] as const) {
      specify(`should not pass on the body of a ${method} for ${status}`, async function () {
        const error = await rejects(
          httpClientFetch(post(redirect(status, `${other.origin}/end?token=SECRET`), { method })),
        );

        assert.include(error.message, `${other.origin}/end`);
        assert.notInclude(error.message, 'SECRET');
        assert.isEmpty(other.received);
      });
    }

    specify('should not send the headers again when it leads back', async function () {
      const back = `${other.origin}/302?to=${encodeURIComponent(`${api.origin}/end`)}`;

      await httpClientFetch(request('GET', redirect(302, back)));

      assert.strictEqual(api.received[1].url, '/end');
      assert.notInclude(JSON.stringify(api.received[1].headers), 'SECRET');
    });
  });

  specify('should return a redirect that names no location', async function () {
    const response = await httpClientFetch(request('GET', `${api.origin}/302`));

    assert.strictEqual(response.status, 302);
  });

  specify('should refuse a redirect to anything but HTTP', async function () {
    await rejects(httpClientFetch(request('GET', redirect(302, 'data:text/plain,hi'))));
  });

  specify('should give up on an endless redirect', async function () {
    await rejects(httpClientFetch(request('GET', `${api.origin}/loop`)));

    assert.isAtMost(api.received.length, 21);
  });

  specify('should leave redirects to a request that says how to treat them', async function () {
    const url = redirect(302, `${other.origin}/end`);

    const response = await httpClientFetch(request('GET', url, { redirect: 'manual' }));

    assert.strictEqual(response.status, 302);
    assert.isEmpty(other.received);
  });
});
