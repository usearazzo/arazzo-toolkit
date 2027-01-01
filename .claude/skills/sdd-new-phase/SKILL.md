---
name: sdd-new-phase
description: Add a new active phase to specs/roadmap.md, from a ticket under Next Goals or a new idea. Parses existing phases (active and ✅-completed) to compute the next stable phase number per the lifecycle rule, grounds the proposal against specs/mission.md and specs/tech-stack.md, groups structured questions (goal, dependencies, priority) via AskUserQuestion, then collects a freeform bullet list for the phase body. Edits specs/roadmap.md in place, then runs the adversarial review (adversarial-workflow skill, lean profile) against the pending change before stopping — committing, pushing, and opening a PR are left to the user. Does not create a feature spec; that is /sdd-new-spec's job.
argument-hint: "[short title, one-sentence intent, or issue number] (optional)"
metadata:
  internal: true
---

# /sdd-new-phase — add a new active phase to the roadmap

You are operating within a Spec-Driven Development (SDD) workflow. See `.claude/rules/sdd-constitution.md`.

The **constitution** (mission / tech-stack / roadmap) already exists in `specs/`. This skill adds a fresh active phase — a shippable, independently reviewable, testable vertical slice of work — to `specs/roadmap.md` as a new `## Phase N — Title` block. After writing the edit it runs the adversarial review against the pending change, then stops. Branching, committing, and opening a PR are user actions. Once the roadmap change is merged, `/sdd-new-spec <N>` materializes the phase into a feature spec.

## Inputs

Argument in `$ARGUMENTS` (optional):

- empty → prompt the user for a one-sentence description of the phase
- issue number (`#504`) or the text of an item under `## Next Goals` → that item is the starting point for title, goal and bullets; related items may be grouped into the same phase
- short title or one-sentence intent → used as the starting point for title + goal derivation

## Hard constraints

- **Roadmap-only — zero code changes, zero git actions.** This skill never modifies anything outside `specs/roadmap.md`. It does not run `git`, `gh`, or any commit / branch / push / PR commands. The user handles git themselves after reviewing the edit.
- **Do not renumber existing phases.** Phase numbers are stable identifiers; completed phases stay in the file with a `✅` marker on their heading (per the lifecycle rule in `specs/roadmap.md`). The new phase number is always `max(all existing phase numbers) + 1` — count both active and ✅-completed phases.
- **Do not create a feature spec.** That is `/sdd-new-spec`'s job.
- **Do not touch the `## Shipped Phases` section.**
- **A ticket is in a phase or under `## Next Goals`, never in both.** When a phase takes over an item, remove it from `## Next Goals` in the same edit. Touch no other item.
- **Do not write to disk before AskUserQuestion completes.** The structured questions lock in decisions that shape the entry; writing early wastes the call.
- **Ground the phase against `specs/mission.md` and `specs/tech-stack.md`.** If the proposal obviously conflicts with the constitution (outside mission scope, violates a tech-stack invariant), stop and surface the conflict before asking the user to lock decisions.
- **`Depends on:` must reference real active phases.** If the user names a dependency, it must match a current `## Phase N — Title` in `specs/roadmap.md` (case-insensitive contains match is fine). Typos get corrected; invented names get rejected.

## Phase 0 — Load context

Load in parallel:

- @specs/mission.md
- @specs/tech-stack.md
- @specs/roadmap.md
- @specs/lessons.md
- @.claude/rules/sdd-constitution.md

No git state checks — this skill doesn't touch git.

After loading, scan `specs/lessons.md` for any lessons that apply to the proposed phase. Carry the relevant ones into Phase 2 (use them to shape `AskUserQuestion` options where appropriate) and Phase 4 (apply them when writing the phase body). Mention in Phase 6 which lessons influenced the entry. The lessons file is operational, not load-bearing: a lesson that does not apply to this phase is fine to skip — do not force-fit guidance.

## Phase 1 — Parse roadmap, propose phase identity

Parse `specs/roadmap.md` to extract:

- Every phase block (`## Phase N — Title`, with or without a trailing `✅`): number, title, goal, `Depends on:`, `Priority:`, and a `completed` flag set when the heading ends with `✅`. Include the phases under `## Shipped Phases`.
- **Active phases** are those without `✅`; **completed phases** are those with `✅`. The duplicate-overlap check below runs against active phases only — overlapping with already-shipped work is not a conflict.
- **Next phase number**: `max(all phase numbers, active and completed) + 1`. Phase numbers never get reused, so completed phases count toward the ceiling.

