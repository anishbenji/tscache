# Step 190 — tests that repeat others or guard nothing that matters

Branch: `chore/190-trim-repeated-tests` · Reviewer: GPT-6.2 Sol (high) · Rounds: 10 · Status: settled · Verdict after triage: merge

## Scope

- Removes tests from 103 files, about 6,952 lines net. The user approved the list on 2026-12-23, after an audit of all 244 test files.
- Two constants of `packages/tscache/src/engine/validate.ts` are no longer exported, as only removed tests imported them. Nothing else in the package's source changes.
- The model test and the fault test of the cache run fewer seeds (800 to 200, and four starts to two). Every check below ran with these fewer seeds.
- Changelog: none; nothing a user of the package sees.

## Contract tests

The table marks the files that lose contract tests, with the reason, as `AGENTS.md` asks. No assertion was weakened to make a test pass. The behaviour of a contract test marked as a repeat stays checked by the tests named beside it.

## How each repeat was shown

For each claim the source was broken in one place that the removed test guards. The removed test and the one that stays both had to fail. On the unbroken source both had to pass.

- Unit tests: 434 claims. 417 held and 13 did not; the tests of those 13 stay. Four were moves, not removals, and are not in this step.
- Browser tests: 31 claims, on GitHub. 28 held. For `clients.spec.ts:330` the covering test was skipped after the first failure, so its check moved into the covering test instead. For the `none` row of `benchmark.spec.ts` the same happened, so the row stays.
- Mutation testing compared the full suite with the one without the repeats over the core source: see below.

## Mutation comparison

Stryker changed the core source (`packages/tscache/src`: engine, segment, grid, coverage, orchestrator and persistence) in 7,345 small ways, on GitHub. Each change ran against the full suite and against the suite without the repeats. 76 changes were noticed by the full suite only:

- 53 were timeouts of the full suite, not failed tests. Each was run again on its own against the full suite of `main`, and all 53 passed there as well, so no removed test catches them.
- 1 was caught only by "D7 preserves the cacheCleared listener error when the loader throws synchronously". That test is back.
- 7 showed two mistakes, now corrected. `snapshot-own-watermark.test.ts` had lost both runs of its table, not only the second one through `Engine.hydrate`; the first run is back. The wording of a misaligned timestamp's error had lost its only test; `batch-rejections.test.ts` now checks it. All 7 are caught again.
- 1, in `engine/validate.ts`, does not count: it changes nothing, since `Number.isFinite` refuses the same values. Its test asserts that all of its batches ran, and Stryker had left one out.
- 5 are in the removed `heldTables` itself.
- 9 are given up on purpose, as no caller can see them: whether a grid still refers to a table that its context has dropped (6), an extra step while a floor searches (2), and whether `AuthState` forgets its waiters at once (1).

After those mistakes, the names of all tests that run were compared with `main` and with the audit. Three more tests that the audit keeps had gone with their neighbours and are back: an opener and a chunk loader that fail with an unreadable value (`persister-load.test.ts`, `persist-hosted.test.ts`), and the order of two errors of the grid entry (now in `calendar-held-grids.test.ts`).

## Round 1 (`4bd8d773`): merge after fixes

Codex saw no wrong or missing change to the source; all seven findings ask for a removed test back. Six are for faults that the approved list gives up knowingly, or that another test was shown to catch. For each, what the fault would cost was checked again.

