# Step Reviews

One file per commit-plan step, `step-NN.md` (`NN` is the step number: two digits, or three or more without a leading zero; `step-07.md`, `step-102.md`), written by the implementer during the review loop (`docs/workflow.md`) and committed on the step branch after each round as `docs(review): step NN round K triage`. It is the audit trail the user reads before merging, and the reviewer reads it in later rounds to check fixes and contest rejections.

Project-wide reviews sit beside the step files: [`2026-11-review.md`](2026-11-review.md) (2026-11-10) and its follow-up [`2026-11-review-update.md`](2026-11-review-update.md) (2026-11-11).

PRs #29 and #32–#37 (chores and a docs step, numbered 17–23 a second time) and steps 49–50 (#74 and #75, two dependency bumps) merged before the numbering rule (#100, 2026-11-11) and have no review file. Two later tooling steps also merged without one: PR #197 (step 166, `chore/166-ci-and-review-locks`) and PR #198 (step 167, `chore/167-guard-ci-stamp`), both on 2026-12-01.

Add one table per round; keep earlier rounds unchanged. Number findings across rounds (`R2-1`, `R2-2`, …) so a re-raised finding can point at its original. A rejection states how the finding was validated and cites the doc section that decides it. Raw reviewer output stays in `.reviews/step-NN/` (gitignored).

`settled [p2-settled]` in the status line marks a loop that a director closed without another full Codex round on the last fixes. It is the bounded exception to step 5 of the review loop (`docs/workflow.md`), and needs all of these:

- the last round has no P0 and, after an independent check of its findings, no valid P1. Claude Fable runs this finding check; Claude Opus may replace it only when the Fable run fails or is unavailable, and the director logs the fallback;
- no security or engine-invariant finding appeared in that round, at any severity, even if it was contested, rejected or downgraded;
- the fixes are bounded: at most 40 changed lines, none in the core engine code (`engine/`, `orchestrator/`, `persist/`, `segment/` and coverage under `packages/tscache/src`);
- an independent check of the fix diff, by Claude Fable or Claude Opus, finds no new P0 or P1, and no sibling of a fixed issue that the fixes missed;
- `bun run ci` passes on the fixed head and stamps it.

No other model qualifies for either check: a Gemini review may run in addition, never instead.

The director records each use in `director-state.md` (its state file, outside the repository). If a pull request settled this way causes a failure on `main` or needs a follow-up bugfix, the director disables the shortcut immediately.

Outside those conditions the loop's own rules apply: a round that reported a P0 or P1 is re-reviewed (step 5), and a round with only P2s and below still settles under step 6, as plain `settled`.

## Template

```markdown
# Step NN — <name>

Branch: `feat/NN-slug` · Reviewer: GPT-6.2 Sol (<effort>) · Rounds: <n> · Status: <settled | settled [p2-settled] | escalated> · Verdict after triage: <merge | blocked>

## Round 1 — reviewer verdict: <block | merge after fixes | merge>

| #    | Sev | Finding | Decision | Resolution                                           |
| ---- | --- | ------- | -------- | ---------------------------------------------------- |
| R1-1 | P1  | <title> | accepted | fixed in <sha>                                       |
| R1-2 | P2  | <title> | rejected | <how validated; one sentence citing the doc section> |

## Round 2 — reviewer verdict: <…>

| #    | Sev | Finding                  | Decision | Resolution                        |
| ---- | --- | ------------------------ | -------- | --------------------------------- |
| R2-1 | P2  | <title> (re-raises R1-2) | rejected | <answer to the reviewer's reason> |

## Contract-test changes

None. — or — each Codex-authored test that was changed, and why.

## Decision concerns

None. — or — concerns raised by the reviewer, escalated to the user, and the user's answer.
```