**Goal check:** the roadmap holds phases for its current goal only (`## Goals`). If the release does not need it at all, suggest a GitHub issue instead and stop. If it belongs to a later goal, say so and ask whether it goes under that goal in `## Next Goals` instead. If yes, add one item there, skip Phases 2 to 5, and report it. The user may still choose a phase.

**Goal switch:** if every phase of the current goal carries `✅`, ask the user whether to make the next goal current. If yes: in `## Goals`, append ` ✅` to the finished goal's line and move `(current)` to the next goal; move the finished phases to `## Shipped Phases`; then propose how to group the new goal's items into phases, in their order, and run Phases 2 to 4 for each group the user confirms. Remove the goal's section from `## Next Goals` once it is empty.

If `$ARGUMENTS` is empty, prompt the user for a one-sentence description of what the phase delivers.

**Duplicate-overlap check:** if the proposal obviously overlaps with an existing active phase (strong keyword overlap with a phase title or goal), surface the overlap to the user and ask whether to proceed anyway, merge into the existing phase, or cancel. If it matches an item under `## Next Goals`, use that item as the starting point. Do not silently proceed past an apparent duplicate.

**Constitution-conflict check:** reason briefly about whether the proposal fits within the project's mission scope and tech-stack invariants. If there is an obvious conflict (proposes a capability outside the mission; proposes a runtime dependency the tech-stack forbids; violates a load-bearing constraint named in `specs/tech-stack.md`), surface it and pause. If there is no obvious conflict, proceed silently — do not pad the response with "nothing conflicts" noise.

Derive a candidate **title** in Title Case (e.g. "Local Service Routing", not "local service routing" or "LOCAL SERVICE ROUTING"). Show it to the user alongside the proposed phase number and confirm (or let them override) before Phase 2.

## Phase 2 — AskUserQuestion (MANDATORY, before any disk write)

Issue a single `AskUserQuestion` call containing three grouped questions. Each question offers 3–5 concrete options plus a freeform "other" write-in.

**Question 1 — Goal** (shapes the `**Goal:**` line):
  - Prompt: "One-sentence goal for this phase — what does shipping it mean?"
  - Options: 3–4 goal phrasings derived from the user's initial description, grounded against mission/tech-stack, plus "other (write your own)". Each option is a single sentence starting with an action verb (e.g. "Allow…", "Replace…", "Add…", "Reduce…").

**Question 2 — Dependencies** (shapes the `**Depends on:**` line):
  - Prompt: "Which existing active phase must ship before this one?"
  - Options: "none (self-contained)", each **active** (non-✅) phase title from `specs/roadmap.md` as a separate option, and "other (multiple — specify comma-separated)". Do not offer ✅-completed phases as dependency options — they have already shipped and cannot block new work. If the user picks "other", validate the comma-separated names against active phase titles (case-insensitive contains match). Reject inventions with a one-line correction prompt.

**Question 3 — Priority** (shapes the `**Priority:**` line):
  - Prompt: "What priority level does this phase carry?"
  - Options: `High`, `High (blocker)`, `Medium–High`, `Medium`, plus "other (write your own)". Use the en-dash (`–`, U+2013) in `Medium–High`, not a hyphen — match existing roadmap formatting exactly.
  - The priority legend at the top of `specs/roadmap.md` is the source of truth for what each value means; consult it when the user asks what to pick. In short: `(blocker)` fixes a trust/security gap that makes Mini unsafe for real agent usage **today** (early-access safety bar). Items required for a future production-readiness bar do not need `(blocker)` — Mini is not recommended for production regardless, so state the production rationale in the phase body and pick a normal priority. Other levels express relative queue position.

Only after the user answers all three do you proceed.

## Phase 3 — Collect freeform phase body

Ask the user a single freeform question:

> Now describe the phase body — the concrete bullets that define "shippable". Each bullet should be one change (file, module, route, migration, test, doc, etc.). Freeform; I'll format them.

When the phase comes from items under `## Next Goals`, show them as the draft bullets and ask what to change.