| #    | Sev | Finding                                                                                                   | Decision | Resolution                                                                                                                                                                                                                                                                              |
| ---- | --- | --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | Nothing tests that a grid drops its reference to an evicted table                                         | rejected | The cost is memory only, and bounded: one table of 512 starts (4 KB) for each calendar grid in use, so for each calendar cache; the values stay right. That the tables themselves are dropped stays tested (`calendar-grid-cost`, `calendar-security-review`)                           |
| R1-2 | P1  | Nothing tests a clear that starts exactly at the deadline, ahead of its timer                             | rejected | The cost is one more clear of a disk that the caller has just asked to clear. A database that opens after the deadline, and a call made after it, stay tested                                                                                                                           |
| R1-3 | P1  | No browser test has two tabs read ranges that overlap in part                                             | rejected | The browser's part, two tabs of one worker sharing a fetch, stays tested in `dedup.spec.ts`. Which part of a range is fetched is decided in the orchestrator, by the same code for any port; with that code broken, T7 of `orchestrator-subtraction` failed as well as the removed test |
| R1-4 | P1  | Nothing tests that a stored watermark that is set aside still counts toward a calendar load's budget      | rejected | The cost is 12 lookups of a budget of 524,288. The budget itself stays tested, a valid watermark's 12 included                                                                                                                                                                          |
| R1-5 | P1  | The test that the IndexedDB adapter rejects only with readable errors is one that decision 145 A asks for | accepted | The audit had missed that. The test is back. The other tests removed here were searched for user decisions (one was missed: R2-3)                                                                                                                                                       |
| R1-6 | P1  | Nothing counts the lookups of a hydrate with a subscribed tab                                             | rejected | The cost is time in one event, 12 lookups for each range it reports; the event and its ranges stay tested, and so does the bound on the engine's own work                                                                                                                               |
| R1-7 | P1  | Nothing calls `collect` and `read` with a malformed slot range                                            | rejected | No caller can pass one: `CacheState` snaps and validates the range first, and that stays tested (`cache-invalidate-clear`, `bounds`)                                                                                                                                                    |

## Round 2 (`3f0cce98`): merge after fixes

Eight findings, again only about removed tests. The faults of R2-2, R2-3 and R2-8 were put into the source: those of R2-2 and R2-8 were noticed only by the tests that are now back.

| #    | Sev | Finding                                                                                            | Decision | Resolution                                                                                                                                                                                                                                                                                     |
| ---- | --- | -------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1  | No browser test has two tabs read ranges that overlap in part (R1-3 again)                         | accepted | Architecture §5 lists this case for Playwright, which round 1's answer missed. T34 for two tabs of one worker is back; its second half, for separate workers, stays out: `dedup.spec.ts` already shows that they share nothing                                                                 |
| R2-2 | P1  | Nothing tests a clear at the deadline, ahead of its timer (R1-2 again)                             | accepted | Round 1's answer missed that the late clear can also delete what another worker has stored since `clearAll` answered. Both tests are back: an opening and a retry at the deadline. With either clock check taken out of `clear-disk.ts`, only its test fails                                   |
| R2-3 | P1  | The persister's quota test with an unreadable message is step 144's C4.1, under decision 145 A     | accepted | It is back. The other tests that step 144 lists are all still here. The same case with a callable value stays out: `failureOf`'s own test covers it                                                                                                                                            |
| R2-4 | P1  | Nothing tests that a grid drops its reference to an evicted table (R1-1 again)                     | rejected | N124's capacity is a memory bound, and the excess is at most one 4 KB table for each calendar grid in use. A grid that kept the table would still answer correctly: a table never changes, and the context ignores one it no longer holds                                                      |
| R2-5 | P1  | Nothing tests that a stored watermark that is set aside counts toward a load's budget (R1-4 again) | rejected | The finding's budget of 155 is a test's. The real one is 524,288, so the fault moves the limit by 12 lookups in half a million                                                                                                                                                                 |
| R2-6 | P1  | Nothing counts the lookups of a hydrate with a subscribed tab (R1-6 again)                         | rejected | No new fact. The fault costs time in one event; the event and its ranges stay tested                                                                                                                                                                                                           |
| R2-7 | P1  | The hub's links to the other pages of the React and Solid clients are not opened                   | rejected | The three reference clients take their pages from one function (`referenceLaunches`), and one template writes every link's address and `data-path` from the same value. A wrong address for one client's page is wrong for the vanilla client's too, and all of that client's links are opened |
| R2-8 | P1  | Nothing tests that a source conflict resolved by hand voids a `Perf-Accepted` trailer              | accepted | The test is back, clean merge included. With a conflicted merge accepted in `gate.ts`, only it fails: a real slowdown could have passed the gate                                                                                                                                               |

