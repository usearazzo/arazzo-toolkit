# swagger-client patches

`src/vendor/swagger-client.{mjs,cjs}` is built by `npm run build:swagger-client` from the installed
[swagger-client](https://github.com/swagger-api/swagger-js) (`3.39.0`) with the patches in this directory applied, in
order:

| Patch | Source | Fixes |
|---|---|---|
| `0001-querystring-parameter.patch` | — | OpenAPI 3.2 `in: querystring` parameters being dropped: no parameter builder serializes them. Adds one, encoding an `application/x-www-form-urlencoded` value like a form request body (honoring its Encoding Objects, with an array property encoded one item at a time unless `style`, `explode` or `allowReserved` is set) and percent-encoding any other media type as one value, leaving `undefined` property values out, and appends the result to the URL after the query is merged. |
| `0002-sequential-media-types.patch` | — | OpenAPI 3.2 sequential media type responses left unparsed (`application/jsonl` was even read as binary). The response deserializer reads JSON Lines, NDJSON and JSON text sequences (`application/json-seq`, `+json-seq`) as the array of their JSON values, and `text/event-stream` as the array of its events parsed with [eventsource-parser](https://github.com/rexxars/eventsource-parser) (a `retry` field is attached to the event it precedes); an item that isn't valid JSON is skipped, as RFC 7464 asks of JSON text sequence parsers. |
| `0003-qualified-parameter-key-first.patch` | — | A parameter value handed to the wrong parameter: `buildRequest` looked a declared parameter's value up by its bare `name` before its `in.name` key, so a parameter whose name spells another parameter's key (a query or querystring parameter named `header.X-Foo` next to the header `X-Foo`) got that parameter's value. The `in.name` key is now consulted first, the bare `name` after it, and a name shaped like an `in.name` key (`query.id`) never falls back to itself, since that bare key cannot be told apart from another parameter's key. |
| `0004-json-suffix-media-types.patch` | — | A parameter with `content` of a structured syntax suffix JSON media type (`application/vnd.api+json`) sent as `[object Object]`: the content serializer JSON-encoded only media types containing `application/json`. It now also JSON-encodes a `+json` suffix, for every `content` parameter (path, query, querystring, header, cookie). |
| `0005-file-global.patch` | — | The bundle failing to load on Node.js 18, which has no global `File`: `FileWithData`, the part of a multipart body an Encoding Object applies to, extends it. Without the global it extends a named `Blob` instead. |
| `0006-form-string-values.patch` | — | A string in an OpenAPI 3.x form request body sent as another value: it was parsed as JSON, so `"1.10"` was sent as `1.1` and `"9007199254740993"` as `9007199254740992`. Only a string holding a JSON object or array is now taken as what it holds, unless the property is declared `type: string`. |
| `0007-form-array-values.patch` | — | An array of primitives in an OpenAPI 3.x form request body joined with commas (`tags=a,b`) unless its Encoding Object sets `style`, `explode`, `allowReserved` or `contentType`. It is now one pair, or one multipart part, per item (`tags=a&tags=b`), the default of `style: form`, so an empty array sends nothing. |
| `0008-empty-parameter-values.patch` | — | An empty string given for a query parameter, or an OpenAPI 2.0 `formData` one, dropped unless the parameter declares `allowEmptyValue`. It is now sent as `name=`. |
| `0009-optional-parameter-defaults.patch` | — | The `default` of an OpenAPI 2.0 parameter sent although no value was given. It names what the server assumes when the parameter is left out, so for an optional parameter nothing is sent. A required one still falls back to it, and so does one in the path, which is required even where the document does not say so. |
| `0010-falsy-request-bodies.patch` | — | A request body of `0` or `false` taken for a missing one: OpenAPI 3.x requests went out empty, and OpenAPI 2.0 ones without their content type. It is now sent, except as a form, which it has no fields for. An empty string and `null` still mean no body. |
| `0011-media-range-content-type.patch` | — | A body given without a content type labelled with the first one the operation declares, even a media range such as `*/*`, which names no type. The first concrete type is now taken, a form type after a range only for a body with fields; with none, OpenAPI 2.0 form fields are labelled as a form, and any other body is left to the runner. |
| `0012-path-parameter-names.patch` | — | The property names of an object given as a path parameter, and the name of a `matrix` style one, written into the path unencoded. A `/` or `?` in one changed the path. They are now encoded as the values are. |
| `0013-dot-segments.patch` | — | A path with a `.` or `..` segment, written in it or given as a parameter value, built as is. `fetch` resolves such a segment before sending, so the request reached another path. A path that `fetch` would change, or that does not fit the one of the operation, is now an error, also when a parameter has an empty value or none. The server URL is not checked. |
| `0014-label-style-separators.patch` | — | A list or object given for a `label` style path parameter separated with dots even without `explode` (`.a.b`). RFC 6570, and the OpenAPI examples since 3.0.4 and 3.1.1, separate it with commas (`.a,b`), and with dots only when exploded. |

The installed package is never modified. `config/webpack/swagger-client.config.js` copies the files the patches touch
into a scratch directory, applies the patches there with `git apply`, and `swagger-client-patch-loader.cjs` hands webpack
the patched text in place of each installed file, at the installed file's path, so its imports resolve as installed.

Patches are against the package as published (`es/`), with paths relative to its root. To change one, copy the files it
touches from `node_modules/swagger-client` into `a/` and `b/`, edit `b/`, and regenerate it:

```sh
 $ git diff --no-index a b | sed -E 's#^(diff --git )a/a/(.*) b/b/#\1a/\2 b/#; s#^--- a/a/#--- a/#; s#^\+\+\+ b/b/#+++ b/#' > <NNNN-name>.patch
```

When bumping swagger-client, run `npm run build:swagger-client`: a patch that no longer applies fails the build with
`git apply`'s error. Once a fix ships upstream, delete its patch.

A patch may import packages the runner depends on (`@swaggerexpert/media-types`, or `eventsource-parser` as a
development dependency); webpack bundles them into the vendored client like the rest of swagger-client.
