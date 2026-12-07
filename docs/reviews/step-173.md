# Step 173 — integrations fetch evicted bars back after a cache-only re-read

Branch: `fix/173-integrations-evicted-refetch` · Reviewer: Codex (gpt-6.2-sol) · Rounds: 5 · Status: settled [p2-settled] · Verdict after triage: merge

## Scope

Fixes discrepancy 4 of the walkthrough's integrations chapter (E4). With a `memoryBudget`, a view keeps its copy of an evicted range (N99). A later write in its range leads to a cache-only re-read (N84), whose answer misses the evicted part, and nothing fetched that part until the view moved.

- `integrations/shared/changes.ts`: `ViewReads` notes the evicted parts of the range it shows (`#noteEvicted`). When a cache-only answer has an `uncached` miss over one of them, it schedules one fetching read through the frame (`#refill`).
- `integrations/vanilla/series.ts`: the TSDoc of `refresh()` names that fetch. Since round 1 (R1-3), a `refresh()` of another range waits for the fetching read in flight instead of being dropped.
- `integrations/test/evicted-refill.test.ts`: new. The rules run against a scripted cache handle; E4 and the bound also run against an in-process client with a real `memoryBudget`, as does a `refresh()` during the refill. `integrations/test/vanilla.test.ts`: four tests of the waiting `refresh()`.
- `integrations/README.md`, `CHANGELOG.md` (Unreleased, Fixed) and the sizes in `docs/INDEX.md`.
- `docs/decisions/N84-reading-after-a-change.md`: the amendment of 2026-12-07 (DC1 below).

Nothing under `packages/tscache/src` changes.

## Rules

| Case                                                                                                                       | Behaviour                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An eviction that reaches past the view                                                                                     | only what lies in the view, snapped to the grid, is noted, so a write beside the view leaves a waiting refill in place                                                                                                                                |
| An `evicted`-only event                                                                                                    | no read (N99)                                                                                                                                                                                                                                         |
| A cache-only answer misses a noted part                                                                                    | one fetching read in the next frame                                                                                                                                                                                                                   |
| More evictions and writes after that fetch                                                                                 | cache-only reads only, until the bound is re-armed                                                                                                                                                                                                    |
| The application's own fetching read (`show()`, a new range or range object, a new client)                                  | forgets the noted parts and re-arms the bound                                                                                                                                                                                                         |
| A fetch a change asked for (a removal, or the refill itself)                                                               | forgets the noted parts, does not re-arm                                                                                                                                                                                                              |
| A cache-only read of another range (`refresh(range)`)                                                                      | keeps only what of the noted parts lies in the new range, snapped to the grid; takes back a refill whose frame has not run, which re-arms the bound, and its own answer decides; otherwise does not re-arm                                            |
| An event with `cleared`                                                                                                    | forgets parts evicted before it, so a version clear's misses stay; takes back a refill whose frame has not run, which re-arms the bound; a fetch that a removal asked for in that frame stays                                                         |
| An eviction in that event or after it, before the view's next fetching read (the application's or a change's)              | not noted, so not refilled                                                                                                                                                                                                                            |
| An event whose `written` or `removed` covers a noted part, or some of it                                                   | forgets what was written or withdrawn (N104) and takes back a refill whose frame has not run, which re-arms the bound; then notes the event's own evictions. The frame still reads: the cache alone after a write, with a fetch after a removal alone |
| An eviction while a refill waits for its frame                                                                             | noted, so the answer that decides after the refill is taken back knows it; from that frame on, evictions are not noted until the bound is re-armed                                                                                                    |
| A cache-only read of an invalid range                                                                                      | its answer rejects with `InvalidRangeError`, which the adapter reports, once; takes back a refill whose frame has not run, which re-arms the bound; the noted parts stay, so the next cache-only read of a valid range can queue it again             |
| A miss outside the noted parts, or labelled `fetch-failed` or `auth-pending`; an eviction beside the view; a disposed view | no fetch                                                                                                                                                                                                                                              |