## Round 3 (`7a57ea03`): merge after fixes

Every fix of rounds 1 and 2 was confirmed. Six findings, once more only about removed tests. The faults of R3-1 and R3-4 were put into the source: before their tests came back, no test noticed either.

| #    | Sev | Finding                                                                                                     | Decision | Resolution                                                                                                                                                                                       |
| ---- | --- | ----------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R3-1 | P1  | Nothing tests a clear id that comes back from another worker before the clear here has settled              | accepted | One short test of `ClearPosts`, in place of the bursts of 65 and 200 ids before. That ids are never forgotten stays tested in `persist-supersede-choices`                                        |
| R3-2 | P1  | Nothing tests that a grid drops its reference to an evicted table (R2-4 again): 1,000 grids would keep 4 MB | rejected | Caches of the same calendar interval share one grid (§4.1), so 1,000 grids are 1,000 different intervals, zones and session times in one app. A dozen keep under 50 KB                           |
| R3-3 | P1  | Nothing tests that a rejected calendar put computes no table after the wrong timestamp                      | rejected | The cost is time in a call that throws: tables are computed again when needed, and no value is wrong. The user approved giving this up                                                           |
| R3-4 | P1  | Nothing tests that the reference feed redraws from its channel when the worker has no `cacheChanged`        | accepted | The audit called the branch unreachable, but the branch is still in the code, and a guard that stays keeps its test. It is back                                                                  |
| R3-5 | P1  | Nothing tests that a conflict only in documentation leaves a `Perf-Accepted` trailer valid                  | rejected | The fault fails safe: the gate stops the pull request and names the trailer that it set aside, and the author adds it again. The opposite fault, a slowdown let through, is tested since round 2 |
| R3-6 | P1  | The hub's links to the other pages of the React and Solid clients are not opened (R2-7 again)               | rejected | The first link of each client is opened, so its origin is tested. The paths of all three come from one call of the same function with no argument                                                |

## Round 4 (`5f14aae4`): merge after fixes

The commit ids of rounds 1 to 3 are from before the branch was moved onto the merged step 189. Every accepted finding was confirmed as fixed and no rejected one came back. The faults of R4-2 and R4-3 were put into the source: only the tests that are now back noticed them.

| #    | Sev | Finding                                                                                                              | Decision | Resolution                                                                                                                                                                                                                |
| ---- | --- | -------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4-1 | P1  | Nothing tests that a failed deletion keeps the time of its retry when the first of two removals reaches its deadline | rejected | The cost is one attempt a few hundred milliseconds early, on a disk that has just refused one. The user approved giving this up. That the removals answer at their deadlines and that the deletion is retried stay tested |
| R4-2 | P1  | Nothing tests the Vite plugin's check on a chunk that the fetcher reaches through a static and then a dynamic import | accepted | The test is back. The fault would let a user's build pass and its worker fail                                                                                                                                             |
| R4-3 | P1  | `docs/benchmarking.md` gives exact numbers for what a memory budget costs a read, and nothing checks them            | accepted | `perf/memory-budget.test.ts` is back as it was                                                                                                                                                                            |
| R4-4 | P3  | Architecture §4.1 says that the tests assert the number of steps of a floor search                                   | accepted | It now says what they assert: the slots reached and the 12 lookups                                                                                                                                                        |

## Round 5 (`faf05145`): merge after fixes

Again every accepted finding was confirmed as fixed, and no rejected one came back.

