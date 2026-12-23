# Step 189 — the push-email test that failed every flake hunt

Branch: `fix/189-push-email-test` · Reviewer: GPT-6.2 Sol (high) · Rounds: 3 · Status: settled · Verdict after triage: merge

## Scope

- One test in `scripts/check-push-email.test.ts`, "passes a large clean history, beyond the default output buffer"; since round 1 the check of git's result in `scripts/check-push-email.ts`, and since round 2 its test, `scripts/check-push-email-overrun.test.ts`. No product code changes.
- Changelog: none; nothing a user of the package sees.

## Cause

The weekly flake hunt failed on this test on 7, 14 and 21 December (5, 4 and 5 of 5 runs). It was not a flake: with one busy loop per core the test took 5.5 to 6.3 s on GitHub's runner, and Vitest ends a test at 5 s. It builds 26,000 commits, which the check needs before `git log` prints more than the 1 MiB that `spawnSync` allows by default, and then ran the check on them twice: in the test's own process and as the hook's Bun script.

## Change

- The history is checked once, by the Bun script, which is what the hook runs.
- `git fast-import` writes the commits without compressing them, which also makes reading them faster.

The limit of 5 s and the 26,000 commits stay. With either `maxBuffer` of `check-push-email.ts` removed, the script exits 1 and the test fails, as before.

## Measured

| Where                                                         | Before       | After        |
| ------------------------------------------------------------- | ------------ | ------------ |
| This Mac, runs alternated under a load average of 45 (4 each) | 1.8 to 5.4 s | 0.6 to 1.3 s |
| GitHub, every core busy, this file alone, 20 runs             | not measured | 1.0 to 1.5 s |
| GitHub, every core busy, every Vitest file, 5 runs            | 5.5 to 6.3 s | 1.0 to 1.3 s |

## Round 1 (`59b3673c`): merge after fixes

| #    | Sev | Finding                                                                                                                                        | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1-1 | P1  | With the `git log` limit removed, git can exit before the runtime ends it: status 0 beside the error `ENOBUFS`, so the test could pass by luck | accepted | Older than this step. It never happened with git here (50 runs of the script, about 1,440 direct calls), but `dd` writing 1,066,000 bytes at once ended with status 0 beside `ENOBUFS` in most runs under Bun and many under Node, so it is possible. The script now also refuses when the runtime reports an error, which it always does for output over the limit, so neither the check nor its test depends on who is first |

## Round 2 (`8d14a532`): merge after fixes

| #    | Sev | Finding                                                                                     | Decision | Resolution                                                                                                                                                 |
| ---- | --- | ------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1  | Nothing tests the refusal added for R1-1: with `log.error` ignored, every test still passes | accepted | A test with a stand-in for git, which reports `ENOBUFS` beside status 0 for the log and for the commits in turn. With either check removed, its case fails |

## Round 3 (`8ecdca7d`): merge

No findings.

## Decision concerns

None.
