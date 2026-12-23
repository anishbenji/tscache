# Review Checklist

Every review of a step branch checks the diff against this list. Section references point to `docs/history/starter-prompt.md` (S§) and `docs/architecture.md` (A§; each decision of A§7–§8 is a file under `docs/decisions/`), which remain normative; this list only says where reviews must look hardest. Skip sections the diff does not touch.

## Severity

| Level   | Meaning                                                                                                                                               |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0**  | Violates a locked decision or invariant below, corrupts or loses data, returns wrong results, or ships out-of-scope behaviour. Blocks merge.          |
| **P1**  | Bug with a concrete failure scenario, or a specified behaviour with no test. Fix before merge.                                                        |
| **P2**  | Maintainability or clarity problem with real cost (oversized function, misleading name, missing TSDoc on public API).                                 |
| **P3**  | Minor finding with low impact, or a low-impact limit already accepted in the docs on the base branch. Does not block merge; fix it or record why not. |
| **nit** | Optional. Report only if it breaks a rule in `AGENTS.md`.                                                                                             |

## 1. Locked decisions and scope

- [ ] No silent deviation from S§3 or A§7–§8. Any deviation is P0 unless the diff or step review file records user approval.
- [ ] Nothing from the roadmap leaks in: TTL, aggregation/resampling, SharedArrayBuffer, `ColumnarSegment` or another segment layout (irregular timestamps), eviction beyond A§2.9's (a unit other than the page or an order other than least recently used, N91, N92; or evicted pages kept on disk, which needs lazy loading and a disk budget, A§4.10.10, N95), per-field presence masks, an elected auth handler, `i64`/`u64`/`f16`, `worker_threads` hosting (S§3.3, S§10, A§1, A§8 N7; `docs/roadmap.md`). IndexedDB persistence, change events and the memory budget are no longer on this list: they are specified in A§4.10 (N45–N61, N66), A§2.7 (N71–N84) and A§2.9 (N86–N105).

## 2. Data model and validation (S§3.1, A§2.4, N1)

- [ ] `put` rejects misaligned, unsorted or duplicate timestamps **atomically**: no state is mutated before the throw, and the error names the first offender and the expected alignment.
- [ ] Alignment honours `alignmentOffset`; `interval` has no default.
- [ ] Ranges are inclusive at both ends. Unaligned `get`/`invalidate` inputs snap outward (floor start, ceil end).
- [ ] ms↔slot conversion happens at one site; all internal range math uses integer slot indices.
- [ ] Presence is per point, not per field; `NaN` is a legal value of a float field. A put rejects a non-number in any field and a fraction, `NaN`, `±Infinity` or an out-of-range value in an integer field, never coercing it (N68, decision 38).
- [ ] Dtypes are exactly `f64 f32 i32 u32 i16 u16 i8 u8`.

## 3. Coverage (S§3.2–§3.3, A§6.1)

- [ ] The index stays sorted and disjoint; adjacent and overlapping ranges merge; real gaps never split coverage.
- [ ] The volatile region (`t >= finalizedUntil`) never gains coverage authority.
- [ ] `put` authority defaults to the batch span `[t₀, tₙ]`, of which holes of 2^23 slots or more are not covered (N3, amended in step 188); an explicit `range` must contain every point (N3).
- [ ] `invalidate` subtracts coverage and over-invalidates conservatively, never under.
- [ ] Eviction withdraws the page's whole slot range from coverage in the step that drops its segments; with a consistent backend a budgeted cache's coverage and points are a subset of an unbudgeted one's (A§2.9, N96).

## 4. Segments (S§3.2)

- [ ] Code outside `segment/` depends only on the `Segment` interface (`extent`, `size`, `bytes`, `lookup`, `slice`, `countIn`, `hasGapOver`, `sliceInto`, `mergeFrom`, `transferPayload`), never on `DenseSegment` internals.
- [ ] Mask is 1 bit per slot, `ceil(count / 8)` bytes; bit order is consistent between write, read and payload.
- [ ] Gap split triggers at more than K intervals; the slot cap (32 768 default) is respected on every growth path.
- [ ] New data wins on overlap; the overlap-difference warning is off by default and costs nothing when off.

