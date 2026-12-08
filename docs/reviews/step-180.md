# Step 180 — Architecture and design documentation drift

Branch: `docs/180-architecture-and-design-drift` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 1 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected Never-from-0.1.0 path: `docs/architecture.md`)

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
| C3   | architecture §3.1                                | `lib` is `'0.3.0'` in the example, with who reads it                                                                                                                        | `rpc/protocol.ts#LIB_VERSION`, `client/dev.ts#warnWorkerLib` and `#noteSuperseded`           |
| C4   | `m7-change-events.md` §2, §3.5                   | The line references to `orchestrator.ts`, and the note that says which commit they point at                                                                                 | `orchestrator/orchestrator.ts`                                                               |
| D1   | architecture §4.10.5 step 5, `releases/0.3.0.md` | How many pages or ranges reach the lookup budget (below)                                                                                                                    | `engine/snapshot.ts#chargeOf`, `persist/records.ts#pageRecordsOf`                            |
| D2   | architecture §4.10.5 step 5                      | Pages skipped over the budget are deleted by the rewrite that follows                                                                                                       | `engine/restore.ts#firstWithinBudget`, `persist/persister.ts#load` and `#plan`               |
| D3   | architecture §4.10                               | Two deadlines once the persistence code has loaded; up to about 15 s with its import, for a held op or an early `clearAll`                                                  | `persist/hosted.ts#durably` and `#clearAll`; §4.10.1                                         |
| D4   | architecture §4.10.1                             | `persistStopped`: no data is written; records can still be deleted                                                                                                          | `types.ts#ClientEvents`, `persist/persister.ts#plan`                                         |
| D5   | architecture §4.10.8                             | After `supersede()`, an open without the chunk stops with `'superseded'`                                                                                                    | `persist/hosted.ts#stopUnloaded`                                                             |

## The figures of D1

The budget is 524,288, on a calendar grid in a zone other than `"UTC"`; other grids have none. A snapshot charges 24, plus 36 for each coverage range and 12 for each payload. A page record has one payload per store segment in each covered range (§4.10.2), and a gap longer than `gapSplitK` starts a new segment, so the figures below are upper limits, reached with one payload per range.

- **A stored page with one range and one payload** (no gap longer than `gapSplitK`) charges 72: 524,288 / 72 is at most about 7,280 pages.
- **Ranges packed many to a page** charge at least 36 + 12 = 48 each, since a page record has at least one payload for each range that holds points: at most about 10,900 ranges.
- **Ranges that hold no points** charge 36 each: at most about 14,500 ranges.
- **A snapshot passed to `hydrate`** differs from a stored page. `takeSnapshot` clips each segment to the whole request, so ranges in one segment share a payload. It is refused beyond at most about 10,900 ranges (each in a segment of its own) to 14,500 (many to a segment); ranges that span several segments lower both. The release notes therefore give the two limits separately.

## Not changed

- `site/guides/persistence.md` and `site/guides/ssr.md` also say "about 14,500 separate coverage ranges". They are outside this step's files. The persistence guide's figure is too high for stored pages that hold bars; the SSR guide's is the upper end for a snapshot.
- `docs/design/calendar-grid.md` has the figure too, as part of the proposal's reasoning.
- In `m7-change-events.md`, only the references to `orchestrator.ts` were re-pointed. The others still point at `6716b4d`, as the document says.

## Pre-review, not the gate

- `180-pre-r1` (Opus 5.5, `medium`) on `5eb12a3f`: 0 P0, 0 P1, 1 P2, 2 nits. All three are accepted and fixed in the commit that adds this section.
- `180-neon-r1` (Gemini 4 Neon) on `5eb12a3f`: `No findings (merge)`.

| #    | Sev | Finding                                                                                                                                                 | Decision | Resolution                                                                                                                         |
| ---- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| P2-1 | P2  | D1 gave each range that holds points one payload, but a page record has one per store segment in the range, so the page and range counts are best cases | accepted | §4.10.5 step 5, the release notes and the figures above say "at most", name `gapSplitK`, and say that `"UTC"` has no lookup budget |
| N-1  | nit | C3 said `lib` serves one development warning; `noteSuperseded` reads it too                                                                             | accepted | §3.1 names both messages                                                                                                           |
| N-2  | nit | D3 left out a `clearAll` made before the persistence code has loaded, which waits for the import as well                                                | accepted | Added to §4.10                                                                                                                     |

## Round 1 triage

- Codex on `7bf38c5e`: 0 P0, 0 P1, 5 P2 (wording), verdict merge after fixes. All 5 accepted and fixed in one commit (`[p2-settled]`).
- `docs/architecture.md`: R1-1 cleanup after a failed import (§4.10.8), R1-2 `persistStopped`, R1-4 wire error classes and R1-5 feature lists (§4.7). `docs/releases/0.3.0.md`: R1-3 payload counting.
