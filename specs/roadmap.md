---
type: constitution
section: roadmap
generated_by: spec-driven-agent
generated_at: 2027-01-01T00:00:00Z
confidence: high
---

# Roadmap

**Phases marked ✅ have shipped; everything else is planned.**

The goal is the first stable release, 1.0.0, with a runner that conforms to Arazzo 1.0.x and 1.1.0, except for AsyncAPI steps (#122). All five packages are published on the alpha channel. The phases come from a line-by-line comparison of the runner with the 1.1.0 specification on 2027-01-01, and from the open issues. Each phase is a shippable, independently reviewable, and testable slice of work.

**Order of work.** Phases are listed by number; they are worked on in this order:

1. Wrong data and leaked secrets: Phases 15 and 16.
2. Correct documents that fail: Phases 17 and 18.
3. Preflight: Phase 19.
4. Arazzo 1.1.0 features: Phases 20, 21, and 22.
5. Agreement and open questions: Phases 24 and 25, and Phase 23 as soon as the packages it waits for are released.
6. Release: Phases 7, 13, and 14.

Phase 2 runs alongside Phases 15 to 24. Phases 6 and 10 do not gate 1.0.0 and fit in whenever there is room.

**How phases are delivered.** A phase groups related tickets that are finished together. Each ticket gets its own pull request, so that it has its own squash commit, changelog line, and issue to close; tickets that share the same code share one (#104 and #112, and probably #518 and #526). The pull request that finishes the phase adds its ✅. Phases 18 to 22 start with a feature spec, since they add behavior or share a design between tickets. The others are worked on straight from their tickets, which already hold the problem and the decision.

**Priority values:** `High`, `Medium–High`, `Medium`. `(blocker)` is appended only when a phase fixes a gap that makes the system unsafe for its current intended use. Nothing in this roadmap carries `(blocker)` today.

**Lifecycle:** when a phase ships, append ` ✅` (a single space followed by the U+2705 checkmark) to its `## Phase N — Title` heading — do not delete or renumber it. The leading space is load-bearing — completion-verify steps `grep -F` for the exact ` ✅` suffix. Phase numbers are stable identifiers; shipped phases stay in the file as history, and may be shortened to their goal, since the feature specs under `specs/` and the git history keep the details. New work takes the next number after the largest existing phase.

## Phase 1 — Publish @usearazzo/resolver ✅

**Goal:** `@usearazzo/resolver` is on npm with a surface that covers dereferencing, resolving, and bundling for Arazzo and OpenAPI; the first release is cut by hand, every release after it goes through `release.yml` trusted publishing.

## Phase 2 — Arazzo version conformance fixtures

**Goal:** the supported Arazzo 1.0.0 / 1.0.1 / 1.1.0 range is exercised by this repository's own tests, and the areas the 2027-01-01 specification check did not test are covered.  
**Depends on:** none; grows with Phases 15 to 24  
**Priority:** High

- Add minimal `1.0.0` and `1.1.0` fixtures next to the `1.0.1` ones: none exist in `parser` and `resolver`, only a few in `validator` and `runner`.
- In the runner, cover `querystring` parameters, multipart bodies, OpenAPI 2.0 bodies, security schemes, server selection, and retry references. Anything found becomes an issue and joins the matching phase.
- Each of Phases 15 to 24 adds its own fixtures. This phase closes when the last of them has.

## Phase 3 — Validator rules reference on the website ✅

**Goal:** every rule the validator enforces is documented where the parser reference already lives.

## Phase 4 — Publish @usearazzo/validator ✅

**Goal:** the validator is installable from npm.

## Phase 5 — Runner runs the official petstore workflow, then publishes ✅

**Goal:** the runner executes the official petstore workflow end to end against a live petstore, and `@usearazzo/runner` goes on npm the moment it does. This is the only publishing gate.

## Phase 6 — Runner coverage for untested modules

**Goal:** every runner module has a dedicated spec.  
**Depends on:** none  
**Priority:** Medium

- Add specs for `abort.ts`, `HTTPClientFetch`, `ParameterDelivery`, `ArazzoValueResolver`, `StepParameterResolver`, and the index classes. Not a gate for 1.0.0.
- Add a `ParameterDelivery` test that pins swagger-client's `'{in}.{name}'` addressing so a vendored-bundle bump surfaces drift.

## Phase 7 — Runner pre-1.0 API surface review

**Goal:** every export in the runner barrel is a deliberate building block or is marked internal (#78), while the alpha channel still permits breaking changes.  
**Depends on:** Phases 15 to 25  
**Priority:** Medium–High

- Classify each `src/index.ts` export as public building block or internal decomposition; remove or `@internal` the latter, following `WorkflowCallStack`, `StepRetryRunner`, and `StepTransitionInterpreter`.
- Regenerate the api-extractor rollup and update the README so every public symbol has an entry.

## Phase 8 — Runner Arazzo 1.0.x MUST items ✅

**Goal:** the runner honors every 1.0.x MUST it currently misses.

## Phase 9 — Runner entry facade ✅

**Goal:** a consumer can run a workflow with one call.

## Phase 10 — Browser bundle smoke tests

**Goal:** the isomorphic contract is verified, not assumed.  
**Depends on:** none  
**Priority:** Medium

- Add a browser smoke test per library that loads the UMD bundle in a headless browser and exercises one call. Not a gate for 1.0.0.
- Run it in `nightly-build.yml` first; promote to `build.yml` once stable.

## Phase 11 — CLI package ✅

**Goal:** `@usearazzo/cli` exists per the #84 proposal, wrapping the validator and runner. Shipped with `validate` and `run-workflow`; further commands are listed under Later Phases.

## Phase 12 — Runner Arazzo 1.1.0 input channel and criterion semantics ✅

**Goal:** the two 1.1.0 items that change observable behavior the most land first after publish.

## Phase 13 — API freeze and beta channel

**Goal:** every published package's public surface is reviewed, frozen for 1.x, and released under `beta`.  
**Depends on:** Phase 2, Phase 7  
**Priority:** Medium–High

- Run the public-vs-internal pass of Phase 7 over `parser`, `resolver`, `validator`, and `cli`; mark internals `@internal`, regenerate the api-extractor rollups.
- Switch `release.yml` from `--preid alpha` to `--preid beta`; cut the first beta.
- From this point any change to a published export is a breaking change and needs a decision, not a commit.

## Phase 14 — 1.0.0 GA

**Goal:** the first release without a prerelease tag.  
**Depends on:** Phase 13  
**Priority:** Medium–High

- The official petstore workflows (#79, #106) are green against a live petstore at release time.
- `usearazzo/website` has a `_reference` page for every package, each checked against `src/index.ts` and the rolled-up `.d.ts`, and the list of missing Arazzo 1.1.0 features on the runner page is empty except for AsyncAPI.
- Drop `--preid` in `release.yml`; cut `1.0.0`; update `.github/SECURITY.md` to the supported `1.x` range.

## Phase 15 — Requests carry the data the document describes

**Goal:** no step sends or returns wrong data while the run still passes.  
**Depends on:** none  
**Priority:** High

- A form body written as a string is sent as written, not garbled (#523).
- Expressions embedded in a parameter value, such as `Bearer {$inputs.token}`, are evaluated (#518). One that resolves to nothing is an error and nothing is sent, as in payloads. To settle: whether `replacements[].value` is included.
- An embedded `null` is no longer filled in as an empty string (#526), by one rule for every place expressions are embedded.
- The JSON Pointer in `$inputs.<name>#/...` is honored (#524).

## Phase 16 — Credentials stay where they belong

**Goal:** secrets do not reach another host, a CI log, or an observer.  
**Depends on:** none  
**Priority:** High

- A repeated `--inputs` is reported without its value (#502).
- A request that carries an API key from `securities` in a custom header stops with a clear error on any redirect, unless the user allows it (#504). The runner never follows redirects itself. Breaking, so before 1.0.0.
- Secret inputs are masked by value in every workflow a run enters, without adding them to any event (#419).

## Phase 17 — Expressions and criteria of correct documents resolve

**Goal:** correct documents no longer fail on expressions, criteria, or operation references.  
**Depends on:** Phase 15  
**Priority:** High

- Expressions embedded in `regex`, `jsonpath`, and `xpath` conditions are evaluated (#521, a MUST), by the rules #518 sets.
- `$request.path`, `$request.query`, and `$request.body#/...` resolve (#522), and so does `$workflows.<id>` for the workflow that is running (#527).
- The criterion versions `xpath-30` and `xpath-20` are accepted on the XPath 3.1 engine; `xpath-10` and the Goessner JSONPath draft stay rejected, and the matrix is documented (#95). Compare the `$components` grammar of 1.0.1 and 1.1.0 along the way.
- An `operationPath` accepts both `{id}` and `%7Bid%7D`; braces that are not a runtime expression stay as written, and a mistyped expression is named in the error (#426).

## Phase 18 — A step without a response fails like any other step

**Goal:** `onFailure` and `retry` work when no response arrives.  
**Depends on:** none  
**Priority:** High

- A connection failure fails the step instead of stopping the run (#528). Cancelling through an `AbortSignal` still throws.
- Step `timeout` aborts and fails the step (#114), through the same mechanism. To settle: per attempt, or for all retries together.
- The `Retry-After` response header overrules `retryAfter` (#125, a SHOULD).

## Phase 19 — Preflight a run

**Goal:** everything a run can reach is checked before the first request, and every problem is reported at once (#306).  
**Depends on:** none  
**Priority:** High

- Report malformed and unsupported constructs with typed errors before any request is sent.
- Until Phases 20 to 22 ship, reject the Arazzo 1.1.0 fields the runner silently ignores today.

## Phase 20 — Selector Objects and replacement targets

**Goal:** Arazzo 1.1.0 Selector Objects and every payload replacement target work.  
**Depends on:** Phase 17  
**Priority:** Medium–High

- Selector Objects select their value in outputs, parameter values, payloads, and replacement values (#123). Today the selector object itself is passed on. To settle: what a JSONPath with several matches, or none, returns.
- Replacement targets accept JSONPath, XPath, and `targetSelectorType` (#124), sharing the selector code, also in a JSON payload written as a string.

## Phase 21 — Step dependencies

**Goal:** steps run in an order that satisfies `dependsOn` and output references (#104, #112, a MUST).  
**Depends on:** Phase 17, Phase 19  
**Priority:** Medium–High

- When `dependsOn` is used, steps are reordered so dependencies run first, keeping the listed order wherever possible; a cycle is an error before any request.
- Without `dependsOn`, a reference to the output of a later step is an error before any request, unless a `goto` or `retry` can make it valid.
- To settle: a jump that skips a step another step depends on.

## Phase 22 — Document identity with $self

**Goal:** `$self` sets the base URI, documents are found by identity (a MUST), and the `$self` expression resolves (#121).  
**Depends on:** none  
**Priority:** Medium–High

- Resolve relative source descriptions against `$self`, and match source descriptions by the identity a document declares.
- Evaluate the `$self` runtime expression.

## Phase 23 — Runtime expression parser 4.x

**Goal:** the validator and the runner move to one new grammar together (#497).  
**Depends on:** releases of `@swaggerexpert/arazzo-criterion`, ApiDOM, and `@speclynx/api-languageservice`  
**Priority:** Medium–High

- Upstream first: `arazzo-criterion` and ApiDOM in parallel, then `api-languageservice` on the new ApiDOM, each on `@swaggerexpert/arazzo-runtime-expression` 4.0.2 or later.
- Then the toolkit, in one PR. Moving earlier would ship two grammars. It rejects some expressions that run today, so it lands before 1.0.0.

## Phase 24 — The validator and the runner agree

**Goal:** a document gets the same verdict from both, and reporting it never fails.  
**Depends on:** none  
**Priority:** Medium

- `inputs` schemas keep the keywords beside a circular `$ref`, and schemas from OpenAPI 2.0 / 3.0 documents are not read as JSON Schema 2020-12 (#406).
- An empty `successCriteria` list is rejected by the runner once the validator reports it as an Error (#197; waits for that rule).
- An Arazzo 1.x version the validator does not know gets a diagnostic (#423).
- The `validate` formatters handle a `Diagnostic.message` that is not a string (#425).

## Phase 25 — Settle what the specification leaves open

**Goal:** three ambiguities have a documented answer before changing it would be a breaking change.  
**Depends on:** answers upstream, or our own decision before Phase 7  
**Priority:** Medium

- Whether `$inputs.a.b` is one name or a nested value (#525, OAI/Arazzo-Specification#712).
- What `$workflows.<id>` means when two documents share a workflow id (#80, OAI/Arazzo-Specification#713).
- Whether a failed step that ends the workflow with `end` fails the workflow (OAI/Arazzo-Specification#711). The runner treats it as not failed today.

---

## Later Phases (Not Yet Planned)

None of these gates 1.0.0.

- Limits for loading documents that are not trusted: schemes, hosts, size, redirects, count (#307). Opt-in. Needed before the MCP server (#309).
- AsyncAPI v3 steps (#122) — deliberately excluded; revisited only by an explicit decision.
- CLI: `bundle` and `dereference` commands (#429, #430), and commands for the operations of an OpenAPI document (#517).
- Validator: OpenAPI source descriptions (#212), and further rules (#197).
- Runner: record/replay (#101); resumable execution (#96); request/response validation against OpenAPI schemas (#100); retry delay policy (#98); cookie jar (#118).
- A per-hook event-type filter for `instrument()` (an optional `types` list), so building blocks build and snapshot only the events some observer wants. Picked up on request, or when profiling shows the snapshots matter.
- Ecosystem items from the website roadmap: GitHub Action, MCP server (#309), MCP compiler, VS Code extension, language service, Arazzo transformers. Placement (this monorepo or a sibling repository) is decided per item when it is started.
- Modeling Arazzo securities in the runner, only if a future Arazzo version defines a security model.

<!-- Only include items here if they are clearly out of current scope. -->
