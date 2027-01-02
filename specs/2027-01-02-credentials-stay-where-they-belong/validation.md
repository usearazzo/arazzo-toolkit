# Phase 15 Validation — Credentials stay where they belong

## Definition of Done

All of the following must be true before this branch is merged. Run every command after `source ~/.nvm/nvm.sh && nvm use`, from the repo root unless a `cd` is shown.

When the work lands as two pull requests, the one with Group 1 of the plan (#502) must pass checks 1, 2 and 7. The one with Groups 2 and 3 (#504) must pass every check.

### 1. A refused option is reported without its text

```
cd packages/cli && npm test -- --grep "given twice|unknown option|only once"
```

Exits 0, and the passing list shows a test for each of these rows. Each one exits with code `2` and prints nothing on stdout. Unless a row says otherwise, the arguments follow `usearazzo run-workflow <document>`.

| Arguments | stderr has | stderr does not have |
|---|---|---|
| `--inputs '{"a":1}' --inputs '{"password":"hunter2"}'` | `--inputs`, `can be given only once` | `hunter2`, `argument '` |
| `-w adoptPet --workflow-id other` | `--workflow-id`, `can be given only once` | `other`, `argument '` |
| `--input='{"password":"hunter2"}'` | `unknown option '--input'`, `(Did you mean --inputs?)` | `hunter2` |
| `--inputs{"password":"hunter2"}` (no space) | `unknown option '--inputs'` | `hunter2` |
| `--input:{"password":"hunter2"}` | `unknown option '--input'` | `hunter2` |
| `--inputs {"password":"hunter2"}` given as one argument | `unknown option '--inputs'` | `hunter2` |
| `-zhunter2` | `unknown option '-z'` | `hunter2` |
| `--verbose=hunter2` | `--verbose`, that the option takes no value | `hunter2`, `Did you mean` |
| `usearazzo --input='{"password":"hunter2"}' run-workflow <document>` | `unknown option '--input'` | `hunter2` |
| a repeated `--inputs` whose value holds an escape sequence | `can be given only once` | the escape character (`\u001b`) |

### 2. The CLI reads its options as before

```
cd packages/cli && npm test
```

Exits 0 with no failing and no pending test that passed before. A single `--inputs` and a single `--workflow-id` behave as they did, a repeated `--server` with the same source still reports `can be given only once`, and an invalid `--timeout` still names its argument.

### 3. The redirect rule, through the HTTPClient seam

```
cd packages/runner && npm test -- --grep "redirects"
```

Exits 0, and the passing list shows the `OpenAPIOperationExecutor` › `redirects` context with one test per row. Each test injects a stub `HTTPClient` that records every request it receives. "The key" is an API key from `securities` with `in: header` and the name `X-Api-Key`, required by the operation.

| Request | Response of the stub | Expected |
|---|---|---|
| the key | `302` with `Location` on another host | the stub received `redirect: 'manual'`; `execute` rejects with a `ClientError` |
| the key | `301`, `303`, `307`, `308` with `Location` | rejects with a `ClientError`, for each status |
| the key | `302` with a `Location` on the same host | rejects with a `ClientError` |
| the key | `302` with a relative `Location` | the message names the address resolved against the request's |
| the key | `302` with `Location: https://user:pass@other.example/a?token=t#f` | the message has `https://other.example/a` and none of `user`, `pass`, `token=t`, `#f` |
| the key | `302` with `Location: http://[` | rejects with a `ClientError` whose message names no address |
| the key | `302` with a body that records `cancel()` | rejects, and the body was cancelled |
| the key | `304`; `300`; `302` without `Location` | resolves with that response, for each |
| the key | `200` | resolves with that response |
| the key | a response whose `type` is `opaqueredirect` | rejects with a `ClientError` whose message names no address |
| the key, and an interceptor sets `request.redirect = 'follow'` | `302` with `Location` | the stub received `redirect: 'follow'`; resolves with the response |
| the key, and an interceptor sets `request.redirect = 'manual'` | `302` with `Location` | resolves with the `302` response |
| the key, and an interceptor sets `request.redirect = 'error'` | `302` with `Location` | the stub received `redirect: 'error'`; resolves with the response |
| the key, required only by the `security` of the document | `302` with `Location` | rejects with a `ClientError` |
| the key in `securities`; the operation has `security: []` | `302` with `Location` | the stub received no `redirect`; resolves |
| the key in `securities`; the operation requires another scheme only | `302` with `Location` | the stub received no `redirect`; resolves |
| the key's scheme is required; its entry in `securities` is `''` | `302` with `Location` | the stub received no `redirect`; resolves |
| the key's scheme is required; `securities` has no entry for it | `302` with `Location` | the stub received no `redirect`; resolves |
| API key from `securities`, `in: cookie` | `302` with `Location` | rejects with a `ClientError` |
| API key from `securities`, `in: header`, name `authorization` | `302` with `Location` | the stub received no `redirect`; resolves |
| API key from `securities`, `in: query` | `302` with `Location` | the stub received no `redirect`; resolves |
| `http` `bearer` scheme from `securities` | `302` with `Location` | the stub received no `redirect`; resolves |
| no `securities`; the step sets an `X-Api-Key` header parameter | `302` with `Location` | the stub received no `redirect`; resolves |
| OpenAPI 2.0 document, `securityDefinitions` with an `apiKey` `in: header` | `302` with `Location` | rejects with a `ClientError` |

For every rejection, the stub was called exactly once, the `ClientError` has `operationPath` and `uri`, its message contains `request.redirect = 'follow'`, and it does not contain the value of the API key.

### 4. The key does not reach the other host

```
cd packages/runner && npm test -- --grep "OpenAPIOperationExecutor redirects over HTTP"
```

Exits 0, and the passing list shows three tests under `OpenAPIOperationExecutor redirects over HTTP`. They use the default client and two local `node:http` servers, the first answering `307` with a `Location` on the second:

- with an `X-Api-Key` from `securities`, `execute` rejects with a `ClientError` that names the second server's address, and the second server has received no request;
- without `securities`, the second server receives the request;
- with `request.redirect = 'follow'` set in a request interceptor, the second server receives the request, with the `X-Api-Key` header.

### 5. The CLI reports a refused redirect

```
cd packages/cli && npm test -- --grep "redirect"
```

Exits 0, and the passing list has a `run-workflow` test in which a configuration file sets `securities` for a header API key and the API redirects: the exit code is `2`, stderr has the new address without its query, and stderr does not have the key.

### 6. No code follows a redirect

```
git diff main -- packages/runner/src | grep -n "^+.*fetch("
```

Prints nothing: the change adds no call to `fetch`. `packages/runner/src/client/HTTPClientFetch.ts` differs from `main` in its comment only, and check 3 has shown that the client is called once.

### 7. The suites, types and lint are green

```
(cd packages/cli && npm test)
(cd packages/runner && npm test)
npm run lint
npm run typescript:check-types
(cd packages/runner && npm run typescript:declaration)
git diff main -- packages/runner/src/index.ts packages/cli/src/index.ts
```

Each of the first five exits 0, and `typescript:declaration` prints no `api-extractor` warning. The last one prints nothing: no export is added or removed.

### 8. Documentation says what the code does

- `packages/runner/README.md` has a row for allowing a redirect of a request with an API key, linked to `https://usearazzo.com/docs/runner/#redirects`.
- The TSDoc of `securities` and of `httpClientFetch` states the rule and that `request.redirect` overrules it; the TSDoc of `HTTPClient` lists honoring `request.redirect`.
- The pull request body has a `Website:` section listing the edits of plan task 15, each with its page and what it should say, and the text of the Migrating section for the release notes.
- The commit that carries the rule is a `fix(runner)` without a `BREAKING CHANGE` footer.

### 9. The roadmap marks the phase

```
grep -F "## Phase 15 — Credentials stay where they belong ✅" specs/roadmap.md
```

Exits 0, and `git diff main -- specs/roadmap.md` shows that heading as the only changed line.

## Not Required

- The website edits themselves. They are made in `usearazzo/website` after the release that ships this phase, and are not a merge gate here.
- The release and its notes. The release follows the phase through `release.yml` and is not part of this branch.
- A test in a real browser. The opaque response is covered through the stub client; CI runs no browser (#530).
- A test on Node.js 18. The `test-node-old` job loads the libraries there and runs the CLI; the redirect tests run on Node.js 26.3.1 and 22.15.0. What `fetch` passes on before Node.js 18.17 is a documented limit, not a check.
- Hiding the argument of an invalid `--timeout`, `--max-steps` or `--format`, or a workflow id that is not in the document.
- The end-to-end petstore suite (`npm run test:e2e`) gains no case; it must only stay green in CI.
- Masking of secret inputs, and redirects of secrets that do not come from `securities` (Phase 16).
- A `reason` code on `ClientError`, and any change to events or observers.
