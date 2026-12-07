# Step 178 — Releasing and workflow doc drift

Branch: `docs/178-releasing-and-workflow-drift` · Reviewer: pending · Rounds: 0 · Status: built, not yet reviewed · Merge: by the user only (Never paths: `.github/`, `.claude/hooks/`, `lefthook.yml`, `docs/review-checklist.md`; also touched, not Never: `AGENTS.md`, a Notify path, and `CLAUDE.md`, user-owned)

Changelog: documentation

## Scope

Part 1 of 3 of the doc-drift fixes from the repository walkthrough: the engineering-system chapter (items F1–F3 and F5–F13). Documentation and comments only; no runtime code, test logic, CI logic or hook logic changes. F4 (the stamp's base is never checked) is a code change and has its own step, 176.

| Item | Files                                                                                  | Change                                                                                                                                                        |
| ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | `docs/workflow.md`, `AGENTS.md`                                                        | `ci` aggregates `ci-static`, `ci-orders` and `ci-e2e`; pre-push skips its `checks` group on a valid CI stamp; `--ci-only` and `--reuse-ci` in the review loop |
| F2   | `docs/reviews/README.md`, `CLAUDE.md`, `.claude/hooks/guard-bash.ts` (header comment)  | PRs #197 and #198 have no review file; the guard also blocks direct writes to the CI stamp files                                                              |
| F3   | `packages/tscache/test/persist-orders.ts` (comment), `AGENTS.md`                       | The bound-5 run covers the six original cases through `run-orders-fast.ts` under Bun; the two supersede-order files run at bound 3 in Vitest                  |
| F5   | `docs/decisions/N122-calendar-release.md`                                              | Amendment matching N139's (#116 A): M4 shipped in 0.3.0 with M3 and M5. The architecture §8 index line follows in step 180                                    |
| F6   | `docs/review-checklist.md`, `docs/reviews/README.md`, `docs/workflow.md`               | P3 in the severity table, the finding format and the settling rule; what `[p2-settled]` requires                                                              |
| F7   | `docs/workflow.md`, `AGENTS.md`                                                        | The internal settling ladder, and decisions under a user's standing grant                                                                                     |
| F8   | `docs/benchmarks/mutation.md`                                                          | The last full run is `1ab139b` (step 124); nine later merges changed the measured files                                                                       |
| F9   | `docs/roadmap.md`                                                                      | The calendar grid shipped in 0.3.0; the fixed-only grid is described in the past tense                                                                        |
| F10  | `docs/releasing.md`                                                                    | Current state after the 0.3.0 release; a dry run on `main` now passes with the version warning                                                                |
| F11  | `CONTRIBUTING.md`, `site/contributing.md`, `.github/pull_request_template.md`          | The changelog entry and the noreply commit address                                                                                                            |
| F12  | `docs/benchmarking.md`, `.github/workflows/ci.yml`, `docs/workflow.md`, `lefthook.yml` | Stale table header and comments                                                                                                                               |
| F13  | `CLAUDE.md`                                                                            | Recommends `scripts/review-watch.sh NN`                                                                                                                       |

`docs/INDEX.md`: sizes of the touched documents re-measured.

## Sources checked

- **0.3.0 release facts (F10):** `npm view @anishbenji/tscache dist-tags time dist`, the local tag `v0.3.0`, `gh release view v0.3.0`, and the log of release run 47192515487 (stage id).
- **Mutation history (F8):** `git log --first-parent 1ab139b..main` over the measured paths lists nine merges: steps 132, 135, 142, 144, 147, 148, 150, 152 and 153.
- **Budget table (F12):** only the entry sizes are step 171's. `git log -S` dates the figures of the other rows between 2026-10-26 and 2026-11-17, so the header names both instead of one new date.
- **`[p2-settled]` (F6):** the conditions follow the director's brief (P2-only settlement, 2026-12-01), including its exclusion of core engine code.
- **Lefthook 2.2.4 (F12):** in a scratch repository, a commit that only deletes a file still runs a plain pre-commit `run` job and skips one that uses `{staged_files}`. The pre-push skip of `run` jobs was not reproduced on 2.2.4, so its comment says it was observed on 2.2.2.

## Pre-review fixes

Before round 1, two pre-review lanes (a fresh Claude session and Gemini 4 Neon) raised seven small findings, all fixed: `[p2-settled]` reconciled with steps 5 and 6 of the review loop; a changelog entry for `site/contributing.md`; `review-watch.sh` in `AGENTS.md`; the Verification section and the path list in this file; two stale comments in `ci.yml`; the stamp files in the guard's row of `docs/workflow.md`; a repeated sentence in `docs/releasing.md`.

## Verification

- `bun run ci` passed on the build commit `49127499` (stamp `exit=0`, finished 2026-12-07T22:10:04Z), and `bash scripts/check-ci-stamp.sh` exited 0 there. Both run again on every later head before it is reviewed or pushed; the stamp, not this file, records that result.
- Comment-only check against the base `81bd91e6`: every changed line of `.claude/hooks/guard-bash.ts` and `packages/tscache/test/persist-orders.ts` is a comment (`git diff -U0`), and both transpile to the same output as before (`Bun.Transpiler`); `.github/workflows/ci.yml` and `lefthook.yml` parse to the same data (`Bun.YAML.parse`).

## Contract-test changes

None. `packages/tscache/test/persist-orders.ts` changes in a comment only.

## Decision concerns

None open. The build commit followed its brief's `Changelog: none (internal)` although `site/contributing.md` is a site page, which `docs/releasing.md` counts as user-visible; the pre-review fixes added the entry under Documentation.
