**Spec-Driven Development** (SDD) is a workflow where feature specs, tasks, and implementation all derive from a stable project foundation — the **constitution**. Work is grounded in the constitution rather than re-invented each time.

In this repo the constitution is one document split across three files in `specs/` — each a section, load-bearing together. None stands alone.

- `specs/mission.md` — why the project exists, who it serves, what success looks like
- `specs/tech-stack.md` — the stack that exists (not what is ideal), plus system-wide constraints and conventions
- `specs/roadmap.md` — the long-term goals in order, and the phases of the current goal, ordered and scoped small

Each file is YAML-frontmatter-tagged with `type: constitution` and its `section:`. Do not add a `sources:` list — nothing consumes it and it rots as files move. Where a doc is load-bearing for a specific claim, cross-reference it inline in the body instead.

The constitution captures **load-bearing invariants**, not operational detail. API references, architecture walkthroughs, option tables and similar reference material live in the package `README.md`s (this repo has no `docs/` tree) — the constitution cross-references them from `tech-stack.md`. Mission / tech-stack / roadmap is the whole set; there is no fourth section.

Once the constitution exists, roadmap phases that need a shared design are materialized into **feature specs** (the roadmap names them; the others are worked on straight from their tickets) — dated directories under `specs/` (`specs/YYYY-MM-DD-<slug>/`) containing `requirements.md` (what + why), `plan.md` (how), and `validation.md` (done). Unlike constitution files, feature-spec files are plain markdown with **no YAML frontmatter** — the H1 (`# Phase N <Requirements|Plan|Validation|Retrospective> — <Title>`) carries identity. When a phase ships, append ` ✅` (a single space followed by the U+2705 checkmark) to its `## Phase N — Title` heading in `specs/roadmap.md` (do not delete or renumber the heading); the block may later be shortened to its goal, and the feature-spec directory stays as history. The leading space is load-bearing — verify steps `grep -F` for the exact ` ✅` suffix.

The roadmap leads to the next major release. It has phases for its current goal and a list of tickets, under `## Next Goals`, for the ones after it:

- **In:** work found along the way that the release needs goes under its goal; `/sdd-new-phase` adds it there, and `/sdd-implement-spec` lists what it deferred. Anything else stays an issue on GitHub, without a place in the roadmap. When an issue is filed, offer to add it if the release needs it.
- **Next goal:** when every phase of the current goal is ✅, `/sdd-new-phase` makes the next goal current and turns its tickets into phases.
- **Done early:** the pull request that closes a ticket under `## Next Goals` removes its line.

Implementation feedback flows back into the spec process via two artifacts that sit alongside the constitution without becoming a fourth section:

- `specs/<date>-<slug>/retrospective.md` — optional, written **manually** after the implementation PR (only when the spec genuinely missed something worth remembering). `/sdd-implement-spec` surfaces a `## Spec deviations` section in the PR body as raw material; a human curates it into the retrospective.
- `specs/lessons.md` — aggregated checklist of recurring lessons; loaded by `/sdd-new-spec` and `/sdd-new-phase` before scaffolding so future specs absorb the learning. Refreshed manually by `/sdd-distill-lessons`, which reads `specs/*/retrospective.md`, proposes additions via `AskUserQuestion`, and writes on confirmation. When a lesson recurs across multiple retrospectives **and** names a load-bearing invariant (rather than an empirical reminder), hand-promote it into `specs/tech-stack.md` — `/sdd-distill-lessons` flags promotion candidates; the promotion itself is a manual edit.

Supporting infrastructure:

- `.claude/templates/sdd/constitution/*.example.md` — structural templates for each constitution section
- `.claude/skills/sdd-create-constitution/SKILL.md` — `/sdd-create-constitution` skill that bootstraps the constitution from repository evidence (refuses to overwrite an existing constitution without explicit user confirmation)
- `.claude/templates/sdd/feature-spec/*.example.md` — structural templates for each feature-spec file
- `.claude/skills/sdd-new-phase/SKILL.md` — `/sdd-new-phase` skill that adds a new active phase to `specs/roadmap.md`, from a ticket under `## Next Goals` or a new idea, and starts the next goal
- `.claude/skills/sdd-new-spec/SKILL.md` — `/sdd-new-spec` skill that scaffolds a feature spec from a roadmap phase
- `.claude/skills/sdd-implement-spec/SKILL.md` — `/sdd-implement-spec` skill that implements an existing feature spec end-to-end (branch, commits per `plan.md` group, verification per `validation.md`, pre-push adversarial and built-in reviews per `adversarial-review.md`, PR)
- `.claude/templates/sdd/feature-spec/retrospective.example.md` — structural template for per-spec retrospectives
- `.claude/skills/sdd-distill-lessons/SKILL.md` — `/sdd-distill-lessons` skill that distils retrospectives into `specs/lessons.md`
