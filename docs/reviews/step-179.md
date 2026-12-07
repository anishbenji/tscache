# Step 179 — Correct drift in the site, the READMEs and the code comments

Branch: `docs/179-site-and-code-comment-drift` · Reviewer: pending · Rounds: 0 · Status: built, not reviewed · Merge: by the user only (protected paths: `packages/tscache/src/entries/worker.ts`, `packages/tscache/src/errors.ts`, `packages/tscache/src/engine/snapshot.ts`)

## Scope

Part 2 of 3 of the documentation drift found by the walkthrough (chapters A–E). Documentation and comments only: no runtime code, public API, test or error message changes. `docs/architecture.md`, `docs/design/` and `docs/releases/` are left to step 180.

- Changelog: documentation.

## Items

| Item | File                                                                           | Correction                                                                                                                                |
| ---- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A1   | `src/grid.ts`                                                                  | The header claims the single site for ms ↔ slot conversion only; slot-level ±1 arithmetic also lives in other modules, four of them named |
| A2   | `src/grid.ts`                                                                  | `snapIn` also throws `InvalidRangeError` for an end outside a calendar grid's domain                                                      |
| A4   | `src/grid.ts`                                                                  | `slotContaining`: `floorSlot` rejects first on a calendar grid; the message is a fixed grid's                                             |
| A5   | `src/grid.ts`                                                                  | A `CalendarGrid` is shared within one context, not across engines                                                                         |
| B2   | `site/usage/engine.md`                                                         | `memoryStats()` and `new Engine({ memoryBudget })`                                                                                        |
| B3   | `src/errors.ts`                                                                | `ConfigError` names all its uses, `'fetcher-conflict'` included                                                                           |
| B5   | `src/engine/snapshot.ts`                                                       | `slotRange` notes the calendar domain; the thrown message is unchanged                                                                    |
| B6   | `src/engine/engine.ts`                                                         | `observeCaches` serves persistence and the RPC server                                                                                     |
| C6   | `src/rpc/server.ts`                                                            | The default features include `'calendar-grid'`                                                                                            |
| C7   | `src/orchestrator/auth.ts`                                                     | `authInvalid` is broadcast once per valid → invalid flip                                                                                  |
| C8   | `src/entries/worker.ts`, `src/rpc/generations.ts`                              | A hosting without IndexedDB posts no `clearAll`                                                                                           |
| C9   | `src/client/client.ts`                                                         | `clearAll`: a late relay can clear the caller's own worker after the promise resolved                                                     |
| D1   | `site/guides/persistence.md`, `site/guides/ssr.md`                             | The fragmentation limits, from the charge (below)                                                                                         |
| D2   | `site/guides/persistence.md`                                                   | The rewrite after such a load deletes the skipped pages from IndexedDB                                                                    |
| D3   | `site/guides/persistence.md`                                                   | A superseded worker's removal can first wait for the persistence module's import                                                          |
| D5   | `src/persist/hosted.ts`                                                        | The header names `'superseded'`; a misplaced comment moved to the path it describes                                                       |
| E1   | `integrations/solid/README.md`, `site/frameworks/solid.md`                     | Solid 2.0.4                                                                                                                               |
| E2   | `integrations/angular/README.md`                                               | Angular 22.3                                                                                                                              |
| E3   | `site/guides/workers.md`, `site/guides/vite.md`, `docs/guides/worker-setup.md` | The `?fetcher` content hash is a build's; `vite dev` gives a fixed path                                                                   |
| E5   | `reference/README.md`                                                          | The reference clients do not handle `superseded`                                                                                          |
| E7   | `integrations/README.md`, `docs/guides/worker-setup.md`                        | The three SSR script elements carry different shapes                                                                                      |
| E8   | `integrations/README.md`                                                       | `readJson(SERVER_READ)` throws on text that is not JSON                                                                                   |

`src/` is `packages/tscache/src/`.

## D1: the two limits differ

The lookup budget is 524,288 (`grid.ts`), and `chargeOf` (`engine/snapshot.ts`) charges a snapshot 24, plus 36 for each coverage range and 12 for each payload.

- **A load** adds up one snapshot per stored page. A page with one range and one payload charges 72, so the budget holds about 7,280 such pages. With many ranges to a page, the 24 is shared and the count approaches 10,900 (48 each), or 14,500 for ranges without a payload (36 each).
- **`hydrate`** takes one snapshot, so the 24 is charged once. The 7,280 figure does not apply to it, and `ssr.md` gives only 10,900 and 14,500.

## Checks

- **Comment-only `.ts` edits:** each of the ten changed `.ts` files, transpiled by Bun with comments removed, gives the same output as on `main`.
- `docs/INDEX.md` sizes re-measured: `CHANGELOG.md`, `site/`, `docs/guides/worker-setup.md`.