| #    | Sev | Finding                                                                                                           | Decision | Resolution                                                                                                                                                                                                                                |
| ---- | --- | ----------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5-1 | P1  | Nothing tests that one cache's removed records are deleted when the database opens after the removal has answered | accepted | The test is back. The audit had shown it to repeat the test of a whole clear, with a fault in the code that both share; a fault in the part for one cache was noticed by nothing, and would bring removed records back in a later session |
| R5-2 | P1  | Nothing tests a peer whose protocol version is an object that cannot be turned into text                          | rejected | Every release sends the number 1 from the same code, and nothing else speaks on the port. The user approved giving this up. A different number stays tested both ways                                                                     |
| R5-3 | P2  | Nothing tests that overlapping evicted ranges are merged in `evicted-refill`                                      | rejected | The cache does not report overlapping evictions without a write between them. The user approved giving this up                                                                                                                            |

## Round 6 (`3c7d3b33`): merge after fixes

| #    | Sev | Finding                                                                                      | Decision | Resolution                                                                                                                                                    |
| ---- | --- | -------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R6-1 | P1  | Nothing tests that a frame which inherits an https origin leaves out an http worker URL      | accepted | The case is back; the architecture names it (§3.1). With the origin no longer read, only this case fails                                                      |
| R6-2 | P1  | Nothing tests which refused init still counts for the worker's URL                           | accepted | Both tests are back: an init of another protocol does not count, and one refused for its fetcher does. Each was the only one to fail when its side was broken |
| R6-3 | P3  | Nothing tests a page whose markup replaces `trustedTypes` with something that is no function | rejected | It needs a form of that name holding an input of the right name, and the page then falls back to a worker of its own. The user approved giving this up        |

## Round 7 (`d6806220`): merge after fixes

| #    | Sev | Finding                                                                           | Decision | Resolution                                                                                                                                |
| ---- | --- | --------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| R7-1 | P1  | Nothing tests that a put reads each timestamp once, where a run of slots ends too | rejected | Three tests in `block-review.test.ts` do. With the timestamp read again at the start of each later run, as in the finding, all three fail |
| R7-2 | P1  | Nothing tests that `hydrate` keeps the whole message of the segment decoder       | accepted | The architecture promises it (§4.5). `cache-hydrate-rejections.test.ts` is back as it was                                                 |

With that one message replaced, only the restored test fails in the whole suite.

## Round 8 (`98bd32a7`): merge after fixes

Three of the four files that this round names had drawn a finding before. Going on case by case would only have found the next one, so each file that drew findings in two rounds is now as it is on `main`, and so is `block-review.test.ts`: `persister-quota`, `perf/gate`, `deploy-skew-rpc`, `persist-clear-disk` and `calendar-load-review`. About 600 lines are back. The rejections of R3-5 and R6-3 no longer matter, as their tests are back too.

| #    | Sev | Finding                                                                               | Decision | Resolution                          |
| ---- | --- | ------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| R8-1 | P1  | Nothing tests an ordinary flush that the browser refuses with its own quota exception | accepted | Back with `persister-quota.test.ts` |
| R8-2 | P1  | Nothing tests that a restore without a memory budget counts no bytes                  | accepted | Back with `block-review.test.ts`    |
| R8-3 | P1  | Nothing tests a worker URL in an init that is not a string                            | accepted | Back with `deploy-skew-rpc.test.ts` |
| R8-4 | P1  | Nothing tests that a dedicated worker's init names no worker URL                      | accepted | The same                            |
| R8-5 | P1  | Nothing tests a `Perf-Accepted` trailer on a branch behind `main`                     | accepted | Back with `perf/gate.test.ts`       |

## Round 9 (`a7dde973`): merge after fixes

