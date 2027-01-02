# Phase 15 Requirements — Credentials stay where they belong

## Scope

Two places where a secret leaves the place it was meant for are closed.

In the CLI, two refusals of `usearazzo run-workflow` no longer repeat on stderr the text they refuse. A repeated `--inputs` or `--workflow-id` is reported by the name of the option alone, and so is an unknown option with text joined to it, such as `--input='{"password":"hunter2"}'` (#502 and its comment), whether it stands after the command name or before it. The exit code stays `2`.

In the runner, a request that carries an API key from `securities` in a custom header or in a cookie is not redirected. When the API answers such a request with a redirect, the run stops with a `ClientError` that names the new address and says how to allow the redirect (#504, decision of 2027-01-01). Every other request is redirected by `fetch` as today, and the runner still follows no redirect with its own code.

A release follows the phase, and the website is updated with it: the Redirects section and the `ClientError` row of the Runner reference, and on the security page the `swagger-client` bundled into the runner among the limits of the SBOM, with `--signer-workflow` in the command that extracts the SBOM.

## Out of Scope

- Secret inputs: masking them in every workflow of a run (#419), and a secret input sent in a header through a parameter that follows a redirect. Both are Phase 16.
- An API key that a request interceptor or a workflow parameter adds. The runner cannot tell that it is one; this is documented as a limit (#504).
- An API key in the query. The redirect's own address is used, so the key is passed on only if the server copies it there (#504).
- Following redirects with the runner's own code, in any form: dropping headers for another origin, following only the same origin, counting redirects. This is what closed #509.
- A command-line flag or a YAML configuration key that allows a redirect. The way to allow one is `request.redirect = 'follow'` in a request interceptor.
- Failing the step instead of stopping the run. A request that gets no response fails the step in Phase 20 (#528); a refused redirect stays an error that stops the run.
- `Authorization` on Node.js before 18.17. `fetch` there passes it on to another origin (18.0.0 and 18.2.0 tried), so `http` and `oauth2` credentials and an API key sent as `Authorization` reach the other host on those releases. Documented as a limit, with the cookie note the website already has.
- The argument of `--timeout`, `--max-steps` and `--format`, which commander repeats when it is invalid, and a workflow id that is not in the document. `--timeout --inputs='{...}'` therefore still prints what `--timeout` took as its argument. That echo (`'abc' is not a number`) helps in every ordinary case, and the value of these options is not a secret.
- Listing the bundled `swagger-client` in the SBOM itself (#534, under Release 1.0.0). This phase only names the limit on the website.
- The `validate` command. Its options hold no secrets.
- What `run-operation` does with a redirect (#84).

## Decisions

### A refused option is reported by its name, never by its text

The text that follows `--inputs` can hold passwords and tokens, and commander prints it before the action runs, so before any masking is set up. `--inputs` and `--workflow-id` are therefore collected, and their number is checked in the action, whose messages are sanitized and masked. Both are reported the same way, although a workflow id is not a secret, so there is one rule to remember. An unknown option is cut after its name: a long option after the characters that can form a name (`--` followed by letters, digits and hyphens), a short option after its letter. A cut at `=` alone would still print `--inputs{...}`, `--inputs:{...}` and an option and its value given as one argument. The hint `(Did you mean --inputs?)` then appears for `--input=<value>` as it does for `--input <value>`. When the name that is left is an option the command has, such as `--verbose=true`, the error says that the option takes no value, instead of calling it unknown and suggesting itself. The same rule is set on the program, which refuses a `run-workflow` option written before the command name. A person who mistypes an option in CI expects to be told which option, not to find the password in the log.

`unknownOption` is a method commander does not declare in its typings; the override is written against commander 14 and pinned by the tests.

### An API key from securities stops at a redirect, on the same host too

When the request carries an API key from `securities` in a header other than `Authorization`, or in a cookie, and the response is a redirect, the run stops. This holds for a redirect to the same host as well: following only those would mean following redirects without `fetch`, which is what #509 did and why it was closed. The cost differs by the kind of redirect. An API that moved, or that redirects `http` to `https`, needs its new address in the document or in `--server`; the error names it, so the fix is one line. A redirect of one path (to a trailing slash), a `303` after a `POST`, and a redirect to a download address that differs per request have no address to write down: they need `request.redirect = 'follow'` in a request interceptor, which for the CLI means a JavaScript configuration file, and the key is then passed on as today. The alternative, passing the key on silently in every case, cannot be noticed by the person who runs the document.

A requirement counts only when `buildRequest` applies a key for it: its entry in `securities.authorized` is neither missing nor empty.

`Authorization` is left out because `fetch` drops it on the way to another origin, on Node.js 18.17 and later and in browsers, so `http` and `oauth2` schemes, and an API key sent as `Authorization`, are redirected as today. Stopping them too would break every API with bearer authentication that redirects, to protect the few runs on a Node.js release that is older than 18.17; those are named as a limit instead.

### An API key in a cookie gets the same rule

#504 left this to settle. Node.js releases such as 18.17 pass `Cookie` on to another origin, and Node.js 18 is the floor of the runner. One rule for every Node.js release is simpler to explain than a rule by version, and the runner has no version branches for its runtime.

### A 3xx that is not a redirect still reaches the step

Only a response with status `301`, `302`, `303`, `307` or `308` and a `Location` header is a redirect. A `304`, a `300`, or one of the five without `Location` is handed to the step, whose `successCriteria` judge it as any other status. #504 left this to settle; it is what `fetch` itself does with such responses.

### A request with its own redirect mode is left alone

When a request interceptor has set `request.redirect`, to any value, the rule does not apply and `fetch` does as it is told. `'follow'` is how a user allows the redirect; `'manual'` and `'error'` keep working as the website documents them today.

### The rule lives in OpenAPIOperationExecutor

After the interceptors have run, the executor sets `request.redirect = 'manual'` on a request the rule covers, and refuses the redirect response the client hands back. The default client passes the whole request to `fetch`, so it needs no change, and a custom `HTTPClient` that passes `redirect` on is covered too. The alternative, the rule inside `httpClientFetch`, would need the client to know which requests carry a key from `securities`, and would leave every custom client out.

### The error is a ClientError that names the new address without its secrets

The message names the address the API redirects to, resolved against the address of the request, without its query, fragment, user name and password, and says that `request.redirect = 'follow'` in a request interceptor allows the redirect. `operationPath` and `uri` are set as for a request that could not be sent. No new error class and no `reason` code: `ClientError` carries none today. In a browser, `redirect: 'manual'` hides the status and the address, so the error there says that the request was redirected, without the address. A `Location` that cannot be read as an address gives the same error without an address, never an error of another type.

### A fix, with a Migrating note

The roadmap calls the rule breaking, because a run that relied on such a redirect now stops. No export changes, so by the project's rule for the footer the commit is a plain `fix(runner)` without `BREAKING CHANGE`. The GitHub release notes of the release that ships it get a short Migrating section: the before and after, and the two ways through (the final address, or `request.redirect = 'follow'`).

## Constraints

- **The runner never follows redirects itself** (`specs/tech-stack.md`, Constraints and Conventions). The rule stops a request; it does not reroute it. No code reads `Location` to send a second request.
- **The `HTTPClient` seam resolves for every HTTP status.** The client still resolves with the `3xx` response, and the executor is the one that refuses it. `httpClientFetch` stays one line. The contract gains one line: a client honors `request.redirect`, as it honors `request.signal`. A custom client that ignores it follows the redirect with the key, which the TSDoc and the website say.
- **Authentication is not modeled** (`specs/mission.md`, Decisions). The rule reads `securities` and the Security Scheme Objects that `buildRequest` already applies; it adds no security model of its own.
- **Credentials reach only the API they are meant for, and never a log or an observer** (`specs/mission.md`, What Success Looks Like). The error message is printed by the CLI and can reach an observer, so it holds no query, fragment or userinfo.
- **Authoring errors throw, failed runs resolve.** A refused redirect throws a `ClientError`, as a request that could not be sent does today. It is not recorded as a failed step.
- **The workflow layer stays protocol-agnostic.** The rule lives in the OpenAPI executor; `WorkflowExecutor` and `StepExecutor` do not learn about redirects.
- **Isomorphic.** The runner is bundled for the browser, where a manual redirect gives an opaque response. The rule handles that response and uses nothing that only Node.js has.
- **Node.js 18 is the floor.** `fetch` on Node.js 18 accepts `redirect: 'manual'` and returns the `3xx` response; nothing newer is used.
- **Security is part of every change** (`specs/roadmap.md`, How It Works). Each of the two changes adds a test that the secret does not appear where it could.
- **Public API is deliberate.** No export is added or removed. The TSDoc of `securities` and of `httpClientFetch` says what happens on a redirect.

## Context

The website already promises that credentials go only to the API they are meant for, and its Redirects section tells the reader what `fetch` passes on to another host. Phase 15 is first on the roadmap because of that promise: both tickets are leaks that exist today, and the stricter redirect rule would be a breaking change after 1.0.0.

#504 has a history. #509 implemented a finer rule, following redirects in the default client and dropping headers on the way to another origin, and was closed without merging, because a partial copy of `fetch` broke redirects that work. The decision of 2027-01-01 keeps the protection and drops the copy: a request with a key is stopped, and everything else is left to `fetch`. Phase 16 extends the same protection to secret inputs, once the runner knows which values are secret.

The roadmap says this phase is worked on straight from its tickets, each in its own pull request. This spec exists on the maintainer's request and does not change that: Group 1 of the plan can land as its own pull request, and Groups 2 and 3 as the second; `validation.md` says which checks each one must pass. The short package READMEs link to the website (`packages/runner/README.md`, the table that lists `securities` and `requestInterceptor`); the reference text lives there and is updated after the release.
