# adversarial-workflow: a Claude Code skill

A review by several agents, for output that people will rely on: pull requests, specs, plans, reports. Agents search for problems, other agents try to disprove every serious one, and Claude settles what is left.

`SKILL.md` is the document Claude reads. This README is for the person installing it.

## Contents

| File | Purpose |
|---|---|
| `SKILL.md` | The guide: when to use it, stages, profiles, how to read the result |
| `skeleton.js` | The Workflow script that Claude adapts for each run |
| `check.cjs` | Checks an adapted script before it is launched |
| `test.cjs` | Tests `skeleton.js` with fake agents, without cost: `node test.cjs skeleton.js` |
| `report-agents.py` | Tokens, model and time per agent after a run (Python standard library only) |
| `EVIDENCE.md` | The measurements behind the rules, for maintainers |

## Requirements

- Claude Code with the **Workflow** tool
- `node`, and `python3` for the cost report
- Access to the `sonnet` model, and to `opus` for the `deep` profile

## Install

Copy the folder to `~/.claude/skills/adversarial-workflow` for yourself, or to `<repo>/.claude/skills/adversarial-workflow` for one repository. To remove it, delete the folder.

Versions before 2027 also installed an agent, `.claude/agents/entailment-lens.md`. It is no longer used and can be deleted.

## Use

Ask for something like "use a workflow to adversarially review this PR". Without such words, Claude describes the run and its cost and asks first. The profiles are `lean` (default), `standard` and `deep`.