`refresh(range)` does not re-arm because the reference session widens its range through `bars.refresh(asked)` on each live batch (`reference/shared/src/session.ts`, `onBatch`). Re-arming there would allow one fetch per live bar under a small budget, and forgetting the parts still in view there would leave E4 unfixed for that path.

## Sibling call sites

All six adapters read through `ViewReads.read` and turn its `reread` into a read: `vanilla/series.ts`, `react/series.tsx` (`View`), `vue/series.ts`, `solid/series.ts`, `svelte/series.svelte.ts` and `angular/tscache.ts`. None needs wiring: the refill arrives as `reread("fetch")`, as a removal's fetch does. The reference clients read through `integrations/vanilla/series.ts`.

The new tests drive `ViewReads` and the vanilla series. The other five adapters have no eviction test of their own.

## Fail-first

Before the fix, `bunx vitest run integrations/test/evicted-refill.test.ts` gave 12 failed, 7 passed; the 7 state what must not change (N84, N99, no fetch). Two tests were added and one group was strengthened after the fix. Nine mutants of `integrations/shared/changes.ts` then each failed at least one test of that file, among them:

- `this.#watch.schedule("fetch")` removed from `#refill`: "a fetch of the view's own takes the place of the scheduled one" and others fail.
- `this.#refilled = true` removed: "a budget smaller than the view fetches once more per show(), never in a loop" fails.
- The reset on `cleared` removed: "a version clear after the eviction does not fetch (N84)" fails.

The fixes after the pre-review and security lane 1 added ten tests. Run against `e745c934`'s `changes.ts`, the first nine gave 5 failures: three write-back cases, the operation count (6,252,500 reads of 2,500 ranges' bounds, where the test allows 50,000) and the overlapping ranges (5,000 reads of one miss, where it allows 20). The other four state behaviour that already held. The tenth, "its middle and the piece after", came from a surviving mutant. Mutants of the new code, each run against the 31 tests of the file and then restored:

- `this.#evicted = subtract(this.#evicted, written, interval)` removed from `#noteEvicted`: 5 fail, among them "another reader writes back all of it, then withdrawn".
- The event's `evicted` noted before its `written` is subtracted: "a part written and then evicted by one call is evicted" fails.
- The `this.#landed === answer` guard removed from `read`: "an older answer leaves the refill to a show() still waiting for its handle" fails, and only that test.
- `union` never joins: "joins overlapping evictions, none of which contains another" fails.
- `meet` does not advance its second list: 5 fail.
- `subtract` cuts 1 ms beside a write instead of on the grid: 2 fail. With only the end before a cut moved off the grid, all pass: that piece still holds a bar, and the next cut steps over the rest, so no answer differs.

The round 1 fixes (`56f62d62`) added nine tests to that file, now 40, and four to `integrations/test/vanilla.test.ts`, now 14. Run against `37a3756f`'s `changes.ts` and `series.ts`, the two files gave 6 failed, 48 passed. The three named in round 1 failed with `["fetch", "cache", "fetch"]` for R1-1 and for R1-2, and with the old range on screen for R1-3; the other three are in `vanilla.test.ts`. The remaining seven new tests state what already held. Eleven mutants, each run against both files and then restored, ten of which failed at least one test:

- `for (const gone of [written, removed])` in `#noteEvicted` cut to `[written]`: "a write that withdraws the evicted part does not fetch it" fails, and only that test.
- `if (this.#watch.withdrawRefill()) this.#refilled = false;` removed, or only its re-arming: "a version clear withdraws a refill still waiting for its frame (N84)" fails.
- The refill scheduled as a plain `"fetch"`: the same test fails.
- `started` lets a cache-only read drop a waiting refill: "a cache-only read leaves a refill waiting for its frame in place" fails.
- In `series.ts`, the waiting range not read when the fetch settles (3 fail), kept by `show()` (1), dropped with the client (1), dropped by a `refresh()` without a range (3), or kept for the range in flight (2).
- `pendingRefresh = undefined` removed from `dispose()`: all pass, because `read` already does nothing once disposed. The line only releases the range.

