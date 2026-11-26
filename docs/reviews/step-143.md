# Step 143 — `bun run ci` runs the persistence event-order tests at bound 5

Branch: `chore/143-event-orders-bound-5` · Reviewer: the director's review ladder · Rounds: 0 · Status: awaiting review · Verdict after triage: the user merges (protected path)

## Scope

User decision 135 A (2026-11-25): a `chore/` step sets `TSCACHE_EVENT_ORDERS=5` in `scripts/ci.sh`, so `bun run ci` catches a regression in any order of up to 5 events around the persister's deferred cleanup (step 132). The bound is read in `packages/tscache/test/persist-orders.ts` (`BOUND`); the two files that use it are `packages/tscache/test/persister-event-orders.test.ts` and `packages/tscache/test/persist-hosted-event-orders.test.ts`. The decision text assumed about 205 s for bound 5 (step 132, round 4). Step 132 later measured 363.9 s (round 5) and 511.7 s (round 6) for the two files side by side under the heavy-job lock.

No test logic, `.github/`, `lefthook.yml`, `package.json` script or dependency changed.

## What changed

- **`scripts/ci.sh`.** After the main `bunx vitest run --passWithNoTests`, which still runs every test at bound 3, the script starts `TSCACHE_EVENT_ORDERS=5 bunx vitest run` on the two event-order files in the background, with its output going to a `mktemp` file. The remaining steps (`check:pack` through `bench.ts e2e --smoke`) run while it does. At the end the script waits for it, prints its output and exits with its status. An `EXIT` trap stops the run and removes the log when an earlier step fails first; after the `wait`, the trap only removes the log, since the reaped pid may be reused.
- **`packages/tscache/test/persist-orders.ts`.** The comment above `BOUND` said bound 3 runs "in `bun run ci`". It now says bound 3 is the normal suite and `bun run ci`'s main Vitest run, and that `bun run ci` also runs the two files at bound 5 in the background. No code changed.
- **`AGENTS.md`.** The toolchain line that lists what `bun run ci` runs adds "the persistence event orders at bound 5 (`TSCACHE_EVENT_ORDERS=5`)". `docs/testing.md` and `docs/workflow.md` have no list of what `bun run ci` runs, so neither changed. `docs/INDEX.md` is unchanged: its single `docs/reviews/` row covers every step file.

### Parallel, not sequential

The brief preferred running the bound 5 files sequentially unless running them in parallel took more than a few lines. Running them in parallel adds 21 lines to `scripts/ci.sh`, 9 of them comments, and was chosen for one reason: the GitHub `ci` job has `timeout-minutes: 15` (`.github/workflows/ci.yml`, not editable in this step). On GitHub today, the `bun run ci` step takes about 5.5 minutes, and the main Vitest run ends about 67 s into it (PR #175's run 45706597575: step 21:42:18 to 21:47:58, Vitest done at 21:43:25). Sequentially, a bound 5 run of 486 s, as measured locally, would bring the step to about 13.6 minutes, plus about a minute of job setup, and any slowdown on the runner would cross the timeout. In parallel it ends about 9.2 minutes into the step if the runner is as fast as this machine (see Decision concerns).

The bound 5 run covers every order the main run's bound 3 covers. The main run keeps them, about one second, so `vitest.config.ts` needs no exclude and `bun run test` is unchanged.

## Verification

| Check                                                                                                                                                    | Result                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before: `heavy-run.sh "143 child: ci before"` running `git show HEAD:scripts/ci.sh` (the unmodified script) on this tree, load about 3.5                 | exit 0, 186 s wall; main Vitest 180 files, 3517 tests; Playwright 202 passed (2.1 m)                                                                                                                                                           |
| After: `heavy-run.sh "143 child: ci" bun run ci` on this branch, each output line timestamped                                                            | exit 0, **529 s wall** (+343 s); main Vitest done at +43 s; Playwright 202 passed (2.1 m, unchanged); later steps done at +184 s; bound 5: 2 files, 6 passed, **485.7 s**, done at +529 s                                                      |
| Red-check: the background lines of `scripts/ci.sh` copied with `sed` into a scratch script, the Vitest command and the later steps replaced by stand-ins | bound 5 stand-in exits 7, later steps pass: script exits 7 and prints the run's output; both pass: exit 0; a later step fails while the stand-in runs: exit 1, the stand-in is killed (`Terminated: 15`), and the log is removed in every case |
| Killing the background `bunx vitest` pid stops its workers (scratch script: start bound 5 on one file, wait for a worker process, exit)                  | no `node … vitest` process left                                                                                                                                                                                                                |

## Decision concerns

- **GitHub time is not measured.** This step does not push, so the bound 5 run has not run on the `ubuntu-24.04` runner (4 vCPUs). Locally it took 485.7 s, against 205 s in the decision text. If the runner runs it at this machine's speed, the `ci` job grows from about 6.5 minutes to about 10.5. If the runner is 1.5 times slower per core, the job takes about 14.5 minutes, close to the job's 15-minute `timeout-minutes`, which only `.github/workflows/ci.yml` (protected) can change. The first pull request run of this branch shows the real time. If it is too close, the options are to raise `timeout-minutes`, to run bound 4 (decision 135 B), or to give the bound 5 run its own job in `ci.yml`.
- **Local cost.** A local `bun run ci` grows from 186 s to 529 s. That time is spent under the heavy-job lock, so other heavy jobs on this machine wait longer.

## Contract-test changes

None.
