import type HTTPClient from './HTTPClient.ts';

// the number `fetch` follows
const MAX_REDIRECTS = 20;

const isRedirect = (status: number): boolean => [301, 302, 303, 307, 308].includes(status);

/**
 * The default {@link HTTPClient}: global fetch.
 *
 * Mirrors swagger-client's own transport line — the request object doubles as
 * fetch init, so `method`, `headers`, `body`, `credentials`, and `signal` are
 * picked up from it directly.
 *
 * Redirects are followed as `fetch` does, except that what the request carries
 * stays with the origin it was made for. `fetch` itself drops only
 * `Authorization` and `Cookie` there, and an API key may be in any header. So
 * another origin is sent no header but `Accept`, and a redirect that would send
 * it the body fails.
 *
 * A request with its own `redirect` is left to `fetch`. So is any in a browser,
 * which does not tell where a redirect leads.
 * @public
 */
const httpClientFetch: HTTPClient = async (request) => {
  if (request.redirect !== undefined || 'document' in globalThis) {
    return fetch(request.url, request as RequestInit);
  }

  let { url } = request;
  const init = { ...request, redirect: 'manual' } as RequestInit;

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetch(url, init);
    const location = response.headers.get('location');
    if (!isRedirect(response.status) || location === null) return response;
    await response.body?.cancel();

    const target = new URL(location, url);
    if (!['http:', 'https:'].includes(target.protocol)) {
      throw new Error(`Redirect to "${target.protocol}" is not supported`);
    }

    const { status } = response;
    const method = init.method?.toUpperCase();
    if (status === 303 ? method !== 'HEAD' : status < 303 && method === 'POST') {
      init.method = 'GET';
      init.body = undefined;
      const headers = new Headers(init.headers);
      for (const name of [...headers.keys()]) {
        if (name.startsWith('content-')) headers.delete(name);
      }
      init.headers = headers;
    }

    if (target.origin !== new URL(url).origin) {
      if (init.body !== undefined && init.body !== null) {
        throw new Error(
          `Redirect to "${target.origin}${target.pathname}" would send the request body to another origin`,
        );
      }
      const accept = new Headers(init.headers).get('accept');
      init.headers = accept === null ? {} : { accept };
    }

    url = target.href;
  }

  throw new Error(`Request was redirected more than ${MAX_REDIRECTS} times`);
};

export default httpClientFetch;
