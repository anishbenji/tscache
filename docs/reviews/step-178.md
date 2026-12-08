# Step 178 — Releasing and workflow doc drift

Branch: `docs/178-releasing-and-workflow-drift` · Reviewer: Codex (`gpt-6.2-sol`, high) · Rounds: 5 · Status: round 5 fixed & pre-reviewed, awaiting round 6 · Merge: by the user only (Never paths: `.github/`, `.claude/hooks/`, `lefthook.yml`, `docs/review-checklist.md`, and `docs/architecture.md`, Never from 0.1.0; also touched, not Never: `AGENTS.md`, a Notify path, and `CLAUDE.md`, user-owned)

Changelog: documentation

## Scope

Part 1 of 3 of the doc-drift fixes from the repository walkthrough: the engineering-system chapter (items F1–F3 and F5–F13). Documentation and comments only; no runtime code, test logic, CI logic or hook logic changes. F4 (the stamp's base is never checked) is a code change and has its own step, 176.

| Item | Files                                                                                  | Change                                                                                                                                                        |
| ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | `docs/workflow.md`, `AGENTS.md`                                                        | `ci` aggregates `ci-static`, `ci-orders` and `ci-e2e`; pre-push skips its `checks` group on a valid CI stamp; `--ci-only` and `--reuse-ci` in the review loop |
| F2   | `docs/reviews/README.md`, `CLAUDE.md`, `.claude/hooks/guard-bash.ts` (header comment)  | PRs #197 and #198 have no review file; the guard also blocks direct writes to the CI stamp files                                                              |
| F3   | `packages/tscache/test/persist-orders.ts` (comment), `AGENTS.md`                       | The bound-5 run covers the six original cases through `run-orders-fast.ts` under Bun; the two supersede-order files run at bound 3 in Vitest                  |
| F5   | `docs/decisions/N122-calendar-release.md`, `docs/architecture.md`                      | Amendment matching N139's (#116 A): M4 shipped in 0.3.0 with M3 and M5. The architecture §8 index rows of N122 and N139 say so too (round 1)                  |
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

## Security lane (Claude), run 1

run 1, head 790bf153: P0 0, P1 0, P2 0

- `178-sec-1`, Claude Opus 5.5 (high, read-only), run after Codex round 1: `Verdict: no findings at P0–P2`, with two nits. The report is in the director's reports folder, `reviews/step-178/security-1.md`.
- The lane had no shell, so its verdict was conditional on the comment-only check of the four non-Markdown files. `178-neon-r1` (Gemini 4 Neon) verified that independently on `81bd91e6..790bf153`.
- S1.1 (nit): fixed with the round 1 findings; the P3 row of `docs/review-checklist.md` covers only a low-impact limit already accepted in the docs on the base branch.
- S1.2 (nit, unconfirmed by the lane): not changed. It concerns a `ci.yml` comment that this branch did not add or edit.

## Round 1 triage

Codex (`gpt-6.2-sol`, high) on `790bf153`: 0 P0, 3 P1, 2 P2; verdict: merge after fixes. All five are fixed, R1-1 in the merge commit and the rest in the commit that adds this section.

| #    | Sev | Finding                                                   | Decision | Resolution                                                                                                                                                                        |
| ---- | --- | --------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | The branch conflicts with current `main`                  | accepted | Merged `main` (`a24de127`) in `3a20ca51`; every Unreleased changelog entry kept, `docs/INDEX.md` re-measured                                                                      |
| R1-2 | P1  | The security lane has no record for round 1               | accepted | The lane ran after the round and is recorded above; `docs/workflow.md` says when it is required                                                                                   |
| R1-3 | P1  | `[p2-settled]` allows a round the approved rule excludes  | accepted | `docs/reviews/README.md` and the summary in `docs/workflow.md` exclude a round with a security or engine-invariant finding, and the fix-diff check also looks for missed siblings |
| R1-4 | P2  | The CI stamp instructions omit the scanned commit range   | accepted | Both passages of `docs/workflow.md` name the `main..HEAD` range check (step 176)                                                                                                  |
| R1-5 | P2  | The architecture index gives the superseded N122 decision | accepted | The §8 rows of N122 and N139 match their 2026-11-21 amendments                                                                                                                    |

## Round 2 triage

Codex (`gpt-6.2-sol`, high) on `e24d570b`: 0 P0, 2 P1, 1 P2; verdict: merge after fixes. It verified the fixes of R1-2 to R1-5. All three findings are fixed, R2-1 in the merge commit and the rest in the commit that adds this section.

| #    | Sev | Finding                                                                  | Decision | Resolution                                                                                                                                                          |
| ---- | --- | ------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1  | `main` advanced and `docs/INDEX.md` conflicts again (re-raises R1-1)     | accepted | Merged `main` (`41ce63c0`) in `9ea9dd90`; `docs/INDEX.md` re-measured from the combined tree                                                                        |
| R2-2 | P1  | The `[p2-settled]` instructions omit the rule that disables the shortcut | accepted | `docs/reviews/README.md` requires a record of each use in `director-state.md` and disables the shortcut immediately after a failure on `main` or a follow-up bugfix |
| R2-3 | P2  | The workflow omits the pre-reviews required after round 1                | accepted | `docs/workflow.md` requires a fresh pre-review before every round with changes beyond triage-only edits or a CI rerun                                               |

## Round 3 triage

Codex (`gpt-6.2-sol`, high) on `c0535478`: 0 P0, 2 P1, 1 P2; verdict: merge after fixes. It verified that all earlier accepted fixes are present and that the four non-Markdown files change only in comments. All three findings are fixed in the commit that adds this section.

| #    | Sev | Finding                                                           | Decision | Resolution                                                                                                                   |
| ---- | --- | ----------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P1  | Later gate rounds lack the required review records                | accepted | The lanes that ran, and those that did not, are recorded below; a fresh Claude pre-review is due on this head before round 4 |
| R3-2 | P1  | The `[p2-settled]` rule permits unapproved reviewer substitutions | accepted | `docs/reviews/README.md` names the reviewers that qualify for each check, and `docs/workflow.md` points there                |
| R3-3 | P2  | The CI stamp instructions conflate pre-push and review validation | accepted | `docs/workflow.md` names `--any-exit`: a review accepts a matching failed stamp, pre-push requires a passing one             |

Review lanes around rounds 2 to 5 (R3-1, R5-1):

- **Before round 2:** `178-neon-r2-recheck` (Gemini 4 Neon) on `3a20ca51..e24d570b`: `Verdict: APPROVED`. No fresh Claude pre-review ran.
- **Before round 3:** `178-neon-r3-recheck` (Gemini 4 Neon) on `9ea9dd90..c0535478`: `Verdict: APPROVED`. No fresh Claude pre-review ran.
- **Finding checks, rounds 1 to 3 (historical deviations):** the independent check due before each triage did not run in any of these rounds. One late check, `178-check-r1-3` (Claude Opus 5.5, medium, the logged fallback for Fable), ran after the round 3 fixes; it does not undo the missed checks. The report is in the director's reports folder, `reviews/step-178/check-r1-3.md`. `[p2-settled]` was not used. Outcome per round:
  - Round 1: 5 valid (R1-1 to R1-5). Pre-triage check missed.
  - Round 2: 3 valid (R2-1 to R2-3; R2-2 rated P2, reported P1). Pre-triage check missed.
  - Round 3: 3 valid (R3-1 to R3-3). Pre-triage check missed. R3-1 was only partly addressed at `274faed7`, until this check and the pre-reviews below were recorded.
- **Finding check, round 4 (historical deviation):** `178-check-4` (Claude Opus 5.5, medium, the logged fallback for Fable) was also late: it ran after the round 4 fixes and triage were committed in `f4520a81`. The report is in the director's reports folder, `reviews/step-178/check-4.md`.
  - `Summary: 4 valid, 0 partly, 0 invalid, 0 decision`: R4-1 valid (P1), R4-2 valid (rated P2, reported P1), R4-3 valid (P2), R4-4 valid (P2). All four are confirmed addressed at `f4520a81`.
- **Before round 4:** `178-pre-r4`, a fresh Claude pre-review (Claude Opus 5.5, medium, read-only) on `274faed7`: R3-2 and R3-3 verified fixed; `Verdict: BLOCKED` on one P1, with two P2s and a nit. The P1 (the missing finding checks) is completed by `178-check-r1-3`. The P2s (who qualifies for a later pre-review; the security-lane note below) and the nit (`P0 or P1` in two summaries) are fixed in `23530097`.
- **Before round 4, recheck:** `178-pre-r4b`, a fresh Claude pre-review (Claude Opus 5.5, medium, read-only) on `23530097`: `Verdict: APPROVED`, with 0 P0, 0 P1, 0 P2 and one nit (record this approval here), fixed by this entry.
- **Security lane, run 2:** `178-sec-2b` (Claude Opus 5.5, high, read-only), run after Codex round 4. The non-Markdown files brought in by the merges `3a20ca51` and `9ea9dd90` required this re-run. It was first due before round 2 (`3a20ca51` brought in non-Markdown CI scripts), was missed before rounds 2 to 4 (including after `9ea9dd90`), and was completed after Codex round 4 on `23530097`. The report is in the director's reports folder, `reviews/step-178/security-2.md`.
  - run 2, head 23530097: P0 0, P1 0, P2 1 (no nits)
  - No regression in `.claude/hooks/guard-bash.ts`, `.github/workflows/ci.yml`, `lefthook.yml`, `packages/tscache/test/persist-orders.ts` or the merged scripts and code. The lane had no shell: it relied on the merged files being identical to `main` and did not read all of them.
  - S2.1 (P2): fixed; the merge exemption claimed here is removed. The fix is Markdown-only, so no run 3 is needed.
- **Before round 5:** `178-pre-r5`, a fresh Claude pre-review (Claude Opus 5.5, medium) on `f4520a81`: R4-1 to R4-4, S2.1 and `docs/INDEX.md` confirmed addressed. It flagged only two missing records in this file: `178-check-4` (P1) and Decision #187 (P2). Both are completed in the triage-only commit `70394494`. The P1 made a follow-up Claude pass due before round 5; starting round 5 without it was a deviation.
- **After round 5, the missed follow-up:** `178-pre-r5b` (Claude Opus 5.5, medium, read-only), run 2 of 2, on `70394494`: `Verdict: APPROVED`, with 0 P0, 0 P1 and 1 P2. Both `178-pre-r5` findings are confirmed recorded. The P2 (this file claimed an exemption from the follow-up pass) is the same defect as R5-1 and is fixed here by removing the claim.
- **Finding check, round 5:** `178-check-5` (Claude Opus 5.5, medium, the logged fallback for Fable) ran before the round 5 triage. The report is in the director's reports folder, `reviews/step-178/check-5.md`.
  - `Summary: 3 valid, 0 partly, 0 invalid, 0 decision`: R5-1 valid (P1), R5-2 valid (P2), R5-3 valid (P3).

## Round 4 triage

Codex (`gpt-6.2-sol`, high) on `23530097`: 0 P0, 2 P1, 2 P2; verdict: merge after fixes. All four findings are fixed in `f4520a81`.

| #    | Sev | Finding                                                                | Decision | Resolution                                                                                                                                |
| ---- | --- | ---------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| R4-1 | P1  | The security lane was skipped after merges changed non-Markdown files  | accepted | Run 2 is recorded above and the claimed exemption is removed; `docs/workflow.md` says merges from `main` count                            |
| R4-2 | P1  | The step record omits the approved round 4 pre-review (re-raises R3-1) | accepted | `178-pre-r4b` and each round's finding-check outcome are recorded above; the missed pre-triage checks are marked as historical deviations |
| R4-3 | P2  | The workflow omits the follow-up review after a P0 or P1 lane fix      | accepted | `docs/workflow.md` states the follow-up pass and the limit of two runs per lane before a gate round                                       |
| R4-4 | P2  | The workflow leaves out the director's three-round convergence rule    | accepted | `docs/workflow.md` states it beside the convergence check and the cap, and names the director's brief as the authority on the ladder      |

**Convergence decision (#187, 2026-12-08, by the director under the full grant, logged in `decisions-resolved.md` in the director's reports folder).** Both triggers in step 7 of the review loop (`docs/workflow.md:72`) applied: the same area drew findings in two consecutive rounds (R3-1, re-raised as R4-2), and the step had not converged after three fix rounds. Decision: keep `docs/workflow.md:77` concise and point explicitly to the external `director-brief.md` as authoritative for the details of the internal ladder, rather than keep copying its clauses into the repository. `f4520a81` already applies this.

## Round 5 triage

Codex (`gpt-6.2-sol`, high) on `70394494`: 0 P0, 1 P1, 1 P2, 1 P3; verdict: merge after fixes. The fixes change only this file.

| #    | Sev | Finding                                                                             | Decision | Resolution                                                                                                                                                                       |
| ---- | --- | ----------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5-1 | P1  | Round 5 skipped the required Claude follow-up                                       | accepted | `178-pre-r5b` ran on `70394494` and is recorded above; the claimed exemption is removed and the omission is marked as a deviation                                                |
| R5-2 | P2  | The security-lane record places the first missed re-run too late                    | accepted | The run 2 entry above now says first due before round 2, missed before rounds 2 to 4, completed after round 4                                                                    |
| R5-3 | P3  | The comment at `.github/workflows/ci.yml:197` overstates what the smoke run catches | deferred | Valid but non-blocking: the comment is inaccurate only for a failure on the base alone, and the head is still checked. Not fixed here, to avoid re-opening the non-Markdown diff |

## Verification

- `bun run ci` passed on the build commit `49127499` (stamp `exit=0`, finished 2026-12-07T22:10:04Z), and `bash scripts/check-ci-stamp.sh` exited 0 there. Both run again on every later head before it is reviewed or pushed; the stamp, not this file, records that result.
- Comment-only check against the base `81bd91e6`: every changed line of `.claude/hooks/guard-bash.ts` and `packages/tscache/test/persist-orders.ts` is a comment (`git diff -U0`), and both transpile to the same output as before (`Bun.Transpiler`); `.github/workflows/ci.yml` and `lefthook.yml` parse to the same data (`Bun.YAML.parse`).

## Contract-test changes

None. `packages/tscache/test/persist-orders.ts` changes in a comment only.

## Decision concerns

None open. The build commit followed its brief's `Changelog: none (internal)` although `site/contributing.md` is a site page, which `docs/releasing.md` counts as user-visible; the pre-review fixes added the entry under Documentation.