The round 2 fixes (`444a086b`) added seven tests to that file, now 47; `integrations/test` has 171 in all. With six of the seven written and `50434d62`'s `changes.ts`, the file gave 5 failed, 41 passed: the two scripted cases and the real-budget case of R2-1, the disjoint `refresh` of R2-2 (`["fetch", "cache", "cache", "fetch"]`, one fetch too many), and the sliding view of R2-3 (200 reads of one miss's bounds, where the test allows 20). The sixth, "a cache-only read of a wider range queues the refill again", states what already held. The seventh, "a cache-only move keeps an eviction at the new range's snapped edge", was written after the fix, for the snapping mutant below. Nine mutants of `changes.ts`, each run against the 47 tests and then restored, eight of which failed at least one:

- `if (this.#afterClear) return;` removed from `#noteEvicted`: 3 fail, the R2-1 tests.
- In `#moved`, `if (this.#watch.withdrawRefill()) this.#refilled = false;` removed: "a cache-only move takes back a refill queued for the range it left" fails, and only that test. Only its re-arming removed: 2 fail.
- In `#moved`, the filter removed: the sliding test fails. The filter on the range as given, not snapped: the snapped-edge test fails. Every part dropped: 3 fail.
- `this.#afterClear = false` removed from the fetching read: 3 fail.
- `#moved` called for a cache-only read of the same range too: "a cache-only read leaves a refill waiting for its frame in place" fails.
- `this.#afterClear = false` removed from `dispose()`: all pass, because a disposed view hears no event and schedules nothing.

The round 3 fixes (`8ee61fdf`) added eight tests to that file, now 55; `integrations/test` has 179 in all. With seven of the eight written and `e76037d5`'s `changes.ts`, the file gave 7 failed, 47 passed, and the run also reported the unhandled `InvalidRangeError` of R3-4's waiting case. The eighth, "a write beside the evicted part leaves the waiting refill in place", states what already held and was written for the fourth mutant below, which the other 54 tests let through. Six mutants of `changes.ts`, each run against the 55 tests and then restored, all of which failed at least one:

- `&& !this.#watch.refillWaiting` removed from `#noteEvicted`: "a cache-only move refills a part evicted while the refill it takes back waited" fails, and only that test.
- `if (cut && this.#watch.withdrawRefill()) this.#refilled = false;` removed: 3 fail, the R3-2 tests.
- Only its re-arming removed: "a refill taken back for one part is queued again for another still missing" fails.
- Its `cut` condition removed, so that any event takes the refill back: "a write beside the evicted part leaves the waiting refill in place" fails.
- In `#moved`, the `catch` around `snapRange` throws the error again: 3 fail, the R3-4 tests.
- In `#moved`, the refill taken back before the range is snapped: "a cache-only move to an invalid range rejects and leaves the refill waiting" fails. Round 4 (R4-1) reversed this: the refill is now taken back there too, and that test was changed and renamed (Contract-test changes).

The round 4 fixes (`076a7f29`) added four tests to that file, now 59, and changed one; `integrations/test` has 183 in all. With `b830d315`'s `changes.ts`, the file gave 5 failed, 54 passed: the four new ones and the changed one. Eight mutants of `changes.ts`, each run against the 59 tests and then restored, all of which failed at least one:

- In the `catch` of `#moved`, `if (this.#watch.withdrawRefill()) this.#refilled = false;` removed: 2 fail, "a cache-only move to an invalid range rejects and leaves the refill to the next valid one" and "refresh() of an invalid range fails once and keeps the waiting refill for a valid one", the latter with two `InvalidRangeError`s where it expects one. Only its re-arming removed, or the noted parts dropped there as well: the same 2 fail.
- In `#noteEvicted`, `clip(evicted, shown)` replaced by the filter it took the place of: 2 fail, "a write before the view …" and "a write after the view leaves the refill of an eviction that reaches there in place".
- In `#moved`, `clip(this.#evicted, shown)` replaced by its filter: "a write to what a narrowing cache-only move left leaves the refill in place" fails, and only that test.
- `clip` does not cut the start, or does not cut the end: 2 fail each.
- `#noteEvicted` clips to the range as given, not snapped: the two snapped-edge tests fail.

