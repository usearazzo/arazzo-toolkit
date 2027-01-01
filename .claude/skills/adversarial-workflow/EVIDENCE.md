# Evidence

For maintainers: the measurements behind the rules in `SKILL.md`. Nothing here is an instruction for a run. The evidence for the design before 2027 is in the git history of this file (commit `1ed8818`).

## Why the design changed (2027-01-01)

74 runs of the old design, saved from sessions in this repository:

- About 780,000 tokens and 15 agents per run.
- 695 of 720 findings survived the checks and 14 were refuted. 82% of the survivors were cosmetic or only informational. So finders now report problems only, and cosmetic findings are not verified one by one.
- The entailment lens, an agent without tools, raised 239 objections; 5 were upheld. It was removed.
- 115 of 243 serious findings came from the second search, which nobody checked. Now every serious finding is checked.
- Checking took about 42% of the tokens. Now one verifier handles the whole run, and a second one only what needs it.

## Comparison of the reviews (2027-01-01)

Pull requests #501 and #503, reviewed at their state before the first review, with the description of that time. An agent that did not know which review a finding came from judged all of them. Findings with the same cause count once. "Serious" is the judge's rating, not that of the review. The second run and the seventh defect of #503, which only that run found, were compared with the list afterwards, not judged blind.

| Review | #501: serious found (of 7) | #503: serious found (of 7) | Tokens #501 | Tokens #503 |
|---|---|---|---|---|
| Old design, `lean` | 6 | 3 | 988,992 | 820,841 |
| This design, `lean`, first run | 4 | 5 | 732,895 | 562,473 |
| This design, `lean`, second run | – | 4 | – | 633,063 |
| Built-in `/code-review` | 1 | 5 | 139,058 | 164,201 |

- **Cost:** this design used 23 to 31% fewer tokens. `/code-review` ran on Opus, the others on Sonnet, so its tokens cost more.
- **Findings:** not shown to be better than the old design. The two runs on #503 differ by several findings, so a difference of one or two means nothing.
- **Together:** the second run and `/code-review` found 6 of the 7 on #503, and each found some the other missed. That is the reason to run both on code.
- **False alarms:** the judge found no claim of any review to be false in this comparison. Some had wrong details.

The second run used the severity wording that is in the script now. The rule that a downgrade needs a tried-out reason was added after it and has not been measured.

## Known weaknesses

- **Serious findings rated cosmetic.** In the first run on both pull requests, 5 of 9 serious findings ended up as cosmetic. The definitions were changed, and the verifier now looks through the cosmetic findings. In the second run it was 1 of 4.
- **Two verifiers can share a mistake.** In the second run both demoted a real defect because they believed that the validator reports it. It does not.
- **Results vary between runs.** The second run missed a defect that every earlier review of #503 had found.

## Not measured

- The profiles `standard` and `deep`, and `twice: true`.
- Reviews of Markdown, such as specs and the roadmap, with this design.
- Whether findings were acted on. `SKILL.md` describes the local record that will answer this.