Parse their response into bullets (one per line, `- ` prefix). Do not invent bullets; keep only what the user wrote or confirmed. Light formatting is fine (normalize leading dashes, capitalization, trailing punctuation); content changes are not.

If the response is fewer than three bullets, ask once: "A phase usually lists at least three concrete tasks — anything to add, or is this intentionally small?" Accept a short phase if the user confirms.

If the user clearly typed a paragraph of prose rather than bullets, split it into a short **context paragraph** (kept as-is before the bullet list) and ask them for the concrete bullets. A phase may have both a context paragraph and a bullet list — see any active phase in `specs/roadmap.md` with prose between the `**Priority:**` line and the bullets for the shape.

## Phase 4 — Edit the roadmap

Edit `specs/roadmap.md` to insert the new phase. **Insertion rules:**

- The phases of the current goal are separated from `## Next Goals` by a `---` horizontal rule. Without that section, the rule before `## Shipped Phases` takes its place.
- The position in the file is the priority. Insert the new block **immediately before the `---` that precedes `## Next Goals`**, unless the user names an earlier place. The number is the next free one wherever the block goes.
- Separate the new block from the previous phase with a single blank line; match the existing file's spacing.
- Do not renumber any existing phase. Do not strip `✅` markers from completed phases.
- Do not edit the `## Shipped Phases` section.

**Block format** — match existing phases exactly:

```
## Phase <N> — <Title>

**Goal:** <goal sentence ending with a period>.
**Depends on:** <none (self-contained) | comma-separated phase titles, optional parenthetical rationale>
**Priority:** <priority, optional parenthetical rationale>

<optional 1–3 sentence context paragraph — include only if the user provided prose alongside bullets>

- <bullet 1>
- <bullet 2>
- <bullet 3>
```

If `Depends on:` is `none`, follow an existing example like `none (self-contained gate change)` when the user provided a one-line reason; bare `none` is also fine. Do not invent a rationale.

## Phase 5 — Review the edit

Immediately after the `specs/roadmap.md` edit lands, run the adversarial review per `.claude/rules/adversarial-review.md`.

- **Scope:** the working-tree diff of `specs/roadmap.md` (`git diff specs/roadmap.md`) — only the new phase blocks and the items moved are under review.
- **Dimensions** (D=2):
  1. `structure` — the block follows the roadmap's format and lifecycle rule: phase number is the next stable number, heading shape `## Phase N — Title`, `Depends on:` names phases that exist, no edits to other phases, and no ticket is in two places or lost.
  2. `grounding` — every claim in the block is consistent with `specs/mission.md` and `specs/tech-stack.md`, and the phase is a shippable, independently reviewable slice that does not duplicate or contradict an existing phase.
- Do not skip or defer this step; it is part of the skill's contract.
- Surface the mapped findings in your response; do not summarize them away.
- If the review flags issues that are clearly in-scope for this skill (e.g. a malformed phase block, a broken `Depends on:` reference, wrong phase number), offer to apply a fix and ask the user to confirm before re-editing. Do not auto-apply fixes.
- If the run fails, follow the rule's failure clause and proceed to Phase 6.

## Phase 6 — Report back

Return to the user in a few lines:

- Phase number and title that were added
- File edited: `specs/roadmap.md`, with the items that were moved or added
- **Review outcome:** a one-line verdict from Phase 5 — `clean` (no blockers, no suggestions), `suggestions available` (the review surfaced optional improvements), or `blocker` (a surviving `blocking` finding that should be fixed before commit). Append the survived / refuted / no-quorum / unrefuted counts. If Phase 5's invocation failed, say so here instead (`review skipped — <one-line error>`).
- **Actionable suggestions from the review** (only if the outcome was `suggestions available` or `blocker`): a short bulleted list of the concrete fix offers Phase 5 surfaced, each a single line the user can accept or decline. Do not repeat the full review body — it was already printed verbatim in Phase 5.
- Next steps (user-driven — this skill does not do them):
  1. Review the diff (`git diff specs/roadmap.md`).
  2. Branch + commit + PR per `.claude/rules/git-workflow.md` and `.claude/rules/conventional-commits.md` (suggested header: `docs(roadmap): add phase <N> — <short-slug>`).
  3. Once merged, run `/sdd-new-spec <N>` to materialize the phase into a feature spec.