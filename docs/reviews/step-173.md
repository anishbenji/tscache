# Step 173 — integrations fetch evicted bars back after a cache-only re-read

Branch: `fix/173-integrations-evicted-refetch` · Reviewer: Codex (pending) · Rounds: 0 · Status: awaiting review

## Scope

Fixes discrepancy 4 of the walkthrough's integrations chapter (E4). With a `memoryBudget`, a view keeps its copy of an evicted range (N99). A later write in its range leads to a cache-only re-read (N84), whose answer misses the evicted part, and nothing fetched that part until the view moved.

- `integrations/shared/changes.ts`: `ViewReads` notes the evicted parts of the range it shows (`#noteEvicted`). When a cache-only answer has an `uncached` miss over one of them, it schedules one fetching read through the frame (`#refill`).
- `integrations/vanilla/series.ts`: the TSDoc of `refresh()` names that fetch. No code change.
- `integrations/test/evicted-refill.test.ts`: new. The rules run against a scripted cache handle; E4 and the bound also run against an in-process client with a real `memoryBudget`.
- `integrations/README.md`, `CHANGELOG.md` (Unreleased, Fixed) and the sizes in `docs/INDEX.md`.
- `docs/decisions/N84-reading-after-a-change.md`: the amendment of 2026-12-07 (DC1 below).

Nothing under `packages/tscache/src` changes.

## Rules

| Case                                                                                                                       | Behaviour                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| An `evicted`-only event                                                                                                    | no read (N99)                                                         |
| A cache-only answer misses a noted part                                                                                    | one fetching read in the next frame                                   |
| More evictions and writes after that fetch                                                                                 | cache-only reads only, until the bound is re-armed                    |
| The application's own fetching read (`show()`, a new range or range object, a new client)                                  | forgets the noted parts and re-arms the bound                         |
| A fetch a change asked for (a removal, or the refill itself)                                                               | forgets the noted parts, does not re-arm                              |
| A cache-only read of another range (`refresh(range)`)                                                                      | keeps the noted parts, does not re-arm                                |
| An event with `cleared`                                                                                                    | forgets parts evicted before it, so a version clear's misses stay     |
| An event whose `written` covers a noted part, or some of it                                                                | forgets what was written (N104), then notes the event's own evictions |
| A miss outside the noted parts, or labelled `fetch-failed` or `auth-pending`; an eviction beside the view; a disposed view | no fetch                                                              |

`refresh(range)` does not re-arm because the reference session widens its range through `bars.refresh(asked)` on each live batch (`reference/shared/src/session.ts`, `onBatch`). Re-arming there would allow one fetch per live bar under a small budget, and forgetting the noted parts there would leave E4 unfixed for that path.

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

## Noted parts

Events carry milliseconds on the cache's grid, not slot numbers, so `subtract` ends its pieces on grid points (`slotBefore`, `slotAfter`, taken out of `keepFailures`). With ends 1 ms beside a cut, writing 140–160 and then 100–130 of an evicted 100–200 would leave 131–139, which holds no bar but overlaps a miss over 100–160. `union` joins ranges that overlap and leaves neighbours apart: the answers are the same, and joining them would need a calendar lookup per range. The list holds at most one range per bar.

## Limits

- The gap is on screen from the cache-only answer until the refill lands.
- A view that does not fit the budget alone makes one more fetch after each `show()`, and its gap can return after that.
- The vanilla series skips `refresh()` while a fetching read is in flight (`showing`), so a live bar past the end of the range can show one batch late during the refill, as it already can during `show()` or a removal's fetch.
- `docs/architecture.md` §2.7, `site/concepts/events.md` and `site/guides/patterns.md` still give N84's rule without the refill. It is the rule for applications; the amendment and `integrations/README.md` describe what the integrations add.

## Contract-test changes

None.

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
