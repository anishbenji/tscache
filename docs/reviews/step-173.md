# Step 173 — integrations fetch evicted bars back after a cache-only re-read

Branch: `fix/173-integrations-evicted-refetch` · Reviewer: Codex (pending) · Rounds: 0 · Status: awaiting review

## Scope

Fixes discrepancy 4 of the walkthrough's integrations chapter (E4). With a `memoryBudget`, a view keeps its copy of an evicted range (N99). A later write in its range leads to a cache-only re-read (N84), whose answer misses the evicted part, and nothing fetched that part until the view moved.

- `integrations/shared/changes.ts`: `ViewReads` notes the evicted parts of the range it shows (`#noteEvicted`). When a cache-only answer has an `uncached` miss over one of them, it schedules one fetching read through the frame (`#refill`).
- `integrations/vanilla/series.ts`: the TSDoc of `refresh()` names that fetch. No code change.
- `integrations/test/evicted-refill.test.ts`: new. The rules run against a scripted cache handle; E4 and the bound also run against an in-process client with a real `memoryBudget`.
- `integrations/README.md`, `CHANGELOG.md` (Unreleased, Fixed) and the changelog's size in `docs/INDEX.md`.

Nothing under `packages/tscache/src` changes.

## Rules

| Case                                                                                                                       | Behaviour                                                         |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| An `evicted`-only event                                                                                                    | no read (N99)                                                     |
| A cache-only answer misses a noted part                                                                                    | one fetching read in the next frame                               |
| More evictions and writes after that fetch                                                                                 | cache-only reads only, until the bound is re-armed                |
| The application's own fetching read (`show()`, a new range or range object, a new client)                                  | forgets the noted parts and re-arms the bound                     |
| A fetch a change asked for (a removal, or the refill itself)                                                               | forgets the noted parts, does not re-arm                          |
| A cache-only read of another range (`refresh(range)`)                                                                      | keeps the noted parts, does not re-arm                            |
| An event with `cleared`                                                                                                    | forgets parts evicted before it, so a version clear's misses stay |
| A miss outside the noted parts, or labelled `fetch-failed` or `auth-pending`; an eviction beside the view; a disposed view | no fetch                                                          |

`refresh(range)` does not re-arm because the reference session widens its range through `bars.refresh(asked)` on each live batch (`reference/shared/src/session.ts`, `onBatch`). Re-arming there would allow one fetch per live bar under a small budget, and forgetting the noted parts there would leave E4 unfixed for that path.

## Sibling call sites

All six adapters read through `ViewReads.read` and turn its `reread` into a read: `vanilla/series.ts`, `react/series.tsx` (`View`), `vue/series.ts`, `solid/series.ts`, `svelte/series.svelte.ts` and `angular/tscache.ts`. None needs wiring: the refill arrives as `reread("fetch")`, as a removal's fetch does. The reference clients read through `integrations/vanilla/series.ts`.

The new tests drive `ViewReads` and the vanilla series. The other five adapters have no eviction test of their own.

## Fail-first

Before the fix, `bunx vitest run integrations/test/evicted-refill.test.ts` gave 12 failed, 7 passed; the 7 state what must not change (N84, N99, no fetch). Two tests were added and one group was strengthened after the fix. Nine mutants of `integrations/shared/changes.ts` then each failed at least one test of that file, among them:

- `this.#watch.schedule("fetch")` removed from `#refill`: "a fetch of the view's own takes the place of the scheduled one" and others fail.
- `this.#refilled = true` removed: "a budget smaller than the view fetches once more per show(), never in a loop" fails.
- The reset on `cleared` removed: "a version clear after the eviction does not fetch (N84)" fails.

## Limits

- The gap is on screen from the cache-only answer until the refill lands.
- A view that does not fit the budget alone makes one more fetch after each `show()`, and its gap can return after that.

## Contract-test changes

None.

## Decision concerns

- **DC1, N84's count of fetches.** N84 says the events a fetch causes "lead only to `cacheOnly` reads, which fetch nothing", and bounds the fetches events cause by the application's calls that write nothing. With this step the integrations can make one more fetch per view each time it is shown, after a write. It cannot loop, and version-clear misses are still not fetched, but that count no longer describes the integrations exactly. The decision file is locked and unchanged here. Recommendation: a dated amendment to N84 naming this fetch and its bound. Alternative: leave N84 as the rule for applications and treat this as the "application fetches if it wants them" of `site/concepts/events.md`.
