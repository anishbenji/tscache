# Step 153 — a deferred cleanup for a stop with no store open, and deletion at a late opening (decisions #157 B and #164 A)

Branch: `fix/153-deferred-opening-cleanup` · Planner and implementer: Claude Opus 5.5 · Rounds: 0 · Status: implemented, awaiting review

## Scope

- **User decision #157 B** (2026-11-26; `~/code/tscache-reports/decisions-resolved.md`, entry 157 and the decision note of 2026-11-26, about 18:15 IST). A stop with no store open, no removal pending and nothing deferred has no cleanup at all on `main`: an addition flush that reaches its deadline while the store's opening hangs stops its cache, and a later removal of that cache answers at once and deletes nothing. Step 153 defers a cleanup for such a stop, as user decision 113 A does for a load's stop: the cache's first later removal (`invalidate`, `clear`, `clearAll`, a watermark moved back, a version clear) queues one strict cleanup, which opens an existing store (`ifExists`) when none is open, is absorbed by a `clearAll` in the same synchronous step, is released without writing after `supersede()`, and runs at most once. Its own contract tests.
- **User decision #164 A** (2026-11-26; entry 164 and the decision note of 2026-11-26, about 19:45 IST). "When a late store opening resolves, the persister deletes then too, matching the hosting." On `main` the hosting's fallback after a chunk failure deletes when its store opening resolves after the deadline (`hosted.ts`, `#bounded`), and the persister does not. Its own contract tests.
- **The step 144 decision concern** (`docs/reviews/step-144.md:346`, "a hung opening that rejects after the flush deadline"): answered below (Design, 5); unchanged by this step.

Part 1 (Design, below) changed no file under `packages/tscache/src/` and wrote no test; part 2 (Implementation) is recorded below. `persist/` is engine logic under strict test-first (`AGENTS.md`, TDD): Codex writes the failing contract tests below, then the implementer makes them pass. Line numbers refer to `main` at `78fed13b`.

## How today's behaviour was confirmed

