# Step 144 — a removal waits for the cleanup its cache's stop queues (user decision 131 A), and step 132's three residuals

Branch: `fix/144-removal-waits-cleanup` · Reviewer: Codex (gate), once the code lands · Rounds: 2 · Status: implemented (Codex's contract tests C1-C5 pass at bound 3); both stops resolved (the oracle correction `8b7a8e3e` under user decision 161 A, the budget raise `d98fffdf` under director decision 162 A; see "Resolution of the two stops") · Verdict after triage: —

## Scope

- **User decision 131 A** (2026-11-25, `~/code/tscache-reports/decisions-resolved.md`, section 131): a removal (`invalidate` or `clear`) that interrupts a cache's load while the store's opening is pending, where the opening then fails, waits for the cleanup the stop queues, instead of answering with the records left on disk. It amends the locked N59 (as decisions 95 and 113 A did) and §4.10.6. Today's behaviour is pinned as accepted in `packages/tscache/test/persist-orders.ts` (`open131`).
- **Step 132's three residuals** (user decision #145 A; `docs/reviews/step-132.md`, R6-2, R6-3 and R6-4; the acceptance list `~/code/tscache-reports/briefs/step-144-acceptance.md`), each an acceptance criterion fixed with a test that fails first:
  1. the hosting's stop callback runs during the drain of the calls that waited for the chunk (`hosted.ts`);
  2. `failureOf` loses a readable `QuotaExceededError` name when the `message` getter throws (`failure.ts`);
  3. `open()` after `close()` returns a held load's promise (`persister.ts`).
- **The oracle note** at the end of the acceptance list: `queuedBefore` in `persist-orders.ts` still uses `!loadStop(id)`.

This pass changes no file under `packages/tscache/src/` and writes no test. `persist/` is engine logic under strict test-first (`AGENTS.md`, TDD): Codex writes the failing contract tests below, then the implementer makes them pass. Every line number refers to `main` at `69d52c13`.

## How today's behaviour was confirmed

- `bunx vitest run packages/tscache/test/persist packages/tscache/test/rpc-persist` on `69d52c13` (event orders at bound 3): 20 files, 305 tests passed.
- Scratch probes outside the repository (a Vitest config and probe files in the session's scratch folder, importing the worktree's `src/` and test helpers) reproduced each item on `main`; the numbers are quoted under each item below.
- A scratch copy of `packages/` (outside the repository) carried the candidate changes of this plan, to check which existing tests they flip and whether the planned oracle tells the variants apart. Its results are quoted under "Validation in a scratch copy". `git diff packages/tscache/src/` in the worktree is empty.

## Design

### 1. User decision 131 A: a removal not yet durable waits for its cache's cleanup

**Where it happens.** `packages/tscache/src/persist/persister.ts`:

- `open` (`:229-265`) starts the store's opening synchronously: `#load` (`:561`) awaits `#ensureStore` (`:597`), which calls `#storeFor` and `#startOpening`. So a loading cache always has an opening in flight or a read pending.
- A removal on the loading cache reaches `#change` (`:409-426`): `#abandon` (`:415`, `:484-488`) makes it running with `rewrite`, `removals++` (`:421`) and its flush is due at once (`:422`). The flush's attempt (`#attemptFlush`, `:1008`) waits on the same opening (`:1021`).
- The opening fails: the first `#ensureStore` continuation calls `#openFailed` (`:645-652`), which stops every tracked cache with `cleanup: "deferred"`.
- `#stop` (`:663-695`): `cleanup === true && this.#store !== undefined` is false, so the `else` branch (`:678-686`) sets `cache.deferred = true` and, with no `clearAll` pending, calls `#cleaned` at once. `#cleaned` (`:724-727`) releases every `durable()` waiter, the removal's included (`durable`, `:304-312`), so `durably` (`:1201-1228`) answers the removal while the disk still holds the records it removed. The next session loads them back.

The deferral is right for a cache whose load the stop ended: a loading cache has changed nothing (§4.10.5 rule 2). It is wrong for a cache whose load a removal abandoned: that cache is running, and its removal never landed.

**A second path with the same effect (the hung opening).** If the opening neither resolves nor fails, the removal's flush job reaches its deadline (`#expire`, `:975-990`) and stops the cache with the default `cleanup = true` (`:989`). With no store open, `#stop` takes the same `else` branch with `deferred = false`: the removal answers at the deadline, no cleanup is ever queued, and, should the opening resolve later, nothing deletes the records; a later removal waits for nothing either (`#stoppedRemoval`, `:449-466`, `cleaned` is already true). The oracle accepts this case today as `noCleanup` (`persist-orders.ts:1002-1011`, "decision #131's family"). Decision 131 A as written ("a cache with a removal not yet saved queues its cleanup when it stops, and the removal waits for that cleanup") covers it; see Decision concerns, D1.

**Reproduced on `main`** (probe, default `timeoutMs` 5000):

- Opening held, `invalidate` through `durably`, opening rejected: the removal answered in the same turn; 0 writes; the opener was called once; both stored pages remained.
- Opening held, `invalidate`, 5000 ms: the removal answered at the stop; the opening then resolved at 5100 ms and a later `invalidate` answered at once; 0 writes; both pages remained.
- `onStopped(A)` removing a second waiting cache B during `#openFailed` (A and B both loading when the opening fails): B's removal answered at once, 0 writes, B's pages remained. This is the persister's shape of residual 1: `#openFailed` reports A's stop before it stops B, so B's removal reaches a running cache whose stop then defers. Decision 131 A fixes it without another change.

**The change (recommended, A1).** One condition in `#stop`, before the existing branch at `:676`:

```ts
// A removal not yet durable waits for the cleanup now, also when no store
// is open: the cleanup opens one that exists (user decision 131 A).
const pending =
  cleanup !== false &&
  cache.removals > cache.durable &&
  this.#barrier === undefined;
if ((cleanup === true && this.#store !== undefined) || pending) {
  cache.deferred = false;
  cache.absorbable = false;
  this.#queueCleanup(cache);
} else {
  // unchanged: deferred, or released at once, or with a pending clearAll
}
```

- **State added:** none. The condition reads the existing removal and durable counts. A deferred stop of a cache with a removal pending becomes exactly what 113 A's "first later removal" does in `#stoppedRemoval` (`:452-460`): the removal already recorded is that first removal.
- **`cleanup !== false`:** a failed `clearAll` (`#clearFailed`, `:781-793`) still stops with no cleanup: the failed clear was the deletion (§4.10.6 `clearAll`, Failure; D27).
- **`this.#barrier === undefined`:** with a `clearAll` pending at the stop, the existing barrier branch (`:683-684`) still holds the removal until the clear settles (§4.10.6 (l); round 5, R5-1).
- **The cleanup job:** `#queueCleanup` (`:698-701`) is due at once with a deadline `timeoutMs` after the stop. `#attemptCleanup` (`:1100-1120`) already opens a store that exists when none is open (`#storeFor(true)`): after a failed opening that is a fresh opener call with `{ ifExists: true }` (the failed opening reset `#opening` in its `finally`); after a hung flush it joins the opening still in flight. A failed or absent opening fails the cleanup, which is ignored, and the records stay (§4.10.1, What can outlive a removal). A cleanup that succeeds after a failed opening also keeps the opened store in `#store`, as 113 A's deferred cleanup already does; `#failure` stays set, so later opens still stop at once.
- **`onStopped` order:** the cleanup is queued before `#report` (`:689`), as round 4's R4-4 requires, so a removal the callback makes waits for the same cleanup, and a removal of another cache during `#openFailed`'s loop (above) is counted before that cache's own stop, which then queues its cleanup.

**The timeout it adds.** At most one more deadline, and the documented bound holds:

- Failed opening: the stop comes at the failure, inside the removal's flush deadline; the cleanup's deadline is `timeoutMs` after the stop. The removal answers within two deadlines of the removal (§4.10.6, "no call waits for the disk longer than two deadlines").
- Hung opening (A1 only): the flush expires at one deadline, the cleanup at the second: the removal answers at most `2 × timeoutMs` after it (about 10 s with the defaults), the bound §4.10.1 already states ("On a failing disk such a call therefore takes at most about 10 s"). The event-order oracle's limit for a removal is `2 × T` for the persister and `3 × T` hosted (`persist-orders.ts:1088-1103`), unchanged.
- The hosted chunk: unchanged. A removal held for the chunk reaches the persister after the import, under the existing `3 × T` hosted limit.

**Each removal path.**

- **Persister, `invalidate` and `clear`** through `durably`: as above.
- **Persister, an op whose removal comes after an await** (a `put`, `hydrate` or `get` that clears for a new version): `durably` re-reads `removals` when the op settles (`:1206-1211`); a removal recorded before the stop now waits for the queued cleanup, one recorded after it follows 113 A unchanged.
- **Persister, `clearAll`:** unchanged. Its engine clear runs first, so its persister job is already the barrier when the opening fails; the barrier branch keeps the removal with the job.
- **Hosted, chunk not loaded** (`hosted.ts`): no change for 131 A. An op on a cache whose open waits for the chunk is held behind that open (`durably`, `:140-150`), so in the drain it reaches the cache after `#stopUnloaded` has stopped it; `#changed` (`:312-325`) then starts the cache's cleanup and `#durablyUnloaded` (`:290-309`) waits for it. That is the arrival-order rule (§4.10.8; #137 C). The one way a removal of a waiting cache reaches the engine before that cache's stop is a stop callback during the drain: residual 1 (section 2).
- **Hosted, chunk loaded:** the persister's path.

**Text that must change.**

- **§4.10.6 Stopping** (`docs/architecture.md:2083`). Current: "and, when a store is open and the stop did not end the cache's load, one _cleanup_ job follows: …". Proposed: "and, when a store is open and the stop did not end the cache's load, or when the cache holds a removal not yet durable and no `clearAll` is pending, one _cleanup_ job follows: …". Current: "A stop that ends the load (its deadline, a rejected read, or a store that fails to open, also for a cache opened after it failed) defers its cleanup, and its `durable` calls are released at once, …". Proposed, a sentence before it: "A stop never defers the cleanup of a cache holding a removal not yet durable: a removal that abandoned the load before the store failed to open, or whose flush reached its deadline while the opening hung, has its cleanup queued at the stop, which opens a store that exists when none is open, and its call waits for it, within one deadline after the stop (user decision 131 A, 2026-11-25, amending N59)."; and "A stop that ends the load" becomes "Otherwise, a stop that ends the load".
- **§4.10.1, What can outlive a removal** (`docs/architecture.md:1720`). Current: "Only a disk that refuses every write: when the removal's write has not landed by its deadline and the deletion that follows the stop fails or times out too, the records written before the removal stay, …". Today the 131 case contradicts it (no deletion follows the stop); after the change it holds once the failed opening is named. Proposed: "Only a disk that refuses every write or cannot be opened: when the removal's write has not landed by its deadline, or the store failed to open first, and the deletion that follows the stop fails or times out too, …".
- **§4.10.1, When calls wait for the disk** (`:1719`). "The wait is bounded by one deadline (§4.10.6): the write has `timeoutMs` (5000 ms) from the removal to land, retries included; then the cache stops, and the deletion that follows is bounded the same way." It becomes true for the 131 case after the change; no edit is needed. Optionally add "(also when the store failed to open)" after "then the cache stops".
- **The persistence guide** (`site/guides/persistence.md:77-81`). Current: "A database that cannot be opened, or a persistence module that does not load, stops every persisted cache of the worker the same way. Such a cache keeps its records until its first later removal (…): that removal deletes them, strict, and its call resolves once the deletion has settled, within about five seconds." Proposed, a sentence after it: "A removal still waiting for the database when it fails to open, or when it does not open in time, deletes them the same way at once, and its call resolves once that deletion has settled." Lines 33-36 ("… or once persistence of the cache has stopped and any attempt to delete its records has settled") stay true.
- **N59** (`docs/decisions/N59-persistence-failures.md`): an "Amendment, 2026-11-25 (user decision 131 A)" section after 113 A's, stating the rule above; its row summary in §8 (`docs/architecture.md:2306`) is unchanged.
- **TSDoc in `persister.ts`:** the `Cleanup` type (`:43-48`), `Tracked.deferred` (`:95-99`) and `#stop`'s comment (`:656-662`) name the exception.
- **Release notes** (`docs/releases/0.3.0.md`, Compatibility): recommended, one bullet: such a removal can now take up to one more deadline and deletes the records.

### 2. Residual 1: the hosting's stop callback runs during the drain

**Where.** `packages/tscache/src/persist/hosted.ts`, `#settle` (`:239-267`). When the chunk fails, `#settle` sets the state to `"failed"`, clears `#pending` and `#held` (`:264-265`), then runs every waiting call in arrival order (`:266`). A waiting `open` calls `#stopUnloaded` (`:270-279`), which adds the cache to `#stopped` and calls `onStopped` synchronously (`:278`). If that callback removes another cache B whose open is still further down the waiting list, B is not yet in `#stopped`: `#changed` (`:319`) starts no cleanup, `#durablyUnloaded` finds none to wait for and the removal answers at once. B's own waiting `open` then stops it with its cleanup deferred, and the records the removal removed stay until a later removal.

**Reproduced on `main`** (probe): A and B waiting for a held chunk, `onStopped(A)` calls `durably("B", () => engine.invalidate("B", all))`, the chunk rejects. Stops were reported `[A, B]`; B's removal answered in the same turn; 0 writes; B's pages remained, also 6000 ms later. A second probe: an `onStopped` that throws for A makes `open("A")` reject (`#later`'s `catch`, `:212-214`), which §4.10.6 ("No method rejects for a persistence failure") does not allow.

**Reach.** Unreachable in the shipped worker: `createServer` types the option as `Omit<PersisterOptions, "onStopped">` and always passes `server.persistStopped`, whose events reach tabs through a port (pinned by `packages/tscache/test/rpc-persist.test.ts:433-468`).

**The change.** Buffer the drain's stop reports and deliver them after it, in order:

- **State added:** one field, `#reports: StopEvent[] | undefined`, defined only while `#settle` runs the waiting calls.
- `#stopUnloaded` registers the stop as today and pushes its event when `#reports` is defined; otherwise it reports at once (an `open` after the failure, as today).
- `#settle` sets `#reports = []` before the loop and, in a `finally` after it, takes the buffer, clears the field and reports each event in order.
- Each report runs in a `try`/`catch` that ignores the listener's failure, as the persister's `#report` does (`persister.ts:715-721`). Without it a throw would leave `#settle` from the import's settle handler as an unhandled rejection and drop the later reports; with it, a throwing listener no longer rejects the waiting `open` either (the second probe), which is the specified behaviour.

**Why this order is right.** Had the persister been loaded all along, every stop would come at the failure, after every call that arrived while the chunk loaded (the arrival-order rule, §4.10.8). The buffer delivers the stops at that point: when a callback runs, every cache whose open waited is registered as stopped, so a removal it makes starts that cache's cleanup and waits for it. The drain's calls themselves run unchanged, in arrival order, so the store log of the arrival-order replay (`arrivalOrder`, `persist-orders.ts:1231-1279`) is the same: the harness's `onStopped` makes no call.

**A stop during `cache()`** is still emitted before the handle exists: the buffered events are reported synchronously at the end of the drain, and the waiting `open`'s promise settles only in a later microtask.

**Interaction with the event-order harness.** The harness observes a stop when `onStopped` is called (`Run`, `:204-208`). Buffering moves a hosted stop's observed point after the held calls of the same drain, so a removal held for the chunk now appears "made before the stop". On the current properties this only makes the hosted oracle slightly more permissive for such removals (they count as removals before the stop). The new 131 A property (section 5) must therefore count a whole-store clear after the stop as the cleanup (validated below). The implementer runs both files at bound 5 under the heavy-job lock after the change.

**Text that must change.** `hosted.ts`'s module comment (`:9-26`) and §4.10.8 (`docs/architecture.md:2165`), after "every waiting and later open stops with `'unavailable'`": "The stops of the calls that waited are reported once they have all run, in arrival order, so a removal made when a stop is reported finds its cache stopped and waits for its cleanup; a listener's failure is ignored, as the persister ignores it."

### 3. Residual 2: `failureOf` loses a readable name

**Where.** `packages/tscache/src/persist/failure.ts:12-32`. One `try` (`:15-21`) destructures `name` and `message`; a throw from either read returns `{ name: "Error", message: "Error" }`. A rejection whose `name` is `"QuotaExceededError"` but whose `message` getter throws therefore loses its name, and `#rejected` (`persister.ts:1074`) retries it instead of stopping at once with `'quota-exceeded'` (N47).

**Reproduced on `main`** (probe): `failureOf({ name: "QuotaExceededError", get message() { throw … } })` is `{"name":"Error","message":"Error"}`; a persister whose store's first `write` rejects with that value records no stop after the rejection and writes again at 1000 ms (two write calls, no stop).

**Reach.** Unreachable with IndexedDB, whose rejections are `DOMException`s with readable fields (pinned by `packages/tscache/test/persist-store-conformance.test.ts:387-460`); reachable through an injected store (the `PersisterOptions` test seam) or an adapter that wraps errors.

**The change.** Read each field in its own `try`:

- `name`: the value when it is a string; `"Error"` when the read throws or the value is not a string.
- `message`: the value when it is a string; `"Error"` when the read throws; otherwise `String(error)` in a `try`, falling back to `"Error"`, as today.

When the `message` read throws, the message is `"Error"`, not `String(error)`: `persist-hosted.test.ts:852` and `:885-915` expect `{ name: "Error", message: "Error" }` for the "throwing getter" value (`unreadable`, `persist-test-helpers.ts:165-177`), and `String` of a plain object would give `"[object Object]"`. The revoked proxy and the null-prototype object give `{ Error, Error }` as today. State added: none. The TSDoc's last sentence (`:8-10`) becomes "A field it cannot read becomes `"Error"`."

### 4. Residual 3: `open()` after `close()` with a held read

**Where.** `persister.ts`, `open` (`:229-265`): a tracked cache returns `known.opened` (`:230-231`) before the `#closed` check (`:238`). After `close()` has settled, an `open` of a cache whose read is still held returns that load's promise, which settles only when the load ends, at the load's deadline at the latest.

**Reproduced on `main`** (probe): read gated, `open`, `await close()`, `open` again: pending after a tick, resolved at 5000 ms. An unknown id after `close()` rejects with `UnknownCacheError` (`no cache with id "nope"`).

**Reach.** Unreachable: nothing under `src/` calls `Persister.close()` (pinned by `rpc-persist.test.ts:470-499`).

**The change.** In `open`, `if (known !== undefined) return this.#closed ? Promise.resolve() : known.opened;`. Unknown-id validation (`:233-237`) is unchanged, since a known cache returns before it either way; an untracked cache after `close()` resolves at once as today (`:238`). State added: none. §4.10.6 Close (`docs/architecture.md:2094`): delete "One exception: an `open` of a cache whose load was still pending at `close()` returns that load's promise, so it resolves when the load ends, at the load's deadline at the latest." The sentence before it then holds without exception.

Not changed (see Decision concerns, D3): an `open` promise taken before `close()` still settles at the load's deadline, and the load timer still reports its stop after `close()`.

### 5. The event-order oracle (`persist-orders.ts`)

The step changes who settles a removal at a stop, so the oracle changes with it. All changes are to `check` (`:598-1124`) and the counter.

- **New helper `pendingAt(x, at)`:** removal `x` was made before point `at`, had not answered by it, and was not made durable before it by a successful write of its cache started after it or by a `clearAll` that emptied the disk after it. **`pendingAtStop(id)`:** some removal of `id` is `pendingAt` its stop. (Without the durable exclusion, a removal that a clear made durable just before a failed opening's stop, but which had not yet answered, is misread as pending: the scratch run hit it at "clearAll openB invB [opener absent] [opener throw]".)
- **`queuedBefore`** (`:681-689`, the acceptance list's note): `!loadStop(id)` becomes `!deferredStop(id) || pendingAtStop(id)`. A running cache stopped by a failed opening with no removal pending has its cleanup deferred, not queued; one with a removal pending has it queued at the stop.
- **Both `deferredAt` copies** (`:723-738`, `:1058-1073`) add `!pendingAtStop(id)`: such a stop's cleanup is not deferred. Without this the 113 A check "a deferred cleanup opened no store" fails on the fixed code (scratch run: 9 orders each for first events A and B, shortest "openA [opener fail] clearA [opener fail] clearA").
- **N58 durability, `openFailed`** (`:963-970`): drop the first disjunct, `(stop.seq > made(r) && failedBetween(-1, stop.seq))`. It is the 131 acceptance: a removal made before a stop at a failed opening. A removal whose cleanup's own opening fails or hangs is still accepted by the other two disjuncts.
- **N58 durability, `noCleanup`** (`:1002-1011`): add `made(r) > stop.seq && !pendingAtStop(id)`. It now accepts only a removal made after a stop that queued nothing because no removal was pending (D2).
- **New property, "131 A: a removal pending at its cache's stop waits for the cleanup".** For each removal `r` that is `pendingAt` its cache's stop, with no persister `clearAll` pending at the stop and no failed `clearAll` settled before the answer: the answer comes after a write of the cache, or a store `clearAll`, that started after the stop and settled before the answer; or after an opening that failed (or found no database) settled after the stop; or at least `T` after the stop. This is the property that tells A1 from A2 (below); N58 alone cannot, because a hung opening is accepted by `abandoned`.
- **The counter.** `open131` (`:170-171`, the branch at `:1035-1044`, `Explored.open131` at `:1137`, `explore` at `:1295`) becomes `reached131`: orders in which a removal was `pendingAtStop` at a stop with no `clearAll` pending.

**The pinned assertion that flips** (record it in the review file of the code commit as changed by user decision 131 A, not weakened): `persist-orders.ts:1358-1363`,

```ts
// Decision #131 (open): a removal not yet durable when the store's
// opening fails is released by the stop, its records left. Today's
// behaviour, pinned: the properties accept it, and it is reached.
if (!hosted && first !== "clearAll") {
  expect(result.open131).toBeGreaterThan(0);
}
```

and the acceptance it counts, `:1035-1044` with `openFailed`'s first disjunct (`:968`) and the unnarrowed `noCleanup` (`:1006-1011`). After the change the properties reject that behaviour, and the assertion becomes `expect(result.reached131).toBeGreaterThan(0)` (the case is still reached, now under the new property), with the comment stating 131 A.

**Validation in a scratch copy** (bound 3; `persister-event-orders.test.ts` and `persist-hosted-event-orders.test.ts`, three tests each):

| Code                                        | Oracle as planned                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`                                      | 5 of 6 tests fail. Persister, first event A and B: N58 in 12 orders each (shortest "openA [opener fail] clearA"), the new property in 23 each (shortest "openA [opener absent] clearA"); first event clearAll fails the new property too. Hosted, A and B: N58 in 4 orders each ("openA [import hold] clearA ok <import> [opener fail]"), the new property in 5 each |
| A2 (the change for `"deferred"` stops only) | 5 of 6 fail, all on the new property, all hung openings: persister 18 orders for each of first events A and B (shortest "openB [opener hold] invB invB") and 6 for clearAll; hosted 3 for each of A and B                                                                                                                                                            |
| A1 (the change as recommended)              | 6 of 6 pass                                                                                                                                                                                                                                                                                                                                                          |
| A1 with residual 1's buffering              | first draft failed the hosted file once ("openA [import odd] clearAll clearA [opener ok] [clearAll ok]": the held removal was settled by the whole-store clear, which the first draft did not count); with the store `clearAll` counted, all 20 persist files and the RPC file pass (305 tests), plus the probes                                                     |

The oracle changes alone on `main` therefore make the event-order tests fail first, as the step requires. Bound 5 was not run (a heavy job; the brief measures nothing heavy). The implementer runs `TSCACHE_EVENT_ORDERS=5` on both files under the heavy-job lock once the code lands, and proves the new property by mutation as step 132 did for R6-5: re-apply A2 by hand, show the property fails at bound 4 or 5, revert, and record `git diff packages/tscache/src/` empty.

## Contract tests (for Codex)

Every test uses fake timers and no wall clock (`docs/testing.md`): `fakeTime()`, `tick`, `finish`, `tracked` and the `MemoryStore` gates of `test/persist-harness.ts`, `test/persist-memory-store.ts` and `test/persist-test-helpers.ts`. "Fails on `main`" names the assertion that fails today and why.

### C1. `test/persister-deferred-cleanup.test.ts`: a removal pending when the store fails to open (user decision 131 A)

New `describe`, after "the deferred cleanup across the failure paths". Setup for each: `harness()`, `h.engine.cache(config())`, `h.store.seed("persist", fixture({}, [0, 4]))`, an opening held by `deferred<MemoryStore>()` through `h.openStore.mockReturnValueOnce(opening.promise)`, `const loading = h.persister.open("persist")`, `await tick()`, then a removal through `durably(h.persister, "persist", () => h.engine.invalidate("persist", { start: 0, end: 0 }))`, wrapped in `tracked`.

1. **The cleanup deletes the records, and the removal waits for it.** `const cleanup = h.store.gate("write")`; `opening.reject(new DOMException("open failed", "UnknownError"))`; `await finish(loading)`; `await tick()`. Expect `h.stopped` to be one `'unavailable'` stop with that error; `writes(h.store)` to have length 1 (the cleanup's write, held by the gate; the store logs a call when it starts); `removal.done` false; `h.openStore.mock.calls` to have length 2, the last `[{ ifExists: true }]`. Then `cleanup.release()`, `await finish(removal.promise)`; expect `writes(h.store)` to match `[{ cacheId: "persist", settled: true, plan: { strict: true, deletePages: allPages, putPages: [], putCache: null } }]` and the records to be empty. A second `invalidate` through `durably` then answers after one `tick()` with no new write (one cleanup at most). Fails on `main`: `writes(h.store)` is empty, `removal.done` is already true and the opener was called once.
2. **The cleanup's own opening fails: the records stay.** The second opener call returns a second held opening. After the stop, expect `removal.done` false and `openStore` called twice; reject the second opening; then the removal answers, no write was made and the records equal the fixture. Fails on `main`: the removal has answered before any second opener call, and there is none.
3. **The cleanup's opening hangs: the removal answers at the cleanup's deadline.** The second opener call returns a promise that never settles. After the stop, `await tick(4999)`: `removal.done` false; `await tick(1)`: true; the records equal the fixture. Fails on `main`: done right after the stop.
4. **Another cache removed by `onStopped` during the failed opening's stops** (the persister's shape of residual 1). Caches A and B (`config({ id })`), both seeded and both opened on the one held opening; `harness({ onStopped })` where the callback, on A's stop only, calls `durably(h.persister, "B", () => h.engine.invalidate("B", all))`. Gate B's cleanup write; reject the opening. Expect B's removal pending until the gate is released, then answered, B's records empty, and A's records still stored (A had no removal; its cleanup stays deferred). Fails on `main`: B's removal answers at once with no write.
5. **The hung opening (A1; D1).** No rejection: `await tick(5000)` reaches the flush's deadline. Expect one `'unavailable'` stop and `removal.done` false. (a) `opening.resolve(h.store)` at 5100 ms: the cleanup writes, the removal answers, the records are empty. (b) The opening never settles: `removal.done` false at 9999 ms, true at 10000 ms; the records stay. Fails on `main`: `removal.done` is true at 5000 ms, and in (a) no write ever follows.
6. **Unchanged with a `clearAll` pending at the stop.** No new test: the R5-1 orders G and S (`persister-deferred-cleanup.test.ts:370` on) must still pass, the removal settling with the clear and no cleanup write of its own.

The existing test "is armed for a cache whose load a removal abandoned before the opening failed" (`:278-301`) passes unchanged on the fixed code (scratch run): its one strict write is now the cleanup queued at the stop rather than at the second removal. Its title becomes inaccurate; retitle it ("… queues the cleanup at the stop: a later removal writes nothing") with its assertions unchanged, and record the retitle.

### C2. `test/persist-orders.ts`: the oracle and the flipped pin

The changes of Design section 5, in this order: `pendingAt` and `pendingAtStop`; `queuedBefore`; both `deferredAt` copies; `openFailed`'s first disjunct removed; `noCleanup` narrowed; the new property; `open131` renamed `reached131` with its counting condition and the flipped assertion at `:1358-1363` (`reached131 > 0` for the persister harness, first event A or B). Update the file's header comment (`:24-30`) to name user decision 131 A among the rules. Fails on `main`: five of the six event-order tests (the table above).

### C3. `test/persist-hosted.test.ts`: the drain reports its stops after its calls (residual 1)

New `describe` beside "lazily loaded persistence". Use a `HostedPersistence` built as in the probe: a held chunk, a `MemoryStore` seeding A and B, `onStopped` recording the order and, on A's stop only, calling `persistence.durably("B", () => engine.invalidate("B", all))` (tracked); `engine.cache` for A and B; `void persistence.open("A")`, `void persistence.open("B")`; gate the store's `write`; reject the chunk; `await vi.advanceTimersByTimeAsync(0)`.

1. **The removal waits for B's cleanup.** Expect stops `["A", "B"]`; the removal pending while the gate holds; after `release`, the removal answered, one strict write for B, B's records empty. Fails on `main`: the removal is done in the drain's turn, with no write.
2. **A throwing listener rejects nothing and drops no report.** `onStopped` throws on A's stop. Expect `open("A")` and `open("B")` both to resolve and both stops reported, in order. Fails on `main`: `open("A")` rejects with the listener's error.
3. **A stop after the failure is reported in its own call.** After the drain, `open("C")` reports C's stop before `open` returns (synchronously). Passes on `main`; pins that the buffer exists only during the drain.

The guard tests at `rpc-persist.test.ts:433-468` stay as they are: they pin that the shipped worker cannot reach the case.

### C4. `test/persister-quota.test.ts`: a quota rejection with an unreadable message (residual 2)

1. **Stops at once.** `opened()`; replace `h.store.write` with a wrapper whose first call rejects with `{ name: "QuotaExceededError", get message() { throw new Error("getter"); } }` and later calls delegate; `h.engine.invalidate("persist", { start: 0, end: 0 })`; `await tick()`. Expect `h.stopped` to equal `[{ cacheId: "persist", reason: "quota-exceeded", error: { name: "QuotaExceededError", message: "Error" } }]` before 1000 ms, and the next write to be the strict cleanup. Fails on `main`: nothing is stopped and the write is retried at 1000 ms.
2. **`failureOf`, one field at a time** (a table test): a readable name with a throwing `message` gives that name and `"Error"`; a throwing `name` getter with a readable message gives `"Error"` and that message; each `unreadable` kind gives `{ name: "Error", message: "Error" }`; a non-string `message` on an `Error` still gives `String(error)`. The first two fail on `main` (both give `{ Error, Error }`).

### C5. `test/persister-queue.test.ts`, "close (§4.10.6)": `open()` after `close()` (residual 3)

1. **Resolves at once, a held read included.** `harness()`, `h.engine.cache(config())`, `const gate = h.store.gate("read")`, `void h.persister.open("persist")`, `await gate.entered`, `await finish(h.persister.close())`; `const again = tracked(h.persister.open("persist"))`, `await tick()`: `again.done` true; no store call after the `close`. Fails on `main`: pending until 5000 ms.
2. **An unknown id still rejects.** After `close()`, `open("nope")` rejects with `UnknownCacheError`. Passes on `main`; pins the kept validation.

The guard test at `rpc-persist.test.ts:470-499` ("no hosting calls `Persister.close()`") stays.

### Which tests fail on `main`

C1.1 to C1.5, C2 (five of six event-order tests), C3.1, C3.2, C4.1, C4.2's first two rows and C5.1. C1.6, C3.3 and C5.2 pass on `main` and pin what must not change.

## Contract-test changes

Both by user decisions 131 A and 156 A1; Codex made them with the contract tests, and no assertion was weakened.

- **The flipped pin**, `packages/tscache/test/persist-orders.ts` (the event-order oracle). Old: the counter `open131` counted orders in which a removal not yet durable was released by a stop at a failed opening with its records left, the N58 property accepted that case (`openFailed`'s first disjunct and the unnarrowed `noCleanup`), and the test asserted `expect(result.open131).toBeGreaterThan(0)` ("today's behaviour, pinned"). New: that acceptance is gone, the new property "131 A: a removal pending at its cache's stop waits for the cleanup" rejects the old behaviour, and the counter is `reached131`, asserted `expect(result.reached131).toBeGreaterThan(0)`: the case is still reached, now under the property that forbids what the old pin accepted. Why: the old pin recorded behaviour the user has since decided against (131 A); keeping it would assert the defect.
- **The retitle**, `packages/tscache/test/persister-deferred-cleanup.test.ts`. Old title: "is armed for a cache whose load a removal abandoned before the opening failed". New: "queues the cleanup at the stop when a removal abandoned the load: a later removal writes nothing". Assertions unchanged: its one strict write is now the cleanup queued at the stop rather than at the second removal, so the old title no longer described it.

## Decision concerns

- **D1. How far 131 A reaches (open; recommended A1).** The decision's case names a store opening that fails. The same release of a removal, with the records left, happens when the opening hangs until the removal's flush deadline (Design section 1). (A1, recommended) Any stop of a cache holding a removal not yet durable queues its cleanup, a failed `clearAll` and a pending `clearAll` excepted: the decision's own wording ("a cache with a removal not yet saved queues its cleanup when it stops"), one rule in one place, and §4.10.1's "the deletion that follows the stop" then holds in both cases. Con: on a hung opening the removal waits one more deadline (about 10 s in all, within the documented bound), and the cleanup deletes only if the opening comes back within it. (A2) Only stops at a failed opening. Pro: the narrowest reading. Con: the hung case keeps releasing the removal with no deletion, ever, in that worker, and the oracle needs a second, permanent exception. The plan is written for A1; A2 drops C1.5 and part of the new property.
- **D2. An adjacent gap 131 A does not close (open; recommended a follow-up step).** A stop with no store open that did not end the load and holds no pending removal (an addition's flush reaching its deadline while the opening hangs) has no cleanup at all, so a later removal of the cache answers at once and deletes nothing (the oracle's `noCleanup`). §4.10.6 specifies it ("when a store is open"), so it is not a defect of `main`. Options: (a) leave it, documented; (b) treat that stop as a load's stop: its cleanup is deferred to the first later removal, which opens a store that exists, as 113 A does. Recommended: (b) as its own small step after 144, with its own contract test, so 144 stays inside the decision.
- **D3. `close()` and loads still pending (noted; no change recommended).** After residual 3's fix, an `open` promise taken before `close()` still settles at the load's deadline, and the load timer then reports `persistStopped` after the persister has closed. Nothing under `src/` closes a persister. Changing it (clearing load timers and resolving pending opens in `close()`) is outside the residual; raise it only when a hosting starts closing persisters.
- **Taken in this plan, within the residuals' scope:** residual 1's reports ignore a listener's failure, as the persister's do (C3.2); residual 2 reports an unreadable message as `"Error"` rather than `String(error)`, to keep the pinned `{ Error, Error }` of the "throwing getter" value.

## Acceptance list check

- None of the three residuals is fixed on `main`; each was reproduced (above).
- Residual 1's reach is as stated. The persister has the same shape (`#openFailed` reports A before it stops B); decision 131 A fixes that one (C1.4).
- Residual 2's fix, "read `name` and `message` in separate `try` blocks", is right, with one detail: an unreadable `message` must stay `"Error"` (Design section 3).
- The `queuedBefore` note is right, and after 131 A needs the `pendingAtStop` exception as well (Design section 5).

## Implementation

Codex's contract tests C1-C5 (five files, uncommitted on `1211f615`) failed 17 tests and passed 306 on the plan's source (`bunx vitest run packages/tscache/test/persist packages/tscache/test/persister packages/tscache/test/rpc-persist`, the three source files set back to `1211f615` for the run); with the code below all 323 pass. They land in the code's commit, `fc860712`.

- **#131 A with #156 A1** (`persister.ts`, `#stop`). One condition before the existing branch, as planned: a stop with `cleanup !== false`, `removals > durable` and no `clearAll` pending queues the cleanup at once, store open or not; the cleanup job opens a store that exists (`#attemptCleanup`, unchanged), and `durable()` waits for it. The `Cleanup` type, `Tracked.deferred` and `#stop`'s TSDoc name the rule. The plan's `cache.deferred = false; cache.absorbable = false;` were left out (commit `f4dffb9b`): only a stopped cache sets either flag, and `#stop` runs once per cache, so both are still false there. Tests: C1.1-C1.5 (`persister-deferred-cleanup.test.ts`, "a removal pending when its cache stops"), C2 (the oracle and its new property), and C1.6's existing R5-1 orders, unchanged.
- **Residual 1** (`hosted.ts`). One field, `#reports`, defined only while `#settle` runs the waiting calls: `#stopUnloaded` pushes its event there during the drain and reports at once otherwise; a `finally` after the drain reports the buffer in order. Every report goes through `#report`, which ignores a listener's failure, as the persister's does (the in-scope choice in the decisions log). Tests: C3.1-C3.3 (`persist-hosted.test.ts`, "a failed chunk reports stops after draining its waiting calls").
- **Residual 2** (`failure.ts`). Each field is read through its own `try` (one small helper since `f4dffb9b`); an unreadable field reads as `"Error"`, so a readable name survives an unreadable message, and an unreadable message stays `"Error"` rather than `String(error)` (the in-scope choice). Tests: C4.1-C4.2 (`persister-quota.test.ts`).
- **Residual 3** (`persister.ts`, `open`). A tracked cache returns `Promise.resolve()` once `#closed`, else its `opened`; unknown-id validation is unchanged. Tests: C5.1-C5.2 (`persister-queue.test.ts`, "close (§4.10.6)").
- **Mutation check of the new property** (the plan's validation step). With `cleanup !== false` replaced by `cleanup === "deferred"` (A2: failed openings only), at bound 3, 7 tests fail: all five event-order tests on "131 A: a removal pending at its cache's stop waits for the cleanup", and C1.5's two hung-opening tests. Reverted by copying the file back; `git diff packages/tscache/src/` was then the implementation only.

### Docs (commit `2911efbd`)

- **§4.10.6 Stopping.** Old: "and, when a store is open and the stop did not end the cache's load, one _cleanup_ job follows: …". New: "and, when a store is open and the stop did not end the cache's load, or when the cache holds a removal not yet durable and no `clearAll` is pending, one _cleanup_ job follows: …". Added before "A stop that ends the load": "A stop never defers the cleanup of a cache holding a removal not yet durable: a removal that abandoned the load before the store failed to open, or whose flush reached its deadline while the opening hung, has its cleanup queued at the stop, which opens a store that exists when none is open, and its call waits for it, within one deadline after the stop (user decisions 131 A, 2026-11-25, and 156 A1, 2026-11-26, amending N59)."; "A stop that ends the load" became "Otherwise, a stop that ends the load".
- **§4.10.6 Close.** Removed: "One exception: an `open` of a cache whose load was still pending at `close()` returns that load's promise, so it resolves when the load ends, at the load's deadline at the latest."
- **§4.10.1, What can outlive a removal.** Old: "Only a disk that refuses every write: when the removal's write has not landed by its deadline and the deletion that follows the stop fails or times out too, …". New: "Only a disk that refuses every write or cannot be opened: when the removal's write has not landed by its deadline, or the store failed to open first, and the deletion that follows the stop fails or times out too, …". The optional addition to "When calls wait for the disk" was not made: that sentence is true as written.
- **§4.10.8**, after "and the call answers once it settled (user decision 123 A, 2026-11-21).": "The stops of the calls that waited are reported once they have all run, in arrival order, so a removal made when a stop is reported finds its cache stopped and waits for its cleanup; a listener's failure is ignored, as the persister ignores it (step 144)." `hosted.ts`'s module comment says the same.
- **`site/guides/persistence.md`**, after "… and its call resolves once the deletion has settled, within about five seconds.": "A removal still waiting for the database when it fails to open, or when it does not open in time, deletes them the same way at once, and its call resolves once that deletion has settled."
- **N59**: a new section, "Amendment, 2026-11-25 (user decisions 131 A and 156 A1)". Its §8 row summary is unchanged.
- **`docs/releases/0.3.0.md`**, Compatibility: one bullet, such a removal now deletes the records and can take up to one more deadline.

### Size (stopped here, as the brief requires)

`bun run build`, then `bun run size` (brotli; exact bytes from `measureEntry` in `scripts/size-measure.ts`). `budgets.json` is not edited.

| Entry                  | `1211f615` (plan) | `fc860712` (code) | `f4dffb9b` (shrunk) |   Budget |                  |
| ---------------------- | ----------------: | ----------------: | ------------------: | -------: | ---------------- |
| `index`                |           5 858 B |           5 858 B |             5 858 B |  5 952 B | ok               |
| `index (lazy)`         |          18 409 B |          18 409 B |            18 409 B | 18 576 B | ok               |
| `index (lazy, nested)` |           5 997 B |           6 036 B |         **6 026 B** |  6 000 B | **over by 26 B** |
| `worker`               |          20 118 B |          20 166 B |            20 173 B | 20 640 B | ok               |
| `worker (lazy)`        |           5 929 B |           5 963 B |             5 949 B |  6 448 B | ok               |

`index (lazy, nested)` is the persist chunk (`persist/lazy.ts`: the persister, `failureOf`, `clearDisk` and the IndexedDB adapter) that the in-process hosting loads with `import()`: before this step it had 3 B of headroom, and the decision's code alone exceeds it. The commit message of `f4dffb9b` says the chunk went "from 6031" bytes; the measured figure for `fc860712` is 6 036 B, as in the table (history is not rewritten). Further cuts would touch code outside the step. The options are the director's: raise `index:lazy:nested` under the repository's raise rule (`docs/benchmarking.md`), or ask for a shrink elsewhere in the chunk.

### Event orders at bound 5 (stopped here: a contract test looks wrong)

`~/code/tscache-reports/bin/heavy-run.sh "144 child: bound 5" env TSCACHE_EVENT_ORDERS=5 bunx vitest run packages/tscache/test/persister-event-orders.test.ts packages/tscache/test/persist-hosted-event-orders.test.ts` on `f4dffb9b`: exit 1 in 479 s; the hosted file passes (3 of 3), the persister file fails "starting with openA" and "starting with openB" (2 orders each), "starting with clearAll" passes. Both failures break one rule, "N58, §4.10.6 Durability: a removal answered with its records left":

- `openA [opener fail] clearA [opener hold] next ok <opener > clearA (end)` (choices `1,1,0,3,5,3,0`, removal A at 5);
- `openB [opener fail] invB [opener hold] next ok <opener > invB (end)` (choices `1,2,0,3,5,3,1`, removal B at 5).

A replay of each order (a scratch copy of `persist-orders.ts` with `runOrder` exported, deleted afterwards) shows what happens: the first removal is made while the load waits for the opening (seq 3), the opening fails (seq 6) and the stop (seq 8) queues the cleanup under 131 A; the cleanup's own opening (`ifExists`, seq 9) hangs, so the cleanup reaches its deadline and the first removal answers at 1500 ms with the records left, which the oracle accepts (`openFailed`, an opening hung past the deadline). The opening then resolves, and the second removal answers at once: the stop's one cleanup is spent, so it waits for nothing (§4.10.6 Stopping: "One cleanup at most: later removals of the stopped cache wait for nothing"). The code does what the specification says.

The oracle's `spent` rule (`persist-orders.ts`, "one cleanup at most") counts only an earlier accepted removal made after the stop (`stoppedAt(id, made(x))`), which was the only way to spend a cleanup under 113 A. Under 131 A, a removal made before the stop and pending at it waits for the same cleanup, and the rule misses it. A one-line widening fixes both orders in the replay, with no other rule then broken:

```ts
const spent = accepted.some(
  (x) =>
    x.cacheId === id &&
    (stoppedAt(id, made(x)) || (stop !== undefined && pendingAt(x, stop))) &&
    (x.end?.seq ?? Infinity) < made(r),
);
```

It only widens what the oracle accepts, and every other order at bound 5 already passed, so the run needs no repeat to show this change alone settles it; a confirming bound-5 run after it lands is still advisable. It is a change to Codex's contract test, so it is not made here; the brief says to stop and report. `bun run ci` was not run: it would fail on the size budget, and the oracle change must land first.

## Resolution of the two stops

### Stop 2, the oracle at bound 5: an oracle correction (commit `8b7a8e3e`)

Under user decision 161 A, Codex, the contract-test author, checked the two flagged orders against §4.10.6 ("one cleanup at most": later removals of the stopped cache wait for nothing) and #156 A1 independently, without the director's conclusion. It agreed that both are oracle false positives and that the persister follows §4.10.6, and it made the change in `persist-orders.ts`: `spent` also counts an earlier removal pending at the stop, with a comment citing #156 A1. It replayed both orders red before the change and green after. The two orders:

- `openA [opener fail] clearA [opener hold] next ok <opener > clearA (end)` (choices `1,1,0,3,5,3,0`);
- `openB [opener fail] invB [opener hold] next ok <opener > invB (end)` (choices `1,2,0,3,5,3,1`).

It is a correction for the case #156 A1 introduced, not a weakening: the rule still requires the one cleanup to have been spent by an earlier removal of the same cache that ended before the later removal was made, and before #131 A a removal pending at the stop could not wait for the stop's cleanup. The change is the expression shown under "Event orders at bound 5", as Biome formats it; it lands alone, test-only.

### Stop 1, the size budget: raised by the repository's rule (commit `d98fffdf`)

Under director decision 162 A, `index:lazy:nested` in `packages/tscache/bench/budgets.json` is raised by `budgetFor` (`scripts/size-budget.ts`: measured plus max(512 B, 3 %), rounded up to 16 B), in its own commit. Exact brotli bytes from `measureEntry` (`scripts/size-measure.ts`) after `bun run build` at `8b7a8e3e`:

| Entry                  | Measured |     Old budget |  New budget |
| ---------------------- | -------: | -------------: | ----------: |
| `index`                |  5 858 B |        5 952 B |   unchanged |
| `index (lazy)`         | 18 409 B |       18 576 B |   unchanged |
| `index (lazy, nested)` |  6 026 B | 6 000 B (over) | **6 544 B** |
| `worker`               | 20 173 B |       20 640 B |   unchanged |
| `worker (lazy)`        |  5 949 B |        6 448 B |   unchanged |
| `engine`               | 15 618 B |       16 016 B |   unchanged |
| `fetcher`              |    178 B |          656 B |   unchanged |
| `grid`                 |  3 725 B |        4 240 B |   unchanged |
| `vite`                 |  1 266 B |        1 488 B |   unchanged |

No other entry was over its budget. `bun run size` then passes. Per #162 A, whichever of steps 135 and 144 merges second re-measures and keeps the larger rule-derived budget (step 135 measured 6,085 B there, for 6,608 B).

## Pre-review 1 and security lane 1

Head `6ffa19a0`. Pre-review 1 (Claude Fable 5.2) and security lane 1 found no P0 or P1. Both verdicts: merge after fixes. Every finding is fixed except the size-red commits, which need a history rewrite and are left for the user.

### Pre-review 1

**[P2] §4.10.6 Open still says the cleanup of every cache waits for a removal.** Fixed in `761529cc`. The Open rule disagreed with Stopping for #131's own case. Before: "every tracked cache and every persisted cache opened later stop with `'unavailable'`; their cleanup waits for a removal (Failures, below), since no store is open." After: "…; their cleanup waits for a removal (Failures, below), since no store is open, unless the cache holds a removal not yet durable: its cleanup is then queued at the stop (Stopping, below; user decisions 131 A and 156 A1)."

**[P2] `Tracked.deferred` TSDoc says "never set" where the code sets it.** Fixed in `761529cc`, comments only. With a `clearAll` pending, a stop of a cache holding a removal not yet durable takes the `else` branch and sets `deferred`; the clear settles the removal (R5-1). Before: "Never set for a cache that held a removal not yet durable at the stop (user decision 131 A)." After: "Never set for a cache that held a removal not yet durable at the stop (user decision 131 A), unless a clearAll was pending then: the clear settles that removal (round 5, R5-1)." The comment in `#attemptCleanup`, before: "A deferred cleanup may find no store open: it opens one that exists (user decision 113 A)." After: "A deferred cleanup, or one queued at the stop for a removal not yet durable, may find no store open: it opens one that exists (user decisions 113 A and 131 A)."

**[nit] Five commits are red on the size budget.** Not fixed here. `fc860712`, `2911efbd`, `f4dffb9b`, `f4375adc` and `8b7a8e3e` measure `index (lazy, nested)` at 6,036 B, then 6,026 B, against the 6,000 B budget that `d98fffdf` raises. Making every commit green means moving `d98fffdf` ahead of `fc860712`, which keeps #162 A's raise in its own commit. That is a history rewrite, so it is a fold for Anish at settle; the director puts the budget commit first in the fold commands (user, 2026-11-26). The commits this round adds are each green on their own.

**Note: a listener that throws from an `open()` made after the chunk failed** (`hosted.ts:297-298`) was untested. Added in `e3152a36`: the open does not throw, the stop is reported and the open answers. Making `#report` rethrow for that cache fails the test.

**Note: `docs/review-checklist.md` §12** (the quota and failures item) still states the rule from before #131 A. The checklist is a Never path, so it is not changed here: it needs its own `chore/` step, which the user agreed to on 2026-11-26 and merges.

**Decision concern: a hung opening that rejects after the flush deadline.** The stop's cleanup joins that opening, fails with it and makes no `ifExists` attempt of its own. This is within §4.10.6 ("an opening that fails fails the cleanup"; "one cleanup at most") and #156 A1's stated cost, and the oracle accepts it. It is in the family of #157 B and #164 A, both in step 153's scope; no change here.

### Security lane 1

**[P2] A slow but healthy opening: the removal is answered, nothing is deleted, and the persister then uses the store.** Documented, not changed: user decision 164 A (2026-11-26) moves a deletion at the moment a late opening resolves to step 153, beside #157 B, with its own contract test. Until then the docs name the case (`761529cc`). §4.10.1, before: "Only a disk that refuses every write or cannot be opened: when the removal's write has not landed by its deadline, or the store failed to open first, and the deletion that follows the stop fails or times out too, the records written before the removal stay, and a later session that can read them loads them." After: "Only a disk that refuses every write, cannot be opened, or opens too slowly: … the records written before the removal stay, and a later session that can read them loads them. That includes a slow opening: one that hangs past the deletion's deadline and then succeeds. The removal has answered by then, the worker's other caches use the store, and the removed cache's records stay until a `clearAll` empties the store, since later removals of the stopped cache write nothing; a later session loads them meanwhile (user decision 164 A moves a deletion to the moment such an opening resolves; step 153)." The persistence guide, before: "When the deletion fails as well, the records stay. Later removals write nothing." After: "When the deletion fails as well, the records stay. So do they when the database opens only after the deletion's deadline: the removal has answered, and the records stay until a `clearAll` empties the database, since later removals write nothing; the next session loads them meanwhile."

**[P2] "About 10 s in all" understates the wait of a removal held for the chunk.** Fixed in `761529cc`. The lane measured 14,999 ms: the chunk loads at 4,999 ms, then the opening hangs through the flush deadline and the cleanup's. This is within the checklist's bound and the oracle's `3 * T` hosted limit; only the wording was wrong. §4.10.1, before: "On a failing disk such a call therefore takes at most about 10 s, and it never rejects." After: "On a failing disk such a call therefore takes at most about 10 s, or up to about 15 s when it also waited for the persistence code to load (the import has its own `timeoutMs`, §4.10.8), and it never rejects." The 0.3.0 release note, before: "(about 10 s in all on a failing disk)". After: "(about 10 s in all on a failing disk, or up to about 15 s when the removal also waited for the persistence code to load)".

**[P2] Oracle: `queuedBefore` counts a removal pending at the stop even when a `clearAll` was pending at that stop.** Fixed in `d09188eb`, test-only. Codex, as contract-test author, made the change after checking it against §4.10.6. A removal pending at the stop counts as queued cleanup only when no `clearAll` was pending at the stop (`queuedAtStop`, used by `queuedBefore`, the barrier's `deferredAt` and the 113 A check), and a failed `clearAll` excuses such a removal only when its barrier began before the stop. Both make the oracle stricter. `queuedBefore` and the failed-clear excuse only narrow. The barrier's `deferredAt` is unchanged in effect, because a clear pending at the stop already fails its `clears` clause. The 113 A check's `deferredAt` gates a failure, so widening it is stricter too.

**Decision concern: 156 A1 and a late opening.** Answered by user decision 164 A: step 153 adds the deletion when the late opening resolves.

The full before-and-after list is also in the director's `run/pr-144-spec-text.md`, under "Spec text aligned with #131 A and #156 A1", for the user's review at merge (approved 2026-11-26).

### Verification after these fixes (head `e3152a36`)

- `bunx tsc -p packages/tscache --noEmit`: exit 0 before each commit.
- `bunx vitest run` on the 19 persist, persister, hosted and rpc-persist files except the hosted event orders: 321 passed; `persist-hosted-event-orders.test.ts` with `--testTimeout=60000`: 3 passed.
- `bun scripts/test-clocks.ts`: 221 files clean.
- Bound 5 through `heavy-run.sh`: `TSCACHE_EVENT_ORDERS=5` on `persister-event-orders.test.ts`, 3 passed in 176 s, exit 0; on `persist-hosted-event-orders.test.ts` with `--testTimeout=60000`, 3 passed in 343 s, exit 0.

## Codex round 1

Head `3895f1d7`, `.reviews/step-144/round-1.md`: two P1 and three P2. Verdict: merge after fixes. The director's check (`~/code/tscache-reports/reviews/step-144/check-1.md`) found all five valid, R1-1 at a lower severity. No file under `packages/tscache/src/` changes.

| Finding                                                                             | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Commit     |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **R1-1 [P1] Cleanup can start a deletion after its deadline**                       | Valid as P2, docs only. `#attemptCleanup` checks only that its job is still current, so when the opening's continuation runs at the deadline instant, ahead of the writer's overdue timer, the strict deletion is still issued; the removal still answers when the timer runs, within the two-deadline bound. The same tie exists on `main` for every job, and the extra deletion is the one user decision 164 A schedules for step 153 ("Step 144 stays as decided and documents the case until 153 lands"). A deadline guard here would remove exactly that deletion. | Docs say "after the deletion has given up at its deadline", and that at the deadline itself the order of the opening and the writer's timer decides: §4.10.1, the persistence guide and the 0.3.0 note. Note for step 153: its 164 A contract test should delete in both orders, opening before the writer's timer and after it.                                                                                                                                                                        | `a1c5b2a4` |
| **R1-2 [P1] The drain tests leave queued `clearAll` ordering unpinned**             | Valid, P1 (§10: a specified behaviour with no test). The runtime effect of the regression is one extra strict write of B.                                                                                                                                                                                                                                                                                                                                                                                                                                               | New test in `persist-hosted.test.ts`: opens of A and B, a held op on A, then `clearAll` with the clear gated; A's stop listener removes B; the chunk rejects. The store log is only `["clearAll"]` and the removal waits for the gate. On check-1's injected regression (stops reported once every waiting open has run, a scratch copy swapped in by a resolve alias, not committed) it fails with `expected [ 'write', 'clearAll' ] to deeply equal [ 'clearAll' ]`; on the branch all 46 tests pass. | `6970527e` |
| **R1-3 [P2] The Open rule omits the pending `clearAll` exception**                  | Valid. With a `clearAll` pending, a stop of a cache holding a removal not yet durable defers its cleanup and the clear settles the removal (`persister.ts`, `#stop`; round 5, R5-1).                                                                                                                                                                                                                                                                                                                                                                                    | §4.10.6 Open and Stopping name the exception (before and after below).                                                                                                                                                                                                                                                                                                                                                                                                                                  | `a1c5b2a4` |
| **R1-4 [P2] A late cleanup opening can leave persistence disabled for every cache** | Valid. After a rejected initial opening `#failure` is set, so a later success does not let new caches load.                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §4.10.1: "the worker's other caches use the store unless an earlier opening failed".                                                                                                                                                                                                                                                                                                                                                                                                                    | `a1c5b2a4` |
| **R1-5 [P2] The release note promises deletion when cleanup can fail**              | Valid. The cleanup is one strict write with no retry, its failure ignored; it can also expire. On `main` the removal resolved when the cache's persistence stopped, at the flush deadline when the opening hung.                                                                                                                                                                                                                                                                                                                                                        | The 0.3.0 note describes one strict deletion that resolves once it has settled or given up at its deadline, and that records can survive a failed or expired attempt.                                                                                                                                                                                                                                                                                                                                   | `a1c5b2a4` |

### Spec text changed (exact before and after)

**§4.10.1, What can outlive a removal.** Before: "That includes a slow opening: one that hangs past the deletion's deadline and then succeeds. The removal has answered by then, the worker's other caches use the store, and the removed cache's records stay until a `clearAll` empties the store, …" After: "That includes a slow opening: one that hangs until the deletion has given up at its deadline and then succeeds; at the deadline itself, whether the deletion still runs depends on whether the opening or the writer's timer runs first. The removal has answered by then, the worker's other caches use the store unless an earlier opening failed, and the removed cache's records stay until a `clearAll` empties the store, …"

**§4.10.6, Open.** Before: "…; their cleanup waits for a removal (Failures, below), since no store is open, unless the cache holds a removal not yet durable: its cleanup is then queued at the stop (Stopping, below; user decisions 131 A and 156 A1)." After: "…; their cleanup waits for a removal (Failures, below), since no store is open, unless the cache holds a removal not yet durable and no `clearAll` is pending: its cleanup is then queued at the stop (Stopping, below; user decisions 131 A and 156 A1)."

**§4.10.6, Stopping.** Before: "A stop never defers the cleanup of a cache holding a removal not yet durable: a removal that abandoned the load …" After: "A stop never defers the cleanup of a cache holding a removal not yet durable, unless a `clearAll` is pending, whose clear settles that removal: a removal that abandoned the load …"

**Persistence guide.** Before: "So do they when the database opens only after the deletion's deadline: the removal has answered, …" After: "So do they when the database opens only after the deletion has given up at its deadline (at the deadline itself, whether the deletion still runs depends on whether the opening or the deadline's timer runs first): the removal has answered, …"

**0.3.0 release note.** Before: "… now deletes the cache's records and resolves once that deletion has settled, so it can take up to one more deadline (…). It used to resolve at once and leave the records for the next session to load. When the database opens only after the deletion's deadline, the removal has answered and the records stay until a `clearAll` empties the database, since later removals write nothing; the next session loads them meanwhile." After: "… now runs one strict deletion of the cache's records and resolves once it has settled or given up at its deadline, so it can take up to one more deadline (…). It used to resolve when the cache's persistence stopped and leave the records for the next session to load. When that deletion fails too, or the database opens only after the deletion has given up at its deadline, the removal has answered and the records stay until a `clearAll` empties the database, since later removals write nothing; the next session loads them meanwhile. At the deadline itself, whether the deletion still runs depends on whether the opening or the deadline's timer runs first."

## Codex round 2

Head `a1aff2c1`, `.reviews/step-144/round-2.md`: one P1 and four P2. Verdict: merge after fixes. R1-2, R1-3 and R1-5 are resolved. Each finding was validated against the code before the fix.

| Finding                                                                            | Verdict                                                                                                                                                                                                                                                                                                                                         | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Commit     |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **R2-1 [P1] Callable quota rejections still trigger a retry**                      | Valid, P1 (§12, quota). `failureOf` read fields only when `typeof error === "object"`, so a function named `QuotaExceededError` gave `{ name: "Error", message: "() => undefined" }`, missed the quota rule in `#rejected` and was retried. Codex's two contract tests in `persister-quota.test.ts` failed on `a1aff2c1` (2 failed, 21 passed). | `failureOf` reads `name` and `message` from a function through the same independent guards; it stays total (a revoked proxy of a function throws on access, which the guard catches). TSDoc names the case. Codex's tests are committed unchanged with the fix: 23 of 23 pass, including the single cleanup write and the no-retry check after 10 s. Other callers (`hosted.ts`, the persister's stop and clear paths) now report a function's own `name` instead of `"Error"`. | `a209e792` |
| **R2-2 [P2] R1-1 still limits the cleanup race to the deadline instant**           | Valid. `#attemptCleanup` (and `#attemptClear`) check only `this.#current === job` after awaiting the opening; `#current` changes only when the writer's timer runs `#pump` and processes the expiry. A continuation that runs after the deadline but before that timer still starts the strict deletion.                                        | §4.10.1, the guide and the 0.3.0 note say the opening can still start the deletion until the writer processes the expiry, even after the deadline. The guide's logout paragraph, which said a database opening "after the five seconds" is not emptied with the module loaded, says the same for `clearAll`, since `#attemptClear` has the same check.                                                                                                                          | `75168fb4` |
| **R2-3 [P2] The late-opening warning also covers a path that deletes the records** | Valid. With the chunk failed, the hosting runs the cleanup through the store opener, and an opening that resolves after the removal answered deletes the records (§4.10.8, "The same holds for a per-cache cleanup"; `persist-hosted.test.ts:708`).                                                                                             | §4.10.1 and the guide limit the retention claim to the loaded persister and name the failed-chunk path beside it.                                                                                                                                                                                                                                                                                                                                                               | `75168fb4` |
| **R2-4 [P2] R1-4's wording still implies a late opening revives stopped caches**   | Valid. A late opening sets `#store`, but a cache whose load timed out is stopped for good: `open()` returns its settled `opened` and reads nothing; a cache opened later loads while `#failure` is unset.                                                                                                                                       | §4.10.1: the store becomes available to caches whose persistence has not stopped, while the persister stays enabled (no opening or `clearAll` has failed).                                                                                                                                                                                                                                                                                                                      | `75168fb4` |
| **R2-5 [P2] The persistence guide understates the hosted removal deadline**        | Valid. The import has its own `timeoutMs` (§4.10.8), so a removal held for the chunk can wait about 15 s; §4.10.1 and the 0.3.0 note already say so.                                                                                                                                                                                            | The guide's bound reads "at most about ten seconds on a failing disk, or about fifteen when it also waited for the persistence module to load".                                                                                                                                                                                                                                                                                                                                 | `75168fb4` |

### Spec text changed (exact before and after)

**§4.10.1, What can outlive a removal.** Before: "That includes a slow opening: one that hangs until the deletion has given up at its deadline and then succeeds; at the deadline itself, whether the deletion still runs depends on whether the opening or the writer's timer runs first. The removal has answered by then, the worker's other caches use the store unless an earlier opening failed, and the removed cache's records stay until a `clearAll` empties the store, since later removals of the stopped cache write nothing; a later session loads them meanwhile (user decision 164 A moves a deletion to the moment such an opening resolves; step 153)." After: "With the persister loaded, that includes a slow opening: one that hangs until the writer has given up the deletion at its deadline and then succeeds. An opening that resolves before the writer has processed the deadline still starts the deletion, even when the deadline has passed, since its continuation can run before the writer's overdue timer. Once the writer has given up, the removal has answered, the store becomes available to the worker's caches whose persistence has not stopped, while the persister stays enabled (no opening or `clearAll` has failed), and the removed cache's records stay until a `clearAll` empties the store, since later removals of the stopped cache write nothing; a later session loads them meanwhile (user decision 164 A moves a deletion to the moment such an opening resolves; step 153). When the persistence chunk failed to load instead, the hosting runs that deletion through the store opener, without the persister, and an opening that resolves after the removal has answered still deletes the records then (§4.10.8)."

**§4.10.6 and §4.10.8.** Unchanged in this round: §4.10.8 already states that a per-cache cleanup through the store opener deletes when its opening resolves after the deadline, and §4.10.6 describes the writer's jobs without the claim the findings name.

**Persistence guide, what is stored.** Before: "Such a call takes at most about ten seconds on a failing disk." After: "Such a call takes at most about ten seconds on a failing disk, or about fifteen when it also waited for the persistence module to load."

**Persistence guide, failures.** Before: "So do they when the database opens only after the deletion has given up at its deadline (at the deadline itself, whether the deletion still runs depends on whether the opening or the deadline's timer runs first): the removal has answered, and the records stay until a `clearAll` empties the database, since later removals write nothing; the next session loads them meanwhile." After: "With the persistence module loaded, so do they when the database opens only after the deletion has given up at its deadline: the removal has answered, and the records stay until a `clearAll` empties the database, since later removals write nothing; the next session loads them meanwhile. The deletion gives up only once the worker handles its deadline, so a database that opens just after the five seconds can still have them deleted. When the module failed to load, a database that opens after the removal has answered still has the cache's records deleted then."

**Persistence guide, logout.** Before: "…; with the module loaded, a database that opens after the five seconds is not emptied." After: "…; with the module loaded, a database that opens once the worker has handled the five-second deadline is not emptied."

**0.3.0 release note.** Before: "… the next session loads them meanwhile. At the deadline itself, whether the deletion still runs depends on whether the opening or the deadline's timer runs first." After: "… the next session loads them meanwhile. The deletion gives up only once the worker handles its deadline, so a database that opens after the deadline but before then still has the records deleted."

## History

- **2026-11-27, fold.** The director folded the unpushed branch with `bin/fold-unpushed.sh` (USER 2026-11-27). The budget raise (was `d98fffdf`, now `ee74e3e4`) moved to right after the plan commit, reworded to say the 6,026 B is measured at the end of the step, so every commit passes `bun run size`; this settles the nit "Five commits are red on the size budget" above. The old head `49b5bcae` is the backup. The final tree is identical, and the branch keeps 12 commits. Commit hashes earlier in this file name the commits before the fold.
