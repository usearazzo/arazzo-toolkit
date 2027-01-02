# Phase 15 Retrospective Draft — Credentials stay where they belong

> **DRAFT** — written by `/sdd-implement-spec` from tracked implementation deviations. Promote to `retrospective.md` (edit + rename) or delete before merge if nothing here is worth capturing.

## Deviations from the spec

Group 1 (#502, #539):

- `plan.md` task 5 reports every name the command has as taking no value. That is false for `--inputs{...}`, and `validation.md` § 1 expects `unknown option '--inputs'` there, so an option that takes a value gets `unknown option '--inputs' with text joined to its name`.
- `plan.md` task 5: a short option is always reported as unknown, never as taking no value. Otherwise `-help` would be answered with `option '-h' takes no value`.
- `requirements.md` § Out of Scope leaves out the `validate` command. Its unknown options are reported by name too, since the inputs can be given to it by mistake.
- `requirements.md` did not name `--server` and `--config` without a value, whose errors printed the option that follows them. They no longer do.

Groups 2 and 3 (#504):

- `plan.md` task 9 covers a scheme with `in: header` or `in: cookie`. For OpenAPI 2.0, `buildRequest` sends a key with any `in` other than `query` as a header, so the rule covers every `in` but `query`.
- `plan.md` task 10 sets `request.redirect` on the finalized request. It is set on a copy, so that an interceptor that returns the same object every time does not hand back the mode the executor set.
- `plan.md` task 11 cancels the body of the response. A custom client can return a Node.js stream, which has no `cancel`, so the body is cancelled only where that is possible.

## Root cause

[ONE_OR_TWO_SHORT_PARAGRAPHS — why the spec missed this.]

## Lesson for future specs

- [LESSON_1 — actionable guidance for `/sdd-new-spec` and `/sdd-new-phase`, specific enough to apply.]

## Promotion candidate

no — update if this lesson names a load-bearing invariant for `specs/tech-stack.md`.
