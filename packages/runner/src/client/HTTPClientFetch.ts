import type HTTPClient from './HTTPClient.ts';

/**
 * The default {@link HTTPClient}: global fetch.
 *
 * Mirrors swagger-client's own transport line — the request object doubles as
 * fetch init, so `method`, `headers`, `body`, `credentials`, and `signal` are
 * picked up from it directly.
 *
 * So is `redirect`. Redirects are followed as `fetch` follows them, except for a
 * request that carries an API key from `securities` in a cookie, or in a header
 * other than `Authorization`: the executor sets `redirect: 'manual'` on it and
 * refuses the redirect, unless a request interceptor has set `request.redirect`.
 * @public
 */
const httpClientFetch: HTTPClient = (request) => fetch(request.url, request as RequestInit);

export default httpClientFetch;