## Noted parts

Events carry milliseconds on the cache's grid, not slot numbers, so `subtract` ends its pieces on grid points (`slotBefore`, `slotAfter`, taken out of `keepFailures`). With ends 1 ms beside a cut, writing 140–160 and then 100–130 of an evicted 100–200 would leave 131–139, which holds no bar but overlaps a miss over 100–160. `union` joins ranges that overlap and leaves neighbours apart: the answers are the same, and joining them would need a calendar lookup per range. The list holds at most one range per bar.

## Limits

- The gap is on screen from the cache-only answer until the refill lands.
- A view that does not fit the budget alone makes one more fetch after each `show()`, and its gap can return after that.
- In the vanilla series, a `refresh()` of another range made while a fetching read is in flight (`showing`: a `show()`, a removal's fetch, the refill) is read from the cache once that read settles, so a live bar past the end of the range shows only then. Only the latest such range is kept; a `show()` takes its place, and a replacement client reads it with a fetch.
- Once its frame has run, the refill counts as made, and a later clear does not stop it (R3-1).
- Bars evicted while they were off screen are not refilled when a cache-only read widens the view over them, even if the same evicted range reached into the view (R4-2). `refresh()` promises the fetch only for bars evicted while on screen.
- After a version clear, bars evicted from the view stay missing until its next fetching read (R2-1). This extends the cost N84 accepts.
- `docs/architecture.md` §2.7, `site/concepts/events.md` and `site/guides/patterns.md` still give N84's rule without the refill. It is the rule for applications; the amendment and `integrations/README.md` describe what the integrations add.

## Contract-test changes

None: no Codex-authored test changed. One test of this step did, for R1-2. In the table "another reader writes back …", the two cases whose part is "still evicted" (`refills: true`) also listed that part in the last event's `removed`, which now means withdrawn. That event lists `removed` only in the cases named "then withdrawn"; every expected result is unchanged.

A second one did for R2-1, approved by the director on the recommendation of check 2. The second half of "a version clear withdraws a refill still waiting for its frame (N84)" evicted right after the clear and expected a fetch, which R2-1 rules out. A `removed` event's fetch now comes between the two. That fetch does not re-arm the bound, so the test still shows that the withdrawn refill did not use it up; the results it expected before are unchanged.

A third one did for R4-1, approved by the director on the recommendation of check 4. "A cache-only move to an invalid range rejects and leaves the refill waiting" pinned the round 3 behaviour that R4-1 showed to fail twice. It is now "… rejects and leaves the refill to the next valid one": no frame is left after the rejection, and a following cache-only read of the valid range queues the refill, which shows that the noted parts and the one fetch were kept. Before, the test moved back to the valid range without a read and let the old frame fetch.

## Decision concerns

- **DC1, N84's count of fetches.** N84 says the events a fetch causes "lead only to `cacheOnly` reads, which fetch nothing", and bounds the fetches events cause by the application's calls that write nothing. With this step the integrations can make one more fetch per view each time it is shown, after a write. It cannot loop, and version-clear misses are still not fetched, but that count no longer described the integrations exactly. **Resolved:** director's decision 184, option A, 2026-12-07: a dated amendment to N84 names the fetch and its bound; `docs/architecture.md` is unchanged. Option B was to leave N84 as the rule for applications and treat this as the "application fetches if it wants them" of `site/concepts/events.md`.

## Pre-review (Claude), not the gate

- **Pre-review 1 (Claude Fable 5.2), head `e745c934`:** 0 P0, 0 P1, 0 P2, 4 P3:
  - PR1-1 P3 (no test held the `#landed === answer` guard in `read`): fixed in the commit after `e745c934`, with a test whose `show()` waits for a promised handle while an older cache-only answer lands.
  - PR1-2 P3 (a part evicted and then written back stayed noted, so a later miss there with another cause was fetched): fixed in the same commit; `#noteEvicted` subtracts `written`.
  - PR1-3 P3 (a live bar can show one batch late while the refill is in flight): not changed. The `showing` window exists for every fetching read; recorded under Limits.
  - PR1-4 P3 (DC1, and the other places that state N84's rule): N84 amended by decision 184; the other places are recorded under Limits.
- **Neon review (Gemini 4 Neon, lanes C and D), head `e745c934`:** No findings (merge).

## Security lane (Claude), run 1

Claude Opus 5.5, head `e745c934`: 0 P0, 0 P1, 1 P2. The report is kept outside the repository (`reviews/step-173/security-1.md` in the director's reports).

- S1.1 P2 (`#noteEvicted` was quadratic in an event's evicted ranges, overlapping ranges that do not contain each other were all kept, and `#refill` compared every miss with every noted range): fixed in the commit after `e745c934`. The noted parts are one ascending, disjoint list; `union`, `subtract` and `meet` each walk two lists once. The tests count reads of the ranges' bounds, not time.

## Round 1 (Codex, gpt-6.2-sol)

Head `37a3756f`, reviewer verdict: block (1 P0, 2 P1, 1 P2). Claude Fable 5.2 then checked each finding by tracing the code, without running tests (`reviews/step-173/check-1.md` in the director's reports): 1 valid, 2 partly, 1 invalid, 0 decision.

| #    | Sev               | Finding                                                    | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ----------------- | ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1-1 | P0, checked as P1 | A queued eviction refill survives a dataset version change | accepted | fixed in `56f62d62`: `ChangeWatch` keeps the refill apart from a removal's fetch, and a `cleared` event takes it back and re-arms the bound, since no fetch was made. Not P0: the bound held, nothing looped and no data was wrong                                                                                                                                                                                       |
| R1-2 | P1                | A watermark withdrawal can be mistaken for an eviction     | accepted | fixed in `56f62d62`: `#noteEvicted` subtracts `removed` as well as `written`, before it notes the event's own evictions; N84's amendment says "written or withdrawn"                                                                                                                                                                                                                                                     |
| R1-3 | P1, checked as P2 | An automatic refill can drop the last live bar             | accepted | fixed in `56f62d62`: `refresh()` keeps the latest other range while a fetching read is in flight and reads it once that read settles. This covers every fetching read, not only the refill                                                                                                                                                                                                                               |
| R1-4 | P2                | Separate eviction events still cause quadratic copying     | rejected | Validated by tracing `union` and `#noteEvicted`. Each event costs work linear in `#evicted`, in its own task; S1.1 was one event blocking the main thread, and that stays fixed. The list is bounded by the evicted ranges in view, and noting stops once `#refilled` is set. Eviction order is least recently used (N92), not ascending, so an append fast path would rarely apply. It matches no item of checklist §11 |

Why the review before the gate missed the accepted ones (`review-settle.md` §3):

- **R1-1:** lanes A and C. A race in the window between scheduling a frame and running it; the step's own test delivered the clear before any read.
- **R1-2:** lanes A and C. `removed` is the sibling of `written` in the same event, and PR1-2's fix handled only `written`.
- **R1-3:** not missed but graded too low. The pre-review raised it as PR1-3 (P3) and it was deferred to Limits; the gate promoted it. The Limits text assumed a later batch, which the last one before a market close does not have.

## Round 2 (Codex, gpt-6.2-sol)

Head `50434d62`, reviewer verdict: block (1 P0, 1 P1, 1 P2). Claude Fable 5.2 then checked each finding by tracing the code, without running tests (`reviews/step-173/check-2.md` in the director's reports): 1 valid, 2 partly, 0 invalid, 0 decision. The two partly valid ones are real but were graded too high.

| #    | Sev               | Finding                                                          | Decision | Resolution                                                                                                                                                                                                                                 |
| ---- | ----------------- | ---------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2-1 | P0, checked as P1 | A version-changing write can refetch slots emptied by the clear  | accepted | fixed in `444a086b`: `#afterClear` is set by `cleared`, and nothing is noted until the view's next fetching read. N84's amendment and rule 6 say so. Not P0: one extra fetch per view for each application read, no loop and no wrong data |
| R2-2 | P1                | A queued refill can fetch an unrelated `refresh()` range         | accepted | fixed in `444a086b`: a cache-only read of another range takes back the waiting refill and re-arms the bound (`#moved`); that read's own answer then decides                                                                                |
| R2-3 | P2, checked as P3 | A sliding view retains every eviction behind it (R1-4 re-raised) | accepted | fixed in `444a086b`: `#moved` keeps only the parts that overlap the new snapped range. R1-4's rejection said the list is bounded by the evicted ranges in view, which did not hold for a view moved by `refresh(range)`                    |

Why the review before the gate missed them (`review-settle.md` §3):

- **R2-1:** lanes A and C, lens gap. One event can carry `written`, `cleared` and `evicted`; the tests of the clear put the eviction in an earlier event only, and R1-1's fix did not look at evictions after the clear.
- **R2-2:** lanes A and C, lens gap. The window between scheduling a frame and running it, the same class as R1-1: that fix covered a clear in the window, not a move. This class has now been seen twice.
- **R2-3:** lane A, context gap. Raised in round 1 as R1-4 and rejected on a bound that was checked for a view that stays, not for one that `refresh(range)` moves.

Convergence (`docs/workflow.md`, Review loop, 7): the refill in `ViewReads` drew findings in rounds 1 and 2. These fixes follow the director's brief for round 2; whether the area is redesigned or escalated instead is the director's call, and is not recorded here yet.

## Round 3 (Codex, gpt-6.2-sol)

Head `e76037d5`, reviewer verdict: merge after fixes (4 P1). Claude Fable 5.2 then checked each finding by tracing the code, without running tests (`reviews/step-173/check-3.md` in the director's reports): 2 valid, 2 partly, 0 invalid, 0 decision. The two partly valid ones trace correctly but were graded too high.

| #    | Sev               | Finding                                                             | Decision                    | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | ----------------- | ------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P1, checked as P3 | A version clear can overtake a refill before its `get` is sent      | rejected (documented limit) | N84's amendment of 2026-12-07 takes the fetch back only "if that still waits for its frame", and Limits says that once its frame has run, the refill counts as made and a later clear does not stop it. The view cannot close this window: the worker can equally handle another tab's put between this tab's `cache` and `get` requests, and the event then arrives after the dispatch. `#refilled` bounds it to one fetch per view for each application read, with no loop and no wrong data |
| R3-2 | P1, checked as P3 | A queued refill can fetch a range the watermark has since withdrawn | accepted                    | fixed in `8ee61fdf`: an event whose `written` or `removed` cuts a noted part takes back the waiting refill and re-arms the bound. The frame stays, and after a write its cache-only answer queues the refill again if another noted part is still missing. The sentence in Limits that recorded this case is removed, and N84's amendment names it                                                                                                                                             |
| R3-3 | P1                | Moving the view can lose an eviction reported while a refill waits  | accepted                    | fixed in `8ee61fdf`: `ChangeWatch.refillWaiting` tells `#noteEvicted` that the refill can still be taken back, so evictions are noted until its frame runs                                                                                                                                                                                                                                                                                                                                     |
| R3-4 | P1                | An invalid refresh range can bypass the vanilla error callback      | accepted                    | fixed in `8ee61fdf`: `#moved` snaps the range first and, when that throws, returns with the noted parts and the refill untouched. `get` then rejects with the same error and `fail` hears it, for an immediate `refresh()` and for one that waited. A regression of `444a086b`                                                                                                                                                                                                                 |

Why the review before the gate missed them (`review-settle.md` §3):

- **R3-1:** not missed. It is the limit recorded in round 1.
- **R3-2:** not missed but recorded under Limits; the gate promoted it. The window between queuing the refill and its frame, as in R1-1 and R2-2.
- **R3-3:** lanes A and C, lens gap. The same window: R2-2's fix lets the new range's answer decide, but the list that answer is judged against was not kept while the refill waited.
- **R3-4:** lane C, lens gap. `#moved` added a call that can throw to a path that had only rejected before, and no test gave `refresh()` an invalid range.

Convergence (`docs/workflow.md`, Review loop, 7): the refill drew findings in three rounds running, four of them (R1-1, R2-2, R3-2, R3-3) in the window between queuing it and its frame. **Director's decision 186, option A, 2026-12-08:** close that window as one rule instead of case by case. While a refill waits, evictions are still noted, and whatever cuts the noted parts (a clear, a write, a withdrawal, a move to another range) takes it back, so the next cache-only answer decides. With it go the `try` around the snap in `#moved` and the limit after the frame, which stays as documented (R3-1). Option B was to drop the automatic refill and document E4 as a known limit. This also answers the question round 2 left open.

Outside these findings, and older than this step: once an invalid range is the one on screen, after `show()` or `refresh()`, the `cacheChanged` listener throws in `reaction` on each event until the view gets a valid range. Not changed here.

## Round 4 (Codex, gpt-6.2-sol)

Head `b830d315`, reviewer verdict: merge after fixes (2 P1). Claude Fable 5.2 then checked each finding by tracing the code, without running tests (`reviews/step-173/check-4.md` in the director's reports): 1 valid, 1 partly, 0 invalid, 0 decision. The partly valid one traces correctly but was graded too high.

| #    | Sev               | Finding                                              | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---- | ----------------- | ---------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R4-1 | P1                | A queued refill retries an invalid `refresh()` range | accepted | fixed in `076a7f29`: the `catch` in `#moved` takes back the waiting refill and re-arms the bound, and leaves the noted parts. The rejected read then cancels the frame, so `fail` runs once, and the next cache-only read of a valid range queues the refill. This reverses the part of R3-4's fix that left the refill untouched; its test was changed with the director's approval (Contract-test changes) |
| R4-2 | P1, checked as P2 | An off-screen write postpones a queued refill        | accepted | fixed in `076a7f29`: `#noteEvicted` and `#moved` cut the noted parts to the view, snapped to the grid (`clip`), where they kept every overlapping range whole. Not P1: the refill came later by one cache-only read and one frame for each write that cut the part off screen, and was never lost or wrong                                                                                                   |

Why the review before the gate missed them (`review-settle.md` §3):

- **R4-1:** lanes A and C, lens gap. The window between queuing the refill and its frame again: R3-4's fix kept the refill on purpose, and its test moved back to a valid range before the frame ran.
- **R4-2:** lane A, lens gap. The test of a write beside the evicted part used a part that lies wholly in the view.

Convergence (`docs/workflow.md`, Review loop, 7): the refill drew findings in a fourth round running. Both fixes complete the rule of decision 186 rather than add a case: a move to another range takes the refill back, now an invalid one too, and only what cuts a part of the view does. They follow the director's brief for round 4; a further decision on the area is the director's, and none is recorded here.

Outside these findings, and read from the code, not tested: a fetch that a removal asked for, still waiting for its frame, is not taken back by a `refresh()` of an invalid range, so that frame reads the invalid range and `fail` hears it a second time; likewise, an invalid `refresh()` whose frame runs before `connection.cache()` resolves can issue one extra rejecting cache-only read, though `fail()` still runs once (R5-2). Not changed here.

## Round 5 triage

Codex on `2992d6f5`: 0 P0, 1 P1, 3 P2, 1 nit, verdict merge after fixes. Check (Fable 5.2, `check-5.md`): 1 valid P3, 2 partly P3, 1 invalid, 1 decision nit. Settled [p2-settled].

- **R5-1** (P1, checked as P3): no calendar refill test. Added one over the 23-hour New York slot of 7–8 March.
- **R5-2** (P2, checked as P3): an invalid `refresh()` can read twice. Documented beside the note above, not changed.
- **R5-3** (P2, invalid): separate evictions copy the range list. Already settled as R1-4; no new fact.
- **R5-4** (P2, checked as P3): the changelog overstated when refills resume. Tightened.
- **Nit** (decision): `8ee61fdf` fails the integrations type check until `b830d315`. Recorded; history left intact.
