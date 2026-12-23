# Step 189 — the push-email test that failed every flake hunt

Branch: `fix/189-push-email-test` · Reviewer: GPT-6.2 Sol (high) · Rounds: 0 · Status: in review · Verdict after triage: pending

## Scope

- One test in `scripts/check-push-email.test.ts`, "passes a large clean history, beyond the default output buffer". No product code and no script changes.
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

## Decision concerns

None.