## 5. Payload invariant — one format, three uses (S§3.7, A§3.4)

- [ ] `DenseSegmentPayload` stays self-describing with `format: 1`, and any change keeps it valid as all three of: an RPC message, an IndexedDB value (structured-cloneable — no functions, class instances or getters), and an SSR hydration payload serialised into HTML.

## 6. Read contract (S§3.6, A§2.3)

- [ ] `get` returns present points only: `timestamps` and every field array have equal length, no holes, no mask.
- [ ] `misses` is always present (possibly empty), with reasons from `'uncached' | 'fetch-failed' | 'auth-pending'`.
- [ ] `get` never rejects for data availability; it rejects only for programmer errors (A§2.6).

## 7. Memory and transfer (S§3.4, A§3.3)

- [ ] Cache-owned buffers are never transferred; reads copy out first.
- [ ] Arrays passed to `put` / returned by fetchers are documented as consumed when transferred.
- [ ] No `SharedArrayBuffer` anywhere.
- [ ] The memory budget is one per engine, a positive safe integer or `ConfigError`, with no default, and the first budget an engine that holds no cache receives holds for its life (A§2.9, N87–N89, N100, N103). Eviction takes whole pages in least-recently-used order, skips pinned pages (a provisional point, or a pending orchestrated `get`'s request plus one slot on each side), and runs synchronously at the end of each mutating call, of `restore` and at each pin release, never between a call's write and its coverage (N91–N94, N97). Without a budget it costs nothing per operation: nothing is counted, ordered or pinned, and the orchestrator's check is a field read (A§2.9, Cost).

## 8. Layering (A§4)

- [ ] `engine/`, `coverage`, `segment/` import nothing from `rpc/`, `client/` or `orchestrator/`, and have no DOM or worker references at module top level (SSR/Node-safe).
- [ ] The `./fetcher` entry has zero imports beyond its own types and `AuthInvalidError` (N6).
- [ ] Auth failures are detected by `code === 'tscache:auth-invalid'`, never `instanceof` (N6, N8).

## 9. Workers, RPC and orchestration (S§3.4–§3.5, A§3, N2, N5)

- [ ] The protocol-version handshake rejects a mismatch with a clear error.
- [ ] Fallback order is SharedWorker → dedicated Worker → in-process; pinning continues down-chain from the pin.
- [ ] Fetch dedup is keyed in the worker so one fetch serves all tabs; miss ranges extend by one interval on flanks abutting coverage.
- [ ] `authInvalid` broadcasts to all tabs; `updateAuth` is accepted from any tab, switches the context and restores auth; nothing is paused or retried (a `get` that returned `auth-pending` is re-issued by the consumer).
- [ ] While auth is invalid, `get` resolves promptly with `auth-pending` misses; nothing awaits a human-speed event. With a fetcher, `get` awaits deduplicated fetches unless `{ cacheOnly: true }`.
- [ ] Events use the three scopes; `requestId` is `<clientId>:<seq>`; `put()` returns its warnings.
- [ ] `cacheChanged` carries ranges, never values, and goes only to connections subscribed to its cache or to every cache, at most once per cache per mutating call, posted when the call ends: after its `cacheCleared`, before its `mergeWarning` events and its response. An eviction's withdrawn coverage is listed in `evicted`, apart from `written` and `removed` (A§2.7, N71, N73, N74, N99).
- [ ] With nobody subscribed to a cache, a change posts nothing, allocates nothing and computes no withdrawn coverage (with a budget, the evicted-coverage index is still kept, N104); like the overlap warning (§4), the feature costs nothing when off (A§2.7, Cost).
- [ ] `clear` in SharedWorker mode affects all tabs (documented); a version mismatch auto-clears and emits `cacheCleared` with `reason: 'version-mismatch'`.

## 10. Tests

- [ ] Every behaviour the diff adds or changes has a test, including the rejection paths.
- [ ] Fenceposts are covered: single-slot ranges, `start === end`, snap-outward, segment-cap boundaries, gap exactly K vs K+1.
- [ ] Property-style tests exist where A§5 calls for them (coverage merge/subtraction, segment merge).
- [ ] Contract tests written by Codex were not weakened, skipped or deleted unless the step review file records why.
- [ ] Multi-tab behaviour is tested in Playwright with one `BrowserContext` and multiple pages, not separate contexts.
- [ ] No test reads the wall clock, times itself or sleeps for an effect (`docs/testing.md`); `bun scripts/test-clocks.ts` passes, and every `clock-ok` comment says why that line cannot flake.
- [ ] An assertion that depends on which bar, day or year "now" falls in pins the clock (Vitest fake timers, `page.clock`, the backend's `advanceMs`), and a read up to now ends on the grid, not at now.
- [ ] Timing assertions (elapsed time, ratios) live in the bench, never in Vitest or Playwright; a timeout only detects a hang.
- [ ] A test that changes shared state (the backend's clock, failures, latency or version, a server's cache) undoes it or sets up its own preconditions; Playwright retries stay at 0.

## 11. Toolchain and code quality (AGENTS.md)

- [ ] No `bun test`, no tsup, ESM-only.
- [ ] Exported declarations satisfy `isolatedDeclarations` (explicit types on exports); public API has TSDoc explaining _why_.
- [ ] Small functions and modules; no new dependency without recorded user approval.
- [ ] Documentation debts (S§8) touched by this step ship with it.

## 12. Persistence (A§4.10, N45–N61, N66)

- [ ] `persist` is per cache, default false, a boolean or `ConfigError`, and structural under N20. Only the SharedWorker hosting with IndexedDB loads or writes records; the dedicated-worker and in-process hostings only clear the database, through the clear-only call (item 10 below, N66). Elsewhere `persist: true` is accepted and does nothing, without an event. A failure never rejects a call; it emits `persistStopped` once per cache, and `PROTOCOL_VERSION` stays 1 (A§4.10.1, N45, N52, N59).
- [ ] `persist/` builds on `engine/`, `grid`, `coverage`, `segment/`, `random-id` and `types` (its hosting adapters, `hosted.ts` and `clear-only.ts`, also take the `Persistence` type from `rpc/server`); nothing under `engine/`, `grid`, `coverage` or `segment/` imports `persist/` or gains a timer, DOM or worker reference. The persister, `restore`, the record builder, the IndexedDB adapter and `clearDisk` stay in the lazy chunk, so an application without a persisted cache or a `clearAll` never loads them (A§4.10 intro, A§4.10.8).
- [ ] Every stored layer keeps its version: database `tscache` at IndexedDB version 1 with stores `caches` and `pages` and their key paths; `CacheRecord.format`; the N20 config; the dataset `version`; `Snapshot.format` and each payload's `format`. A layout change bumps the IndexedDB version and migrates in its upgrade; a record change bumps its `format`. Each mismatch at load has the outcome of A§4.10.2's table: a `CacheRecord.format`, config or `version` mismatch applies nothing of the cache; a `Snapshot.format` or payload `format` mismatch skips only that page, and the others are applied (item 5 below); in every case nothing is cleared in memory, nothing is emitted, and the cache is rewritten at its next flush. A database at a higher version makes persistence `'unavailable'` (A§4.10.2, N51, N53).
- [ ] Records reuse the `Snapshot` envelope and the §3.4 payloads (§5 above), and hold exactly `recordsOf(S)`: one self-contained record per page that holds coverage, only covered slots below the watermark and the points inside them, a confirmed gap as `segments: []`, no `finalizedUntil` in a page snapshot. Only the cache record moves the watermark (A§4.10.2, N53, N55).
- [ ] Stored records are decoded as untrusted input: `restore` takes `unknown` and checks every field of A§4.10.5 steps 2 and 5 (cache record format, config, version and watermark; page `cacheId`, safe-integer `page`, `hydrate`'s validation, range inside the page, version equal to the record's, no `finalizedUntil`). An invalid cache record applies nothing; an invalid page is skipped, the others applied, and `rewrite` set; a malformed record never rejects a call or reaches memory (A§4.10.5, property (d)).
- [ ] A stored version applies only when it equals the cache's, or when the cache has none and adopts it; an unversioned record never loads into a versioned cache, and a mismatch deletes nothing at load (N56).
- [ ] Memory is canonical: `cache()` resolves only after its load settled; `restore` applies only into a cache that knows nothing and throws otherwise; any mutating call while the load is pending (`onMutate`) abandons it and sets `rewrite`; a flush builds its plan from memory and never reads the disk (A§4.10.5, A§4.10.6, N57).
- [ ] Two engines writing one database: a change keeps the single-writer design of N52 (a disk read-merge, a lock, or persistence in the dedicated-worker or in-process hostings is a locked-decision change). Where two SharedWorkers overlap (deploy skew, a closing worker and its successor), each writes plainly from its own memory and the overlap may cost coverage, or write back a range the other removed while it still holds it, never a wrong point. The deploy-skew limit in `site/guides/workers.md` and `site/guides/persistence.md` stays accurate for any change to that behaviour (A§4.10.7, N52, N55, N56).
- [ ] Every removal (`invalidate`, `clear`, `clearAll`, a watermark moved back or set first, a version-mismatch clear, and a `put`, `hydrate` or orchestrated `get` that caused one) is, outside a `clearAll` barrier, flushed at once with strict durability, and its call answers only when it is durable, or after the cache stopped and its cleanup, when one runs, or the clear standing in for it, settled; additions are written behind, relaxed. After `'superseded'`, a per-cache removal is still flushed at once as a strict deletion only (no page or cache record put, the cache record kept), whose own transaction reads the cache record and deletes every page of the cache when its format or structural config differs from the worker's, or is absent; it opens only an existing database (none: durable at once), except on a browser without `IDBFactory.databases()`, where it opens the database and creates it empty when there was none (A§4.10.7), and its call answers when a deletion of its pages lands or at the removal's own deadline, also when its deletion shares a job with an earlier removal's; `clearAll()` still waits for its disk clear (N57, N58, N129; A§4.10.6, Superseding). A removal recorded during a barrier, or whose flush job is queued or running at the `clearAll()` call, gets no flush of its own: the clear makes it durable when its job succeeds, or its stops release it (N49, N50, N58; A§4.10.6, properties (j), (l)). An eviction is not a removal: it marks its page as a write does, and the next flush deletes the page's record, relaxed, with no call waiting for it (A§4.10.9, N95).
- [ ] `clearAll` reaches storage: it empties both stores, caches this engine never opened included, with strict durability, and resolves after. While its job is pending no flush is written, except that the flush attempt running at the call finishes, and is final: no retry, no stop, its taken state not put back; queued flush jobs are absorbed, and cleanups queued before the call run first; a deferred cleanup that the call's own engine clear queues is absorbed by the clear (user decision 113 A); from the call on, for the persister's life, no load reads the disk: a cache opened later reads nothing, and what its open does instead is A§4.10.6 (Open) (the logout fence, N54 amendment, step 152). A failed clear stops every tracked cache without a cleanup, and the persister persists nothing more: a cache opened later stops at once, reads nothing and has no cleanup (property (n)). A failed clear whose job was still waiting for the store's opening at its deadline still has its clear issued when that opening resolves with a store: one `store.clearAll()`, with no retry and its failure ignored (when it fails, records can remain, A§4.10.1), without its call waiting for it, also after `supersede()` but not once `close()` has settled, standing in for the cleanups owed at that opening; a later `clearAll` job that is the writer's running job then, or its next job still inside its deadline, clears in its place, or issues that clear at its own deadline if it has called none (user decision 164 A; A§4.10.6, `clearAll`, Failure). In the dedicated-worker and in-process hostings it runs the clear-only call (`ifExists`, the connection closed before it answers, bounded by the deadline, no event). In the SharedWorker after the persistence chunk failed to load, it clears memory and empties the whole store once through the store opener (`ifExists`, strict, bounded by the deadline, its failure ignored), which stands in for the cleanups its own engine clear starts (A§4.10.6, A§4.10.7, A§4.10.8, N54, N59, N66; user decision 123 A).
- [ ] Load time and deadlines: a persisted cache loads eagerly at open in one read-only transaction, unless a `clearAll` was called in its persister's life; the chunk's import, the store's opening and the read share one `timeoutMs` (5 s), and the restore follows, so `cache()` answers within `timeoutMs` plus the time of the stored points plus, for a calendar cache in a zone, at most one lookup budget (about 1.5 s; N46 amendment of 2026-11-21, N113) for one load taken alone: loads are serialised and restores are synchronous, so a cache opened with others also waits for the loads that run before its own. Each writer job has one deadline covering queue, store calls and retries, so a removal's call waits at most two deadlines; a removal on a cache whose open waits for the persistence chunk, and a `clearAll` before the chunk has loaded, first wait for the import, itself bounded by `timeoutMs` (N46, N59, N61, A§4.10.8).
- [ ] Quota and failures: a flush write rejected with `QuotaExceededError` stops the cache with `'quota-exceeded'` and no retry, except a superseded worker's deletion, which retries it like any rejection until its removals' deadlines; other rejections retry after `debounceMs` until the deadline. Three writes keep their own rules: a `store.clearAll()` quota rejection is retried like any other; a cleanup's failure, a quota error included, is ignored; the attempt running at a `clearAll()` call is final. A stop drops dirty state and runs one strict cleanup deletion with no retry when a store is open (a load stop below excepted), or when the cache holds a removal not yet durable (item 9 above), opening an existing store when none is open; that removal's call waits for the cleanup, within one deadline after the stop (user decisions 131 A and 156 A1), unless the worker is superseded first, which abandons a cleanup queued or still opening its store, issues no delete and releases its waiters (A§4.10.6, Superseding). The stops of a failed `clearAll` and of caches opened after it, `'superseded'` stops, and a stop, while a `clearAll` is pending, of a cache holding a removal not yet durable run none (A§4.10.6, During the barrier); the pending clear stands in for that cleanup and settles the removal. A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out), or a running cache stopped by a store that fails to open (A§4.10.6, Open), with no removal pending keeps its records until its first later removal, which queues that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, within one deadline, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A). Any other stop that has a cleanup (not a failed `clearAll`'s, nor that of a cache opened after it, nor a `'superseded'` stop), with no store open and no removal pending, such as an addition flush that reached its deadline while the store's opening hung, defers its cleanup the same way: its first later removal queues that cleanup and waits for it, and with no later removal it deletes nothing (user decision 157 B; A§4.10.6, Stopping; property (p)). A `clearAll` absorbs a deferred cleanup as item 10 above says, and after `supersede()` a later removal is a deletion of its own pages instead (property (o)), except in a worker whose persistence chunk failed to load, where a per-cache removal deletes nothing (A§4.10.8; A§4.10.1). A cleanup whose deadline passed while the store's opening was under way, queued or running, has issued no delete, and its call does not wait for one; when that opening resolves with a store, its deletion is issued then, once, before any other call on that store, with no retry and its failure ignored, unless `supersede()` came before the opening resolved, `close()` had settled, or a failed `clearAll`'s clear owed at that opening stands in for it (item 10 above); an opening that fails or finds no database deletes nothing, and records can remain (user decision 164 A; A§4.10.6, Stopping; property (d)). The library never calls `navigator.storage.persist()` (N47, N48, N59).
- [ ] What stored records become after a removal, a `clearAll` or a logout that answers without a committed deletion is stated normatively in one place, A§4.10.1 (What can outlive a removal); other passages restate it. Report each defect once: against A§4.10.1, listing the restatements it affects, when a case shows A§4.10.1's own statement wrong or incomplete; against the changed passage, citing A§4.10.1, when the passage claims more than A§4.10.1 allows, with any other affected passages listed in the same finding (user decision 176).
- [ ] Persistence logic is tested first against `MemoryStore` under fake timers, the IndexedDB adapter by the conformance suite over `fake-indexeddb`, and Chromium's IndexedDB in Playwright; the properties of A§4.10.5 and A§4.10.6 stay pinned (A§4.10.3, N60).

## Output format

Report each finding as:

```
### [P0|P1|P2|P3|nit] <one-line title>
- Where: <path>:<line>
- Checklist: <section and item, e.g. §2 atomic reject>
- Failure scenario: <concrete inputs or state → wrong outcome>
- Suggested fix: <short>
```

Then, if you disagree with a locked decision, add a separate `## Decision concerns` section (these are not findings). End with one line: `Verdict: block | merge after fixes | merge`.
