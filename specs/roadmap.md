---
type: constitution
section: roadmap
generated_by: spec-driven-agent
generated_at: 2027-01-01T00:00:00Z
confidence: high
---

# Roadmap

**Work from the top. The first phase without ✅ is next.**

## Goals

The way to 1.0.0, in order. Only the current goal has phases; the tickets of the next ones are listed under Next Goals.

1. **A runner you can trust (current):** credentials and secret inputs reach only the API they are meant for, and the runner conforms to Arazzo 1.0.x and 1.1.0, except for AsyncAPI steps (#122). Security comes first.
2. **Release 1.0.0:** reviewed and frozen API, beta channel, first stable release.

When a goal is finished, the next one becomes the current one and its tickets are grouped into phases.

## How It Works

**Order.** The position in this file is the priority. Phase 17 waits for other packages to be released; if they are not ready after Phase 16, Phase 18 starts in the meantime.

**Security is part of every change.** A pull request that touches requests, output, or events checks that no credential or secret input reaches another host, a log, or an observer, and adds a test where it could. A leak found along the way goes ahead of the phase in progress.

**Delivery.** A phase groups related tickets that are finished together. Each ticket gets its own pull request, so that it has its own squash commit, changelog line, and issue to close; tickets that share the same code share one (#104 and #112, and probably #518 and #526). Phase 16 and Phases 20 to 24 start with a feature spec, since they add behavior or share a design between tickets. The others are worked on straight from their tickets, which already hold the problem and the decision. So are #483 and OAI/Arazzo-Specification#711 in Phase 20, which share nothing with its spec.

**Priority values:** `High`, `Medium–High`, `Medium`. `(blocker)` is appended only when a phase fixes a gap that makes the system unsafe for its current intended use. Nothing in this roadmap carries `(blocker)` today.

**Lifecycle:** the pull request that finishes a phase appends ` ✅` (a single space followed by the U+2705 checkmark) to its `## Phase N — Title` heading. The leading space is load-bearing — completion-verify steps `grep -F` for the exact ` ✅` suffix. Phase numbers are stable identifiers: never renumbered, never reused. A shipped phase may later be shortened to its goal and moved to Shipped Phases, since the feature specs and the git history keep the details. New work takes the next number after the largest existing phase, wherever in the order it is placed.

## Phase 15 — Credentials stay where they belong ✅

**Goal:** an API key does not follow a redirect, and the CLI does not print inputs it refuses.  
**Depends on:** none  
**Priority:** High

In this order; a release follows, since the website already makes these promises.

- A repeated `--inputs` is reported without its value (#502).
- A request that carries an API key from `securities` in a custom header stops with a clear error on any redirect, unless the user allows it (#504). The runner never follows redirects itself. Breaking, so before 1.0.0.
- With the release, the security page on the website names the `swagger-client` bundled into the runner among the limits of the SBOM, and its command for the SBOM pins `--signer-workflow`. #534 later adds the copy to the SBOM itself.

## Phase 16 — Secret inputs stay secret

**Goal:** a secret input does not reach another host, a CI log, or an observer, in any workflow of a run.  
**Depends on:** Phase 15  
**Priority:** High

Both items need the same answer: how the runner knows that a value is secret.

- Secret inputs are masked by value in every workflow a run enters, without adding them to any event (#419).
- A secret input sent in a header through a parameter does not follow a redirect to another host either. The #504 fix covers only credentials set through `securities`. It gets its ticket when the spec is written.
- To settle in the spec: where the secret values are kept; a secret inside a longer value (`Bearer ...`) or encoded; whether a value stays secret when one workflow passes it to another; very short secrets, which would mask harmless text.

## Phase 17 — Runtime expression parser 4.x

**Goal:** the validator and the runner move to one new grammar together (#536).  
**Depends on:** none (waits for releases of `@swaggerexpert/arazzo-criterion`, ApiDOM, and `@speclynx/api-languageservice`)  
**Priority:** High

- Before the upstream releases, compare the `$components` grammar of Arazzo 1.0.1 and 1.1.0: the parser rejects `$components.inputs.<name>`, which the 1.0.1 grammar seems to allow. A grammar change goes into the same releases.
- The same `api-languageservice` release brings the rules Phase 25 needs: an unsupported Arazzo 1.x version (#423), an empty `successCriteria` list, and references to steps that have not run yet (#197).
- Upstream first: `arazzo-criterion` and ApiDOM in parallel, then `api-languageservice` on the new ApiDOM, each on `@swaggerexpert/arazzo-runtime-expression` 4.0.2 or later.
- Then the toolkit, in one PR. Until then #536, Dependabot's update, stays open although its checks pass: moving earlier would ship two grammars. It rejects some expressions that run today, so it is a breaking change that the validator and the runner make together, before 1.0.0.

## Phase 18 — Requests carry the data the document describes

**Goal:** no step sends or returns wrong data while the run still passes.  
**Depends on:** none  
**Priority:** High

- First, test what the 2027-01-01 specification check did not: `querystring` parameters, multipart bodies, OpenAPI 2.0 bodies (a document-level `consumes` included), security schemes, server selection, and retry references. Anything found becomes an issue, and is fixed in the phase it fits.
- A form body written as a string is sent as written, not garbled (#523), and so is a string property of a form whose schema is nullable or composed (#532).
- A path that uses a parameter twice is filled in instead of refused (#531). To settle: OpenAPI 3.2 documents, where the specification forbids such a path.
- Expressions embedded in a parameter value, such as `Bearer {$inputs.token}`, are evaluated (#518). One that resolves to nothing is an error and nothing is sent, as in payloads. To settle: whether `replacements[].value` is included.
- An embedded `null` is no longer filled in as an empty string (#526), by one rule for every place expressions are embedded.
- The JSON Pointer in `$inputs.<name>#/...` is honored (#524).
- `$inputs.a.b` is read as one name or as a nested value, decided and documented (#525, OAI/Arazzo-Specification#712).
- A Selector Object is rejected with a typed error until Phase 22 supports it. Today the selector itself is sent to the API.

## Phase 19 — Expressions and criteria of correct documents resolve

**Goal:** correct documents no longer fail on expressions, criteria, or operation references.  
**Depends on:** Phase 18  
**Priority:** High

- Expressions embedded in `regex`, `jsonpath`, and `xpath` conditions are evaluated (#521, a MUST), by the rules #518 sets: one that resolves to nothing is an error.
- `$request.path`, `$request.query`, and `$request.body#/...` resolve (#522), and so does `$workflows.<id>` for the workflow that is running (#527).
- The criterion versions `xpath-30` and `xpath-20` are accepted on the XPath 3.1 engine; `xpath-10` and the Goessner JSONPath draft stay rejected, and the matrix is documented (#95).
- An `operationPath` accepts both `{id}` and `%7Bid%7D`; braces that are not a runtime expression stay as written, and a mistyped expression is named in the error (#426).
- What `$workflows.<id>` means when two documents share a workflow id, decided and documented (#80, OAI/Arazzo-Specification#713).

## Phase 20 — A step without a response fails like any other step

**Goal:** `onFailure` and `retry` work when no response arrives.  
**Depends on:** none  
**Priority:** High

- A connection failure fails the step instead of stopping the run (#528). Cancelling through an `AbortSignal` still throws.
- Step `timeout` aborts and fails the step (#114), through the same mechanism. To settle: per attempt, or for all retries together.
- The `Retry-After` response header overrules `retryAfter` (#125, a SHOULD).
- Whether a failed step that ends the workflow with `end` fails the workflow, decided and documented (OAI/Arazzo-Specification#711). The runner treats it as not failed today.
- A missing server address gets an error that says what is missing and how to set it (#483).

## Phase 21 — Preflight a run

**Goal:** everything a run can reach is checked before the first request, and every problem is reported at once (#306).  
**Depends on:** none  
**Priority:** High

- Report malformed and unsupported constructs with typed errors before any request is sent.
- Until Phases 22 to 24 ship, reject the Arazzo 1.1.0 fields the runner silently ignores today; Phase 18 already does this for Selector Objects.

## Phase 22 — Selector Objects and replacement targets

**Goal:** Arazzo 1.1.0 Selector Objects and every payload replacement target work.  
**Depends on:** Phase 18, Phase 19  
**Priority:** Medium–High

- Selector Objects select their value in outputs, parameter values, payloads, and replacement values (#123). Today the selector object itself is passed on. To settle: what a JSONPath with several matches, or none, returns.
- Replacement targets accept JSONPath, XPath, and `targetSelectorType` (#124), sharing the selector code, also in a JSON payload written as a string.

## Phase 23 — Step dependencies

**Goal:** steps run in an order that satisfies `dependsOn` and output references (#104, #112, a MUST).  
**Depends on:** Phase 19, Phase 21, Phase 22  
**Priority:** Medium–High

- When `dependsOn` is used, steps are reordered so dependencies run first, keeping the listed order wherever possible; a cycle is an error before any request.
- Without `dependsOn`, a reference to the output of a later step is an error before any request, unless a `goto` or `retry` can make it valid.
- To settle: a jump that skips a step another step depends on.

## Phase 24 — Document identity with $self

**Goal:** `$self` sets the base URI, documents are found by identity (a MUST), and the `$self` expression resolves (#121).  
**Depends on:** none  
**Priority:** Medium–High

- Resolve relative source descriptions against `$self`, and match source descriptions by the identity a document declares.
- Evaluate the `$self` runtime expression.

## Phase 25 — The validator and the runner agree

**Goal:** a document gets the same verdict from both.  
**Depends on:** Phase 17, Phase 23  
**Priority:** Medium

- `inputs` schemas keep the keywords beside a circular `$ref`, and schemas from OpenAPI 2.0 / 3.0 documents are not read as JSON Schema 2020-12 (#406).
- An empty `successCriteria` list is rejected by the runner once the validator reports it as an Error (#197; waits for that rule).
- An Arazzo 1.x version the validator does not know gets a diagnostic (#423).
- The validator reports a reference to the output of a later step and a `dependsOn` cycle, as the runner does after Phase 23 (#197).

## Phase 26 — Settle what the specification leaves open

**Goal:** every open question about the specification has a documented answer before changing it would be a breaking change.  
**Depends on:** Phase 18, Phase 19, Phase 20  
**Priority:** Medium

- Check the decisions on #525, #80, and OAI/Arazzo-Specification#711 against any answer from upstream, before the API review.

## Phase 27 — Remaining conformance fixtures

**Goal:** the supported Arazzo 1.0.0 / 1.0.1 / 1.1.0 range is exercised by this repository's own tests.  
**Depends on:** Phase 18, Phase 19, Phase 20, Phase 21, Phase 22, Phase 23, Phase 24, Phase 25  
**Priority:** High

- Add minimal `1.0.0` and `1.1.0` fixtures next to the `1.0.1` ones: none exist in `parser` and `resolver`, only a few in `validator` and `runner`.
- Phases 18 to 25 bring their own fixtures; this phase covers what they leave.

---

## Next Goals

### Release 1.0.0

In this order:

1. The `validate` formatters handle a `Diagnostic.message` that is not a string (#425).
2. Runner API review (#78): classify every export of `src/index.ts` as a public building block or internal; remove or `@internal` the latter.
3. The same review for `parser`, `resolver`, `validator`, and `cli`. Then freeze the API: any later change to a published export is a breaking change and needs a decision.
4. Switch `release.yml` from `--preid alpha` to `--preid beta`; cut the first beta.
5. The SBOMs of `runner` and `cli` list the bundled `swagger-client` (#534), as the security page promises for every runtime dependency.
6. The official petstore workflows (#79, #106) are green against a live petstore at release time.
7. `usearazzo/website` has a `_reference` page for every package that matches its `src/index.ts`, and its list of missing Arazzo 1.1.0 features is empty except for AsyncAPI.
8. Drop `--preid` in `release.yml`; cut `1.0.0`; update `.github/SECURITY.md` to the supported `1.x` range.

---

## Shipped Phases

The commands under `.claude/skills/` read these headings to tell which feature specs are finished.

Phases 2, 6, 7, 10, 13, and 14 were planned under an earlier roadmap and never started under those numbers, which are retired. Older specs still mention them: Phase 2 (fixtures) is now Phase 27; 6 (runner test coverage) is #529 and 10 (browser smoke tests) is #530, neither a condition for 1.0.0; 7 (runner API review), 13 (API freeze), and 14 (1.0.0) are under Next Goals.

## Phase 1 — Publish @usearazzo/resolver ✅

**Goal:** `@usearazzo/resolver` is on npm with a surface that covers dereferencing, resolving, and bundling for Arazzo and OpenAPI; the first release is cut by hand, every release after it goes through `release.yml` trusted publishing.

## Phase 3 — Validator rules reference on the website ✅

**Goal:** every rule the validator enforces is documented where the parser reference already lives.

## Phase 4 — Publish @usearazzo/validator ✅

**Goal:** the validator is installable from npm.

## Phase 5 — Runner runs the official petstore workflow, then publishes ✅

**Goal:** the runner executes the official petstore workflow end to end against a live petstore, and `@usearazzo/runner` goes on npm the moment it does. This is the only publishing gate.

## Phase 8 — Runner Arazzo 1.0.x MUST items ✅

**Goal:** the runner honors every 1.0.x MUST it currently misses.

## Phase 9 — Runner entry facade ✅

**Goal:** a consumer can run a workflow with one call.

## Phase 11 — CLI package ✅

**Goal:** `@usearazzo/cli` exists per the #84 proposal, wrapping the validator and runner. Shipped with `validate` and `run-workflow`; further commands have their own issues.

## Phase 12 — Runner Arazzo 1.1.0 input channel and criterion semantics ✅

**Goal:** the two 1.1.0 items that change observable behavior the most land first after publish.