| #    | Sev | Finding                                                                                                                                                     | Decision | Resolution                                                                                                                                                                                                                                                               |
| ---- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R9-1 | P1  | Nothing tests that a dropped calendar grid lets go of its tables (R1-1, R2-4, R3-2 again), which can be 1 MB and not the 4 KB that those rejections counted | accepted | The larger figure holds for a grid that is dropped and still referenced. The calendar table tests are back as on `main`, with `heldTables` and the `onFloorStep` hook that they use, so `grid.ts` and architecture §4.1 are as on `main` too, and R4-4 no longer applies |
| R9-2 | P1  | Nothing tests that the benchmark page refuses an address with an unknown mode                                                                               | accepted | Back with `e2e/examples/benchmark.spec.ts`, as on `main`                                                                                                                                                                                                                 |
| R9-3 | P1  | Nothing tests that the Solid uPlot example fetches again after its worker is lost                                                                           | accepted | Back with `e2e/examples/solid-uplot.spec.ts`, as on `main`                                                                                                                                                                                                               |

The mutation comparison above was made before the tests of rounds 1 to 10 came back, so it lists more faults as given up than this branch gives up: those in `heldTables` and in a grid's reference to a dropped table are tested again.

## Round 10 (`6cbc8881`): merge after fixes

The last round that the workflow allows. Every accepted finding of the rounds before was confirmed as fixed. What changed after it is one test file, put back as it is on `main`; that change had no review round of its own.

| #     | Sev | Finding                                                                                                          | Decision | Resolution                                                                                                                                                                          |
| ----- | --- | ---------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R10-1 | P1  | Nothing tests the order of two versions whose pre-release numbers are above 2^53                                 | rejected | The versions compared are those of this package's own releases, so far 0.1.0, 0.2.0 and 0.3.0. None will be numbered above nine quadrillion                                         |
| R10-2 | P1  | Nothing tests that a view which moves away and back with cache-only reads asks for no refill of what was evicted | accepted | A download that the app did not ask for. `evicted-refill.test.ts` is back as on `main`, and with it the test of R5-3                                                                |
| R10-3 | P1  | Nothing tests the settings of the named benchmark setups                                                         | rejected | The settings stand once, in a table of constants, and the test repeated that table. Only the calibration workflow, which is started by hand, can use another setup than the default |

## Kept on purpose

- Tests with rigged input (a getter that changes its answer, a revoked proxy) for guards that stay in the code: they are the only tests of those guards.
- `persister-event-orders.test.ts` and `persist-hosted-event-orders.test.ts`: `scripts/ci.sh` names them.
- The three tests that user decision 145 A asks for (step 132): two in `rpc-persist.test.ts`, one in `persist-store-conformance.test.ts` (back since round 1). So are the tests of step 144, which closed that decision's three residuals (C4.1 is back since round 2).

## What was removed

Test files are in `packages/tscache/test/` unless the path says otherwise. "(file)" means that the whole file went.

