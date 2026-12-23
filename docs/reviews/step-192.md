# Step 192 — tests that could not fail, and gaps the audit found

Branch: `chore/192-test-gaps` · Reviewer: GPT-6.2 Sol (high) · Rounds: 2 · Status: settled · Verdict after triage: merge

## Scope

- Tests, two test helpers of the browser suite and the scope of the clock check. No product code changes.
- The user approved the list on 2026-12-23, after the audit of all 244 test files (steps 190 and 191 remove the rest of that list).
- The engine and persistence tests here cover behaviour that already exists, so there is no failing contract test to write first. Each was shown to fail by breaking the source instead.
- Changelog: none; nothing a user of the package sees.

## Tests that changed

| Test                                            | Was                                                                                               | Now                                                                                                                                                                                   | Break that it now catches                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `cache-model-property`, `cache-faults-property` | At most 12 points a put, so the path for 16 or more typed points never ran                        | Some puts have up to 60 points, in arrays of the field's own type that start past their buffer's start; the caller's arrays are zeroed after the put; reaching such a put is asserted | The view of a typed column ignores the array's offset |
| `m3-memory-engine`, test 5                      | Read every range after each step, so every step left the same order of use and the same evictions | A step reads only its own range; 240 steps instead of 48; the final state is read in full                                                                                             | An eviction leaves the page's coverage behind         |
| `calendar-engine`, a stored page                | Also passed when the whole record was refused                                                     | Asserts that the page is applied                                                                                                                                                      | Every calendar record is refused                      |
| `calendar-surface`, ranges                      | Expected values computed the way the source computes them                                         | Six written-out ranges, three of them across a change of the zone's offset, beside fewer random ones                                                                                  | —                                                     |
| `e2e/auth.spec.ts`                              | Ran a hand-kept copy of the token refresh                                                         | Runs `examples/react-lwcharts/src/auth-refresh.ts`, the file the example ships; the copy is gone                                                                                      | —                                                     |

## Tests that are new

| Test                                                                                                 | Break that it catches                                 |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `idb-durability`: a strict write and a clear of every cache ask for strict durability                | Either one relaxed: a logout might not reach the disk |
| `orchestrator`: an `updateAuth` hook that rejects while auth is valid leaves the old session working | The orchestrator stays in its transitional state      |
| `m3-memory-orchestrator`: a cache cleared while a get waits is fetched again                         | The waiting get keeps pages that the clear dropped    |
| `cache-restore`: a load that runs out of memory part-way                                             | Coverage is set before the page is stored             |

## The clock check

`scripts/test-clocks.ts` skipped 11 test files: without `:(glob)`, Git's `**/` in a path pattern needs a folder between the slashes. It now reads them, and they are clean; a test checks which files it finds.

One item of the approved list was dropped: the 120 ms sleep in `client.test.ts` already carries a `clock-ok` reason that holds.

## Round 1 (`cf3c9bc9`): merge after fixes

All four findings were right. For each, the fault was put into the source: the test as it was let it through, and the test as it is now fails.

| #    | Sev | Finding                                                                                                                             | Decision | Resolution                                                                                                                                                                                                     |
| ---- | --- | ----------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | The memory property test compares points only in the range that a step reads, so a lost point elsewhere can pass as a confirmed gap | accepted | After each step it also compares every covered point, through the cache's state below the engine, which is no use of a page. With coverage left behind by one eviction, all three seeds fail; before, none did |
| R1-2 | P1  | The test of a clear during a get passes when the answer from before the clear is kept                                               | accepted | It asserts both requests: the missing part, then the whole range                                                                                                                                               |
| R1-3 | P1  | The test of a load that runs out of memory uses copied pages, and the persister's are adopted                                       | accepted | It runs for both                                                                                                                                                                                               |
| R1-4 | P1  | The clock check's file patterns have no test                                                                                        | accepted | One test: a file directly in each script folder, and one a folder below. The check lists files through Node, so that Vitest can run it                                                                         |

## Round 2 (`23d54f36`): merge

No findings. All four fixes of round 1 were confirmed. The commit ids of both rounds are from before the branch was moved onto the merged step 190.

## Decision concerns

None.