- Four scratch probes (a temporary test file under `packages/tscache/test/`, removed before this commit), run with `bunx vitest run` at `78fed13b`, default `timeoutMs` 5000, the store seeded with two pages of `persist`:
  - P1 (#157): opening held, a `put` abandons the load, `tick(6000)`: one `'unavailable'` stop; a later `invalidate` through `durably` answers in the same turn, 0 writes, 1 opener call; the opening then resolves: 0 writes, both pages stay.
  - P2 (#164): opening held, `invalidate`, `tick(5000)`: stop, removal pending; `tick(5000)`: the removal answers, 1 opener call; the opening then resolves: 0 writes, both pages stay.
  - P3 (#164, two caches): the same with caches `persist` and `B`: both stop, both removals answer at 10000 ms; the opening resolves: 0 writes.
  - P4 (failed `clearAll`): opening held, `clearAll`, `tick(5000)`: the call answers, the cache stops `'unavailable'`; the opening resolves: the store log is empty, both pages stay.
- A prototype of the change in Design, 4 (a temporary edit of `persister.ts`, restored before this commit; `git status` clean afterwards) turned P1–P4 into: P1 the removal waits and the opening's resolution runs its cleanup (1 write, no pages); P2 1 write, no pages; P3 writes `["persist", "B"]`; P4 log `["clearAll"]`, no pages. Eight more probes on the prototype, E1–E8, are quoted under Design, 3.
- With the prototype, `bunx vitest run test/persister- test/persist-` (26 files, the event orders at bound 3 included) passed 488 of 489 tests at first. The one failure (`persister-quota.test.ts:427`, store-opening variant) was a flaw of that first prototype, not a spec change: its clear expired from a getter after its opening had already rejected, and the prototype owed it a deletion anyway. Recording an owed deletion only while an opening is under way (Design, 4) fixed it: 27 files, 493 tests passed (the 26 plus the probes).
- `persist-orders.ts` at bound 3 does not reach these cases: with the oracle's `noCleanup` excuse disabled (a temporary `false &&`, restored), the four order files (`persister-event-orders`, `persist-hosted-event-orders`, `persister-supersede-orders`, `persist-hosted-supersede-orders`) passed 14 of 14 on `main` and on the prototype. Bound 5 was not run (heavy lock; the director runs it).
- Sizes, `bun run build` then `measureEntry` (`scripts/size-measure.ts`), brotli bytes: on `main` `worker:lazy` 6,943 (budget 7,040) and `index:lazy:nested` 7,018 (budget 7,152); with the prototype 7,001 and 7,078. Both fit; 39 B and 74 B remain.

## Design

### 1. Where each behaviour is (main at `78fed13b`)

**#157: a stop with no store open has no cleanup.** `persister.ts:921-963`, `#stop`. A cleanup job is queued when `cleanup === true` and a store is open, or when the cache holds a removal not yet durable and no `clearAll` is pending (`:939-946`, user decisions 131 A and 156 A1). Otherwise the `else` branch sets `cache.deferred = cleanup === "deferred"` (`:947`) and releases the cache (`#cleaned`, `:953`). Only a load's stop passes `"deferred"` (`open`'s timer `:310`, a rejected read `:823`, `#openFailed` `:902-904`). A flush that reaches its deadline goes through `#expire` (`:1285-1295`) and `#expired` (`:1298-1307`) to `#stop(cache, reason, job.error)` with the default `cleanup = true` (`:1306`); with the opening still pending, `#store` is undefined, so with no removal pending `deferred` stays false and `cleaned` becomes true. A later removal then reaches `#stoppedRemoval` (`:625-647`): `cache.deferred` is false and `cache.cleaned` true, so nothing is queued and nothing is counted (`:646`); `durable` (`:360-369`) resolves at once.

**#164: a deletion whose opening resolves late is dropped.** `#attemptCleanup` (`:1490-1511`) awaits `this.#store ?? this.#storeFor(true)` (`:1494-1495`); a running cleanup with no store open joins the opening in progress (`#storeFor`, `:867-879`, shares `#opening`). At its deadline `#expire` clears `#current` and `#expired` releases the cache (`:1303`). When the opening resolves later, `#startOpening` (`:881-898`) keeps the store (`:892`), and the cleanup's continuation checks `this.#current === job` (`:1496`), false, so it writes nothing. A cleanup still queued at its deadline (`#sweep`, `:1224-1235`) never started and has no continuation at all. A `clearAll` job is the same: `#attemptClear` checks `this.#current !== job` after its opening (`:1537`) and returns; `#clearFailed` (`:1077-1100`) has stopped every cache without a cleanup. A flush's continuation also returns (`:1385`), which is right: a stopped cache writes no data.

**The hosting deletes late.** `hosted.ts:458-481`, `#bounded`: its timer (`:469`) settles the deletion's promise at the deadline, but the chain `opening.then((store) => store && run(store))` (`:474-479`) still runs the write, or the whole-store clear (`#clearStore`, `:449-451`), when the opening resolves after it. Every hosted cleanup has its own chain on the shared opening (`#cleanup`, `:431-446`), so every one deletes. The per-cache cleanup re-checks `this.#superseded` after the opening (`#changed`, `:413`, user decision #163 A); the whole-store clear does not, as §4.10.6 lets a `clearAll` run after `supersede()`. Architecture §4.10.8 (`docs/architecture.md:2367`) states both ("A store whose opening resolves after the clear's deadline still has the clear run then ... The same holds for a per-cache cleanup, unless the worker has been superseded").

**The difference.** The hosting runs each late deletion as an independent promise chain; the persister runs every deletion as a job of its one writer, and a job abandoned at its deadline, or never started, has no way back to the store when it opens.

### 2. #157 B: the change

**D1. Where the deferral is decided.**

- **D1-A (recommended): in `#stop`.** `cache.deferred = cleanup === "deferred"` becomes `cache.deferred = cleanup !== false` (`:947`). The `else` branch is reached with `cleanup === true` only when no store is open and nothing is pending, which is exactly #157's stop (a flush's deadline; the two other `true` callers, `#load`'s restore failure `:836` and `#rejected`'s quota stop `:1466`, have a store open, except a restore after `close()` has settled, where `#stoppedRemoval` ignores every change, `:628`). One token; the rule reads as the spec will: a stop whose cleanup cannot run now defers it. Everything after the flag is 113 A's existing path: `#stoppedRemoval` queues the cleanup (`:633-641`), a `clearAll` in the same step absorbs it (`absorbable`, `#absorbCleanup` `:411-420`), `supersede()` drops the deferral (`#supersedeOne` `:479`) and `#clearFailed`/`#clearSucceeded` clear it (`:1096`, `:1051`), and `#attemptCleanup` opens an existing store (`:1494-1495`).
- D1-B: in the caller, `#expired` passes `this.#store === undefined ? "deferred" : true` (`:1306`). Same behaviour, and the rule lives at the one call site that reaches it today. Con: the next caller with `true` and no store would silently keep today's gap, and the `Cleanup` type's doc keeps two meanings for "no store".

**State added:** none. **Bundle:** a few bytes.

**Why the deferral, not an immediate cleanup.** A running cache with no removal pending has made every removal durable, so the disk covers nothing memory withdrew (additions not yet written, and evicted pages, N95, are not withdrawals); its records can remain for a later session, as a loading cache's can (decision 95). Decision #157 B says "as 113 A does".

### 3. #164 A: the change

**What owes a deletion when a late opening resolves.** Traced through the code and checked on the prototype (probes E1–E8 on the prototype, `bunx vitest run`):

| Case at the late opening                                                                                       | Owed                                                                                                                                                                                                               | Evidence                                                        |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| A cleanup that ran and reached its deadline waiting for the opening (131 A at a flush's deadline, or deferred) | Its delete-all write                                                                                                                                                                                               | P2                                                              |
| A cleanup still queued at its deadline behind one that waited (several caches)                                 | Its delete-all write too                                                                                                                                                                                           | P3: writes `persist`, `B`                                       |
| A #157 B cache with no later removal                                                                           | Nothing (records can remain; a later removal then finds the store open and cleans up at once)                                                                                                                      | P1 before the removal                                           |
| A #157 B cache whose later removal's cleanup reached its deadline                                              | Its delete-all write                                                                                                                                                                                               | E7: removal answers at 5000 ms after it, then 1 write, no pages |
| A load stop with no later removal (113 A)                                                                      | Nothing                                                                                                                                                                                                            | unchanged                                                       |
| A cache stopped cleanly, its cleanup settled before                                                            | Nothing                                                                                                                                                                                                            | unchanged                                                       |
| A `clearAll` job that failed at its deadline waiting for the opening                                           | One `store.clearAll()` (D2-B), which covers every cleanup owed at the same opening                                                                                                                                 | P4                                                              |
| A `clearAll` job still pending at the opening                                                                  | Not late: it runs as usual; the owed cleanups write first                                                                                                                                                          | E3: `["write:persist", "clearAll"]`                             |
| `supersede()` before the opening resolved                                                                      | No per-cache deletion (step 135, N129: a cleanup deletes every record of its cache, and those may be the current generation's). A failed clear's still runs: `clearAll` still empties the disk after `supersede()` | E1: log `[]`                                                    |
| `close()` settled before the opening resolved                                                                  | Nothing: `#startOpening` closes the late store at once (`:891`), as today                                                                                                                                          | E2: log `[]`, store closed                                      |
| The opening rejects, or an `ifExists` opening finds no database                                                | Nothing; the owed list is dropped with that opening                                                                                                                                                                | E4, E8                                                          |
| The opening resolves in the same millisecond as the cleanup's deadline                                         | Exactly one write, whichever of the timer and the continuation runs first (closes step 144's R1-1 tie)                                                                                                             | E5: `["write:persist"]`                                         |
| A flush whose deadline passed waiting for the opening                                                          | Nothing: a stopped cache writes no data; its cleanup is the deletion                                                                                                                                               | `:1385`, unchanged                                              |
| A superseded deletion (step 150) whose deadline passed waiting for the opening                                 | Unchanged (D3-A): its pages stay marked for the cache's next deletion                                                                                                                                              | `#missed`, `:1317-1340`                                         |

**Timer orders.**

- Flush deadline against the opening: the opening resolves before the flush's deadline: the flush writes, as today. Between the flush's deadline and its cleanup's: the cleanup is still current and writes, as today (`persister-deferred-cleanup.test.ts:595`). After the cleanup's deadline: the late deletion (new). For a #157 B stop, after the flush's deadline the store is kept and nothing is owed; a later removal's cleanup then runs at once on the open store.
- The late opening against a later removal: a removal of a cache whose cleanup has expired waits for nothing (one cleanup at most, unchanged; E4's second removal); the owed deletion still runs at the opening. A #157 B cache's first removal before the opening resolves queues its cleanup, which joins the opening and writes if it resolves within the cleanup's deadline, or is owed (E7).
- Against `clearAll`: called before the opening resolves and still pending: owed writes, then the clear (E3); failed before it: one late `store.clearAll()` (P4). Called after it: an ordinary clear.
- Against `supersede()`: before: no per-cache deletion (E1). After: the owed write was issued already and may commit, which §4.10.6 Superseding already accepts for a delete issued before the call ("the persister only stops waiting for it").
- Against `close()`: settled before: nothing, the late store closed (E2). Still draining: the owed deletion runs; `close()` does not wait for it (it is not a job).

**D2. The failed `clearAll` at a late opening.**

- **D2-B (recommended): the failed clear's job owes one `store.clearAll()`.** When its opening resolves with a store, one `store.clearAll()` is issued, with no retry and its failure ignored, also after `supersede()`, unless a later `clearAll` job is pending then (it clears in its place, with its own retries; D6). It covers every per-cache deletion owed at that opening, which is then not issued. Pros: "matching the hosting" as §4.10.8 states it (the whole-store clear and the per-cache cleanup both run late); a logout whose database opened slowly is completed, the safe direction for sensitive data, and the user's ranking puts security first; property (n)'s check (no `write` or `read` after a failed clear) holds unchanged, since the late call is a store `clearAll`, not a write. Cons: wider than the decision's case, which was worded about a removal; one more flag in the owed list.
- D2-A: per-cache cleanups only. Pros: the decision's literal case; a little smaller. Cons: the persister and the hosting differ for a logout; a per-cache owed write after a failed clear breaks property (n) ("issues no read and no cleanup write", and the oracle's `§4.10.6 (n): a store call after a failed clearAll`, `persist-orders.ts:1105-1115`), so (n) and its check would need an exception.

**D3. A superseded deletion at a late opening.** D3-A (recommended): unchanged. Step 150's revised B answers each removal at its own deadline and keeps its pages marked for the cache's next deletion (§4.10.1, third bullet; §4.10.6, Superseding); re-running the deletion at the opening would change that design (#146 B), which #164 A did not address. D3-B: issue the expired superseded deletion's plan when the opening resolves. Con: the marked pages would then be deleted twice, and §4.10.1's "its pages stay marked" would need rewording.

**D6. A later `clearAll` pending at the opening.** D6-A (recommended): the failed clear's late `store.clearAll()` is skipped when another `clearAll` job is pending (`#barrier !== undefined`): that job empties the same store, with retries. D6-B: issue both. Con: two `store.clearAll` calls at one opening, which the tests that count clear attempts (property (m); `persister-quota.test.ts:427`) would see.

**D7. When the owed deletions are issued.** D7-A (recommended): synchronously in `#startOpening`, right after the store is kept and before its awaiters continue. The owed deletions are then the first transactions on the new connection (IndexedDB runs overlapping read-write transactions in creation order), before a pending clear's `store.clearAll()`, which the oracle's "a cache's records deleted twice" check (`persist-orders.ts:1161-1190`) requires: it flags a cache's write that follows a store clear started after its stop. D7-B: in a microtask. Con: a pending clear's continuation can come first.

### 4. #164 A: the mechanism

**D4. How the persister finds the owed deletions.**

- **D4-A (recommended): an owed list, drained by the opening.** One field, `#owed: (Tracked | undefined)[]`. In `#expire` (`:1285`), a `cleanup` or `clear` job whose deadline passes while an opening is under way (`this.#opening !== undefined`, which implies no store is kept) pushes its cache, or `undefined` for a clear. In `#startOpening` (`:881-898`), when the store is kept (`:892`), `#late(store)` issues what is owed: one `store.clearAll()` when a clear is owed and no barrier is pending (D2-B, D6-A), else, unless superseded, one delete-all `write` per owed cache; each call wrapped so that a synchronous throw is a rejection, and every rejection ignored unread (R10-1). The `finally` (`:895-897`) empties the list, so an opening that rejects or finds no database drops it. Covers every case of the table above, queued cleanups included. The condition `#opening !== undefined`, not `#store === undefined`, is needed: `persister-quota.test.ts:427` (store-opening variant) expires a clear from a getter after its opening has already rejected, when nothing is owed; with `#store === undefined` the prototype issued a second `store.clearAll()` at the next opening and that test failed.
- D4-B: the continuation in `#attemptCleanup` writes when the job expired and nothing forbids it. About three lines. Con: a cleanup still queued at its deadline has no continuation, so with two caches only the first is deleted (P3); the failed clear needs the same in `#attemptClear`.
- D4-C: re-queue each expired deletion as a new writer job when the opening resolves. Con: a new job type with its own deadline, ordering and barrier rules, and nothing waits for it; more state than D4-A for no observable gain.

**Code sketch (D1-A, D2-B, D4-A, D6-A, D7-A; prototype measured above, plus the D6 check):**

```ts
// field, beside #timer
/**
 * Deletions owed when the store's opening under way resolves (user
 * decision 164 A): the caches whose cleanup reached its deadline during
 * it, and undefined for a clearAll job that did.
 */
#owed: (Tracked | undefined)[] = [];

// #startOpening: keep the store, then run what is owed; drop it otherwise
if (store !== undefined) {
  if (this.#closed) store.close();
  else {
    this.#store = store;
    this.#late(store);
  }
}
// finally: this.#opening = undefined; this.#owed = [];

/** The deletions owed at this opening (user decision 164 A); failures ignored. */
#late(store: PersistStore): void {
  const owed = this.#owed;
  if (owed.includes(undefined)) {
    if (this.#barrier === undefined) {
      void new Promise((run) => run(store.clearAll())).catch(() => undefined);
    }
  } else if (!this.#superseded) {
    for (const cache of owed) void this.#delete(store, cache as Tracked);
  }
}

/** A stopped cache's cleanup write; its failure is ignored (§4.10.1). */
#delete(store: PersistStore, cache: Tracked): Promise<unknown> {
  return new Promise((run) =>
    run(store.write(cache.id, { deletePages: [{ ...EVERY_PAGE }], putPages: [], putCache: null, strict: true })),
  ).catch(() => undefined);
}

// #expire, after clearing #current
if (job.kind !== "flush" && this.#opening !== undefined) this.#owed.push(job.cache);

// #attemptCleanup: the write becomes `await this.#delete(store, cache);`
// #stop: cache.deferred = cleanup !== false;
```

**State added:** one array field. No change to `Tracked` or `Job`. **Bundle:** +58 B `worker:lazy`, +60 B `index:lazy:nested` for the prototype without the D6 check (Confirmed, above); both within budget. If the final build exceeds a budget, raise it by `budgetFor` in its own commit (`docs/benchmarking.md`).

**`hosted.ts`:** no change. With the chunk loaded the persister does the work; after a chunk failure there is no addition flush, and `#bounded` already deletes late.

### 5. The step 144 decision concern: a hung opening that rejects after the flush deadline

Unchanged, and neither decision reaches it. The flush's deadline stops the cache with its removal pending, so 131 A queues the cleanup at the stop; the cleanup joins the opening in progress and, when that opening rejects, `#storeFor(true)` rejects, the cleanup ends (`:1494-1495`, `.catch(() => undefined)`) and releases the removal; the expired flush's `#ensureStore` then sets the `'unavailable'` failure (`:858`). #157 B is about a stop with no cleanup at all; this stop has its cleanup, which ran and failed ("an opening that fails fails the cleanup"; "one cleanup at most", §4.10.6 Stopping). #164 A acts when an opening resolves with a store; a rejection gives none, and the owed list is dropped with that opening (probe E4: no write, a later removal answers at once, one opener call). If the rejection comes after the cleanup's deadline, the cleanup was owed and is dropped the same way. Changing it (for example, a cleanup whose shared opening rejects trying once more with its own `ifExists` opening inside its deadline) would be a new decision; not recommended here: a database that refused one opening seconds earlier is unlikely to open for the retry, and the bound would not change.

### 6. Residuals, not changed by this step

- **The clear-only call** (`clear-disk.ts`, N66; dedicated-worker and in-process hostings) closes a connection that opens after its deadline without clearing (`persist-clear-disk.test.ts:156`). After this step the persister and the SharedWorker fallback both clear late and the clear-only call does not. Its rule ("No disk operation starts at or after the deadline") is N66's own; aligning it would be a separate decision.
- **A cleanup that expires queued behind a hung write with the store open** never issues its delete: there is no late opening to trigger it. Records can remain, which §4.10.1 already allows; #164 A does not cover it.

### 7. `persist-orders.ts` (bounds 3 and 5)

No existing assertion is reversed. Three spec-driven changes, each stricter or a new check, none a weakening:

- **O1. Remove the `noCleanup` excuse** (`persist-orders.ts:1326-1337`, used at `:1348` and `:1356`). It accepted a removal that answered with its records left after "a stop with no store open, which did not end the load and held no pending removal" (§4.10.6 Stopping on `main`). Under #157 B that stop defers a cleanup, so a later removal must wait for a deletion attempt; the remaining excuses (`writeFailed`, `openFailed`, `clearFailed`, `blocked`, `spent`) cover every early answer the spec still allows. Removing an excuse can only add failures.
- **O2. Count #157 B's stop as deferred.** `deferredStop` (`:854`) is `loadStop(id) || openingStop(id)`; add the stop O1 described (stopped, not a load stop, no store open at the stop, no removal pending at it, not at or after `supersede()`, not one of a failed `clearAll`'s stops). This feeds `queuedBefore` (narrower), `deferredAt` and `ownedBy` (a `clearAll` in the same step now owns the removal, as it does for a load stop), the 113 A check "a deferred cleanup opened no store" (`:1406-1451`, now also applied to #157 B), and `cleanupOpenFailures` (`:1192-1249`, which then excuses such a cleanup whose own opening failed, as the spec says). The last is the one widened excuse, and it is O1's replacement for exactly the case the spec now allows.
- **O3. New final property "#164 A: an opening that resolved after a deletion's deadline ran that deletion"**, the persister's counterpart of S3.2 (`:1470-1512`, which checks only `unloaded` openers). For a persister opener that resolved with a store, after the answer of a removal whose cache had stopped and whose records were still on disk at that answer (the answer accepted by `blocked`, or by `openFailed` through that opener being abandoned), with no `supersede()` before the opener settled: a strict `write` of that cache deleting every page, or a store `clearAll`, starts after the opener settled and in the same event. And for a failed `clearAll` whose barrier had that opener pending at its answer: a store `clearAll` starts in the same event unless another `clearAll` is pending.

At bound 3 none of these is reached (Confirmed, above). Bound 5 reaches them, for example the persister order `openA` (opener held), `clearA`, `next`, `next`, `ok`: the flush's deadline, then the cleanup's, then the opening resolves. Codex runs bound 3 with O1–O3; the director runs bound 5 under the heavy lock (`TSCACHE_EVENT_ORDERS=5`).

## Spec text

Every replacement is verbatim. Under user decision 176, A§4.10.1 "What can outlive a removal" stays the one statement of what records become after a removal answers; the edits below describe mechanism in §4.10.6 and link to it.

### Architecture (`docs/architecture.md`)

**§4.10.1, What can outlive a removal (`:1839-1849`): no change.** Its second bullet already reads "Records can remain: something may still delete them later, such as a write or a store opening still under way, a later removal, or a later `clearAll`, or nothing may", which holds after both decisions. §4.10.1, When calls wait for the disk (`:1838`), states the load-stop deferral and links to §4.10.6 for the wait after a stop; also unchanged.

1. **§4.10.6 code block, `supersede()` TSDoc (`:2202-2203`)**, mirrored in `persister.ts:435-436`.
   - Current: "stops the same way and reads nothing, no data write and no cleanup / starts for any cache again, and each later per-cache removal is flushed"
   - Proposed: "stops the same way and reads nothing, no data write, no cleanup and / no cleanup's deletion at a late opening starts for any cache again, and / each later per-cache removal is flushed" (rewrap the TSDoc paragraph at 80 columns; the words are what matter)
2. **§4.10.6, The writer (`:2228`).** After the sentence "A store call still pending at the deadline is abandoned: its result is ignored, and a transaction that completes later is harmless, since the cleanup queued after it runs after it (IndexedDB runs overlapping read-write transactions in creation order)." insert: "An attempt still waiting for the store's opening at the deadline is abandoned too: a flush then writes nothing when the opening resolves, while a cleanup or a `clearAll` job still runs its deletion then (Stopping and `clearAll`, below; user decision 164 A, 2026-11-26)."
3. **§4.10.6, Failures, Stopping (`:2257`)**, three sentences.
   - Current: "Otherwise, a stop that ends the load (its deadline, a rejected read, or a store that fails to open, also for a cache opened after it failed) defers its cleanup, and its `durable` calls are released at once, or with the job when a `clearAll` is pending, since that clear deletes its records (user decisions 95 and 113 A, 2026-11-21, amending N59; step 132, round 5, R5-1): a loading cache has changed nothing (§4.10.5 rule 2), so the disk covers nothing memory withdrew, and its records can remain for a later session to load."
   - Proposed: "Otherwise, a stop that ends the load (its deadline, a rejected read, or a store that fails to open, also for a cache opened after it failed), and any other stop with no store open, such as a flush of additions that reached its deadline while the opening hung (user decision 157 B, 2026-11-26), defers its cleanup, and its `durable` calls are released at once, or with the job when a `clearAll` is pending, since that clear deletes its records (user decisions 95 and 113 A, 2026-11-21, amending N59; step 132, round 5, R5-1): a loading cache has changed nothing (§4.10.5 rule 2), and a running cache with no removal pending has made every removal durable, so the disk covers nothing memory withdrew, and its records can remain for a later session to load."
   - Current: "A stop that ends the load with no later removal deletes nothing."
   - Proposed: "A stop that defers its cleanup and sees no later removal deletes nothing."
   - Current: "Every other stop runs its cleanup at once if it has one, a `restore` that throws after a successful read included: a stop with no store open, no removal pending and nothing deferred has none, such as a flush that reached its deadline while the opening hung with no removal pending, and a later removal of the cache then waits for nothing (step 153 defers a cleanup for this stop, user decision 157 B, 2026-11-26); a failed `clearAll` stops caches without one (`clearAll`, below), as before."
   - Proposed: "Every other stop runs its cleanup at once, a `restore` that throws after a successful read included; a failed `clearAll` stops caches without one (`clearAll`, below), as before. **A late opening** (user decision 164 A, 2026-11-26): a cleanup whose deadline passes while the store's opening is under way, running or still queued, has issued no delete, and its call has answered; when that opening resolves with a store, the cleanup's `write` is issued then, once, before any other call on that store, with its failure ignored and nothing waiting for it. It is not issued when the opening fails or finds no database, when `supersede()` came first (Superseding, below), when `close()` has settled (Close, below), or when a failed `clearAll`'s clear runs at the same opening and covers it (`clearAll`, Failure, below). A cleanup whose opening fails still fails for good: one cleanup at most."
4. **§4.10.6, `clearAll`, Failure (`:2265`).** After "A store call still pending at the deadline is abandoned; should it commit later, it empties the disk then, and nothing this persister writes follows it." insert: "A job still waiting for the store's opening at its deadline has made no attempt; when that opening resolves with a store, one `store.clearAll()` is issued then, with no retry and its failure ignored, also after `supersede()`, unless a later `clearAll` job is pending then, which clears in its place (user decision 164 A, 2026-11-26; as the hosting does after a chunk failure, §4.10.8). It stands in for the deletions cleanups owe at that opening (Stopping, above), which are then not issued."
5. **§4.10.6, Superseding, second bullet (`:2271`).** After "The `durable` waiters of both are released." insert: "A cleanup whose deadline passed before the call while the store's opening was under way issues no delete when that opening resolves after the call (Stopping, above; user decision 164 A)."
6. **§4.10.6, Close (`:2278`).** Append: "A store whose opening resolves after `close()` has settled is closed at once, unused, and the deletions owed at that opening (Stopping and `clearAll`, above) do not run."
7. **Property (d) (`:2285`).** After "With the cleanup failing too, it still resolves, and records can remain." insert: "With the store's opening held past the flush's deadline and the cleanup's, it resolves at the cleanup's deadline, and when the opening then resolves the cleanup's strict write follows at once and leaves no record of the cache; after `supersede()` or a settled `close()`, no write follows (user decision 164 A)."
8. **Property (n) (`:2296`).** After "a later `clearAll()` calls `store.clearAll()` again and resolves when its job settles." insert: "When the failed job's store opening resolves after its deadline, one `store.clearAll()` follows then, and no per-cache write (user decision 164 A)."
9. **Property (o) (`:2297`).** After "a flush attempt running at the call is abandoned, whether its transaction later commits, rejects or hits its quota;" insert: "a cleanup that reached its deadline before the call while the store's opening was under way issues no write when that opening resolves;"
10. **New property (p), after (o).** "- (p) **A stop with no store open** (step 153, user decision 157 B). An addition flush whose store opening hangs past its deadline stops its cache with no write, and `durable(id)` resolves at once; the cache's first later removal waits for one strict `write` deleting every record, opening an existing store (`ifExists`) when none is open, or answers at that cleanup's deadline; a second later removal waits for nothing; a `clearAll` in the same step as the first removal absorbs the cleanup and the removal settles with it; after `supersede()` the removal is a deletion of its pages (property (o)), not that cleanup."
11. **§4.10.8 (`:2367`).** After "The same holds for a per-cache cleanup, unless the worker has been superseded." insert: "The persister does the same at a late opening (§4.10.6, Stopping and `clearAll`; user decision 164 A)."
12. **§4.10.9, Interactions (`:2390`).** Row name "A removal after the cache's load stopped" becomes "A removal after the cache's load stopped, or after a stop with no store open", and "later removals write nothing (113 A)" becomes "later removals write nothing (113 A, 157 B)". Table realigned by Prettier.

### Decision files (`docs/decisions/`, locked; dated amendment)

**`N59-persistence-failures.md`**: append, after the last amendment:

> ## Amendment, 2026-11-26 (user decisions 157 B and 164 A)
>
> User decisions 157 B and 164 A (2026-11-26; step 153, `docs/reviews/step-153.md`), amending the amendments above and keeping N58. A flush of additions that reached its deadline while the store's opening hung stopped its cache with no store open and no removal pending, so the stop had no cleanup, and a later removal of the cache answered at once with nothing deleted. Now such a stop defers its cleanup as a load's stop does under decision 113 A: the cache made every removal durable, so the disk covers nothing memory withdrew and its records can remain, and its first later removal queues the strict cleanup and waits for it. Separately, a cleanup, or a `clearAll` job, whose deadline passed while the store's opening was under way was dropped, so a slow but healthy opening left the records the deletion was for, while the SharedWorker hosting's fallback deleted them once its opening resolved (decision 123 A). Now the persister does the same: when that opening resolves with a store, the deletion is issued then, once, with no retry and its failure ignored, after its call has answered; not after `supersede()` for a per-cache cleanup, nor once `close()` has settled. A cleanup whose opening fails still fails. Weighed and rejected: documenting both gaps (157 A, 164 B). Architecture §4.10.6 and §4.10.8 state the rule; §4.10.1 states what records can remain.

No other N-file changes: N54 (clear on logout) and N58 (durability) are unchanged in substance; their text does not name the late-opening case.

### Guides and how-it-works

No change. `site/guides/persistence.md:83-90` and `:143-147` say what a call waits for in general terms and link to §4.10.1 for what the disk holds; `site/how-it-works/persistence.md` names no addition stop or late opening.

### TSDoc (`packages/tscache/src/persist/persister.ts`, written in part 3)

- `Cleanup` (`:43-48`). Current: "A stop's cleanup: true runs it now when a store is open, "deferred" at the first later removal (a stop that ended the load, user decision 113 A), false never. Unless false, a stop of a cache holding a removal not yet durable queues the cleanup at once (user decision 131 A)." Proposed: "A stop's cleanup: true runs it now when a store is open, and otherwise at the first later removal (user decision 157 B); "deferred" at the first later removal (a stop that ended the load, user decision 113 A); false never. Unless false, a stop of a cache holding a removal not yet durable queues the cleanup at once (user decision 131 A)."
- `Tracked.deferred` (`:102-108`). Current: "Stopped: the stop ended the load, so its cleanup waits for the first later removal, which clears this (user decision 113 A)." Proposed: "Stopped: the stop ended the load (user decision 113 A) or found no store open (user decision 157 B), so its cleanup waits for the first later removal, which clears this." (The rest of the comment unchanged.)
- `#stop` (`:911-920`). Current: ""deferred" (a stop that ended the load) queues that job at the first later removal instead, opening the store if need be (user decision 113 A); false has none." Proposed: ""deferred" (a stop that ended the load), and true with no store open, queue that job at the first later removal instead, opening the store if need be (user decisions 113 A and 157 B); false has none."
- `#dropCleanups` (`:983-993`). Append: "A cleanup that expired before the call while the store's opening was under way runs no deletion at that opening either (`#late`)."
- `#attemptCleanup` comment (`:1491-1493`). Current: "A failed opening fails the cleanup." Proposed: "A failed opening fails the cleanup; one that resolves after the deadline still deletes (`#late`, user decision 164 A)."
- `supersede()` (`:435-436`): item 1 above.
- New: `#owed` and `#late` as in the sketch.

### Release notes (`docs/releases/0.3.0.md`, unreleased)

Add after the bullet ending "What can outlive a removal)." (`:186-199`, the 131 A bullet in Compatibility):

> - When the database opens only after a deletion's five-second deadline, the deletion now runs then: a removal's cleanup, and the clear of a `clearAll` that gave up waiting, delete the records once the database opens, after their call has answered (a cleanup not once the worker has been superseded). A removal on a cache whose persistence stopped because a write did not finish while the database was opening now waits for one deletion of the cache's records, as after a load that did not finish, instead of answering at once with the records left. When such a call resolves, the records may still be on disk ([architecture §4.10.1](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md#4101-public-surface-all-additive), What can outlive a removal).

### Review checklist (`docs/review-checklist.md`, a Never path: a follow-up `chore/` step, user merge)

**Line 110 (Quota and failures)**, as step 155 (`chore/155-checklist-persist-section`) leaves it. Current (step 155): "Any other stop with no store open and no removal pending, such as a flush that reached its deadline while the opening hung, has no cleanup, and a later removal of the cache waits for nothing (step 153 will defer a cleanup for this stop and update this sentence, user decision 157 B)." Proposed: "Any other stop with no store open and no removal pending, such as a flush that reached its deadline while the opening hung, defers its cleanup the same way: its first later removal runs it, opening an existing store when none is open, and waits for it (user decision 157 B). A cleanup whose deadline passed while the store's opening was under way still deletes when that opening resolves with a store, unless the worker was superseded or the persister closed first (user decision 164 A)."

**Line 108 (`clearAll` reaches storage).** Current: "A failed clear stops every tracked cache without a cleanup, and the persister persists nothing more: a cache opened later stops at once, reads nothing and has no cleanup (property (n))." Proposed: "A failed clear stops every tracked cache without a cleanup, and the persister persists nothing more: a cache opened later stops at once, reads nothing and has no cleanup (property (n)); a clear that failed while the store's opening was under way still empties the store when that opening resolves (user decision 164 A)."

If step 155 has not merged when this follow-up runs, apply step 155 first: line 110 on `main` still predates #131 A.

## Contract tests (for Codex)

Harness: `test/persist-harness.ts` (`harness`, `tick`, `finish`, `writes`, `clearAll`, `fakeTime`), `test/persist-memory-store.ts` (`deferred`, `MemoryStore` with `seed`, `gate`, `fail`, `records`, `log`), `test/persist-test-helpers.ts` (`config`, `fixture`, `batch`, `tracked`, `allPages`). Defaults: `timeoutMs` 5000, `debounceMs` 1000, fake timers from 0. `seeded = fixture({}, [0, 4])` (two pages). A removal is `tracked(Promise.resolve(durably(h.persister, id, () => h.engine.invalidate(id, { start: 0, end: 0 }))).then(() => undefined))`, as `invalidate` in `persister-deferred-cleanup.test.ts:359-369`. Shared setup `hung(ids = ["persist"])`: a harness, each cache created with `config({ id })` and seeded, `h.openStore.mockReturnValueOnce(opening.promise)` with `opening = deferred<MemoryStore | undefined>()`, every cache opened, `await tick()`. The cleanup plan is `{ deletePages: allPages, putPages: [], putCache: null, strict: true }`.

### C1. #157 B: `test/persister-deferred-cleanup.test.ts`, new describe "a stop with no store open defers its cleanup (user decision 157 B)"

The addition stop: `hung()`, `h.engine.put("persist", batch([8], [1]))` (abandons the load; the flush is due at 1000 ms with its deadline at 6000 ms), `await tick(6000)`: `h.stopped` equals `[{ cacheId: "persist", reason: "unavailable" }]`, `writes(h.store)` is `[]`.

- **B1. "the first later removal waits for the cleanup, which joins the opening and deletes the records".** After the addition stop: `const r = invalidate(h)`; `await tick()`: `r.done` false; `h.openStore` called once. `opening.resolve(h.store)`; `await finish(r.promise)`: `writes(h.store)` matches `[{ cacheId: "persist", plan: cleanup plan }]`, `h.store.records("persist")` is empty. Then a second `invalidate`: answers after `await tick()`, writes still one (one cleanup at most). Fails on `main`: `r.done` is true at once and no write follows (P1).
- **B2. "after the opening failed, the deferred cleanup opens a store that exists".** After the addition stop: `opening.reject(new DOMException("open failed", "UnknownError"))`, `await tick()`: `h.stopped` still has one entry. `invalidate`; `await finish(r.promise)`: `h.openStore.mock.calls.at(-1)` equals `[{ ifExists: true }]`, one cleanup write, records empty. Fails on `main`: no second opener call, no write.
- **B3. "the removal answers at the cleanup's deadline when the opening never settles".** After the addition stop, `invalidate` at 6000 ms: `await tick(4999)`: `r.done` false; `await tick(1)`: true; records still `seeded`. Fails on `main`: done at once.
- **B4. "durable() resolves at once after the stop, before any removal".** After the addition stop: `tracked(h.persister.durable("persist"))` is done after `await tick()`. Passes on `main` (guard: the deferral releases at once).
- **B5. "a clearAll in the same step absorbs the cleanup".** After the addition stop: `const d = tracked(h.persister.durable("persist"))` after `const c = tracked(clearAll(h))`, `await tick()`: `d.done` false. `opening.resolve(h.store)`, `await finish(c.promise)`: the store log is `["clearAll"]` only (no write), `d.done` true, records empty. Fails on `main`: `d.done` true at once (E6 shows the log on the prototype).
- **B6. "after supersede() the removal is a deletion of its pages, not the cleanup".** After the addition stop: `h.persister.supersede()`, `opening.resolve(h.store)`, `invalidate`, `await finish(r.promise)`: one write whose plan has `putCache` undefined, `putPages` `[]`, `strict` true, `deleteAllOnConfigMismatch` set, `deletePages` covering page 0 only. Passes on `main` (guard: `#supersedeOne` drops the deferral, `:479`).
- **B7. "a failed clearAll leaves no deferred cleanup".** After the addition stop: `h.store.fail("clearAll", Infinity)`, `opening.resolve(h.store)`, `const c = tracked(clearAll(h))`, `await tick(5000)`: `c.done`; then `invalidate` answers after `await tick()` and no write follows. Passes on `main` (guard: `#clearFailed`, `:1096`).

### C2. #164 A: new file `test/persister-late-opening.test.ts`

The 131 A stop: `hung()`, `const r = invalidate(h)`, `await tick(5000)` (flush deadline, stop, cleanup queued and joining the opening), `await tick(5000)` (cleanup deadline): `r.done` true, `writes(h.store)` `[]`, records `seeded`, `h.openStore` called once.

- **L1. "a cleanup whose deadline passed during the opening deletes when it resolves".** After the 131 A stop: `opening.resolve(h.store)`; `await tick()`: `writes(h.store)` matches `[{ cacheId: "persist", plan: cleanup plan }]`, records empty, `h.openStore` still once, `h.stopped` unchanged, a `durable("persist")` call made before the resolution was already done. Fails on `main` (P2).
- **L2. "every cache whose cleanup expired, the queued ones included, in cleanup order".** `hung(["persist", "B"])`, both removals in one step, `await tick(10000)`: both stopped, both done, no write. Resolve: `writes(h.store).map((w) => w.cacheId)` equals `["persist", "B"]`, both empty. Fails on `main` (P3). The D4-B mutant (continuation only) writes `["persist"]` alone.
- **L3. "one deletion when the opening resolves in the deadline's millisecond".** `hung()`, `invalidate`, `await tick(9999)`, `setTimeout(() => opening.resolve(h.store), 1)`, `await tick(1)`, `await tick()`: exactly one write, the cleanup plan. Fails on `main`: none (the persister's deadline timer runs first).
- **L4. "no deletion after supersede()".** After the 131 A stop: `h.persister.supersede()`, resolve, `await tick()`: the store log is `[]`, records `seeded`. Passes on `main` (guard; the mutant without the `#superseded` check in `#late` fails it).
- **L5. "no deletion after close() settled, and the late store is closed".** After the 131 A stop: `await finish(h.persister.close())`, resolve, `await tick()`: log `[]`; a later `h.store.read("persist")` rejects with `InvalidStateError`. Passes on `main` (guard).
- **L6. "a clearAll pending at the opening: the owed write first, then the clear".** After the 131 A stop: `const c = tracked(clearAll(h))`, `await tick(100)`, resolve, `await tick()`: the log's kinds, writes named by cache, equal `["write:persist", "clearAll"]`, `c.done`, records empty. Fails on `main`: `["clearAll"]`.
- **L7 (D2-B). "a clearAll that failed waiting for the opening clears when it resolves".** `hung()`, `const c = tracked(clearAll(h))`, `await tick(5000)`: `c.done`, `h.stopped` `[{ cacheId: "persist", reason: "unavailable" }]`, log `[]`. Resolve, `await tick()`: log `["clearAll"]`, records empty. Fails on `main` (P4).
- **L8 (D2-B). "with a cleanup and a failed clear owed at one opening, the clear alone runs".** `hung()`: `invalidate` at 0; `await tick(6000)` (stop at 5000, cleanup waiting); `clearAll(h)` at 6000 (queued behind the cleanup; its deadline 11000); `await tick(5100)`: both deadlines passed, the clear answered. Resolve, `await tick()`: log `["clearAll"]`, no write. Fails on `main`: log `[]`.
- **L9 (D6-A). "a later clearAll pending at the opening clears in place of the failed one".** `hung()`: `clearAll` fails at 5000 ms as in L7; a second `const c2 = tracked(clearAll(h))` at 5000; resolve; `await finish(c2.promise)`: exactly one `clearAll` in the log, records empty. Passes on `main` (guard; the D6-B mutant gives two).
- **L10. "an opening that rejects late deletes nothing, and a later removal waits for nothing" (step 144's concern, unchanged).** After the 131 A stop: `opening.reject(new DOMException("open failed", "UnknownError"))`, `await tick()`; `invalidate` answers after `await tick()`; log `[]`; `h.openStore` called once. Passes on `main` (guard).
- **L11. "an ifExists opening that finds no database drops what it owed".** Make the load stop by a rejected first opening (`opening.reject(...)`), so `#failure` is set and the cache's cleanup is deferred; `const second = deferred<MemoryStore | undefined>()`, `h.openStore.mockReturnValueOnce(second.promise)`; `invalidate` (the deferred cleanup opens with `ifExists`), `await tick(5000)`: done. `second.resolve(undefined)`, `await tick()`: log `[]`. Then `const c = tracked(clearAll(h))` (its own `ifExists` opening, the default `h.store`), `await finish(c.promise)`: log `["clearAll"]`, no write before it. Passes on `main` (guard: the owed list belongs to one opening).
- **L12. "a deferred cleanup's own ifExists opening that resolves late deletes" (113 A with #164 A).** As L11 to the 5000 ms answer, then `second.resolve(h.store)`, `await tick()`: one cleanup write, records empty. Fails on `main`.
- **L13. "#157 B then #164 A".** The addition stop of C1; `invalidate` at 6000; `await tick(5000)`: done at 11000 ms; resolve; one cleanup write, records empty (E7). Fails on `main` (the removal is done at once and nothing is written).
- **L14. "a late write's rejection is ignored unread" (R10-1).** After the 131 A stop: `const write = vi.spyOn(h.store, "write").mockImplementationOnce(() => Promise.reject(rejection))`, where `rejection` is an object whose `name` and `message` getters are spies (`MemoryStore.fail` takes only a name and a message); resolve, `await tick(5000)`: `write` was called once, neither getter was called, `h.stopped` unchanged, no second write. Fails on `main`: `write` is never called.

### C3. Existing tests

- **No existing assertion flips.** With the prototype, every existing test under `test/persister-*` and `test/persist-*` passes (Confirmed, above). `persister-deferred-cleanup.test.ts:610-621` ("answers at the cleanup deadline when the original opening never settles") keeps its assertions: the opening never settles there.
- **A guard that must keep passing:** `persister-quota.test.ts:427` (both variants), which pins D4-A's `#opening !== undefined` condition.
- **Oracle:** O1–O3 in `test/persist-orders.ts` (Design, 7). O1 removes an excuse and O2 widens what counts as deferred, both following the new §4.10.6 Stopping text; record them in this file's Contract-test changes section with the spec sentence each follows, as for step 144's oracle changes.

### C4. Which new tests fail on `main`

Fail on `main`: B1, B2, B3, B5, L1, L2, L3, L6, L7, L8, L12, L13, L14. Pass on `main` and guard the design's limits: B4, B6, B7, L4, L5, L9, L10, L11. O1–O3 at bound 3 pass on both (not reached); at bound 5 the director's run is the evidence.

### C5. One-mutant checks for the implementer (child rule 18)

- `cleanup !== false` back to `cleanup === "deferred"` in `#stop`: B1 fails.
- The `#late(store)` call removed from `#startOpening`: L1 fails.
- The `!this.#superseded` check removed from `#late`: L4 fails.
- `this.#opening !== undefined` replaced by `this.#store === undefined` in `#expire`: `persister-quota.test.ts:427` (store-opening variant) fails.
- The `#barrier === undefined` check removed from `#late`: L9 fails.

## Proposed CHANGELOG entry

Under `## [Unreleased]`, `### Fixed` (`CHANGELOG.md`, written in part 3):

> - When IndexedDB finishes opening only after a deletion's deadline, the deletion now still runs: a removal's cleanup, and the clear of a `clearAll()` that gave up waiting for the database, delete the stored records as soon as the database opens, instead of leaving them for the next session to load. A cache removal made after a cache stopped persisting because a write timed out while the database was opening now waits for one deletion of the cache's records, as it already did after a load that timed out, instead of answering at once with the records left on disk.

## Implementation

Implementer: Claude Opus 5.5. Decisions taken as recommended: D1-A, D2-B, D3-A, D4-A, D6-A, D7-A.

Codex's contract tests (B1–B7 in `persister-deferred-cleanup.test.ts`, L1–L14 in the new `persister-late-opening.test.ts`, O1–O3 in `persist-orders.ts`; uncommitted on `9299515a`) were run against the plan's source (`git show 9299515a:packages/tscache/src/persist/persister.ts` copied over the file for the run, then restored): `bunx vitest run test/persister-deferred-cleanup.test.ts test/persister-late-opening.test.ts` in `packages/tscache` failed 13 tests and passed 39, the 13 being exactly the C4 list (B1, B2, B3, B5, L1, L2, L3, L6, L7, L8, L12, L13, L14). With the code below all pass. They land in the code's commit, `436fd936`.

- **#157 B (D1-A)**, `persister.ts`, `#stop`: `cache.deferred = cleanup !== false`. Everything after the flag is 113 A's existing path.
- **#164 A (D2-B, D4-A, D6-A, D7-A)**, `persister.ts`:
  - `#owed: (Tracked | undefined)[]`, beside `#timer`.
  - `#expire`: a `cleanup` or `clear` job whose deadline passes while `this.#opening !== undefined` pushes its cache (`undefined` for a clear).
  - `#startOpening`: when the store is kept, `#late(store)` runs synchronously before the opening's awaiters continue; the `finally` empties `#owed`, so an opening that rejects or finds no database drops it, and a store closed after `close()` settled never reaches `#late`.
  - `#late`: one `store.clearAll()` when a clear is owed and no `#barrier` is pending, else, unless `#superseded`, one `#delete` per owed cache. Each call is wrapped so a synchronous throw is a rejection; every rejection is ignored unread (R10-1, L14).
  - `#delete(store, cache)`: the strict delete-all write, also used by `#attemptCleanup` in place of its inline `try`/`await store.write`.
- **TSDoc**, as planned: `Cleanup`, `Tracked.deferred`, `#stop`, `#dropCleanups`, the `#attemptCleanup` comment, `supersede()` (rewrapped), and the new `#owed` and `#late`.
- **Implementer's guard test** (commit `bc09f576`), `persister-late-opening.test.ts`, "a clear that expires after its opening rejected issues no clear at the next opening". The plan's C5 named `persister-quota.test.ts:427` (store-opening variant) as the test that pins D4-A's `#opening !== undefined` condition. With D6-A in place it no longer does: that test's getter also starts a second `clearAll`, whose pending barrier makes `#late` skip the stale owed clear, so the mutant (`#store === undefined`) passes all 85 tests of the three files (the plan's prototype measured that test without the D6 check). The new test is the same re-entrant expiry with no later `clearAll`: after `supersede()`, a removal's deletion opens the store again, and the store log must hold no `clearAll`. Passes on the plan's source and with the code; fails with the mutant (`expected [ 'clearAll', 'write' ] to not include 'clearAll'`).
- **`hosted.ts`**: unchanged, as planned.

### Docs

- `docs/architecture.md`: items 1–12 of Spec text, verbatim (commit `90353841`). The §4.10.9 table was realigned with Prettier's output for that table only; `bunx prettier --check` on the file reports a code block at line 79 that predates this step (also flagged on `9299515a`), left as is.
- `docs/decisions/N59-persistence-failures.md`: "Amendment, 2026-11-26 (user decisions 157 B and 164 A)", verbatim (commit `90353841`).
- `docs/releases/0.3.0.md` (Compatibility) and `CHANGELOG.md` (`[Unreleased]`, `Fixed`): the planned bullets, verbatim, wrapped at 80 columns (commit `5be65aae`; `bunx prettier --check` passes on both).
- `docs/INDEX.md`: `docs/architecture.md` 420.6 → 423.8 KB, `docs/decisions/` 250.9 → 252.3 KB, `docs/releases/` 29.6 → 30.4 KB (`wc -c`; commit `e0c9f853`).
- `docs/review-checklist.md`: not touched (a Never path; the follow-up `chore/` step).

## Contract-test changes

No assertion weakened or removed.

- **O1** (Codex), `persist-orders.ts`: the `noCleanup` excuse is removed from the N58 removal check. Follows §4.10.6 Stopping as amended: "any other stop with no store open, such as a flush of additions that reached its deadline while the opening hung (user decision 157 B, 2026-11-26), defers its cleanup"; the stop it excused now has a cleanup, so a removal that answers with its records left needs one of the remaining excuses.
- **O2** (Codex), `persist-orders.ts`: `deferredStop(id)` also counts a stop with no store open, no removal pending at it, before `supersede()` and not after a failed `clearAll`'s barrier started. Follows the same sentence, and "a failed `clearAll` stops caches without one (`clearAll`, below)" and Superseding ("A cache stopped before keeps no cleanup for a later removal", `#supersedeOne`).
- **O3** (Codex), `persist-orders.ts`: two new final properties. "#164 A: an opening that resolved after a deletion's deadline ran no cleanup" follows §4.10.6 Stopping, A late opening: "when that opening resolves with a store, the cleanup's `write` is issued then, once, before any other call on that store", with the exceptions that sentence lists (a store clear at the same opening also satisfies it). "#164 A: an opening that resolved after a deletion's deadline ran no clear" follows §4.10.6 `clearAll`, Failure: "one `store.clearAll()` is issued then ... unless a later `clearAll` job is pending then". To read the plans the checks need, the recorder now copies every store call's plan, not only when the order runs `supersede()` (`persist-orders.ts:298`); recording more cannot hide a failure.
- **`clock-ok` marker** (implementer, commit `9babfec1`), `persister-late-opening.test.ts:137` (L3): `scripts/test-clocks.ts` failed the first `bun run ci` on `setTimeout(() => opening.resolve(h.store), 1)`. The timer is Vitest's fake clock, run by `advanceTimersByTimeAsync`, registered after the persister's deadline so the tie is ordered; no real time passes. The marker's wording is the one at `persist-clear-disk.test.ts:146`. A comment only; the test is unchanged.

## One-mutant checks

Each run in `packages/tscache`: `bunx vitest run test/persister-deferred-cleanup.test.ts test/persister-late-opening.test.ts test/persister-quota.test.ts` (86 tests with the guard test; the first mutant ran on the first two files, 51 tests, before the guard test existed). The file was restored from a copy after each; `git status` was clean before CI.

- mutant: broke `cache.deferred = cleanup !== false` → `cleanup === "deferred"` at `persister.ts` `#stop` -> B1, B2, B3, B5 and L13 failed (5 of 51); restored & green.
- mutant: removed the `this.#late(store)` call in `#startOpening` -> L1, L2, L3, L6, L7, L8, L12, L13, L14 failed (9 of 85); restored & green.
- mutant: `!this.#superseded` → `true` in `#late` -> L4 "no deletion after supersede()" failed (1 of 85); restored & green.
- mutant: `this.#opening !== undefined` → `this.#store === undefined` in `#expire` -> passed all 85 before the guard test (see Implementation); with it, the guard test failed (1 of 86); restored & green.
- mutant: `this.#barrier === undefined` → `true` in `#late` -> L9 "a later clearAll pending at the opening clears in place of the failed one" failed (1 of 85); restored & green.
- mutant (sweep, refusal path): dropped `job.kind !== "flush" &&` in `#expire` -> 10 of 86 failed (L1, L2, L3, L6, L13, L14, B1, B5, B7 and "cleans up when a hung opening resolves after the flush deadline"); restored & green.

## Pre-handoff sweep (child rule 18)

- (a) Sibling call sites: every `#stop` caller with the default `cleanup = true` was checked. `#load`'s restore failure (`persister.ts:844`) and `#rejected`'s quota stop (`:1518`) run with a store open; `#expired` (`:1358`) is #157 B's stop. The other callers pass `"deferred"` or `false`. `hosted.ts` already deletes late (`#bounded`).
- (b) Boundaries: the deadline's millisecond (L3); an empty owed list is a no-op; one owed entry per cache, since a cache has at most one cleanup.
- (c) Cancel, close, re-entrancy: `close()` settled before the opening (L5), `supersede()` before it (L4) and after it (owed write already issued, §4.10.6 Superseding), an opening that rejects (L10) or finds no database (L11), and an expiry re-entered from a rejection getter after the opening settled (the guard test).
- (d) Refusal paths: each new condition has a test that fails without it (One-mutant checks).
- (e) Docs against code: the §4.10.6 text, N59 amendment, release note and CHANGELOG entry describe the conditions `#expire` and `#late` implement (deadline during an opening; clear over cleanups; pending barrier; superseded; settled close; failed opening).

## Size

`bun run --filter @anishbenji/tscache build`, then `measureEntry` (`scripts/size-measure.ts`), brotli bytes: `worker:lazy` 7,012 (budget 7,040; 28 B left), `index:lazy:nested` 7,075 (budget 7,152; 77 B left). On `main` (this file, Confirmed): 6,943 and 7,018. `bun scripts/size.ts`: every entry `ok`. No budget change.

## CI

`~/code/tscache-reports/bin/heavy-run.sh "step 153 impl: ci" ~/code/tscache-reports/bin/with-node.sh bun run ci` at `9babfec1`: exit 0 (lock taken 2026-12-03T08:36:16Z). Vitest 198 files, 4,124 tests passed; the event orders at bound 5 (`TSCACHE_EVENT_ORDERS=5`, `persister-event-orders` and `persist-hosted-event-orders`, which carry O1–O3) 6 of 6 passed in 408.75 s; Playwright 232 passed; build with publint and attw, Biome, Knip, Fallow and its health floor, `docs:check`, `check:pack`, `check:integrations`, size (every entry `ok`) and the bench smoke all passed. An earlier run at `bc09f576` stopped at `scripts/test-clocks.ts` on L3's fake timer (Contract-test changes, `clock-ok` marker). Since `scripts/ci.sh` runs `test-clocks` on the head only, commits `436fd936` and `bc09f576` carry the unmarked line; folding `9babfec1` into `436fd936` before the merge would leave no such commit.

The supersede order files (`persister-supersede-orders`, `persist-hosted-supersede-orders`) ran in the main Vitest run at their default bound; `scripts/ci.sh` (`orders_files`, `:75-78`) runs only the two event-order files at bound 5.

## Fold and merge

- **Fold (director):** `bin/fold-unpushed.sh` folded `9babfec1` (the `clock-ok` comment) into `436fd936`, taking the unpushed branch from `8baf9095` to `5d43a190`, 8 → 7 commits, with the tree unchanged (`git diff 8baf9095 5d43a190` is empty); `check-commits.sh` passed. Every commit now carries the marker, so the note in CI about commits with the unmarked line no longer applies. The SHAs above predate the fold: `436fd936` → `b0c9fd5d`, `bc09f576` → `b9ed3e7d`, `90353841` → `bd29748a`, `5be65aae` → `5ed2b4ec`, `e0c9f853` → `f09cbca8`, `8baf9095` → `5d43a190`.
- **Merge of `origin/main`** (`4202ad71`, through #204) as `6b678b8a`. Two conflicts: `CHANGELOG.md` keeps `main`'s whole `[Unreleased]` with this step's bullet at the end of `Fixed` (from `## [0.2.0]` to the end the file is byte-identical to `main`'s); `docs/INDEX.md` keeps `main`'s rows, re-measured with `wc -c` on the merged tree: `docs/architecture.md` 429.5 KB, `docs/decisions/` 259.9 KB (150 files), `docs/releases/` 32.3 KB, `CHANGELOG.md` 63.5 KB. The auto-merged `docs/architecture.md`, `docs/releases/0.3.0.md` and `test/persist-orders.ts` differ from `main` by exactly this step's changed lines; `persist-orders.ts` adds no direct `vi` timer call beside `main`'s `timerDriver`.

## Pre-review (Claude), not the gate

Two Claude passes before Codex round 1: Fable `153-pre-r1` (2 P1, 1 P2) and Opus `153-sec-1b` (Security lane, run 1: no P0 or P1, 1 P2). All four findings were validated and fixed; none needed a change under `packages/tscache/src/`.

| #     | Sev | Finding                                                                                                                                                                                                                                                                             | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-1  | P1  | No test pins that a failed clear's late `store.clearAll()` still runs after `supersede()` (§4.10.6, `clearAll`, Failure: "also after `supersede()`"); L4 pins only the per-cache side                                                                                               | accepted | `persister-late-opening.test.ts`, "a failed clear still clears at the late opening after supersede()": `expiredClear()`, `supersede()`, resolve: log `["clearAll"]`, records empty                                                                                                                                                                                                                                                               |
| PR-2  | P1  | The late `store.clearAll()` failure paths had no test, unlike L14 for the late write: a rejection read or left unhandled, and a synchronous throw escaping `#late` and rejecting the opening its awaiters share                                                                     | accepted | Two tests. "a late clear's rejection is ignored unread": the rejection's `name` and `message` getters are spies; called once, no getter read, `h.stopped` unchanged, no unhandled rejection. "a late clear that throws still hands the store to the calls waiting on the opening": after `supersede()` a removal's deletion joins the opening; with `store.clearAll` throwing, the removal answers at the resolution, one write, one opener call |
| PR-3  | P2  | §4.10.6 Stopping, A late opening, exempted the owed cleanups only when the failed clear's own clear runs; with a later `clearAll` pending (D6-A) that clear is skipped, and the code issues neither the owed writes nor it, so the text did not cover the order                     | accepted | Spec: "or when a failed `clearAll` is owed at the same opening and either its clear runs or a later `clearAll` job pending then clears in its place". Test "with a cleanup and a failed clear owed, a later pending clearAll clears in their place": L8's setup plus a second `clearAll` before the resolution: log `["clearAll"]`, no write, records empty                                                                                      |
| SEC-1 | P2  | `CHANGELOG.md` and the 0.3.0 release note stated the late deletion for every hosting, and the CHANGELOG said unconditionally that records are no longer left for the next session, against §4.10.1 (What can outlive a removal) and N66 (the clear-only call stops at its deadline) | accepted | Both bullets scoped to the SharedWorker hosting, naming the clear-only `clearAll` of dedicated-worker and in-process clients as unchanged (N66). The CHANGELOG bullet now says the deletion is tried once and that records can remain when it fails, when a newer worker supersedes this one first (a cleanup, not a clear), or when the browser ends the worker first, linking Persistence, Failures as the bullet above it does                |

`CHANGELOG.md` from `## [0.2.0]` to the end stays byte-identical to `origin/main`'s. `docs/INDEX.md` re-measured (`wc -c`): `docs/architecture.md` 429.6 KB, `docs/releases/` 32.5 KB, `CHANGELOG.md` 64.1 KB.

One-mutant checks, each in `packages/tscache` with `bunx vitest run test/persister-late-opening.test.ts` (19 tests), undone with the editor; `persister.ts` matched `HEAD` afterwards:

- mutant: `if (this.#superseded) return;` at the top of `#late` -> "a failed clear still clears at the late opening after supersede()" failed (1 of 19); restored & green.
- mutant: the late clear's `new Promise((run) => run(...))` wrapper removed (`void store.clearAll().catch(() => undefined)`) -> "a late clear that throws still hands the store to the calls waiting on the opening" failed (1 of 19: the opening rejects, so the joined deletion never answers); restored & green. A first version of that test, which only checked that a later `clearAll` reused the store, passed with this mutant (a failed clear has set the failure, so `#ensureStore` ignores the rejected opening), and was replaced.
- mutant: `.catch(() => undefined)` removed from the late clear -> "a late clear's rejection is ignored unread" failed, with two unhandled rejections (from it and the throwing test); restored & green.
- mutant: `#barrier === undefined` → `true` in `#late` -> L9 and "with a cleanup and a failed clear owed, a later pending clearAll clears in their place" failed (2 of 19); restored & green.
- mutant: owed per-cache writes issued when the failed clear's call is skipped for a pending barrier -> "with a cleanup and a failed clear owed, a later pending clearAll clears in their place" failed alone (`["write", "clearAll"]`; 1 of 19); restored & green.
