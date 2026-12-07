# Step 180 — Architecture and design documentation drift

Branch: `docs/180-architecture-and-design-drift` · Reviewer: pending · Rounds: 0 · Status: awaiting review · Merge: by the user only (protected Never-from-0.1.0 path: `docs/architecture.md`)

## Scope

The last of three steps that correct where the documents no longer say what the code does (Chapters A–D of the walkthrough). Markdown only: no runtime code, test or public API changes. Each item was checked against `main` at `41ce63c0`. The §8 index rows of N122 and N139 belong to step 178 and are not touched here.

- Changelog: none (internal).

## Items

| Item | Where                                            | Correction                                                                                                                                                                  | Checked against                                                                              |
| ---- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A2   | architecture §2.2, §4.1                          | `put`'s `range` option, through `snapIn`, throws `InvalidRangeError` for an endpoint outside a calendar's domain                                                            | `grid.ts#snapIn`, `Calendar.ceilSlot`, `Calendar.floorSlot`; `engine/batch.ts#validateBatch` |
| B4   | architecture §4.10.4                             | The `CacheStateHooks` block is marked as an excerpt of the eight hooks in §4.5                                                                                              | `engine/cache.ts#CacheStateHooks`                                                            |
| B5   | architecture §4.5, hydrate rule (2)              | `slotOf`, not `isAligned`; on a calendar grid the endpoints must lie inside the domain                                                                                      | `engine/snapshot.ts#slotRange`, `grid.ts#slotOf`                                             |
| C1   | architecture §4.7                                | `transferablesOf` takes `snapshot`; `toWireError` copies any error's string `code`; `get`, `invalidate` and `updateAuth` go to the orchestrator; `onFirstFetcher` is listed | `rpc/protocol.ts`, `rpc/server.ts#ServerOptions` and `#handlers`                             |
| C2   | architecture §4.7                                | The features a hello lists; what the worker entry imports; a channel clear ends the auth episode first                                                                      | `rpc/server.ts#HELLO_FEATURES`, `#clearMemory`; `entries/worker.ts`                          |
| C3   | architecture §3.1                                | `lib` is `'0.3.0'` in the example, with who reads it                                                                                                                        | `rpc/protocol.ts#LIB_VERSION`, `client/dev.ts#warnWorkerLib`                                 |
| C4   | `m7-change-events.md` §2, §3.5                   | The line references to `orchestrator.ts`, and the note that says which commit they point at                                                                                 | `orchestrator/orchestrator.ts`                                                               |
| D1   | architecture §4.10.5 step 5, `releases/0.3.0.md` | How many pages or ranges reach the lookup budget (below)                                                                                                                    | `engine/snapshot.ts#chargeOf`, `persist/records.ts#pageRecordsOf`                            |
| D2   | architecture §4.10.5 step 5                      | Pages skipped over the budget are deleted by the rewrite that follows                                                                                                       | `engine/restore.ts#firstWithinBudget`, `persist/persister.ts#load` and `#plan`               |
| D3   | architecture §4.10                               | Two deadlines once the persistence code has loaded; up to about 15 s with its import                                                                                        | `persist/hosted.ts#durably`; §4.10.1                                                         |
| D4   | architecture §4.10.1                             | `persistStopped`: no data is written; records can still be deleted                                                                                                          | `types.ts#ClientEvents`, `persist/persister.ts#plan`                                         |
| D5   | architecture §4.10.8                             | After `supersede()`, an open without the chunk stops with `'superseded'`                                                                                                    | `persist/hosted.ts#stopUnloaded`                                                             |

## The figures of D1

The budget is 524,288. A snapshot charges 24, plus 36 for each coverage range and 12 for each payload.

- **A stored page with one range and one payload** charges 72: 524,288 / 72 is about 7,280 pages.
- **Ranges packed many to a page** charge 36 + 12 = 48 each, since a page record has a payload for each range that holds points: about 10,900 ranges.
- **Ranges that hold no points** charge 36 each: about 14,500 ranges.
- **A snapshot passed to `hydrate`** differs from a stored page. `takeSnapshot` clips each segment to the whole request, so ranges in one segment share a payload. It is refused beyond about 10,900 ranges (each in a segment of its own) to 14,500 (many to a segment). The release notes therefore give the two limits separately.

## Not changed

- `site/guides/persistence.md` and `site/guides/ssr.md` also say "about 14,500 separate coverage ranges". They are outside this step's files. The persistence guide's figure is too high for stored pages that hold bars; the SSR guide's is the upper end for a snapshot.
- `docs/design/calendar-grid.md` has the figure too, as part of the proposal's reasoning.
- In `m7-change-events.md`, only the references to `orchestrator.ts` were re-pointed. The others still point at `6716b4d`, as the document says.
