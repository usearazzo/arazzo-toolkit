## Reviews

Two reviews, and a third when it is needed:

| Review | Runs on | When |
|---|---|---|
| `adversarial-workflow` skill | code, and Markdown such as the roadmap, specs and lessons | always |
| built-in `/code-review` | code only | always, in parallel with the adversarial review |
| built-in `/security-review` | code only | when you judge that the change needs it |

Every skill in this repo that reviews its own output — `/sdd-implement-spec`, `/sdd-new-spec`, `/sdd-new-phase`, `/sdd-distill-lessons`, `/review-community` — reviews through the `adversarial-workflow` skill (`.claude/skills/adversarial-workflow/`). `/sdd-implement-spec` and `/review-community` review code, so they run the built-in reviews too.

A pull request that is worked on straight from its ticket, without a spec, gets the same reviews before it is pushed when it changes code under `packages/*/src/`, with the dimensions `correctness`, `tests` and `risk`.

### Adversarial review

Each calling skill names the **scope** (what is reviewed) and its **dimensions** (two searches each). Everything else follows this contract:

1. **Load the skill.** Invoke `Skill` with `skill: "adversarial-workflow"` and follow it: adapt `skeleton.js`, run `check.cjs` on the adapted script, launch with `Workflow`. A calling skill's instruction to run this review is the opt-in the skill asks for, and its output lands somewhere durable — do not ask again.
2. **Profile `lean` by default.** Use `standard` or `deep` only when the user asks for it in their own words ("thorough", "deep review", `profile: deep`). State the profile and the estimated number of agents in one line at launch.
3. **Orientation** is structure only: the file list in scope, the spec/rule paths each dimension needs, and how to run the relevant checks (`source ~/.nvm/nvm.sh && nvm use`, `cd packages/<pkg> && npm test`). Never put claims or the author's reasoning in it.
4. **Say in `RULES` what counts as evidence.** Code diffs: the command that was run, with its output. Markdown (roadmap, lessons, specs): the quote, checked against the cited file and line.
5. **Map the result** into the calling skill's report:
   - `confirmed` by `severity`: `blocking` → **Blockers**, `material` → **Suggestions**, `cosmetic` → **Nits**. Report duplicates as one, and mark `existed_before` findings as not caused by the change, and those with `secondOpinionMissing` as half checked;
   - `unverified` → settle it by opening the code; what you cannot settle goes into a separate **Unverified** list, never into Blockers;
   - `nits` → **Nits**, tagged `(unchecked)`. Leave out the ones marked `disproved`. If `nitsReviewed` is false, read them yourself first: one may be underrated;
   - `refuted` findings are dropped, but read their votes first: a real defect inside a wrong claim is surfaced as a Suggestion tagged `(from refuted finding)`;
   - always print the counts: confirmed / unverified / refuted / nits, plus `lostDimensions` and `metrics.agents.failures` if non-empty (such a run is incomplete — say so).
6. **One run per skill invocation.** Do not re-launch after fix-ups; the calling skill's own verification checks cover fix-ups.
7. **Record the outcome** as the skill describes, in the local file only.
8. **On failure** of the Workflow tool, surface the error and continue the calling skill as `review skipped — <one-line error>`. The built-in reviews still count, but they do not replace it: say that it is missing.

### Built-in reviews

1. **Launch in parallel.** Start the adversarial `Workflow` first, since it runs in the background, then invoke `Skill` with `skill: "code-review"` and `args: "medium"` plus the target (nothing for the current branch, the number for a pull request). Always name the level; without one, the skill reuses the last one typed. Use `high` or above only when the user asks for it.
2. **Findings only.** Never pass `--fix` or `--comment`: the calling skill decides what is fixed or posted.
3. **Security review: your call.** Run `security-review` as well when the change touches credentials, redirects, masking or other output, events, loading of documents, file paths, or the parsing of input that is not trusted. Say in one line that you run it, or why not. It reviews the pending changes on the current branch, so for someone else's pull request, which is not checked out, use a `security` dimension, marked `twice: true`, in the adversarial review instead.
4. **Wait for every review, then merge the results** into one list. Report a defect that several reviews found once, and name them: `(adversarial, code-review)`. A finding only a built-in review has was not refuted by anyone: re-open the code it points at, drop it if it does not hold, and otherwise tag it `(code-review)` or `(security-review)`.
5. **On failure** of one review, say which one is missing and go on with the others.