| File                                               | Lines | Contract | Still checked by                                                                                            | Other reasons                          |
| -------------------------------------------------- | ----: | -------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `e2e/auth.spec.ts`                                 |    75 |          | `auth-refresh`, `orchestrator`                                                                              |                                        |
| `e2e/dedup.spec.ts`                                |    36 | yes      | `orchestrator-subtraction`                                                                                  | no real cost                           |
| `e2e/examples/solid-ssr.spec.ts`                   |    30 |          | `hydration`, `react-ssr`                                                                                    |                                        |
| `e2e/reference/clients.spec.ts`                    |     7 |          | `appended`, `clients`                                                                                       | internals, not behaviour               |
| `e2e/version.spec.ts`                              |    47 |          | `orchestrator`                                                                                              |                                        |
| `examples/mock-backend/test/backend.test.ts`       |    25 |          | `columns`                                                                                                   |                                        |
| `examples/mock-backend/test/columns.test.ts`       |   134 |          | `columns`                                                                                                   |                                        |
| `examples/mock-backend/test/fetcher.test.ts`       |   115 |          | `columns`                                                                                                   | no real cost                           |
| `examples/mock-backend/test/hydration.test.ts`     |    13 |          | `hydration`                                                                                                 |                                        |
| `examples/react-lwcharts/test/keep-client.test.ts` |    22 |          |                                                                                                             | internals, not behaviour               |
| `integrations/test/change-reads.test.ts`           |    31 |          | `change-reads`                                                                                              |                                        |
| `integrations/test/changes.test.ts`                |    12 |          | `changes`                                                                                                   | internals, not behaviour               |
| `integrations/test/connection.test.ts`             |    30 |          | `connection`, `snapshot-codec`                                                                              |                                        |
| `integrations/test/hydration.test.ts`              |    28 |          | `cache-hydrate`, `hydration`                                                                                |                                        |
| `integrations/test/vue.test.ts`                    |    42 |          | `vue`                                                                                                       |                                        |
| `batch-realms.test.ts`                             |    25 |          | `hostile-values`                                                                                            |                                        |
| `batch.test.ts`                                    |     5 | yes      |                                                                                                             | internals, not behaviour               |
| `bounds.test.ts`                                   |    48 |          | `grid`, `grid.precision`, `grid.snap-in`                                                                    |                                        |
| `bundler-hints.test.ts`                            |    21 |          |                                                                                                             | internals, not behaviour               |
| `cache-failures.test.ts`                           |   138 |          | `cache-faults-property`, `cache-model-property`                                                             |                                        |
| `cache-invalidate-clear.test.ts`                   |    67 | yes      | `cache-model-property`                                                                                      |                                        |
| `cache-own-watermark.test.ts`                      |    70 |          | `cache-model-property`                                                                                      |                                        |
| `cache-property.test.ts` (file)                    |   262 | yes      | `cache-model-property`                                                                                      |                                        |
| `cache-put.test.ts`                                |   113 | yes      | `cache-model-property`                                                                                      | checks types only                      |
| `cache-reader-ranges.test.ts`                      |    30 |          |                                                                                                             | internals, not behaviour               |
| `cache-version.test.ts`                            |   112 | yes      | `cache-model-property`                                                                                      |                                        |
| `cache-warnings.test.ts` (file)                    |   108 | yes      | `cache-model-property`                                                                                      |                                        |
| `cache-watermark.test.ts`                          |   180 | yes      | `cache-model-property`                                                                                      |                                        |
| `calendar-engine.test.ts`                          |    54 | yes      | `calendar-grid`                                                                                             | no real cost                           |
| `calendar-entry-review.test.ts` (file)             |    39 |          | `calendar-held-grids`                                                                                       |                                        |
| `calendar-events-review.test.ts` (file)            |    90 |          |                                                                                                             | no real cost                           |
| `calendar-round1-fill.test.ts` (file)              |    68 |          |                                                                                                             | no real cost                           |
| `calendar-round1-rejected.test.ts` (file)          |    80 |          | `calendar-held-grids`                                                                                       | no real cost                           |
| `calendar-security-review.test.ts`                 |    20 |          | `calendar-held-grids`, `calendar-security-review`                                                           |                                        |
| `client-lazy-hosting.test.ts`                      |    19 |          | `client-lazy-hosting`                                                                                       | internals, not behaviour               |
| `client.test.ts`                                   |    67 |          | `deploy-skew-rpc`, `startup-delivery-rules`                                                                 |                                        |
| `coverage.test.ts`                                 |   290 | yes      | `coverage`                                                                                                  |                                        |
| `dense-segment.test.ts`                            |    59 |          | `dense-segment`, `dense-segment-slice-into`                                                                 |                                        |
| `deploy-skew-entry.test.ts`                        |    98 |          | `deploy-skew-rpc`, `generations`                                                                            |                                        |
| `deploy-skew-features.test.ts`                     |    32 |          | `m7-change-rpc`, `rpc`                                                                                      |                                        |
| `deploy-skew-late-event.test.ts`                   |   146 |          | `deploy-skew-late-event`, `startup-delivery-rules`                                                          | no real cost                           |
| `dev-warnings.test.ts`                             |    16 |          | `dev-warnings`                                                                                              |                                        |
| `emitter.test.ts`                                  |    22 | yes      | `emitter`, `engine-events`                                                                                  |                                        |
| `engine-e2e.test.ts`                               |    22 | yes      | `engine-e2e`, `engine-listeners`                                                                            |                                        |
| `engine-errors.test.ts`                            |   145 | yes      | `cache-invalidate-clear`, `cache-rejections`, `cache-version`, `cache-watermark`, `m7-change-events`, `rpc` |                                        |
| `engine-events.test.ts`                            |     8 | yes      |                                                                                                             | checks types only                      |
| `engine-ops.test.ts`                               |   192 | yes      | `cache-model-property`, `client`, `dev-warnings`, `engine-e2e`, `engine-events`, `read-ownership`           |                                        |
| `engine-snapshot.test.ts`                          |    61 | yes      | `cache-hydrate-rejections`, `cache-snapshot`, `engine-snapshot`, `m7-change-events`                         |                                        |
| `errors.test.ts`                                   |    15 |          | `errors`                                                                                                    | checks types only                      |
| `fast-put-contract.test.ts`                        |    30 | yes      | `put-views`                                                                                                 |                                        |
| `fetch-field-values.test.ts` (file)                |    54 | yes      | `orchestrator-subtraction`, `put-field-values`                                                              |                                        |
| `fetcher-identity.test.ts`                         |    22 | yes      | `fetcher-identity`                                                                                          |                                        |
| `generations.test.ts`                              |   121 |          |                                                                                                             | dead code; no real cost                |
| `grid.precision.test.ts`                           |    16 |          | `grid.precision`                                                                                            |                                        |
| `hosting-handshake.test.ts`                        |    16 |          | `client`                                                                                                    |                                        |
| `m3-memory-client.test.ts`                         |    24 |          | `m3-memory-client`                                                                                          |                                        |
| `m3-memory-events.test.ts`                         |    18 | yes      | `m7-change-events`                                                                                          |                                        |
| `m3-memory-orchestrator.test.ts`                   |    37 | yes      | `m3-memory-accounting`, `m3-memory-client`                                                                  |                                        |
| `m7-change-events.test.ts`                         |    77 | yes      | `m7-change-rpc`                                                                                             |                                        |
| `merge-failures.test.ts`                           |    52 |          | `cache-faults-property`                                                                                     |                                        |
| `merge-layout.test.ts` (file)                      |   161 | yes      | `cache-model-property`, `cache-put`                                                                         |                                        |
| `merge-property.test.ts`                           |    63 | yes      | `cache-model-property`                                                                                      |                                        |
| `merge-replace.test.ts`                            |   155 | yes      | `cache-model-property`, `put-path-checks`                                                                   |                                        |
| `merge-warnings.test.ts`                           |   112 | yes      | `cache-model-property`                                                                                      | dead code                              |
| `orchestrator-auth.test.ts` (file)                 |    38 |          | `orchestrator-subtraction`                                                                                  | dead code; internals, not behaviour    |
| `orchestrator-deploy-skew.test.ts`                 |    69 | yes      | `deploy-skew-rpc`, `orchestrator`                                                                           | no real cost                           |
| `orchestrator-plan.test.ts`                        |    58 | yes      | `orchestrator-plan`                                                                                         | internals, not behaviour               |
| `orchestrator-subtraction.test.ts`                 |    50 | yes      | `orchestrator`, `orchestrator-subtraction`                                                                  | internals, not behaviour               |
| `orchestrator.test.ts`                             |   576 |          | `orchestrator`, `orchestrator-plan`, `orchestrator-subtraction`                                             |                                        |
| `perf/persist.test.ts`                             |    56 |          | `m3-memory-persistence`, `persister-flush`, `persister-load`                                                |                                        |
| `perf/setups.test.ts` (file)                       |    55 |          |                                                                                                             | internals, not behaviour               |
| `persist-clear-only.test.ts`                       |    37 |          | `persist-clear-only`                                                                                        |                                        |
| `persist-deploy-skew.test.ts`                      |   109 | yes      | `persist-deploy-skew`, `persist-supersede-choices`                                                          |                                        |
| `persist-hosted.test.ts`                           |   115 |          | `persist-hosted`, `persist-hosted-supersede-orders`, `persister-quota`                                      |                                        |
| `persist-store-conformance.test.ts`                |    78 | yes      | `persist-store-conformance`, `persister-clearall`, `persister-load`                                         | no real cost                           |
| `persist-supersede-choices.test.ts`                |    32 | yes      | `persister-supersede-deletions`, `persister-supersede-orders`                                               |                                        |
| `persister-clearall.test.ts`                       |    96 | yes      | `persister-abandon`, `persister-clearall`, `persister-quota`, `persister-supersede-orders`                  |                                        |
| `persister-deferred-cleanup.test.ts`               |   100 |          | `persister-deferred-cleanup`, `persister-supersede-orders`                                                  |                                        |
| `persister-flush.test.ts`                          |    30 | yes      | `persister-clearall`                                                                                        |                                        |
| `persister-load.test.ts`                           |    35 | yes      | `persister-load`, `persister-quota`                                                                         |                                        |
| `persister-supersede-deletions.test.ts`            |    26 | yes      | `persister-supersede-deletions`                                                                             | no real cost                           |
| `persister-supersede.test.ts`                      |    87 | yes      | `persister-supersede-deletions`                                                                             |                                        |
| `put-block-edges.test.ts`                          |    53 |          | `fast-put-contract`                                                                                         | no real cost                           |
| `put-field-error-wire.test.ts`                     |    44 | yes      | `put-field-error-wire`                                                                                      |                                        |
| `put-field-values.test.ts`                         |    60 | yes      | `put-field-values`                                                                                          |                                        |
| `put-path-checks.test.ts`                          |    77 |          |                                                                                                             | no real cost                           |
| `put-shrunk-buffer.test.ts`                        |    10 |          | `put-shrunk-buffer`                                                                                         |                                        |
| `put-views.test.ts`                                |    15 |          |                                                                                                             | internals, not behaviour               |
| `read-collect.test.ts`                             |    89 | yes      | `cache-model-property`                                                                                      |                                        |
| `read-property.test.ts` (file)                     |   136 | yes      | `cache-model-property`                                                                                      |                                        |
| `read-rejections.test.ts` (file)                   |    66 | yes      |                                                                                                             | no real cost                           |
| `read-result.test.ts`                              |   294 | yes      | `cache-model-property`                                                                                      |                                        |
| `restore-owned.test.ts`                            |    14 |          |                                                                                                             | internals, not behaviour               |
| `rpc.test.ts`                                      |    87 |          | `rpc`                                                                                                       | no real cost                           |
| `segment-payload.test.ts`                          |    14 | yes      | `segment-payload`                                                                                           |                                        |
| `snapshot-byte-order.test.ts`                      |     5 |          | `snapshot-codec`                                                                                            |                                        |
| `snapshot-own-watermark.test.ts`                   |    19 | yes      | `engine-snapshot`, `snapshot-own-watermark`                                                                 |                                        |
| `validate.test.ts`                                 |    35 |          | `batch`, `engine-cache`                                                                                     |                                        |
| `vite-fetcher-url-hooks.test.ts`                   |   145 |          | `vite-fetcher-url`, `vite-fetcher-url-hooks`                                                                | internals, not behaviour; no real cost |
| `vite-iife-warning.test.ts`                        |    27 |          | `vite-iife-warning`                                                                                         |                                        |
| `reference/shared/test/live.test.ts`               |    27 |          |                                                                                                             | dead code; no real cost                |
| `reference/shared/test/range.test.ts`              |    22 |          |                                                                                                             | no real cost                           |
| `reference/shared/test/session.test.ts`            |    16 |          |                                                                                                             | no real cost                           |

## Decision concerns

None.
