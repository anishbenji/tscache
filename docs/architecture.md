# tscache — Consolidated Architecture

Status: **draft for review** (starter-prompt §12 deliverable). All decisions from the starter's §3 Decision Register are locked and reflected here unchanged. Section 7 records the resolved open decisions; section 8 registers the _new_ decision points that surfaced while concretizing the API — all resolved with the user on 2026-06-11. Both sections are one-line indexes; each decision's full text is its own file under `docs/decisions/`.

---

## 1. Overview

`tscache` caches timestamp-aligned time-series data in the browser. One engine class runs in a SharedWorker, a dedicated Worker, or in-process (fallback chain, pinnable). Coverage (what is _known_) is tracked separately from data (what _exists_), so confirmed real gaps are first-class. The worker orchestrates fetches via a consumer-supplied fetcher module, deduplicating in-flight requests across tabs.

```
┌─ tab A ─────────┐  ┌─ tab B ─────────┐
│ client (RPC)    │  │ client (RPC)    │
└───────┬─────────┘  └────────┬────────┘
        └────── MessagePort ──┘
        ┌───────────▼────────────┐
        │ SharedWorker           │
        │  rpc server            │
        │  orchestrator ── fetcher (dynamic import)
        │  engine                │
        │   ├ coverage index     │
        │   └ segments (dense)   │
        └────────────────────────┘
```

Out of scope for v1 (roadmap): aggregation/resampling, ColumnarSegment, SharedArrayBuffer, per-field presence masks, irregular timestamps, elected auth handler, Node `worker_threads`. IndexedDB persistence, once on that list, is specified in §4.10 (step 38); so are change events (subscriptions), in §2.7 (step 114), and the memory budget with its eviction, in §2.9 (step 121).

## 2. Public API surface

All types below are exact proposals; names and shapes are the review surface.

### 2.1 Client creation and fallback chain

```ts
type HostingMode = "shared" | "dedicated" | "in-process";

interface ClientOptions {
  /**
   * Worker script URL as your setup serves the `@anishbenji/tscache/worker` entry
   * (docs/guides/worker-setup.md: Vite `?worker&url`; webpack and
   * no-bundler setups serve a copy of the whole dist/ directory, since a
   * bare `new URL()` would emit the entry without its chunks). Omit only
   * when pinning 'in-process'.
   */
  workerUrl?: string | URL;
  /**
   * Pin the starting hosting mode; fallback continues down-chain from
   * the pin (shared → dedicated → in-process). Default: 'shared'.
   */
  mode?: HostingMode;
  /**
   * How long a hosting may take to say hello before the chain steps down
   * (N25). Default 5000 ms. The timeout bounds only the wait for hello:
   * what the worker does after hello, such as loading the `fetcher` module,
   * is not bounded by it. A fetcher module that fails to load rejects
   * `createClient` with a `TscacheError` (`init-err`) instead of falling
   * back. A protocol mismatch never falls back either.
   */
  handshakeTimeoutMs?: number;
  /** Worker-side fetch orchestration (§2.5). Omit for pure pull-model use. */
  fetcher?: {
    /** Module specifier/URL the worker will dynamic-import(). */
    module: string | URL;
    /** Structured-cloneable config/auth material passed to the fetcher. */
    context?: unknown;
  };
  /**
   * Upper bound on the bytes the worker's caches hold (§2.9), shared by
   * every cache and, in a SharedWorker, every tab of that worker. Least recently used
   * pages are evicted above it. A positive safe integer, or ConfigError.
   * Default: none, nothing is evicted (N86–N89).
   */
  memoryBudget?: number;
}

/** An optional worker feature a client learns of from `hello.features` (N79);
    'superseded' since N132 (§2.7, Deploy skew). */
type WorkerFeature =
  | "cacheChanged"
  | "memoryBudget"
  | "superseded"
  | "calendar-grid"; // 'calendar-grid': N119

/** Resolves after transport is established and the protocol handshake passed. */
declare function createClient(options?: ClientOptions): Promise<TscacheClient>;

interface TscacheClient {
  /**
   * Get-or-create. Identical config returns the existing cache (multi-tab:
   * every tab calls this with the same values). Structural mismatch with the
   * live config (interval/fields/offset/...) rejects with ConfigError (N4).
   * A calendar interval (§2.2) is refused with ConfigError, before anything
   * is posted, when the worker does not list 'calendar-grid' (N119).
   */
  cache(config: CacheConfig): Promise<CacheHandle>;
  /** Which hosting mode actually won the fallback chain. */
  readonly mode: HostingMode;
  /** The optional features this client's worker offers (N79, N80, §2.7);
      empty for a worker from before `hello.features`. */
  readonly features: ReadonlySet<WorkerFeature>;
  /** Set once a worker of a newer generation of the application runs in the
      origin (§2.7, Deploy skew; N132): this tab's worker no longer persists,
      and a reload joins the newer one. `lib` is the newer worker's library
      version. Undefined until then. */
  readonly superseded: { lib: string } | undefined;
  /** Empties every cache of this client's worker and the persisted records;
      it also reaches the other SharedWorkers of the origin (N135, §4.10.7). */
  clearAll(): Promise<void>;
  /** Deliver new auth material to the fetcher; the next get fetches again
      (nothing is paused or retried, §4.9). */
  updateAuth(context: unknown): Promise<void>;
  /** What the worker's caches hold now (§2.9, N98); rejects with
      TscacheError against a worker without the 'memoryBudget' feature. */
  memoryStats(): Promise<MemoryStats>;
  on<E extends keyof ClientEvents>(
    event: E,
    fn: (e: ClientEvents[E]) => void,
  ): () => void;
  off<E extends keyof ClientEvents>(
    event: E,
    fn: (e: ClientEvents[E]) => void,
  ): void;
  /** Release the port / terminate owned worker. Idempotent. */
  dispose(): Promise<void>;
}
```

The in-process engine has zero DOM/worker imports at module top level (lazy construction), so `'in-process'` is SSR/Node-safe and is the mode used by the SSR examples. The `'.'` entry loads the in-process hosting, with the engine, by `import()` only when the chain reaches it or the client is pinned to it, so a page served by a worker never downloads the engine; `createClient` resolves after that load and the handshake, as before.

### 2.2 Cache configuration

```ts
type Dtype = "f64" | "f32" | "i32" | "u32" | "i16" | "u16" | "i8" | "u8"; // N7: final for v1

/** A calendar grid: one slot per calendar unit in a time zone (N106). */
interface CalendarInterval {
  /** N107. */
  unit: "day" | "week" | "month" | "quarter" | "year";
  /** An IANA time zone, compared as written (N112). Default "UTC". */
  zone?: string;
  /** Local wall-clock time each slot starts at, "HH:MM" (24-hour). Default "00:00". */
  at?: string;
  /** For unit "week" only: the first day, 1 = Monday … 7 = Sunday (ISO 8601). Default 1. */
  weekStart?: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

interface CacheConfig {
  id: string;
  /** A fixed interval in ms, or a calendar interval (N109). REQUIRED — no
   *  default (resolved decision #2). */
  interval: number | CalendarInterval;
  /** Fixed intervals only: timestamps satisfy
   *  (t - alignmentOffset) % interval === 0. Default 0. Must be absent or 0
   *  with a calendar interval (N109). */
  alignmentOffset?: number;
  /** Field name → dtype. Every field names its dtype; 'f64' is the usual choice. */
  fields: Record<string, Dtype>;
  /** Dense segment splits where more than K consecutive slots hold no point
   *  (N14). Default 4. */
  gapSplitK?: number;
  /** Max slots per segment. Default 32_768; at most 2^31 − 1 (N12). */
  segmentSlotCap?: number;
  /** Opt-in dataset version; mismatch on put → auto-clear + cacheCleared event. */
  version?: string;
  /** Initial finalized-watermark; points at t >= watermark are provisional. */
  finalizedUntil?: number;
  /** Opt-in differs-on-overlap warning (O(overlap) cost). Default false. */
  warnOnOverlapDiff?: boolean;
  /** Keep the cache in IndexedDB across sessions; structural (N20). Default
   *  false. Acts in the SharedWorker hosting only (N52); elsewhere a no-op.
   *  Additive (§4.10.1, N45). */
  persist?: boolean;
}
```

Timestamps are Float64 ms epoch, exact integers to 2^53, aligned to the grid: to `interval` (modulo `alignmentOffset`) on a fixed grid, to slot starts on a calendar grid. Presence is point-level (1 bit per point); `NaN` is a legal field value; integer fields cannot represent per-field missingness (documented limitation; the self-describing payload format leaves room for per-field masks later).

**Calendar intervals (N106–N112, N117, N120, N123; user decision 83, step 129).** A calendar interval makes the cache's slots calendar units in a zone: `{ unit: "day", zone: "America/New_York", at: "09:30" }` has one slot per New York session day, starting at 14:30 UTC in winter and at 13:30 UTC in summer, where no `alignmentOffset` fits both. Its rules:

- _Resolved form._ The resolved config holds the descriptor with its defaults applied (`zone: "UTC"`, `at: "00:00"`, and `weekStart: 1` for weeks only), frozen, and `alignmentOffset: 0`. A fixed config resolves as before.
- _Slots._ Slot 0 is the unit that contains the local date 1970-01-01 in the grid's zone; slots before it are negative. A slot starts at the instant at which its first local date reads `at` on the zone's clock; §4.1 has the exact rule, including a local time that a transition skips or repeats (N111) and a local date the zone skipped (N123). The numbering depends only on the descriptor, never on the data or on the zone's rules. Every calendar day is a slot (N110): a day without a session is an empty slot, which a fetch confirms as a gap, and no weekday mask or holiday list is part of the grid. Units below a day are not supported (N120); a fixed interval covers those that divide an hour.
- _Domain (N117)._ The slots whose first local date lies in the years 1 to 9999. A range, watermark or timestamp outside it is rejected as one beyond the safe integers is on a fixed grid: `InvalidRangeError` from `get`, `invalidate`, `coverage` and `setFinalizedUntil`; from `put`, `PutError` `'misaligned'` for a timestamp of the batch and `InvalidRangeError` for an endpoint of its `range` option.
- _Zones (N108, N112)._ Zone rules come from the runtime's `Intl`; nothing is bundled. A zone is compared as written, so two aliases of one zone (`US/Eastern`, `America/New_York`) name two grids: use canonical names. Two engines can hold different zone data (a browser update, a server and its page); §2.8 says what a snapshot's reader checks.
- _Errors._ An unknown `unit`, a `zone` the runtime does not resolve, an `at` that is not `HH:MM` from `00:00` to `23:59`, a `weekStart` on a unit other than week or outside 1–7, or a non-zero `alignmentOffset` with a calendar interval rejects `cache()` with `ConfigError` naming the field. A misaligned put names the calendar ("not the start of a day in America/New_York at 09:30").
- _Identity (N20)._ `interval` is compared by value: two numbers when equal, two calendar intervals field by field after defaults, and a number never equals a calendar interval. The structural list of N20 is unchanged.
- _What reads the config back._ `interval` is a union wherever a config is read back (`ResolvedCacheConfig`, `FetchRequest`, §2.5), so TypeScript code narrows it before doing arithmetic (`typeof interval === "number"`); `@anishbenji/tscache/grid` (§2.10) does grid arithmetic for both kinds.
- _Sizes read in slots._ `gapSplitK` and `segmentSlotCap` count calendar slots: with the default cap of 32,768, one page of a daily cache spans about 89 years, as on a fixed daily grid.
- _Old workers (N119)._ A worker that supports calendar intervals lists `'calendar-grid'` in `hello.features` (§3.1); against one that does not, `cache()` rejects the config itself with a `ConfigError` naming the feature, before anything is posted.

### 2.3 Read path

```ts
/**
 * Inclusive on BOTH ends (N1) — matches charting-library visible ranges
 * (Lightweight Charts setVisibleRange from/to, uPlot setScale min/max), so
 * chart.getVisibleRange() feeds get() directly. get/invalidate accept
 * arbitrary ms values and snap OUTWARD to the alignment grid (floor(start),
 * ceil(end)); put timestamps must be exactly aligned (locked). Internally
 * all range math runs on integer slot indices ((t - offset) / interval) —
 * the ms↔slot conversion is the single place fencepost logic lives.
 */
interface Range { start: number; end: number }

type MissReason = 'uncached' | 'fetch-failed' | 'auth-pending';

interface Miss {
  range: Range;
  reason: MissReason;
  /** Present for 'fetch-failed': structured-cloneable error detail. */
  error?: { name: string; message: string };
}

interface GetResult {
  /** Present points only — equal lengths, no holes, no mask. */
  timestamps: Float64Array;
  fields: Record<string, Float64Array | Float32Array | Int32Array | Uint32Array
                        | Int16Array | Uint16Array | Int8Array | Uint8Array>;
  /** Authoritative sub-ranges of the request. Absence of points inside = real gap. */
  coverage: Range[];
  /** Always present (possibly empty) — cannot be overlooked. */
  misses: Miss[];
  /** Present when `GetOptions.snapshot` was set (§2.8). */
  snapshot?: Snapshot;
}

interface GetOptions {
  /** Skip orchestration, return current cache state immediately. Default false (N2). */
  cacheOnly?: boolean;
  /** Also return a snapshot of the request, from the same read (§2.8, N36). Default false. */
  snapshot?: boolean;
}

// CacheHandle
get(range: Range, options?: GetOptions): Promise<GetResult>;
```

**Partial-result policy (locked):** `get` never rejects for data-availability reasons. With a fetcher configured, `get` awaits the (deduplicated) fetches for its miss ranges and returns the merged result; fetch failures and auth-pending ranges degrade to misses with reasons. Rejection is reserved for programmer errors (invalid range, unknown cache, disposed client). Auth-pending never blocks: affected ranges come back promptly as misses (design "y"), and the consumer re-`get`s after `updateAuth`.

Returned typed arrays are copies — never views into cache-owned memory.

### 2.4 Write path and invalidation

```ts
interface PutBatch {
  /** Sorted ascending, aligned, no duplicates — else the whole batch is rejected. */
  timestamps: Float64Array | number[];
  fields: Record<string, ArrayBufferView | number[]>;
  meta?: {
    /** Dataset version; mismatch with stored version → auto-clear + event. */
    version?: string;
    /** Advance the finalized watermark. */
    finalizedUntil?: number;
  };
}

interface PutOptions {
  /**
   * The range this data is authoritative for. Must contain all batch
   * timestamps (else PutError 'range-mismatch'). Coverage is recorded for
   * the whole range minus the volatile region — flanks without points become
   * CONFIRMED real gaps, never re-fetched; only invalidate() undoes a wrong
   * claim. Default: the batch's own span [t₀, tₙ] — safe for streaming
   * appends — without its vast holes: 8,388,608 (2^23) or more slots in a row
   * without a point, which the put leaves as they were (N3, amended in step
   * 188). The orchestrated path always passes the fetch's requested range
   * automatically. A range that is not on the grid snaps INWARD: it covers
   * the grid points inside it and no others (N13).
   */
  range?: Range;
}

interface MergeWarning { range: Range; fields: string[] }

interface PutResult {
  /** Non-empty only when warnOnOverlapDiff is on and overlapping values differed. */
  warnings: MergeWarning[];
}

// CacheHandle
put(batch: PutBatch, options?: PutOptions): Promise<PutResult>;
invalidate(range: Range): Promise<void>;   // coverage subtraction
clear(): Promise<void>;                    // NOTE: SharedWorker mode — affects ALL tabs
setFinalizedUntil(t: number): Promise<void>;
```

**Atomic reject (locked):** misaligned, unsorted, or duplicate timestamps reject the entire batch with a descriptive error naming the first offender and the expected alignment (`PutError`, §2.6). Merge policy is new-data-wins; the volatile region (`t >= finalizedUntil`) is excluded from coverage authority, so the live tail is always re-fetched and merged new-wins.

**Field values (N68).** Every field value of a batch, from `put` and from every fetcher response alike (they share the path), must be a value its field can hold; otherwise the whole batch is rejected, atomically, with `PutError` `'field-mismatch'` naming the first offender (its field, index, timestamp and value, and what was expected). A value that is not of type `number` is never accepted and never coerced: `null`, `undefined`, a hole in a sparse array, a string, a boolean, a bigint or an object rejects the batch. A float field (`f64`, `f32`) accepts every number, `NaN`, `Infinity` and `-Infinity` included: `NaN` stays the way to mark a missing value in a present point. An integer field accepts only an integer inside its dtype's range, stored as given (`-0` and an integral float such as `2.0` included); a fraction (`1.5` for an `i32` field, decision 38), `NaN`, `±Infinity` and an out-of-range value (`300` for a `u8` field, `-1` for a `u32` field) reject the batch. A typed array of the field's own dtype is accepted as it is. The rules and their order are in §4.3.

**What a put removes (N11):** a write that states its range — every orchestrated fetch, and a `put` with `options.range` — replaces that range: afterwards the points inside it are exactly the batch's, so a point the backend no longer returns disappears. A `put` without `range` only adds or overwrites the points it carries and never removes one.

**Restatements without a version signal are undetectable.** If the backend revises a point that the cache already holds as covered and reports no `version` change, no library mechanism can notice: the cache keeps returning the old value until the consumer calls `invalidate` over the range or `clear`. The `version` machinery only helps when the backend reports a version. (Documentation debt from starter §8, committed.)

TTL is deliberately not in core: call `invalidate`/`clear` on your own clock (a documented consumer pattern).

### 2.5 Fetcher module contract

The consumer provides a self-contained ES module (no closure over main-thread state); the worker `import()`s it. Config/auth arrives only via structured-cloneable `context`. The fetcher module must load or fail: an `import()` that never settles (a module server that accepts the request and never answers, a top-level `await` that never resolves) leaves `createClient` pending, and no timeout bounds it in 0.1.0 (user decision 2026-11-10, decision 25).

```ts
// What the fetcher module must export (default export):
interface Fetcher {
  fetch(req: FetchRequest): Promise<FetchResponse>;
  /** Optional: observe auth updates (e.g. swap a token held in module state). */
  updateAuth?(context: unknown): void | Promise<void>;
}

interface FetchRequest {
  cacheId: string;
  range: Range; // aligned to slot starts and already miss-coalesced: a miss that
  //              abuts covered slots is extended one slot into them
  /** As the config resolved it (N115): ms, or the calendar interval with its defaults. */
  interval: number | ResolvedCalendarInterval;
  alignmentOffset: number; // 0 for a calendar interval
  context: unknown; // latest auth/config material
}

interface FetchResponse {
  timestamps: Float64Array | number[];
  fields: Record<string, ArrayBufferView | number[]>;
  meta?: { version?: string; finalizedUntil?: number };
}

/**
 * Distinguished auth-failure signal: THROW it from fetch() (N8). Exported
 * from the '@anishbenji/tscache/fetcher' subpath (N6) — a ~20-line module (this class +
 * the types above, zero other imports) so fetcher bundles stay lean and pull
 * no DOM-touching client code into the worker. Detection in the orchestrator
 * is marker-based (error.code === 'tscache:auth-invalid'), NOT instanceof:
 * fetcher and worker are separate bundles and may each hold their own copy
 * of the class.
 */
declare class AuthInvalidError extends Error {
  readonly code: "tscache:auth-invalid";
}
```

Worker-side orchestration (locked behaviors): in-flight dedup in the worker — one fetch serves all tabs, and a `get` whose misses overlap fetches already in flight for the cache awaits them for the overlap and fetches only the rest (§4.9.1, N31; until step 44 the dedup was keyed per `(cacheId, range)`, so only identical ranges shared a fetch); miss coalescing extends computed miss ranges by one interval on flanks abutting existing coverage; an `AuthInvalidError` flips the auth state, broadcasts `authInvalid` to every tab connected to the worker whose fetch was refused (design "b"; a tab that connects to that worker while auth is invalid is sent it once after its handshake, user decision #106 C, step 142), and while auth is invalid no fetch is issued (the misses come back `'auth-pending'` at once, design "y"); `updateAuth(context)` from any tab delivers new material and restores auth, and the next `get` fetches again; opening a tab never restores auth, whatever context it brings. Nothing is paused or retried on behalf of a `get` that already returned (§4.9, step ⑪). The examples ship a copy-pasteable Web Locks snippet for refresh-token rotation safety.

Cookie-based auth needs none of this machinery — cookies flow in worker fetches natively.

**What a fetcher must deliver (consequences of N11, N17, N19; documentation debt from step ⑤, committed here).** A response is authoritative for the whole requested range: every point the backend has in `[range.start, range.end]` must be in it, so a fetcher against a paginated API loops until it has all pages before returning; a partial response would record the missing points as confirmed gaps that are never refetched. A backend that publishes late or revises recent points must report `meta.finalizedUntil` (the first timestamp that is not yet final): points at or after it are stored but stay provisional and are refetched, and the response is authoritative only below it. A backend that restates history without reporting a `version` cannot be detected (§2.4); report `meta.version` when the dataset has one. Throw `AuthInvalidError` for an authentication failure (N8); any other thrown error marks the range `'fetch-failed'` for every `get` that awaited that fetch (§4.9.1 rule 7, built at step 44) and is retried by the next `get` that needs it. A fetcher must not close its worker (`self.close()`): a dedicated worker that closes itself fires no `error`, so the calls of its tab hang (N44). A fetcher should bound how long a request may take (for example with `AbortSignal.timeout()` on its `fetch`) and throw when the bound passes: the orchestrator never cancels a fetch, and a fetch that never settles holds every `get` that needs one of its slots, from every tab (§4.9.1, N65). The thrown error is an ordinary failure, `'fetch-failed'` for those gets.

### 2.6 Errors (programmer errors — these reject; see N8)

```ts
class TscacheError extends Error {} // base
class ConfigError extends TscacheError {
  // invalid CacheConfig / config conflict (N4)
  code?: "fetcher-conflict"; // N141: set only on the refusal of a second fetcher module (§4.9)
}
class InvalidRangeError extends TscacheError {} // NaN/inverted endpoints (alignment is snapped, not rejected — N1)
class UnknownCacheError extends TscacheError {}
class PutError extends TscacheError {
  // atomic batch reject
  code:
    | "misaligned"
    | "unsorted"
    | "duplicate"
    | "field-mismatch"
    | "length-mismatch"
    | "range-mismatch"; // range-mismatch: options.range excludes batch timestamps
  offenderIndex: number;
  offenderTimestamp?: number;
  offenderField?: string; // N68: the field of a rejected value (director decision, 2026-11-10)
  expected?: string; // e.g. "t ≡ 0 (mod 60000)"
}
class ProtocolMismatchError extends TscacheError {
  // handshake refusal
  clientProtocol: number;
  workerProtocol: number;
}
class HostingError extends TscacheError {} // no hosting left: the in-process chunk failed to load (§4.8)
class AuthInvalidError extends TscacheError {
  // fetcher signal (canonical home: ./fetcher)
  readonly code: "tscache:auth-invalid"; // marker for cross-bundle detection
}
```

**`ConfigError.code` (N141, step 135).** A worker loads one fetcher module for its life (§4.9), and a connection that names another is refused with a `ConfigError` whose `code` is `'fetcher-conflict'`, of the exported type `ConfigErrorCode`. The code is set on that refusal only; every other `ConfigError` has none. The error's class, `name` and message are unchanged (the message still starts with `this worker already runs fetcher` and names both modules), and an application recognises the refusal by `error.code === 'fetcher-conflict'`, not by the message. Since the SharedWorker is named by its generation key (§2.7, Deploy skew) a page of this release no longer meets the refusal after a deploy; it remains for a connection that arrives without the name.

### 2.7 Events — three scopes (N5)

One wire channel, three scopes. Subscribe via `client.on(...)` (hears everything of that type) or `cache.on(...)` (cacheId-filtered sugar for cache/request-scoped events).

```ts
/** '<clientId>:<seq>' — clientId is per-connection, so ids are unique across
    tabs; tab B can trace which tab/request originated a broadcast event. */
type RequestId = string;

interface ClientEvents {
  // ── client-scoped ──
  /** Fetcher signaled auth failure. Broadcast to every tab connected to
      the worker whose fetch was refused (design "b"). A tab that
      connects to that worker while auth is invalid receives it once,
      right after its handshake (#106 C, step 142).
      `context` is the fetcher context the refused fetch was issued with
      (N33), so a tab refreshes only when its credential is the refused one. */
  authInvalid: { error: { name: string; message: string }; context: unknown };
  /** Fallback chain stepped down (e.g. no SharedWorker in Samsung Internet,
      or in Chrome for Android before 148). */
  modeFallback: { from: HostingMode; to: HostingMode; reason: string };
  /** The worker behind this client is gone (N32). Every pending and later
      call rejects with TscacheError; create a new client to go on (it starts
      a new worker). At most once per client; never after dispose(). */
  workerLost: { reason: string };
  /** A worker of a newer generation of this application (another tscache
      version, fetcher module or worker build) is running in the origin
      (N132). This tab's worker no longer persists; the tab keeps working
      from memory and its fetcher. Reload the tab to join the newer worker.
      At most once per client; `client.superseded` holds the payload. */
  superseded: { lib: string };

  // ── cache-scoped ──
  /** Cache was cleared. In SharedWorker mode one tab's clear affects all tabs. */
  cacheCleared: {
    cacheId: string;
    reason: "manual" | "clear-all" | "version-mismatch";
  };
  /** Persistence of the cache stopped; it goes on in memory. Additive
      (§4.10.1, N47). 'superseded' (N131): a newer generation's worker owns
      the records now, and nothing was deleted. */
  persistStopped: {
    cacheId: string;
    reason: "quota-exceeded" | "unavailable" | "error" | "superseded";
    error?: { name: string; message: string };
  };
  /** What a reader of this cache sees may have changed (N71–N84, below).
      Notify-only; once per mutating call that changed the cache, to every
      client that subscribed, the writer's included. Ranges in ms on the
      grid, ascending, disjoint and not adjacent. */
  cacheChanged: {
    cacheId: string;
    /** Points or coverage were written here: a put, a fetch, a hydrate. */
    written: Range[];
    /** Coverage was withdrawn here; the points may still be present. */
    removed: Range[];
    /** Every point and all coverage went (clear, clearAll, version mismatch). */
    cleared: boolean;
    /** Coverage the memory budget evicted (§2.9, N99): the data did not
        change, nothing needs re-reading. Absent when the call evicted nothing. */
    evicted?: Range[];
    /** The call that made the change, when there is one. */
    requestId?: RequestId;
  };

  // ── request-scoped (carries originating request's id) ──
  /** Opt-in (warnOnOverlapDiff): overlapping put differed outside volatile region.
      Also console.warn in dev builds (resolved decision #8), by the
      requesting tab only (below). */
  mergeWarning: {
    cacheId: string;
    requestId: RequestId;
    range: Range;
    fields: string[];
  };
}
```

The initiating call additionally receives request-scoped results directly — `put()` resolves with its own `warnings` (§2.4) — so the common case needs no event wiring; the event channel serves telemetry and cross-tab observability.

**Where the development warning prints (decision #8, clarified at fix 35).** In the page that made the write, so it appears once, in the console of the tab that caused it. A client's `put()` prints its result's warnings in one `console.warn` naming the cache and every range with its fields. A client whose `get` started an orchestrated fetch prints that fetch's warnings from the request-scoped events carrying its own request ids, one line per warned range, since a `get` result carries no warnings. Other tabs hear the events and print nothing, the worker never prints, and an `Engine` called directly (server rendering, tests) only returns the warnings. A development build is one where `process.env.NODE_ENV` is not `'production'`, as the application's bundler replaces it (Vite, webpack, Bun); the package's own build leaves the expression in place for that. A page that no bundler prepared, where `process` does not exist, counts as production. Roadmap events slot into existing scopes: fetch lifecycle → request-scoped. The roadmap's dirty notifications are `cacheChanged`, in the cache scope (below).

`modeFallback` is an addition beyond the starter's event list — observability for the documented Chrome-Android path (accepted under N5). `workerLost` is another such addition (N32). `superseded` is a third (N132; Deploy skew, below).

**A listener that throws (the emitter's rule, §4.6, §4.8; documented as built at step 133).** Every listener of an emitted event runs, and the first error is rethrown after all ran; a throwing listener does not break the port, and later events reach every listener. Nobody awaits an event, so the rethrown error reaches the host's error reporting, by one of two routes. An event from the wire (`authInvalid`, `cacheCleared`, `persistStopped`, `cacheChanged`, `mergeWarning`) is emitted inside the port's `message` listener, and the error propagates out of it: the host reports it as an uncaught exception (in a browser the window's `error` event, in Node `uncaughtException`), and each message reports its own first error. The client-made events go through `reportError` where the realm has it, and are thrown from a microtask otherwise: `workerLost` reports the first error of its one emit; the `modeFallback` steps are all emitted in one startup delivery after `createClient` resolves (on the next macrotask, or when the port's next response or event arrives if that comes first), and only the first error across all the steps is reported. The wire events kept for that delivery (below) go through `reportError` too, as the delivery runs where nobody awaits it, and each reports its own first error, as a live wire event does (gate round 7 of step 135). In a browser both routes reach the window's `error` event.

**Change events (N71–N84, step 114).** `cacheChanged` tells a reader that what a `get` over some range returns (its points, its coverage or its misses) may have changed. It answers finding M7; the alternatives are recorded in `docs/design/m7-change-events.md`.

- _Payload (N71, N72)._ Ranges, never values. `written` lists the slots the call touched: a put's authority (N13) or without one its batch's span (N3), a hydrate's applied parts, provisional slots included (N76), whether or not values differed, and also when the write failed part-way (an ascending prefix may have landed, N70). `removed` lists the coverage the call actually withdrew, never slots that were not covered (N82). `cleared` says everything the cache held before the call went; `removed` is then empty and `written` lists what the same call wrote after the clear. A range may be in both lists.
- _What sends one._ At most one event per cache per mutating call, and only when it touched, withdrew or cleared something: a `put` with points or a range (an orchestrated fetch's put included), a version-mismatch put (`cleared`, after `cacheCleared 'version-mismatch'`), a failed put (its touched slots, the coverage withdrawn, `cleared` when its version had cleared), an empty put whose `meta.finalizedUntil` sets a first watermark over covered slots, `hydrate` (N77), `invalidate`, `setFinalizedUntil` moved back or set for the first time, `clear`, and each cache of `clearAll` (N78), also when the `clearAll` arrived from another worker (Deploy skew, below). Nothing is sent for a put rejected by validation, an empty put without a range whose `meta` changes no read (no `meta`, the cache's own version, a first version adopted, N18, or a `finalizedUntil` on a cache that already has a watermark), a watermark moved forward (it promotes nothing, §4.5), a persistence load (`cache()` resolves only after it, §4.10.5), a fetch that fails, is dropped by the version fence (N29) or is not issued while auth is invalid, nor for `get`, `cacheOnly` reads, `snapshot`, `coverage`, `updateAuth` or `memoryStats`. With a memory budget an eviction is reported too (below).
- _Eviction and memory budgets (N99, N104; user decision 67, 2026-11-16; built in step 121)._ Both rules apply only to an engine with a memory budget (§2.9); without one the payload carries no `evicted` and `removed` is the coverage actually withdrawn, as N82 says. (1) An eviction is reported in a separate `evicted` list, the coverage the eviction actually withdrew, which needs no re-read: the data did not change and the view's copy is still right. That copy lasts until the view's next re-read: a later read from the cache, the `cacheOnly` re-read N84 prescribes after a write included, shows the evicted part as `uncached` misses, which the application fetches if it wants them (a fetching read fetches it as any miss). Evicting a page that holds points but no coverage (an invalidated page) sends nothing. An eviction belongs to the report of the call whose enforcement ran it, one event per cache per call (N73): a put that evicts pages of its own cache sends that cache one event with its `written` and its `evicted`, and pages of another cache evicted by the same call go into that cache's one event for the call, with `evicted` only, under the same `requestId`; an enforcement at a pending get's pin release (§4.9) reports in one event per cache under that get's `requestId`. The field is absent when the call evicted nothing. (2) Each cache keeps the coverage it evicted in a second coverage index, also while nobody subscribes: a removal (`invalidate`, a watermark moved back or set for the first time) lists in `removed` what it withdrew plus the part of its range that is in that index, and drops that part from the index; a write drops what it touched before it writes (§4.5), so the withdrawal after a failed write finds none of it there, and a clear (`clear`, `clearAll`, a version mismatch) empties it. The pages a `restore` trims from its own cache stay out of that cache's index, since no reader has seen them (user decision 96, 2026-11-21, narrowing N104); another cache's pages the same enforcement evicts enter that cache's index as any eviction does. A later `invalidate` or watermark withdrawal therefore reaches views still showing evicted data, and no event names a range that was never cached.
- _Subscription (N74, N80)._ `client.on('cacheChanged', fn)` hears every cache's changes; `cache.on('cacheChanged', fn)` only its own. The first listener for a cache on a client (or the first `client.on` listener) sends `subscribe`, the last one's removal `unsubscribe`; `on` stays synchronous and returns the unsubscribe. Against a worker whose hello lists no `'cacheChanged'` feature (N79) the listener is never called, nothing is posted, `client.features` is empty and a development build warns once per client.
- _Delivery (N73, N75)._ Once per mutating call, synchronously, posted when the call ends: for one call `cacheCleared` (when it cleared), then `cacheChanged`, then its `mergeWarning` events, then its response. No timer is involved. Every subscriber hears it, the writer's own tab included, with `requestId` naming the call (for a fetch, the `get` that issued it; joined gets are not named). A `clearAll` that arrived from another worker has no call on this worker, so its events carry no `requestId` (N135). A put's event arrives before the put resolves, and a fetch's before the issuing `get` resolves. A call through persistence (N58) whose answer waits for the disk still sends its event when memory changed. Messages on one port arrive in order, so a read sent after hearing an event sees that change or a later state: subscribe, then read, and no change is lost. In the SharedWorker hosting a change by any tab reaches every subscribed tab; a dedicated worker or in-process client has its own engine, so its events reach that tab only, and a page that needs another tab's data there must still send it. A connection's subscriptions go with it (dispose, `pagehide`, `bye`); after `workerLost` no event arrives.
- _Reading after an event (N84)._ An `evicted` range needs no read, whatever else the event lists (N99). When `written` is not empty, read the shown range with `get(range, { cacheOnly: true })` if a written or removed range overlaps it (the shown range as read, snapped outward to the grid as `get` snaps it, so a change at a grid point just outside an unaligned range counts) or `cleared` is set; when `written` is empty and `cleared` is set or a `removed` range overlaps the shown range, read it with a fetching `get`; otherwise do nothing. Every event a fetch causes has a non-empty `written`, so no event caused by a fetch causes a fetch, and one application call that writes nothing costs at most one fetching read per subscribed view. A `clearAll` relayed across k other workers counts as k + 1 such calls (Deploy skew, below; the dated note on N84). The cost: after a fetch's response clears the cache for a new version, other tabs show misses outside the fetched range until their next ordinary read. Bursts are the consumer's to coalesce: the integrations schedule at most one read per animation frame, and the library ships no view helper (N83).
- _Cost._ With nobody subscribed to a cache, a change posts nothing, allocates nothing and computes no withdrawn coverage (with a budget, the evicted-coverage index is still kept). With a subscriber, a call that changed the cache costs a few slot ranges it already computes, one `covered` lookup per withdrawal, and one small structured-cloned message per subscribed connection; no point data moves.
- _Interactions._ `cacheCleared` and `mergeWarning` are unchanged (N5, decision #8). Auth pending writes nothing, so it sends nothing. The persistence hook is untouched (§4.10.4): the reader report is separate, so a live tail still costs no disk write.

**Deploy skew (N125–N141, step 135).** A deploy reaches open tabs one at a time, so for a while tabs of two deploys run side by side. Before step 135 a new tab that reached the old deploy's SharedWorker was refused (`ProtocolMismatchError`, or `ConfigError` for another fetcher module) or ran the old worker's code unnoticed, and two SharedWorkers at different URLs wrote one database without knowing of each other. The rules below answer finding M5; the alternatives are recorded in `docs/design/m5-deploy-skew.md`.

- _Generations (N125, N126, N140)._ The shared hosting creates its SharedWorker under a name, the page's _generation key_ `tscache:<library version>:<fetcher module>`: the module as the page passes it, and empty without a fetcher. A SharedWorker is found by its URL and its name together, so the URL and the key between them name what a worker runs: its build, the library and the fetcher module. Pages that agree on both share one worker, as before. Pages that differ in either never share one, so a deploy that changes the library or the fetcher's URL starts a worker of its own and is never refused by the old one. The key sees the fetcher's URL, not its contents: a fetcher rebuilt behind an unchanged URL joins the running worker, which keeps the module it loaded, so a fetcher's URL should change with its contents (a hashed `?fetcher` URL, a versioned path, a query). Every page of a deploy must pass the same fetcher string. Pages that differ only in that (a page without a fetcher beside pages with one, or two strings for one module) get a worker each, of one generation: the two share nothing, both persist, and neither is told anything. Application code, cache configs and the memory budget are not in the key: N20 and N88 apply within a worker as before. Tabs of 0.1.0 and 0.2.0 pass no name, so a later release never joins their worker.
- _The newer generation (N127, N128, N130)._ The SharedWorkers of an origin announce themselves to each other on a `BroadcastChannel` (§4.7). Two workers of different generations are ranked: the higher library version, then the later start. The lower one is _superseded_, for its life; the higher one changes nothing.
- _What the application is told (N132–N134)._ A superseded worker sends `superseded { lib }` to every ready connection, and to every connection that completes `init` later, right after its `init-ok`; `lib` is the newer worker's library version. The event needs no subscription, and `client.superseded` holds its payload from then on, for code that looks later. A tab that joins a worker already superseded is sent the event before its client exists, since one request runs between `init-ok` and the client's construction: the budget op of §2.9, or, without a budget and when the worker lists `'superseded'`, one `unsubscribe { all: true }` request, a no-op on a fresh connection whose answer is not used (the port keeps order, so the event has arrived by its answer); so `createClient` resolves with `client.superseded` already set, and the event is delivered after the `modeFallback` steps in the client's one startup delivery, which runs on the next macrotask (the timer) or, if it comes first, when the port's next response or event arrives, before that message is handled: a listener attached in the same turn as `await createClient()` hears it, with or without a budget, and one attached after the delivery reads the property. Every other event that reaches the port in that window (an `authInvalid`, whether another tab's refused fetch caused it or the worker sent it because auth was invalid when this tab joined (step 142), a `cacheCleared` or `persistStopped` another tab caused, any event this section lists) is kept and delivered the same way, once and in port order with the superseded event (gate round 6 of step 135). Only events that reached the port before the client existed are kept: every later one is delivered live, inside the port's `message` listener, and the startup delivery always runs before it, so the kept events precede every later event and every later answer, a put's event still arrives before the put resolves, and a request is still pending while its own events are delivered (gate round 7 of step 135). A superseded event that arrives live sets the property then, and none is replayed. (That timing is decision concern DC4 of the proposal's §8, built with its option (a).) Only the superseded worker's tabs are told. Such a tab keeps working, from memory and its fetcher, and a reload joins the newer worker. The library never reloads a page: the application shows a prompt. An automatic reload can loop: within one library version a page served stale (an HTTP cache, a service worker's old shell) that starts later ranks newer, and after a library rollback the rolled-back worker ranks lower than the release it replaces. In a development build the client prints one `console.info` naming both library versions.
- _The feature name (N132, N79)._ `WorkerFeature` gains `'superseded'`: a worker that lists it in `hello.features` can send the event, so `client.features.has('superseded')` says whether this tab's worker reports a newer generation at all. A worker lists it when it takes part in the detection: the SharedWorker hosting, in a realm that has `BroadcastChannel`. A dedicated worker and the in-process hosting do not list it, since they never report a newer generation (N138), and neither does a SharedWorker without `BroadcastChannel`, nor a worker script from before step 135. A page can so tell a worker that has nothing to report (the name listed, `client.superseded` undefined) from one that cannot report (not listed): there `client.superseded` stays undefined for good, which means "not known", not "current". A `superseded` listener on a client whose worker does not list the name is never called, and no development warning is printed for it, unlike N80's for `cacheChanged`: in a dedicated or in-process hosting the absence is by design, and for a worker script of another library the version warning has already been printed at connect (N136). Which workers list the name is decision concern DC2 of the proposal's §8, built with its option (a).
- _Persistence (N129, N131)._ A superseded worker stops persisting: each persisted cache it tracks reports `persistStopped { reason: 'superseded' }`, after the `superseded` event, and a persisted cache opened later reports it when its open settles. It writes no data and runs no cleanup: the records are the newer generation's now, which loads and writes them as its own. A per-cache removal its tabs make (`invalidate`, `clear`, a watermark moved back or set first, a version clear) still tries to delete the stored pages it withdrew, strictly, and its call waits as any removal's does (§4.10.1; N58; step 150). No cache changes, so no `cacheCleared` and no `cacheChanged` is sent, and the worker's memory budget and its evictions go on as before (§2.9). Its `clearAll` still empties the disk.
- _`clearAll` reaches every worker (N135)._ A `clearAll` from any hosting is posted to the SharedWorkers of the origin and relayed by them (§4.10.7). Each clears its memory and runs its own disk clear as if one of its own tabs had called it, so its tabs hear `cacheCleared { reason: 'clear-all' }` and its subscribed tabs `cacheChanged { cleared: true }`, without a `requestId`, once for each message it acts on: with k other workers running, about k + 1 times for one call. The read rule (N84) answers each of those events with a fetching read, so one `clearAll` during a skew costs a subscribed view up to k + 1 of them, where N84 counts one for a call that writes nothing; what the view fetched between two of the clears is fetched again, and the read after the last event fills it. The count is bounded and k is 0 unless workers of two generations or two keys run side by side (decision concern DC1 of the proposal's §8, built with its option (a); N84 carries a dated note). The caller's promise resolves when its own disk clear has settled, as before, and does not wait for the other workers.
- _What takes no part (N138)._ The dedicated-worker and in-process hostings are per tab: they are never superseded and never announced, and only their `clearAll` is posted. A worker of 0.1.0 or 0.2.0 neither announces nor listens: it keeps writing the database beside a newer worker until its tabs close, a `clearAll` does not reach it, and its tabs are told nothing. A realm without `BroadcastChannel` detects nothing and posts nothing.
- _The library version (N136)._ The client compares the `lib` of its worker's hello with its own; when they differ, or the worker sent none, a development build warns once, naming both. With named workers that happens only when the script at the worker URL is not the page's (a script served stale, or replaced under an old page at a fixed URL). Nothing else depends on `lib`.
- _Rejections at connect (N137)._ A protocol mismatch and a second fetcher module still reject `createClient` without stepping down (N25, N30). A running worker of an older deploy no longer causes either; a stale worker script still can, and a reload with the HTTP cache revalidated cures it.

### 2.8 Snapshots (N34–N39, approved 2026-10-23)

A snapshot is what a cache knows about a range: the §3.4 payloads of its present points, clipped to the range, in an envelope that names the grid and schema they belong to, the dataset version and watermark in force, and the covered sub-ranges. It is the server-rendering hydration payload the one-format invariant promised (starter §3.7) and the cache record of the persistence sketch (`docs/roadmap.md`). It is applied in one engine call, so a seed can neither outlive a restatement nor overwrite what another tab fetched (step ⑭ R2-2).

```ts
/** What a cache knows about a range (N34): §3.4 payloads in an envelope.
 *  A fixed cache's is format 1, a calendar cache's format 2 (N114). */
type Snapshot = FixedSnapshot | CalendarSnapshot;

interface FixedSnapshot extends SnapshotBase {
  /** The envelope's schema version; each payload carries its own `format`. */
  format: 1;
  /** The grid of the cache it was taken from; hydrate refuses any other. */
  interval: number;
  alignmentOffset: number;
}

interface CalendarSnapshot extends SnapshotBase {
  format: 2;
  /** The resolved calendar interval of the cache it was taken from. */
  grid: ResolvedCalendarInterval;
  /** The slot indices of `range.start` and `range.end` (N113). */
  rangeSlots: [number, number];
  /** One pair for each range of `coverage`, in order: the slot indices of its ends. */
  coverageSlots: [number, number][];
}

interface SnapshotBase {
  /** The schema of the cache it was taken from; hydrate refuses any other. */
  fields: Record<string, Dtype>;
  /** The request it answers, snapped outward (N1), in ms. */
  range: Range;
  /** The dataset version in force when it was taken, if any. */
  version?: string;
  /** The finalized watermark in force when it was taken, if any. */
  finalizedUntil?: number;
  /** Authoritative sub-ranges of `range`, ascending; equals GetResult.coverage. */
  coverage: Range[];
  /**
   * The present points inside `range`, covered or not (N16): one payload per
   * segment of the cache with a point inside the range, holding exactly those
   * points; ascending and disjoint; fresh buffers. Each is in the
   * envelope's format.
   */
  segments: DenseSegmentPayload[];
}

interface GetOptions {
  cacheOnly?: boolean;                 // §2.3
  /** Also return `snapshot`, from the same state as the result (N36). Default false. */
  snapshot?: boolean;
}

interface GetResult {
  // …as §2.3, plus:
  /** Present when `GetOptions.snapshot` was set. */
  snapshot?: Snapshot;
}

interface HydrateResult {
  /** The ranges written, in ms, ascending and disjoint: the snapshot's coverage
   *  minus what the cache already covered or holds as provisional. */
  applied: Range[];
  /** Set when nothing was applied because the two versions differ. */
  skipped?: 'version-mismatch';
}

// CacheHandle
hydrate(snapshot: Snapshot): Promise<HydrateResult>;

/** A Snapshot with its binary parts as base64 text: a plain JSON value (N38),
 *  in the snapshot's format: a format 2 value keeps its grid and slot indices. */
type EncodedSnapshot = (Omit<FixedSnapshot, 'segments'> | Omit<CalendarSnapshot, 'segments'>) & {
  segments: EncodedSegmentPayload[];
};
type EncodedSegmentPayload = (
  | Omit<FixedSegmentPayload, 'mask' | 'fields'>
  | Omit<CalendarSegmentPayload, 'mask' | 'fields'>
) & {
  mask: string;
  fields: { name: string; dtype: Dtype; data: string }[];
};
// Exported from '.' and './engine'; no DOM, no engine code.
function encodeSnapshot(snapshot: Snapshot): EncodedSnapshot;
function decodeSnapshot(encoded: EncodedSnapshot): Snapshot;
```

**Taking a snapshot.** `get(range, { snapshot: true })` resolves with the result and its `snapshot`, both from the one engine read whose result the call returns (§4.9): with a fetcher, the read after the fetches the call awaited; with `cacheOnly` or without a fetcher, the only read. They cannot disagree: `snapshot.coverage` equals `result.coverage`, and the payloads hold the result's points. The buffers are fresh copies, never cache-owned memory (§3.3), and are transferred to the page. Equal cache state yields equal snapshots (the layout rule N15 and the tight extent of §4.2), so a snapshot can be compared and stored. `Engine.snapshot(cacheId, range)` gives the same snapshot without a read, for persistence and tests.

**Applying a snapshot: `hydrate`.** One engine call, and between two messages no other write runs (§4.7), so another tab's fetch cannot land between the check and the write. Its rules:

- _Checked first, in full._ The envelope must describe this cache: for a fixed cache `format` 1 with `interval` and `alignmentOffset` equal to the grid, for a calendar cache `format` 2 with a `grid` equal to the cache's calendar interval (a fixed cache refuses a format 2 snapshot and a calendar cache a format 1 one), and `fields` the schema's names and dtypes (key order irrelevant); then every range and every payload (by the §4.2 decoding rules), and for format 2 the stored slot indices (below). Any failure throws `TscacheError` before anything changes, as an invalid payload does (N10); an unknown cache throws `UnknownCacheError`. A snapshot with no segment, a confirmed gap, is therefore checked too (step ⑭ R6-1). A snapshot that carries a `finalizedUntil` must keep its coverage below it (N69): coverage of a slot at or after the snapshot's own watermark, which the snapshot itself calls provisional, is a malformation and throws like the others, while its points there, outside its coverage, stay legal. Taking a snapshot never produces one, since a cache never covers a volatile slot (§4.5). A malformed snapshot is rejected, never snapped or repaired: snapshots are made by the library, so a malformation is corruption.
- _Version precondition._ When the snapshot and the cache both have a version and they differ, nothing is applied, not even the watermark, and the result is `{ applied: [], skipped: 'version-mismatch' }`. A versioned `put` clears and adopts (§2.4); a seed never does, since a stale page would wipe a newer cache. A cache without a version adopts the snapshot's without clearing, as N18 does for the first versioned put; a snapshot without a version leaves the cache's alone.
- _Watermark._ The snapshot's `finalizedUntil` advances the cache's watermark as a put's `meta.finalizedUntil` does: forwards only (N17), never back.
- _Fill only where nothing is known._ The parts written are each covered range of the snapshot minus the slots the cache already covers and minus the cache's volatile region (after the advance). Inside a part the points end up exactly the snapshot's (a replace, N11: what was there had been invalidated or was provisional, never authoritative), and the part is recorded as coverage. Covered slots are never touched, so a later fetch by another tab survives; volatile slots are never touched, so a seed neither covers nor replaces a slot the browser calls provisional; and the snapshot's own provisional tail, its points outside its coverage, is not applied: the browser fetches it, as its first live `get` does anyway.
- _No events but `cacheChanged`, no warnings._ `hydrate` never clears, so it emits no `cacheCleared`; it reports no `mergeWarning`, since the points it replaces were never authoritative and may differ. It does send `cacheChanged` (§2.7) for the parts it applied, a part whose write failed included, and for the coverage its first watermark withdrew; a skipped or idempotent hydrate sends none (amended 2026-11-16, N77).
- _Result._ `applied` lists the parts written, in ms: empty when the cache already covered everything, or when the snapshot covered nothing.
- _Ownership._ The snapshot is cloned to the worker, not transferred: it stays usable, so a page can hydrate a replacement client from the same object. A `get` result's snapshot is transferred the other way, as the result's arrays are: the page owns it.

**Zone data that differs between writer and reader (N113; format 2 only).** A calendar slot's start in a zone is computed from the runtime's zone data, and two engines can hold different data: a browser updated between two visits, which reads the records an older version of itself wrote, or a Node server and the browser that hydrates its snapshot. A snapshot is written from slots and read back into slots through instants. Its _anchors_ are the instants that name a slot: the two ends of its `range`, the two ends of each coverage range, and each payload's `start`; everything else is relative (entry `i` of a payload is the `i`-th slot after the slot of its `start`). Format 2 stores, beside each anchor, the slot index its writer gave it: `rangeSlots`, `coverageSlots` and each payload's `startSlot`. The watermark has none: it is an instant, names no slot, and every reader places it with its own zone data.

- _What a reader checks._ Every anchor must be a slot start, as for format 1, and must be the start of the slot its stored index names. Since slot starts are strictly increasing, an anchor passes exactly when its slot starts at the same instant for writer and reader. A failure refuses the snapshot as a malformed one is refused: `hydrate` throws `TscacheError` and changes nothing, and a load skips the page, which the cache rewrites at its next flush (§4.10.5).
- _What then holds._ Coverage and points are in the writer's slots: every bar is on the local date, week or month its writer put it on. A difference that reaches an anchor refuses the record: an offset that changed from some date on, or a move across the date line that one runtime lacks, differs at every later slot, the record's last included.
- _What stays open, by decision._ A difference at a slot the snapshot names that is no anchor's. Within a slot (a daylight-saving date or rule that differs): the bar stays in its slot and reads at the reader's start of that slot, an hour from the instant it was put at; a daylight-saving rule that one runtime lacks applies silently when both ends of the record fall in the season where the two agree. A cache returns, for a bar, the start of its slot under its own zone data, so a reader that refused the record and fetched would return the same instant; refusing would add a signal and a fetch, not a better instant. Across slots (a skipped date that two runtimes date a day apart, inside the record): the bar stays in a slot whose instant belongs to a neighbour for the reader. `docs/design/calendar-grid.md` §5.6 and §9.1 list the cases; the contract tests pin each outcome.
- _The work is bounded before it starts._ A snapshot's _charge_ is 24 for its range, 36 for each coverage range, 12 for each payload and 12 for a watermark, computed from the lengths of `coverage` and `segments` with no lookup. It is at least the offset lookups the snapshot causes in a `hydrate` into a cache that covers nothing of its coverage, and in a load. `hydrate` refuses a snapshot whose charge exceeds the budget of 524,288 lookups with `TscacheError`, before any lookup; a `hydrate` into a cache that already covers part of the snapshot's coverage applies more, smaller parts and makes at most 12 lookups more for each of the receiver's own coverage ranges inside it, which is outside the charge and the budget: the budget bounds what a snapshot can ask for, not what the receiver's own fragmentation costs. Outside it too is the `cacheChanged` event a `hydrate` sends while a tab is subscribed (§2.7): the worker converts each range of the event once more, at most 12 lookups a range, so a hydrate into a cache that knows nothing makes at most its charge plus 12 for each range of its event. A grid in `"UTC"` looks nothing up and has no budget. Taking a snapshot has none either: it costs in proportion to the cache's own payloads and coverage ranges (at most 36 lookups for the range, 12 for each coverage range and 6 for each payload).
- _Assumption._ One engine sees one set of zone data from start to stop.

**Old workers (N37).** The op is additive and `PROTOCOL_VERSION` stays 1. A worker from before it (a stale cached script, §3.1) answers `unknown op`, so `hydrate` rejects with `TscacheError` and the cache is as it was; a `get` with `snapshot: true` from such a worker returns no `snapshot`. An app treats a failed `hydrate` as "not seeded" and lets the cache fetch: hydration is an optimisation, never a requirement for correctness.

**Encoding for HTML (N38).** A snapshot holds `ArrayBuffer`s and a `Uint8Array`; a page carries text. `encodeSnapshot` returns the snapshot with each payload's mask and field data as base64 strings: a plain JSON value the app serialises with `JSON.stringify` next to its own data (the columns it renders, say), and `decodeSnapshot` restores it. The byte form survives what JSON loses: `NaN`, a legal field value, becomes `null` in JSON. `decodeSnapshot` checks the shape only: an object with the envelope's fields of the right JavaScript types (`format` 1 or 2, numbers, strings, arrays, `fields` an object of strings, and in each payload a `mask` and every `data` as a base64 string that `atob` accepts), and throws `TscacheError` for anything else, leaving its input unchanged. Both formats are carried (N114): a format 2 envelope and its payloads keep their `grid`, checked only to be an object with a string `unit`, and their slot indices as numbers, checked position by position, holes included (`rangeSlots` an array of exactly two numbers, `coverageSlots` an array whose every position holds such a pair, each payload's `startSlot` a number); each payload is rebuilt in its own format. That there is one pair for each coverage range, and what the grid and the indices mean, are `hydrate`'s to check. It restores the buffers and checks nothing more: lengths, ordering, alignment and the schema are `hydrate`'s to check against the cache. Escaping for a `<script>` element (every `<` as `\u003c`) stays with the app, since it depends on how the page is built. Both functions use the native `Uint8Array.prototype.toBase64` and `Uint8Array.fromBase64` where the runtime has both (detected once, at load) and `btoa`/`atob`, which browsers and Node provide, otherwise; the text is the same either way, and `fromBase64` accepts what `atob` accepts. Neither uses the DOM. Persistence needs neither: IndexedDB stores the buffers.

**Server rendering.** The server reads with an in-process client, `get(range, { snapshot: true })`. The page carries two forms of the answer: the result's columns, so the server's render and the browser's hydration render agree before any client exists, and the encoded snapshot, for the cache. The browser decodes the snapshot and calls `hydrate` before its first live read; that read then fetches only what the snapshot did not cover, typically the provisional tail. A calendar cache in a zone adds one requirement: the server's zone data should be current (Node's ICU data), since `hydrate` refuses a snapshot whose anchors the browser's zone data places in other slots, and the page then fetches what the snapshot held. A page's snapshot is as old as the page. With a versioned dataset a stale snapshot is refused; a cache created without a version adopts the snapshot's, and the first response reporting a newer version clears it and is applied, with fetches then in flight re-issued once (N29). Without a version a seed is no staler than the server's render was. The helpers of the examples and integrations (`putSeeds`, `putCovered` and their encodings) are replaced by this API in the step that adds it (N39). A public reader that derives `GetResult` columns from a snapshot can be added later without changing the format (N38).

### 2.9 Memory budget and stats (N86–N105, step 121)

Nothing bounded the memory a cache held: a SharedWorker holds every tab's caches and outlives its last tab, and a server's long-lived `Engine` holds its caches for the life of the process. An application may now set a byte budget, which the engine enforces by evicting the least recently used pages that nothing pins, and read what the caches hold. It answers finding M3; the alternatives are recorded in `docs/design/m3-memory.md`.

```ts
interface ClientOptions {
  // …§2.1, plus:
  memoryBudget?: number;
}
interface TscacheClient {
  // …§2.1, plus:
  memoryStats(): Promise<MemoryStats>;
}
// ./engine
interface EngineOptions {
  memoryBudget?: number;
}
new Engine(options?: EngineOptions);
engine.memoryStats(): MemoryStats;

interface MemoryStats {
  /** The budget in force, in bytes; absent when none. */
  budget?: number;
  /** Bytes the segments of every cache hold, as counted below. */
  bytes: number;
  /** Of those, bytes in pages pinned now; 0 without a budget. */
  pinnedBytes: number;
  /** Pages evicted since the budget took effect; 0 without a budget. */
  evictedPages: number;
  /** One entry per cache, ascending by id: its bytes and the pages that hold points. */
  caches: { cacheId: string; bytes: number; pages: number }[];
}
```

- _What is counted (N90)._ The bytes the engine's segments have allocated: for each segment, its capacity times the bytes of one slot across its fields, plus its presence mask of `ceil(capacity / 8)` bytes. Spare capacity counts, so a sparse page pays each segment's 64-slot minimum. Coverage ranges, merge warnings, read results and snapshots, put batches and the other transient copies of a call, a flush's or a load's records, and object overhead are not counted: the figure is a floor of the worker's memory, and a budget bounds cached points, not the process. A load holds one cache's records twice for one step, and a get over a long range holds its result once more until it is transferred. The count is close to, not equal to, the ArrayBuffer bytes the performance suite gates, which leave out typed arrays V8 keeps on its heap.
- _Scope and configuration (N87–N89, N100, N103)._ One budget per engine, shared by every cache of it: in a SharedWorker every tab that reaches the same worker, which since step 135 is every tab that passes the same worker URL and the same generation key (§2.7, Deploy skew; corrected under DC3 of the M5 proposal, the dated note on N87), in a dedicated worker one tab, in-process one `createClient`, on a server one `Engine`. Workers of two generations, or of two keys within one deploy, have a budget each: the budgets are not shared and do not add up to one bound, so while both run the origin may hold the sum of the two. A positive safe integer, or `ConfigError` from `createClient` and the `Engine` constructor. There is no default: without a budget nothing is evicted, nothing is counted and nothing is pinned. The first budget an engine receives holds for its life; a later client's other value is ignored, a development build warns naming both, and `memoryStats()` reports the budget in force. Only an engine that holds no cache takes a budget: the SharedWorker's engine is created before any tab connects, so its budget arrives by op (§3.2), which `createClient` sends after `init-ok` and before it resolves; a budget that reaches an engine already holding a cache, even an empty one, is ignored in the same way. A tab of an older deploy without the option that opened a cache first keeps the worker unbudgeted until it restarts, when the two deploys share a worker: a deploy that changes the library or the fetcher's URL has a worker of its own since step 135, whose engine takes the first budget its own tabs send, and the superseded worker keeps its own budget, or its lack of one, until it ends (the dated notes on N88 and N103).
- _Eviction (N91, N92, N102)._ The unit is the page, a cache's `segmentSlotCap` slots from a multiple of it (N15). Every page that holds points has a place in one engine-wide use order. A use is a read of points (`get`, orchestrated or `cacheOnly`, and a snapshot), for every page the request overlaps that holds points, and a write of points (`put`, an orchestrated fetch's put, `hydrate`, and a persistence load's `restore`), for every page the call wrote to: stored or replaced points in, a replace that emptied the page included (such a page leaves the order), and never a page the call merely spans, nor one a failed write did not reach; `coverage()`, `invalidate`, `setFinalizedUntil`, `memoryStats()` and the orchestrator's coverage probes are not. The order is a counter, not a clock. Enforcement runs synchronously at the end of every mutating call and of `restore`, and whenever a pin is released, never between a call's write and its coverage: it evicts the least recently used unpinned pages until the counted bytes are at or below the budget, or nothing evictable is left. A call's own writes are the most recent pages, so they go last, within the same call when nothing else is left; a `put`, `hydrate` or `restore` larger than the budget keeps only its newest part. In a SharedWorker every tab's reads and writes are uses of the one order, so a page any tab reads stays; a tab's copy of an evicted range (its `GetResult`) is unaffected, and its next read of the range fetches it again.
- _Pins (N93, N94, N97)._ A page is skipped while it holds a provisional point (at or after the watermark), or while a pending orchestrated `get` needs it: its request plus one slot on each side, from its first round until its read (§4.9). Nothing else is pinned. The budget is soft: pinned pages may hold the engine above it, a single read larger than the budget among them; `pinnedBytes` reports it, and the enforcement at the pins' release evicts the excess.
- _The safety rule (N96)._ Evicting a page drops every segment on it and withdraws the page's whole slot range from coverage in the same synchronous step, so no read can mistake an evicted page for a confirmed gap: a `get` over it returns no point there and an `uncached` miss for the page's part of the request, so an orchestrated read fetches it again and a `cacheOnly` read says it is missing. The confirmed gaps on the page are forgotten with it. With a backend that answers consistently, a budgeted cache's coverage and covered points are therefore a subset of what an unbudgeted engine fed the same calls would answer. With an inconsistent backend the budgeted cache reflects the latest put: after a page is evicted, a put without a range that omits a point the backend sent earlier leaves that point absent inside the put's new coverage, where an unbudgeted engine would still hold it (user decision of 2026-11-17, N96). Eviction changes nothing else: not the version, not the watermark, not another page's coverage, and it is not a mutating call. Visible effects that follow from N16: an invalidated page that is evicted stops showing its stale points, and a refetch of an evicted page is compared with nothing stored, so `warnOnOverlapDiff` cannot report a restatement there.
- _Persistence (N95, N105)._ The disk follows memory: the next flush deletes an evicted page's record, relaxed and not as a removal (§4.10.9). Evicted history is therefore fetched again from the network, in this session and the next. Pages that hold coverage and no point (confirmed gaps) count 0 bytes, are never evicted and keep their small records.
- _Reporting (N98, N99)._ `memoryStats()` reports the engine behind the client, in a SharedWorker the caches of every tab of that worker, never another generation's; it is a call, not an event, so an application that watches memory polls it on its own clock. Without a budget it walks every cache's segments, which only its caller pays. Readers hear evictions through `cacheChanged`'s `evicted` list (§2.7).
- _Interactions._ `cacheOnly` reads are uses; over an evicted range they return `uncached` misses, which a reader that only reads `cacheOnly` must fetch itself. `hydrate` refills an evicted range of the same version as it would fill a fresh cache (N35), and its applied pages are uses. A version-mismatch clear, `clear` and `clearAll` drop the cache's pages from the order and the count. Auth pending writes nothing and pins nothing beyond the get's own life.
- _Cost._ Without a budget, nothing per operation: no order is kept, nothing is counted, no pin is registered and no evicted coverage is kept; the orchestrator's check is a field read. With a budget, a read moves each page it overlaps in the order, a write also re-counts the bytes of the pages it touched, an orchestrated get registers and releases one pin, and an eviction costs a binary search, the removal of the page's segments, one coverage subtraction and one `covered` lookup, paid for by the memory it frees.
- _Old workers (N101)._ Against a worker whose hello lists no `'memoryBudget'` feature (a worker script from before it) the client sends nothing, a development build warns once, `createClient` resolves without a budget, and `memoryStats()` rejects with `TscacheError`.

### 2.10 Grid arithmetic for the page: `@anishbenji/tscache/grid` (N116, step 129)

A page does grid arithmetic too: a view decides whether a `cacheChanged` range touches it by snapping its own range outward as a read does (§2.7), and a chart looks one bar past an edge or floors `now` to the forming bar. On a calendar grid a fixed step is wrong at every edge, so the package exports the arithmetic the engine itself uses, for both kinds of interval:

```ts
// '@anishbenji/tscache/grid': grid.ts and errors.ts only; no client, no engine.
/** `range` as a cache reads it: snapped outward to the grid (N1). */
function snapRange(
  range: Range,
  interval: number | CalendarInterval,
  alignmentOffset?: number,
): Range;
/** The start of the slot that contains `t`: the grid point at or before it. */
function slotStart(
  t: number,
  interval: number | CalendarInterval,
  alignmentOffset?: number,
): number;
/** The start of the slot after the one that contains `t`. */
function nextSlotStart(
  t: number,
  interval: number | CalendarInterval,
  alignmentOffset?: number,
): number;
```

They take a config's `interval` and `alignmentOffset` as given and validate them as `cache()` does (`ConfigError`, in `cache()`'s order: the calendar interval's fields, then the offset); a range or instant the cache would reject throws `InvalidRangeError`: a range as `get` rejects it, and for `slotStart` and `nextSlotStart` an instant that is not a finite number within ±(2^53 − 1) (a string or `NaN` included), one outside a calendar's domain, or one whose slot start, or next slot start, on a fixed grid is no safe integer. On a calendar grid's last slot `nextSlotStart` returns the end of the domain. `snapRange` equals the engine's `toMs(snapOut(range))`, and `slotStart` and `nextSlotStart` its two primitives (§4.1), on both kinds of grid. Calendar grids made through this entry share one context (§4.1) per realm, under §4.1's one rule: the context holds a call's grid only once the whole call has succeeded, so a call rejected for its interval, its offset, its range or its instant holds none and moves none. The shared context holds at most 64 grids, the least recently used dropped first: a page may pass any number of descriptors, a zone in every spelling among them, and each is a grid as written (N112). An application that never imports the entry pays nothing for it.

## 3. RPC protocol

### 3.1 Handshake (locked)

On connect, the worker immediately reports its protocol version; the client refuses on mismatch with `ProtocolMismatchError`. Protects against package skew and stale cached worker scripts. The optional `features` field (N79) was added with the user's explicit approval of 2026-11-16, which amended this locked section; a client keeps only the names it knows and ignores the rest, and an older client ignores the field. The optional `init.script` field (step 158) was added under user decision #172 A of 2026-11-27, which amended this section again: the page sends the URL it passed to the `SharedWorker` constructor, resolved as the constructor resolves it (in a document through an anchor element made in the XHTML namespace, so in an SVG or other XML document too, which applies the document's base URL and its encoding to the query; without one with `new URL` against `location.href`), and the worker uses it as its generation identity (§4.7, Generations); an older worker ignores the field, and a worker that receives none uses its own `self.location.href`. A page that has a Trusted Types default policy sends no `script`, since the policy may rewrite the URL the constructor uses and the page cannot learn the result (step 158, round 1), and a worker whose first `init-ok` arrives without a string `script` from any protocol-valid `init` is compared on the URL its script was served from, as before step 158 (step 158, round 2). A page whose origin is `https:` (a frame that inherits it, such as `about:blank` or `srcdoc`, counts; step 158, round 3) that resolves an `http:` worker URL sends no `script` either, since a browser that upgrades insecure requests opens the worker on the `https:` URL, which the page cannot know (step 158, round 2). A page that passes a `TrustedScriptURL` sends no `script` either, since the constructor reads its value without converting it and a conversion by the page may differ; the worker is compared on the URL its script was served from (step 158, round 3).

```ts
const PROTOCOL_VERSION = 1;

// worker → client, unprompted on connect. clientId is assigned by the
// worker per connection (N23) and prefixes the client's request ids (§2.7).
// lock names the Web Lock a SharedWorker holds for its lifetime (N32);
// absent where there is none. features lists the optional features the
// worker offers (N79, amended 2026-11-16; 'memoryBudget' since N101,
// 'superseded' since N132, 'calendar-grid' since N119); absent from older workers.
// lib is the worker's LIB_VERSION, kept as PortClient.lib for development
// messages only (warnWorkerLib and noteSuperseded): the first compares it with
// the page's (N136), the second names it when the worker is superseded (N132):
{ t: 'hello', protocol: 1, lib: '0.3.0', clientId: 'c1', lock?: 'tscache-worker:<uuid>',
  features?: ['cacheChanged', 'memoryBudget', 'superseded', 'calendar-grid'] }
// client → worker (also carries fetcher config so the worker can import it, and, from a SharedWorker hosting, the URL its page passed to the constructor, #172 A):
{ t: 'init', protocol: 1, fetcher?: { module: string, context?: unknown }, script?: string }
// worker → client:
{ t: 'init-ok' } | { t: 'init-err', error: WireError }
```

### 3.2 Message envelopes

```ts
type WireError = { name: string; message: string; code?: string; data?: unknown };

// request/response (client → worker → client), id correlates; the wire id is
// the <seq> half of the public RequestId ('<clientId>:<seq>', §2.7):
{ t: 'req', id: number, op: Op, params: unknown }
{ t: 'res', id: number, ok: true,  result: unknown }
{ t: 'res', id: number, ok: false, error: WireError }

// broadcast (worker → every connected port), scope-discriminated (N5):
{ t: 'evt', scope: 'client',  event: string, payload: unknown }
{ t: 'evt', scope: 'cache',   cacheId: string, event: string, payload: unknown }
{ t: 'evt', scope: 'request', cacheId: string, requestId: string, event: string, payload: unknown }

// controlled detach (worker → one port): the server is dropping this port,
// so the client treats it as closure, during the handshake or after (step ⑨ R5-1;
// a browser MessagePort fires no close event)
{ t: 'bye' }

type Op = 'cache' | 'get' | 'put' | 'invalidate' | 'clear' | 'clearAll'
        | 'setFinalizedUntil' | 'updateAuth' | 'dispose'
        | 'hydrate'        // §2.8 (N36); additive, so the protocol stays 1 (N37)
        | 'subscribe' | 'unsubscribe'    // §2.7 (N74); additive (N79)
        | 'memoryBudget' | 'memoryStats'; // §2.9 (N101); additive, in hello.features

// subscribe / unsubscribe params: one cache, or every cache:
{ cacheId: string } | { all: true }

// memoryBudget: sent once after init-ok when the option is set, before
// createClient resolves; the answer is the budget in force (N88, N103):
params { bytes: number }          result { budget?: number }
// memoryStats: params {}; result MemoryStats (§2.9)

// the change event, cache-scoped, to subscribed connections only (N74):
{ t: 'evt', scope: 'cache', cacheId, event: 'cacheChanged',
  payload: { cacheId, written: Range[], removed: Range[], cleared: boolean,
             evicted?: Range[], requestId?: string } }

// the deploy-skew event, client-scoped (N132): to every ready connection
// when its worker is superseded, and to each later one after its init-ok:
{ t: 'evt', scope: 'client', event: 'superseded', payload: { lib: string } }

// the auth event, client-scoped (§4.9, design b): to every ready connection
// once per flip, and to each later one after its init-ok while auth is
// invalid (#106 C, step 142):
{ t: 'evt', scope: 'client', event: 'authInvalid',
  payload: { error: { name: string, message: string }, context: unknown } }

// the refusal of a second fetcher module (N141), in the existing code field:
{ t: 'init-err', error: { name: 'ConfigError', message: string, code: 'fetcher-conflict' } }
```

SharedWorker: one RPC server, N ports; `evt` fans out to all ports, except `cacheChanged`, which goes only to the connections subscribed to its cache or to every cache. Dedicated worker / in-process: same protocol over one port (in-process uses a direct in-memory port pair — the RPC layer is exercised even without a worker, and unit tests run against the engine beneath it).

Workers do not talk to each other on a port. The SharedWorkers of an origin share a `BroadcastChannel`, `tscache-workers`, whose messages carry a version of their own (§4.7, Generations); none of them crosses a port. Step 135 therefore adds no op, no message and no field to the port: it carries one more client-scoped event name (`superseded`), one more name in `hello.features`, one more value of `persistStopped`'s `reason`, and the refusal's `code` in the existing `WireError.code` of an `init-err`. An older client ignores an event name and a feature name it does not know, passes an unknown `reason` on as a string, and rebuilds a `ConfigError` from its name and message; a newer client that meets an older worker sees no `'superseded'` in `client.features`. `PROTOCOL_VERSION` stays 1 (N79, N37).

### 3.3 Transfer semantics (locked)

`get` results: the worker copies requested slices out of cache-owned buffers, then **transfers** the copies (zero-copy move of the copy; cache-owned memory is never transferred). `put`/`FetchResponse` typed arrays are transferred into the worker where possible and are consumed — documented. No SharedArrayBuffer in v1. A `get` result's snapshot (§2.8) is made of fresh payloads and is transferred with the result; a `hydrate` request's snapshot is cloned, so the caller keeps it.

### 3.4 Segment transfer payload — one format, three uses (locked invariant)

The same self-describing structure is the RPC wire format, the future IndexedDB persistence value, and the SSR hydration payload serialized into HTML. As built, all three carry it inside a snapshot (§2.8): a `get` result's snapshot and a `hydrate` request cross a port with it, while ordinary `get` and `put` carry plain columns (§3.3); each persisted page record holds one (§4.10.2, shipped with persistence); and the SSR payload is an encoded snapshot. Every design change must keep all three viable.

```ts
type DenseSegmentPayload = FixedSegmentPayload | CalendarSegmentPayload;

/** A cache on a fixed grid. */
interface FixedSegmentPayload {
  format: 1; // payload schema version (persistence requirement)
  layout: "dense"; // future: 'columnar', ...
  start: number; // aligned first-slot timestamp
  count: number; // slot count; t_i = start + i * interval
  interval: number;
  alignmentOffset: number;
  mask: Uint8Array; // ceil(count/8) bytes, 1 bit per slot
  fields: { name: string; dtype: Dtype; data: ArrayBuffer }[];
}

/** A cache on a calendar grid (N114, amended 2026-11-21). */
interface CalendarSegmentPayload {
  format: 2;
  layout: "dense";
  start: number; // the start of the first slot
  count: number; // slot count; slot i is the i-th slot after the slot of start
  grid: ResolvedCalendarInterval; // in place of interval and alignmentOffset
  startSlot: number; // the slot index the writer gave start (N113)
  mask: Uint8Array;
  fields: { name: string; dtype: Dtype; data: ArrayBuffer }[];
}
```

**Two formats, one structure (amended 2026-11-21, user decision 83, N114).** A fixed cache writes format 1, byte for byte as before; a calendar cache writes format 2, whose rule for slot `i` is what the decoder always computed (the slot of `start`, then `count` slots from it). A reader accepts the format of its own grid and refuses the other, and an engine from before format 2 refuses it as an unsupported format, never misreading it. The invariant holds: one self-describing structure for RPC, IndexedDB and server rendering. The key order above is part of each format: writers (`transferPayload`, `encodeSnapshot`) and `decodeSnapshot` list the keys in it, so the JSON text of a snapshot, which a server-rendered page carries and an application may hash, is a function of the data; a format 1 payload's text is what 0.2.0 wrote.

A `Snapshot` (§2.8, N34) is a set of these payloads, clipped to a request, in an envelope naming the grid, the schema, the dataset version, the watermark and the coverage: the SSR hydration payload of this invariant, and the cache record of the persistence sketch in `docs/roadmap.md`.

Settled persistence notes (roadmap §3.7): write-behind only (dirty-segment set, debounce + `pagehide` flush), volatile region excluded, coverage reconciled against actual segment presence on hydrate, `format` field mandatory. Specified in §4.10: the dirty set is kept per page, the stable container of segments (N15); a page record is a `Snapshot` of its page's covered ranges, so its coverage is stored with exactly the points a load applies (N55).

## 4. Module layout — `packages/tscache/src`

Dependency rule: `engine/*`, `grid`, `coverage`, `segment/*` import nothing from `rpc/`, `client/`, or `orchestrator/` and contain no DOM/worker references. Arrows point at importers.

```
types.ts            public shared types (Range, Dtype, CacheConfig, GetResult, Miss, events,
                    Snapshot, HydrateResult, EncodedSnapshot, DenseSegmentPayload)
errors.ts           §2.6 taxonomy
random-id.ts        randomId: the ids of workers and of clearAll calls on the workers' channel
grid.ts             ms↔slot conversion — the single fencepost site (N1, N9): fixed grids, and
                    calendar grids with their zone lookups and tables of slot starts (N118)
coverage.ts         coverage index on slot ranges: sorted disjoint ranges, binary
                    search, splice on merge, subtraction (invalidate), miss computation
snapshot.ts         encodeSnapshot/decodeSnapshot: a Snapshot as a JSON value and back (N38);
                    imports types and errors only, so the '.' entry carries no engine code
segment/
  types.ts          Segment interface: extent / size / bytes / lookup / slice / countIn /
                    sliceInto / mergeFrom / transferPayload (§4.2)
  assert.ts         programming-error checks shared by segments and the merge path
  dense.ts          DenseSegment: implicit timestamps, presence bitmask, typed arrays
  payload.ts        DenseSegmentPayload encode/decode (one-format-three-uses lives here)
engine/
  validate.ts       CacheConfig validation and defaults
  batch.ts          put validation: alignment (offset-aware), sort, dup, field/length,
                    range; converts a batch to slot terms
  merge.ts          put path: SegmentStore — segment selection, K-gap splitting, slot-cap
                    pages, new-wins merge
  overlap.ts        overlap-diff detection for the opt-in merge warning
  read.ts           read path: present-point extraction across segments, coverage
                    intersection, 'uncached' misses, ms conversion of the result
  snapshot.ts       snapshots: payloads clipped to a request, validation of an incoming
                    snapshot, and the hydrate plan in slot terms (N34–N36)
  cache.ts          CacheState: one cache's store, coverage, watermark and version;
                    put/get/invalidate/clear/setFinalizedUntil in ms; the internal seam
                    persistence reaches it through (§4.10.5)
  restore.ts        CacheState.restore's implementation, installed by the persister, so
                    only the lazily loaded persistence chunk carries it (§4.10.5, §4.10.8)
  memory.ts         MemoryBudget: an engine's byte budget — the counted total, the use order
                    of pages, the pins of pending gets, and enforcement by evicting the least
                    recently used unpinned pages (§2.9, §4.6, N86–N105)
  emitter.ts        minimal typed emitter for engine events (engine/ must not import client/)
  engine.ts         Engine: caches map keyed by id, get-or-create with config conflicts (N4,
                    N20), cacheId-first ops, cacheCleared events; pure in-process API —
                    unit-test target, './engine' export surface
persist/            IndexedDB persistence (§4.10); imports engine/, never imported by it
  records.ts        CacheRecord, PageRecord; the canonical records of a cache state
  store.ts          PersistStore, StoredCache, WritePlan, PageRange: the test seam
  idb-store.ts      openIdbStore: the IndexedDB adapter
  persister.ts      Persister: load at open (abandoned by any change), change tracking, the
                    writer (one job at a time, one deadline each), flush, clearAll
  lazy.ts           the chunk loaded with import(): the persister, the IndexedDB adapter
                    and clearDisk (§4.10.8)
  hosted.ts         HostedPersistence: the RPC server's persistence in the SharedWorker,
                    loading lazy.ts at the first persisted cache or clearAll (§4.10.8)
  clear-only.ts     ClearOnlyPersistence: the dedicated-worker and in-process hostings'
                    persistence, which persists nothing and empties the database at clearAll,
                    loading lazy.ts then; lazyIdbStore (§4.10.7, N66)
  clear-disk.ts     clearDisk: the clear-only database call, in the lazy.ts chunk (N66)
  clear-posts.ts    ClearPosts: when a hosting's clearAll is posted to the other workers,
                    and the clear ids it has seen (N135)
orchestrator/
  orchestrator.ts   fetcher loading, miss coalescing, in-flight subtraction (§4.9.1), version
                    fence, orchestrated get, updateAuth
  auth.ts           auth state: valid → invalid (broadcast once) → valid again on updateAuth
rpc/
  protocol.ts       PROTOCOL_VERSION, message types, (de)serialization helpers
  server.ts         worker-side shell: ports, envelope dispatch → engine/orchestrator, evt fanout
  port-client.ts    client-side port wrapper: req/res correlation, handshake, evt re-emit
  lifetime.ts       the worker's lifetime Web Lock: held by the SharedWorker, watched by
                    shared-mode clients (N32)
  workers-channel.ts the BroadcastChannel the SharedWorkers of an origin share, and the post
                    of the hostings that only post their clearAll on it (N127, N135)
  generations.ts    a SharedWorker's part in that channel: announce and present, the rank and
                    the same-generation rule (N127, N128, N140)
client/
  client.ts         createClient: fallback chain (shared → dedicated → in-process), pinning
  hosting.ts        the three hostings: each a connected PortClient or a HostingError;
                    loads in-process.ts with import() when the chain reaches it
  in-process.ts     the in-process hosting: RpcServer(new Engine()) over a MessageChannel;
                    a chunk of its own, so a worker-hosted page never loads the engine
  cache.ts          CacheHandle facade
  events.ts         typed emitter
  dev.ts            development-only console output: merge warnings printed by the page that
                    made the write (resolved decision #8), the missing-feature and budget
                    warnings, the library-version warning and the superseded note (N132, N136)
entries/
  index.ts          '.'        → createClient + public types/errors
  worker.ts         './worker' → SharedWorker (addEventListener('connect')) + dedicated
                    (the worker global attached as a port, addEventListener('message')) entry
  engine.ts         './engine' → Engine direct (SSR/Node, tests)
  fetcher.ts        './fetcher' → fetcher author surface: types + AuthInvalidError, zero other imports (N6)
  grid.ts           './grid' → snapRange / slotStart / nextSlotStart for the page (§2.10, N116);
                    imports grid.ts and errors only
  vite.ts           './vite' → fetcherUrl(), the Vite plugin for the fetcher module (N40, N41);
                    imports Vite's types only, so it adds no runtime dependency
vite/
  fetcher-url.ts    the plugin: a `?fetcher` import resolves to the module's URL with its
                    exports kept; a chunk of its own in a build, a file URL for server code
                    and, when a browser environment builds with worker format 'iife', one
                    warning through Vite's logger (the worker cannot split off §4.10.8's
                    chunk); it never changes the worker format (step 54, within N41's scope)
                    The warning's opening words, `[tscache] Vite builds workers as IIFE`,
                    are a stable contract: apps filter it with a customLogger (site/guides/
                    vite.md); changing them is a breaking change (step 56, user decision #18)
  urls.ts           devUrl and serverFileUrl: the URLs the plugin builds for the dev
                    server and for server code, each encoded as the inverse of what decodes it
```

`package.json` exports: `.`, `./worker`, `./engine` (locked) + `./fetcher` (N6, accepted 2026-06-11) + `./vite` (N40, 2026-10-23; `vite ^8.0.0` as an optional peer dependency, the one major the tests build with). ESM-only (resolved decision #6). `tsconfig` strict with `isolatedDeclarations: true`.

### 4.1 Internal contracts — `grid.ts` and `coverage.ts` (N9, approved 2026-10-03; calendar grids N106–N124, 2026-11-21)

Internal modules: not exported from any package entry, except that the `./grid` entry (§2.10) wraps three of `grid.ts`'s functions. Contract tests (step ③, and step 129 for calendar grids) pin this surface.

**Supported domain: safe integers.** Timestamps and slot indices are safe integers (|x| ≤ 2^53 − 1), so every `± 1` on a slot and every ms↔slot conversion is exact. Values outside the domain are rejected at the boundary as described below (user-confirmed 2026-10-03). A calendar grid's domain is narrower (below).

```ts
// grid.ts — every ms↔slot conversion in the codebase goes through here (N1).
/** A fixed grid. The functions do not validate it: they assume interval is a
 *  positive safe integer and alignmentOffset an integer in [0, interval),
 *  which config resolution guarantees (resolveGridFields, below). */
interface FixedGrid {
  interval: number;
  alignmentOffset: number;
}
/** A calendar grid (N106): the resolved descriptor and the grid's own state
 *  (arithmetic, zone lookups, tables). One object per descriptor and context. */
interface CalendarGrid {
  readonly interval: ResolvedCalendarInterval;
  readonly alignmentOffset: 0;
  readonly calendar: Calendar; // opaque outside grid.ts
}
type Grid = FixedGrid | CalendarGrid;
/** A cache's grid: its own fixed grid, or the calendar grid of its descriptor
 *  in `context` (default: one shared by callers that name none). CacheState
 *  holds it as `grid`; every conversion takes it, never the config. */
function gridOf(
  config: Pick<ResolvedCacheConfig, "interval" | "alignmentOffset">,
  context?: CalendarGridContext,
): Grid;
/** Validates a config's grid fields and applies their defaults (§2.2);
 *  ConfigError naming the field. Used by config resolution and by './grid'. */
function resolveGridFields(
  interval: unknown,
  alignmentOffset: unknown,
): Pick<ResolvedCacheConfig, "interval" | "alignmentOffset">;
/** Inclusive on both ends; safe-integer slot indices; start <= end. Slots
 *  may be negative (timestamps before the grid origin). */
interface SlotRange {
  start: number;
  end: number;
}

/** The two primitives; every function below reduces to them.
 *  floorSlot: the slot at or before t. startOf: the instant a slot starts at
 *  (msOf is the same function). On a fixed grid both are arithmetic. On a
 *  calendar grid they check the domain (below) and throw InvalidRangeError. */
function floorSlot(t: number, g: Grid): number;
function startOf(slot: number, g: Grid): number;

/** True when t is a safe integer lying exactly on the grid:
 *  (t - alignmentOffset) % interval === 0 in exact integer arithmetic, for
 *  every safe-integer t (the literal floating-point expression is not the
 *  definition: its subtraction can round near ±2^53). On a calendar grid:
 *  t is a safe integer and startOf(floorSlot(t)) === t. False for anything
 *  else, including fractions, NaN, |t| >= 2^53 and an instant outside a
 *  calendar's domain. */
function isAligned(t: number, g: Grid): boolean;
/** Slot of an aligned timestamp. Throws RangeError if t is not aligned —
 *  callers validate first (put validation reports PutError 'misaligned'). */
function slotOf(t: number, g: Grid): number;
/** Timestamp of a slot: alignmentOffset + slot * interval on a fixed grid;
 *  startOf on a calendar grid. */
function msOf(slot: number, g: Grid): number;
/** Whether a slot has a timestamp callers may use: a safe-integer one on a
 *  fixed grid, a slot of the domain on a calendar grid. */
function inDomain(slot: number, g: Grid): boolean;
/** The two bulk conversions, which decide the grid kind once per call: a
 *  put's first n timestamps into slots (returns the first that is not
 *  aligned or not above its predecessor, as it was read), and a read's ascending
 *  slots into timestamps, in place. On a calendar grid each applies the fill rule (below) first. */
function slotsOf(
  timestamps: ArrayLike<number>,
  n: number,
  g: Grid,
  out: Float64Array,
): { index: number; timestamp: unknown } | undefined;
function msInto(slots: Float64Array, g: Grid): void;
/** get/invalidate input → slots, snapped OUTWARD: start floors to the slot at
 *  or before it, end ceils to the slot at or after it. Never narrower than the
 *  input. Throws InvalidRangeError if either endpoint is not a finite number
 *  within ±(2^53 − 1), if start > end, or if the outward snap lands on a grid
 *  point beyond ±(2^53 − 1). start === end is legal (one slot if aligned,
 *  else two). */
function snapOut(r: Range, g: Grid): SlotRange;
/** put's options.range → slots, snapped INWARD (N13): the grid points lying
 *  inside r, or undefined when there is none. Never wider than the input,
 *  so unlike snapOut it cannot land beyond ±(2^53 − 1). Throws
 *  InvalidRangeError if either endpoint is not a finite number within
 *  ±(2^53 − 1), if start > end, or, on a calendar grid, if either endpoint
 *  lies outside the domain (Calendar.ceilSlot, Calendar.floorSlot). */
function snapIn(r: Range, g: Grid): SlotRange | undefined;
/** Slot range → inclusive ms Range (GetResult.coverage and misses). On a
 *  calendar grid: InvalidRangeError for a slot outside the domain. */
function toMs(r: SlotRange, g: Grid): Range;
/** First slot whose timestamp is at or after t (the watermark's slot: points
 *  at t >= finalizedUntil are provisional, §2.4). Throws InvalidRangeError
 *  if t is not a finite number within ±(2^53 − 1), or if that slot's
 *  timestamp would not be a safe integer. */
function slotAtOrAfter(t: number, g: Grid): number;

// coverage.ts — one index per cache; slot ranges only, no ms arithmetic.
class CoverageIndex {
  /** Record r as authoritative. Overlapping AND adjacent ranges merge
   *  (a.end + 1 === b.start: no slot lies between them). */
  add(r: SlotRange): void;
  /** Forget r (invalidate). May split one range into two; subtracting an
   *  uncovered range is a no-op. */
  subtract(r: SlotRange): void;
  /** Covered sub-ranges of r, ascending, each clipped to r. */
  covered(r: SlotRange): SlotRange[];
  /** Uncovered sub-ranges of r, ascending, each clipped to r. covered(r) and
   *  gaps(r) are disjoint and together tile r exactly. */
  gaps(r: SlotRange): SlotRange[];
  /** Copy of the index: sorted, disjoint, no two adjacent. Mutating the
   *  result does not affect the index. */
  ranges(): SlotRange[];
  clear(): void;
}
```

**Calendar grids (N106–N124; user decision 83, step 129).** `snapOut`, `snapIn`, `slotAtOrAfter` and `toMs` keep their contracts on a calendar grid, with "the grid point at or before" read on the calendar (N1, N13 and the watermark keep their meaning); only the two primitives differ. All of it is in `grid.ts` (N118): the calendar arithmetic, the `Intl` lookup and the tables of slot starts. Every other module still sees integer slots only.

- **Slot numbering.** Slot 0 is the unit that contains the local date 1970-01-01 in the grid's zone: for days, the local day number since that date; for weeks, the week containing it (a Thursday), so with `weekStart: 1` slot 0 starts on Monday 1969-12-29; for months, `(year − 1970) × 12 + (month − 1)`; for quarters, `(year − 1970) × 4 + ⌊(month − 1) / 3⌋`; for years, `year − 1970`. The numbering depends only on the descriptor, so page keys (N15) are stable across changes of zone rules.
- **Nominal start and resolution (N111).** A slot's _nominal start_ is its first local date at `at`, read as if the zone were UTC: calendar arithmetic on the descriptor, the same in every runtime. A _resolution_ turns a nominal start into the instant at which the zone's clock reads that local time, in at most three offset lookups: the offset a day before the nominal start gives a first instant; if the offset at that instant is another, that one gives a second; if neither instant reads the local time, the time does not exist and the first stands. So a local time that a transition skips resolves after the shift (02:30 becomes 03:30), and one that occurs twice to the earlier instant, as `Temporal`'s `"compatible"` wherever at most one transition lies within a day of the local time. The offset comes from the runtime's `Intl` (N108): the `longOffset` time-zone name of an `en-US` formatter, which is kept by the name the runtime itself gives the zone (`resolvedOptions().timeZone`) and only for a grid that is made, so the formatters held are bounded by the zones the runtime knows, however many spellings of a zone a page sends; validating a config builds a formatter and throws it away. A grid in `"UTC"` resolves by identity and looks nothing up.
- **`startOf(k)` (N123).** The resolution of slot `k`'s nominal start, unless that instant is not before the resolution of slot `k + 1`'s, and then one millisecond before that. The rule looks one slot ahead and no further, so a start takes two resolutions (at most six lookups), and `startOf` is strictly increasing for any zone data whose offsets are each under a day. In today's zone data the exception applies exactly to the day slot of a local date a zone skipped (Pacific/Apia 2011-12-30, Pacific/Kwajalein 1993-08-21): a real slot with a start of its own, which holds a point only if a put stamps one at that instant.
- **`floorSlot(t)`.** From the candidate slot of `t`'s UTC date it steps until `startOf(k) <= t < startOf(k + 1)`: at most one slot above the candidate and two below it, since every offset is under a day (with `{ unit: "day", zone: "America/Los_Angeles", at: "18:00" }` in winter, the answer for 00:30 UTC is two slots below). One call shares its resolutions between the starts it compares, so it takes at most four (12 lookups): this is the cost of converting an anchor, `isAligned` and `slotOf` together, or `slotAtOrAfter` for a watermark. The contract tests assert the slots it reaches in both directions and the 12 lookups, not the steps. It returns at once when `t` is the candidate's own start: starts strictly increase, so no other start has to be compared. **The starts a conversion needs** are those of the slots its `floorSlot` visits: the candidate's, and, unless `t` is that start, each further slot until it has the start at or before `t` and, going up, the one after it. Computed alone, `v` consecutive starts cost `v + 1` resolutions, since neighbours share one. A put's timestamp, which is a slot start, therefore costs 2 resolutions for the 1 start it needs when its candidate is its slot (New York at 09:30, whose slots start on their own UTC date), 3 for 2 when its slot is the one above or below its candidate (Tokyo at 03:00, whose slots start at 18:00 UTC of the day before), and 4 for 3 when its slot is two below. An instant that is no slot's start needs the two starts around it and those it stepped over: 3 or 4 resolutions for 2 or 3 starts. Each is within the bound of N124, two resolutions for each start a conversion needs: the bound counts the starts needed, not the timestamps converted.
- **Supported domain (N117), checked once, inside the two primitives.** The domain is the slots `kMin` to `kMax` whose first local date lies in the years 1–9999; both follow from the descriptor by arithmetic. `floorSlot(t)` first checks `t` against an arithmetic _outer bound_, from the nominal start of `kMin` minus one day to the nominal start of `kMax + 1` plus one day, and throws `InvalidRangeError` before any lookup outside it; inside it, it throws when the slot it finds lies outside `kMin`–`kMax`, after at most 12 lookups. `startOf(k)` returns a start for `kMin − 2` to `kMax + 2`, the two slots beyond each end being what `floorSlot` steps over at the edges, and throws `InvalidRangeError` for any other `k` before any lookup; resolutions are therefore made for `kMin − 2` to `kMax + 3` only, each lookup at an instant within a day of one of those slots' nominal starts, all valid for `Intl`. No caller checks the domain itself: `snapOut`, `snapIn`, `slotAtOrAfter` and `toMs` reject with `InvalidRangeError` (`snapOut` ceils an end that is no slot start, so the last range end it accepts is `startOf(kMax)`; `snapIn` floors its end, so it accepts any end inside the last slot), `isAligned` turns it into false (a put reports `'misaligned'`), and the checks that asked whether a slot's timestamp is a safe integer ask `inDomain`. A `RangeError` out of `Intl` can then only be a bug. A week grid's last slot, the week that holds 9999-12-31, can run up to seven days into the year 10000 and is inside the outer bound.
- **Tables of slot starts (N124).** A context holds, for all calendar grids made in it, tables of the starts of 512 consecutive slots (a block, `⌊k / 512⌋`) in one least-recently-used order with a fixed capacity (256 tables, about 1 MB); a block at an edge of the domain holds only the slots within the margin `startOf` accepts. Equal resolved descriptors give the same grid object, so every cache of a descriptor shares its tables, and `clear`, `clearAll` and eviction (M3) have nothing to drop: the tables hold no points and are a pure function of the descriptor and the runtime's zone rules. They are object overhead, outside M3's count. **The fill rule:** a table is computed whole only for a conversion that needs more than half of its slots at once; every other start is computed alone and not kept. The two conversions that know their slots before they convert them apply it, one block at a time: `msInto` takes the run of the read's slots that lie in one block, and `slotsOf` the run of the put's timestamps whose candidate slots do, computes that block's table when the run needs more than half of it, and converts the run before it looks at the next. A put counts candidate slots, which can lie one or two off the timestamps' own slots: where the candidate is one below, 257 timestamps from a block's first slot count 256 for that block and fill no table, and their starts are computed alone, within the same bound (`floorSlot`, above). A table is therefore used before a later fill can evict it, however few tables the context holds. A put rejected for a misaligned, an unsorted or a repeated timestamp fills no table past that offender's run, since the conversion stops there (§4.3). A range's ends, a watermark and `floorSlot`'s neighbours are lone starts. A table that is held answers every lookup, and every use moves it to the back of the context's order, a grid's repeated use of one table included (the table used last costs one comparison), so the table evicted is the least recently used of all grids. Filling a table takes one resolution per slot and one more, so no conversion makes more than two resolutions for each start it needs, wherever its slots lie; a load or a `hydrate`, which convert a record's anchors and nothing else (§4.5), fill no table. When the context evicts a table, the grid's shortcut to its last table is cleared with it, so nothing references the buffer.
- **When a context holds a grid: only once a call that needed it has succeeded.** A _context_ is what the calendar grids of one owner share: the zone lookups, the tables and their order. An engine makes its own with its first calendar cache; the `./grid` entry and a cache constructed without an engine use one shared per realm. A context _holds_ a grid when it keeps it for the next caller with the same descriptor as written, which is what makes equal descriptors share their tables. The rule is one, and one function applies it (`heldAfter`, through `withGrid` and `withGridOf`): the grid a call needs is looked up or made first, without being held; the call runs; and only if it returns does the context hold the grid, as the most recently used. A call that throws, for any reason and at any point, leaves the context exactly as it was: a grid made for it is held by nobody, and a grid the context held before keeps its place in the order, since looking a grid up does not move it. The entry points that hold a grid, and the call each one's holding waits for:

  | Entry point                                       | The call that must succeed                                                                        | Context        |
  | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------- |
  | `Engine.cache()`                                  | the cache's construction, the watermark's slot included, after the config resolved and passed N20 | the engine's   |
  | `new CacheState(config)` without an engine's grid | finding the watermark's slot                                                                      | the shared one |
  | `snapRange`, `slotStart`, `nextSlotStart` (§2.10) | the whole call: the interval's fields, the offset, and the range or instant                       | the shared one |

  Everything else holds nothing. `gridOf(config)` and `createCalendarGrid(descriptor)`, the fallbacks of code that is handed a config and no grid (`SegmentStore`, `validateBatch`, `takeSnapshot`, `validateSnapshot` called directly, and the tests), return the grid the context holds for the descriptor or a new one that nobody holds. `restore`, the records, the orchestrator and the RPC server take the cache's own grid and make none. So an engine's context holds one grid for each descriptor of the caches it has, and no other. The shared context is handed descriptors by the page without limit, so it also has a bound: at most 64 grids, the least recently used dropped first. A dropped grid gives up its tables, its shortcut to the last one included, and goes on converting for whoever still has it; the next successful call for its descriptor holds a new grid, validated again. Because only successful calls hold or move a grid, rejected calls can neither grow a context nor push a live view's grid out of the 64.

- **Fixed grids are untouched.** Their functions keep their arithmetic; each conversion function tests the grid kind first, and the two bulk conversions decide it once per call. A fixed grid and a `"UTC"` calendar never look an offset up.
- **Test seam.** `createCalendarGridContext({ offsetAt, tableCapacity, lookupBudget })` makes a context with injected zone rules (an offset function of the zone and the instant) and lowered limits; `createCalendarGrid(descriptor, context)` gives a grid in it, and `resolveCalendarStart(nominal, grid)` one resolution. `useCalendarGridContext(engine, context)` (`engine/engine.ts`) hands a context to an engine before its first calendar cache. None of them is exported by a package entry: `EngineOptions` is public and names no such option.

Ownership: `CoverageIndex` never shares range objects with its callers. It does not keep an object passed to it, and `covered()`, `gaps()` and `ranges()` return fresh objects, so callers may mutate or keep results freely.

`CoverageIndex` methods throw `RangeError` for a malformed `SlotRange` (endpoints that are not safe integers, or start > end): a programming error, never reachable from consumer input, which `snapOut`/`slotOf` validate. Out of step ③ by design: excluding the volatile region (`t >= finalizedUntil`) from coverage is the engine's job (step ⑦); flank coalescing of misses is the orchestrator's (step ⑪).

### 4.2 Internal contracts — `segment/` (N10, N11, approved 2026-10-04)

Internal modules: not exported from any package entry. Contract tests (step ④) pin this surface; `countIn` and `sliceInto` were added for the read path in step 33 (2026-10-30), with their own tests. Code outside `segment/` depends only on the `Segment` interface. Segments work in slot terms and do no ms arithmetic of their own; the payload's `start` goes through `grid.ts`.

```ts
// segment/types.ts
/** Present points only, in slot terms: every field array has slots.length
 *  elements; slots are strictly ascending safe integers. */
interface Columns {
  slots: Float64Array;
  fields: Record<string, FieldArray>;
}

interface Segment {
  /** First to last PRESENT slot (tight); undefined when no point is present. */
  readonly extent: SlotRange | undefined;
  /** Number of present points. */
  readonly size: number;
  /** Bytes the buffers have allocated: capacity × the bytes of one slot
   *  across the fields, plus the mask; spare capacity included (N90, step 121). */
  readonly bytes: number;

  /** The point at slot as a fresh { field name → value } object holding
   *  exactly the schema's fields, or undefined if no point is present there
   *  (including outside the extent). A present point whose value is NaN is
   *  returned: presence is per point, not per value. */
  lookup(slot: number): Record<string, number> | undefined;

  /** The present points inside range, as fresh arrays (never views into the
   *  segment): one array per schema field, of that field's dtype. The range
   *  may reach beyond the extent; an empty result has zero-length arrays. */
  slice(range: SlotRange): Columns;

  /** How many points slice(range) would return, without copying any. */
  countIn(range: SlotRange): number;

  /** Whether more than `k` slots in a row inside the extent hold no point;
   *  false for an empty segment (step 187). */
  hasGapOver(k: number): boolean;

  /** Writes the points slice(range) would return into `out` from index
   *  `at`, ascending, and returns how many. `out` holds the schema's fields,
   *  of their dtypes; nothing outside those indices is written. Lets a read
   *  across segments (§4.4) count first, allocate each result array once,
   *  and copy every point once, straight into it. */
  sliceInto(range: SlotRange, out: Columns, at: number): number;

  /** Write points in; new values win over old ones at the same slot.
   *  - Without authority (upsert): each point becomes present with its
   *    values; nothing else changes.
   *  - With authority (replace): afterwards the present points inside
   *    authority are exactly `points`; points outside it are unchanged.
   *    Empty `points` with an authority clears that range.
   *  Values are stored by typed-array assignment into the field's dtype.
   *  The input arrays are copied, not kept. */
  mergeFrom(points: Columns, authority?: SlotRange): void;

  /** A self-describing copy of the whole segment (§3.4), in fresh buffers
   *  that share nothing with the segment, so it is safe to transfer. */
  transferPayload(): DenseSegmentPayload;
}

// segment/dense.ts
class DenseSegment implements Segment {
  /** Empty at construction. fields and slotCap come from ResolvedCacheConfig. */
  constructor(options: {
    grid: Grid;
    fields: Readonly<Record<string, Dtype>>;
    slotCap: number;
  });
}

// segment/payload.ts
/** Rebuilds a segment from a payload, copying its buffers. With `owned`
 *  (default false) the caller gives the payload up, and the segment may keep
 *  its field buffers instead of copying them (step 187). */
function segmentFromPayload(
  payload: DenseSegmentPayload,
  options: {
    grid: Grid;
    fields: Readonly<Record<string, Dtype>>;
    slotCap: number;
  },
  owned?: boolean | Set<ArrayBufferLike>, // a set: shared by every payload of one load
): Segment;
```

Rules:

- **Slot cap.** `slotCap` is a positive integer up to 2^31 − 1 (N12); the constructor throws `RangeError` otherwise. `mergeFrom` throws `RangeError` if the extent after the merge would span more than `slotCap` slots. Where to split (gap-split K, segment selection) is merge-path policy (step ⑤); the segment only refuses to exceed its own limit. A segment grows in either direction.
- **Atomic.** `mergeFrom` validates, and allocates any buffers it needs, before it mutates; when it throws, including on an allocation failure, the segment is unchanged.
- **Programming errors** throw `RangeError`: a slot or range that is not made of safe integers or has start > end; a `sliceInto` offset that is not a non-negative safe integer, or an `out` too short to hold the points from it (checked before anything is written); `points` whose slots are not strictly ascending safe integers, whose field names are not exactly the schema's, or whose field arrays differ in length from `slots`; a point outside `authority`; `transferPayload()` on an empty segment. None is reachable from consumer input, which put validation rejects first.
- **Payload layout.** `start` is the timestamp of `extent.start`; `count` is the extent's slot count; `mask` is a `Uint8Array` of exactly `ceil(count / 8)` bytes in which slot `i` of the extent is bit `i & 7` of byte `i >> 3`, with unused trailing bits zero; `fields` follows the schema's JavaScript key order (`Object.entries`: canonical array-index names, such as `"0"` and `"12"`, first, ascending, then the others in the order they were added, `"-1"` and `"01"` among them), each `data` an `ArrayBuffer` of exactly `count × bytes-per-element`, with the values of absent slots zero. Equal segments therefore produce equal payloads. Field data is little-endian, which is the native order of every supported platform; no byte swapping is done. The payload is a plain structured-cloneable object.
- **Decoding.** `segmentFromPayload` throws `TscacheError` with a descriptive message for an invalid payload: a `format` other than its grid's (1 for a fixed grid, 2 for a calendar grid, N114), `layout` other than `'dense'`, `interval` or `alignmentOffset` differing from the grid (format 1) or a `grid` that does not name the cache's calendar interval (format 2), `start` not aligned, a format 2 `startSlot` that is not the slot of `start` (N113), `count` not a positive safe integer or greater than `slotCap`, a mask of the wrong type or length or with trailing bits set, fields that do not match the schema's names and dtypes with correctly sized buffers, or a `start` and `count` whose last slot has no safe-integer timestamp (on a calendar grid: lies outside the domain, §4.1). `start` is converted once, so decoding a format 2 payload costs one anchor's conversion. Field entries may come in any order (a schema declared in a different key order names the same fields); re-encoding restores schema order. Values stored under absent mask bits are ignored, since presence is decided by the mask alone; re-encoding writes zeros. The decoded segment's extent is the tight bounds of the present points, and `segmentFromPayload(s.transferPayload(), …)` is equal to `s` in every observable way.
- **One form of NaN (step 187).** `transferPayload()` writes every `NaN` of a float field with the bits of the constant `NaN`. A block copy keeps the bits a caller's `NaN` came with and storing it element by element may not, so without this equal data could give unequal payloads (N15). A reader accepts any `NaN`.
- **Owned payloads (step 187).** `owned` changes no result and no rejection: the segment equals the one decoded without it, `transferPayload()` included, whatever the payload holds under absent slots. A payload that names one buffer for two fields, or for a field and the mask, still gives columns that share nothing with each other, and so do two payloads of one load that name the same buffer: only the first keeps it. Without `owned` the segment shares nothing with the payload. `bytes` follows the capacity the decoder allocated or kept, so it may differ between the two.

Out of step ④ by design: gap-split K and segment selection (step ⑤), the overlap-difference warning (step ⑤ builds it from `slice`, so it costs nothing when off), ms conversion of results and concatenation across segments (step ⑥).

### 4.3 Internal contracts — put path (N13–N15, approved 2026-10-05; N70, 2026-11-13)

Internal modules: not exported from any package entry. Contract tests (step ⑤) pin this surface. Both work in slot terms; the only ms arithmetic is the calls into `grid.ts`.

```ts
// engine/batch.ts
/** Validates a consumer batch against the cache's config and converts it to
 *  slot terms. Rejects the whole batch (§2.4) by throwing; never mutates or
 *  keeps its input: a field array of `points` may be a view of the batch's
 *  own (Values, below), so `put` calls `assertIntact(points)` after its last
 *  read of the batch, and copies from it before it returns.
 *  `authority` is the inward snap of `range` (N13), and undefined when no
 *  range was given or the range holds no grid point. */
function validateBatch(
  batch: PutBatch,
  config: ResolvedCacheConfig,
  range?: Range,
): { points: Columns; authority: SlotRange | undefined };

// engine/merge.ts
/** A merge warning in slot terms; the engine converts it to a MergeWarning. */
interface SlotWarning {
  range: SlotRange;
  fields: string[];
}

/** All the segments of one cache. */
class SegmentStore {
  constructor(config: ResolvedCacheConfig);
  /** Ascending by extent, disjoint, none empty, in the layout defined below. */
  readonly segments: readonly Segment[];
  /** Merges validated points in; new values win. Without authority it only
   *  adds or overwrites; with authority the present points inside it end up
   *  exactly `points` (N11). Returns the overlap warnings, always empty when
   *  `warnOnOverlapDiff` is off. */
  put(points: Columns, authority?: SlotRange): SlotWarning[];
  /** Takes over `segments` (ascending, on one page) as they are, when they
   *  come after every stored one and already have the layout below; otherwise
   *  changes nothing and returns false (step 187, for `restore`). */
  adopt(segments: readonly Segment[]): boolean;
  /** Drops every segment. */
  clear(): void;
}
```

Rules for `validateBatch`:

- **One reading (step 187).** Each timestamp and each end of the range is read once, and every later check goes by the slots that reading gave, so an accessor that answers differently the next time cannot pass one check with one value and the next with another. An error thrown by a timestamp's getter reaches the caller only when every timestamp before it is valid; the range is read after them, in the order of the checks above. On a fixed grid and on a UTC calendar grid no timestamp after the first bad one is read; on any other calendar grid all are read, up to the first that is not a number, before the first is converted, since the fill rule looks ahead.
- **Order of checks.** (1) The batch is an object whose `timestamps` is a `number[]` or a `Float64Array`, and whose `fields` is an object with exactly the schema's field names, each a `number[]` or a typed array other than a BigInt one (a `DataView` is not accepted; arrays made in another realm, such as an iframe, are recognized): otherwise `PutError` `'field-mismatch'`. (2) Every field array has as many elements as `timestamps`: otherwise `'length-mismatch'`. (3) Timestamps are scanned once in order, and the first offender is reported with its index and value: a timestamp that is not on the grid is `'misaligned'` (with `expected`, e.g. `"t ≡ 0 (mod 60000)"`); otherwise one equal to its predecessor is `'duplicate'` and one below it is `'unsorted'`. Anything that is not an aligned safe integer, including `NaN` and a non-number, is `'misaligned'`; a non-number offender is reported by index only, without `offenderTimestamp`. (4) With a `range`: a malformed range throws `InvalidRangeError` (as `snapOut`), and the first timestamp outside it is `'range-mismatch'`. (5) Field values, by the rule below (N68): the first offender is `'field-mismatch'`. Structural rejects (1) and (2) have no offending timestamp and carry `offenderIndex: -1`. Error messages never call a value's own string conversion, so a hostile value (a symbol, a null-prototype object) still produces the documented error.
- **Values (N68).** Checked as step (5), after (1)–(4) have passed, so a batch whose structure, timestamps or range fail reports that failure, and every value offender has a valid timestamp. Fields are checked one after another in schema order (the key order of the cache's `fields`), each array scanned once in index order; the first offender found this way rejects the batch, so an offender in an earlier field is reported before one at a lower index in a later field. For a field `name` of dtype `d` and its array `a`:
  - _Own dtype, no check._ When `a` is a typed array whose element type is `d`'s (`Float64Array` for `f64`, `Float32Array` for `f32`, `Int32Array`, `Uint32Array`, `Int16Array`, `Uint16Array`, `Int8Array` and `Uint8Array` for `i32` to `u8`; recognised across realms as in (1)), no value is checked: it cannot hold a value this rule rejects. `Uint8ClampedArray` is not `u8`'s element type and is checked like any other array (it always passes).
  - _Not a number._ Every other array is checked element by element. An element `v` with `typeof v !== "number"` rejects the batch with `expected: "a number"`, in any field: `null`, `undefined` (a hole in a sparse array reads as `undefined`), a string (`"1"` included), a boolean, a bigint, a symbol, an object, a function. Nothing is coerced. Only a `number[]` can hold such an element.
  - _Float fields_ (`f64`, `f32`): every number is accepted, `NaN`, `Infinity`, `-Infinity` and `-0` included. `f64` stores it exactly. `f32` stores the nearest float32, as `Math.fround` gives it (so a finite value beyond the float32 range is stored as `±Infinity`). A typed array of another element type is accepted and converted the same way: a `Float32Array` or any integer typed array into an `f64` field exactly, a `Float64Array` or an `Int32Array`/`Uint32Array` into an `f32` field rounded to the nearest float32.
  - _Integer fields:_ `v` is accepted when it is an integer (`Math.trunc(v) === v`) inside the dtype's range, both ends included: `i32` [−2 147 483 648, 2 147 483 647], `u32` [0, 4 294 967 295], `i16` [−32 768, 32 767], `u16` [0, 65 535], `i8` [−128, 127], `u8` [0, 255]. It is stored as given; `-0` is accepted (stored as `0`), and so is an integral float such as `2.0`. A fraction (`1.5`, `-1.5`, `0.5` and `255.9` for `u8`), `NaN`, `Infinity`, `-Infinity`, and a value outside the range (`256` or `-1` for `u8`, `2 ** 31` for `i32`) reject the batch with `expected` set to `` `an integer in [${min}, ${max}]` `` (for `u8`, `"an integer in [0, 255]"`). Fractions are rejected rather than truncated by user decision 38 (option B, 2026-11-10; see N68). Typed arrays of another element type are checked by the same rule: a `Float64Array` holding `NaN` or `300` for a `u8` field, a `Float32Array` holding `1.5` for an `i32` field, an `Int32Array` holding `300` for a `u8` field and a `Uint32Array` holding `2 ** 31` for an `i32` field all reject, while a `Float64Array` of integers in range is accepted. An implementation may skip the scan when every value of the source element type is in range (an `Int8Array` for an `i16` field); the outcome is the same.
  - _The error._ `PutError` with `code: 'field-mismatch'`, `offenderIndex` the element's index, `offenderTimestamp` the batch timestamp at that index, `offenderField` the field's name, and `expected` as above. The message names the field in double quotes and its dtype, the value as `show()` prints it (`errors.ts`; it never calls the value's own conversion, so a symbol or a null-prototype object still yields this error), the value's `typeof` in parentheses when it is neither a number nor `null` (so the string `"1"` is not mistaken for the number), the index, the timestamp and `expected`, for example `field "close" (f64) value null at index 1, t = 60000: expected a number`, `field "close" (f64) value 1 (string) at index 0, t = 0: expected a number` and `field "flags" (u8) value 300 at index 2, t = 120000: expected an integer in [0, 255]`. Tests match the named parts, not the whole text.
  - This replaces the former rule that an element which cannot be converted to a number (a symbol, an object whose conversion throws) rejects with `offenderIndex: -1`: such an element is now a non-number and is reported with its index. A whole field that is not an array, or is a BigInt typed array or a `DataView`, is still a structural reject (1) with `offenderIndex: -1`.
  - After the checks, each field is an array of the schema's dtype that stores exactly the value stated above for every accepted value. Timestamps are unaffected by this rule (they follow (3)). The array is a fresh copy, except that a typed array of 16 values or more that already has the field's dtype is viewed, and `put` copies its values once, into the segments, before it returns (step 187). Nothing of the caller's is kept or changed: what they do to the array after `put` returned changes nothing stored. A typed array in shared memory is always copied first, since another agent could change it between the checks and the write; whether it is shared is asked of the buffer's own `byteLength` getter, not of its prototype. A viewed array can only change while a getter of the batch itself runs, and then what is stored is what it holds after the last read of the batch, `meta` included; any value of an array of the field's own dtype is valid. When such a getter detaches or resizes a field's typed array, so that it no longer has the batch's length when its turn comes, or a viewed one is too short for it after the last read, `put` throws `PutError` `'length-mismatch'` with `offenderIndex: -1` and changes nothing. One that grew after its turn, viewed or copied, is no error: the batch's length of it is stored.
- **Cost of the value check.** At most one pass over each checked field array, with no allocation beyond the copy the batch already makes; a typed array of the field's own dtype costs nothing extra, so a caller that already holds typed arrays stays on the fast path. The performance budgets (`docs/benchmarking.md`: the exact budgets and the put cases `put-page`, `put-live-bar`, `append-bars`, `fill-month`) and the entry size budgets (`scripts/size.ts`) must hold; a budget that has to move is changed as `docs/benchmarking.md` describes, with the reason.
- **Empty batch.** Zero timestamps is legal. With a range it states that the range holds no points; without one it does nothing.
- **Not here.** `meta` (`version`, `finalizedUntil`) is validated and applied in step ⑦.

Rules for `SegmentStore`:

- **Layout (N14, N15).** With `K = gapSplitK` and `cap = segmentSlotCap`, the page of slot `s` is `floor(s / cap)`. Two present points with no present point between them share a segment exactly when they are on the same page and at most `K` slots between them hold no point. The layout is therefore a function of which points are present, whatever order they arrived in, and it holds after every `put`: a replace that opens a gap wider than `K` splits a segment, and a point that closes one joins two. No segment spans more than `cap` slots. Each segment is built with `slotCap = cap`.
- **Overwrite in place (step 187).** A replace that gives a value for every slot of its authority, inside one stored segment, is written over the stored points instead of removing them first, when `warnOnOverlapDiff` is off. Points, coverage and events are the same. The segment keeps its spare capacity, which `bytes` counts (N90), where removing all of its points would have allocated it anew: under a memory budget such a page still counts for the room it had, so other pages may be evicted earlier.
- **Overlap warning.** When `warnOnOverlapDiff` is on, a batch point _differs_ if a point was already present at its slot and at least one field's stored value changes; values are compared after conversion to the field's dtype, and two values are equal when `a === b` or both are `NaN`. Each maximal run of batch points that are consecutive in the batch and all differ yields one warning: `range` from the first to the last slot of the run, `fields` the names that differed anywhere in the run, in schema order. A point that a replace removes is not a difference. When the option is off no comparison is made. Excluding the volatile region from warnings is step ⑦.
- **Programming errors** throw `RangeError` before anything changes: the same malformed `points` and `authority` that `Segment.mergeFrom` rejects (§4.2). None is reachable through `validateBatch`.
- **Allocation failure.** Segments are updated in place, so a `put` that fails because memory cannot be allocated may be left half done. It works in steps, each of which either completes or changes nothing: first, for a replace, the old points inside the authority are removed; then the batch goes in one write run at a time, in ascending slot order (N70). A write run (not the overlap warning's run of differing points above) is a maximal stretch of consecutive batch points, each on the same page as the one before it with at most `K` slots between them; stored points between them are not counted. The engine writes a put that carries its own watermark as two `SegmentStore.put` calls (§4.5, N19), so a stretch that crosses the watermark is two write runs. A write run is applied whole or not at all, so after a failure the applied write runs are an ascending prefix of the put's write runs. After a failure the store is therefore still well formed (ascending, disjoint, no empty segment) and in the layout above — the one exception is a replace that cleared the middle of a segment and then could not allocate the split — and no slot outside the put's range has changed. The split of a segment a replace cut is attempted after that pass's write runs (N70, amended 2026-11-13), so a failed split leaves the points as the whole pass wrote them. The engine records coverage only after `put` returns, and when `put` throws it must also withdraw any coverage it already held for the put's range (step ⑦), so a half-written range is refetched and never trusted. Rejected: copying every touched segment first, which would cost a full segment copy on each live-tail append.

Out of step ⑤ by design: coverage recording, the watermark and version handling (step ⑦); converting warnings to ms and emitting `mergeWarning` (step ⑧).

**Memory accounting (N90, N91; step 121).** Every segment reports `bytes`: its capacity times the bytes of one slot across its fields, plus its mask of `ceil(capacity / 8)` bytes; a merge that empties a segment frees nothing until the store drops it. `SegmentStore` adds:

```ts
class SegmentStore {
  /** The segments' bytes: the running total once `count` switched it on,
   *  otherwise their sum, walked on demand. */
  readonly bytes: number;
  /** Keeps a running total from now on and reports each change of it,
   *  and each page a write stores or replaces points in, once that change
   *  has landed (only an engine with a budget calls it, on an empty store). */
  count(
    onBytes: (delta: number) => void,
    onWrite?: (page: number) => void,
  ): void;
  /** Drops every segment on the page (they are contiguous, N15); returns
   *  the bytes freed. */
  evictPage(page: number): number;
  pageBytes(page: number): number;
  lastSlotOn(page: number): number | undefined;
  /** Each page that holds points and overlaps `range`, ascending. */
  forEachPage(range: SlotRange | undefined, fn: (page: number) => void): void;
}
```

With the running total on, a `put` sums the bytes of the pages it may change (from the first to the last slot of its points and authority) before and after the write, also when the write fails, so the total follows every create, growth, join, split and drop; `clear` sets it to 0. `onWrite` is called by the store where it changes points: once per write run that landed (its page), and once per segment an authority's carve removed points from (that segment's page), so a page is reported exactly when the call wrote to it, whatever the batch's span, a watermark's clip of the authority or a failure part-way (N92, step 121, Codex rounds 2–3). Without it nothing is counted per call (§2.9, cost).

### 4.4 Internal contracts — read path (N16, approved 2026-10-06)

Internal module: not exported from any package entry. Contract tests (step ⑥) pin this surface. Input is in slot terms; the result is the consumer's `GetResult` (§2.3), so this is where slots become milliseconds again, through `grid.ts`.

```ts
// engine/read.ts
/** The present points of `segments` inside `range`, concatenated ascending,
 *  as fresh arrays (never views): one per field of `fields` (the cache's
 *  schema), of that field's dtype, so the result has the schema's shape
 *  even when there is no segment. Segments are the store's: ascending and
 *  disjoint. */
function collect(
  segments: readonly Segment[],
  range: SlotRange,
  fields: Readonly<Record<string, Dtype>>,
): Columns;

/** Assembles a GetResult for a request already snapped to slots. */
function read(
  request: SlotRange,
  segments: readonly Segment[],
  coverage: CoverageIndex,
  grid: Grid,
  fields: Readonly<Record<string, Dtype>>,
): GetResult;
```

Rules:

- **What is returned (N16).** Every present point inside the request, whether or not its slot is covered: `timestamps` are their slots in ms (`msOf`), ascending; `fields` holds one array per schema field, same length. The live tail (volatile region, never covered) and points whose coverage was invalidated but not yet refetched are therefore returned too; `coverage` says which parts are authoritative.
- **Coverage and misses.** `coverage` is `coverage.covered(request)` in ms (`toMs`), ascending; `misses` is `coverage.gaps(request)` in ms, ascending, each with `reason: 'uncached'` and no `error`. They tile the request exactly: every slot of the request is in exactly one of them, and both are independent of which points are present: a covered stretch without points is still coverage (a confirmed gap), and a request with no points and no coverage yields zero-length arrays, `coverage: []` and `misses: [request in ms]`.
- **Fresh results.** Arrays and range objects in the result share nothing with the segments or the index; mutating a result changes nothing.
- **Programming errors** throw `RangeError` for a malformed `request` (not safe integers, start > end), as the store does. None is reachable from consumer input: `snapOut` validates first.
- **Not here.** Snapping the consumer's ms range outward is the engine's job (step ⑧); excluding the volatile region from the coverage passed in is the engine's job (step ⑦), as is the version check; miss reasons other than `'uncached'` are set by the orchestrator (step ⑪), which rewrites the misses of a request after fetching.

### 4.5 Internal contracts — per-cache state (N17, N18, approved 2026-10-06; N34–N36 approved 2026-10-23)

Internal module: not exported from any package entry. Contract tests (step ⑦) pin this surface. `CacheState` is one cache: its resolved config, a `SegmentStore`, a `CoverageIndex`, the finalized watermark and the dataset version. It speaks milliseconds to its callers and slots to the modules beneath it; every conversion goes through `grid.ts`. Step ⑧'s `Engine` is a map of these plus events.

```ts
// engine/cache.ts
interface CachePutResult {
  /** In ms, outside the volatile region only. */
  warnings: MergeWarning[];
  /** True when a version mismatch cleared the cache before this put. */
  cleared: boolean;
}

/** What the engine observes and provides; every hook is optional. */
interface CacheStateHooks {
  /** Called once when a put's version mismatch has cleared the cache: after
   *  the put was applied, or, if its write then failed, before the error
   *  propagates. */
  onVersionClear?: () => void;
  /** After each change to what persistence stores (§4.10.4). */
  onChange?: (change: CacheChange) => void;
  /** Once at the end of every mutating call that passed validation (§4.10.4). */
  onMutate?: () => void;
  /** Whether a reader listens: gates the call's reader change (§2.7, M7). */
  hasReaders?: () => boolean;
  /** One mutating call's reader change, in slots, once the call ended (§2.7). */
  onReaderChange?: (change: ReaderChange) => void;
  /** The engine's memory budget (§2.9); absent without one. */
  memory?: CacheMemory;
  /** Once per evicted page, with the coverage that went, in slots (N96). */
  onEvict?: (covered: SlotRange[]) => void;
  /** The cache's grid (§4.1); default gridOf(config). The engine passes it,
   *  so that its calendar caches share one context. */
  grid?: Grid;
}

class CacheState {
  constructor(config: ResolvedCacheConfig, hooks?: CacheStateHooks);
  readonly config: ResolvedCacheConfig;
  /** The config's grid: what every ms↔slot conversion of the cache takes. */
  readonly grid: Grid;
  /** The dataset version in force: config.version, then whatever puts report. */
  readonly version: string | undefined;
  /** Points at t >= finalizedUntil are provisional; undefined: nothing is. */
  readonly finalizedUntil: number | undefined;

  put(batch: PutBatch, options?: PutOptions): CachePutResult;
  /** `snapshot: true` adds a Snapshot taken from the same state, in the same call. */
  get(range: Range, options?: { snapshot?: boolean }): GetResult;
  /** §2.8: what this cache knows about the range (snapped outward). */
  snapshot(range: Range): Snapshot;
  /** §2.8: applies a snapshot where nothing is known; one synchronous call. */
  hydrate(snapshot: Snapshot): HydrateResult;
  /** §4.10.5: applies stored records into a cache that knows nothing. */
  restore(stored: {
    cache: unknown;
    pages: readonly unknown[];
    /** The caller gives the records up; the cache may keep their buffers
     *  (step 187). The persister sets it: IndexedDB made the clones for it. */
    owned?: boolean;
  }): RestoreResult;
  /** Covered sub-ranges of the range (snapped outward), in ms, without
   *  reading points; the orchestrator's flank check uses it. */
  coverage(range: Range): Range[];
  invalidate(range: Range): void;
  /** `notify` runs after the call's persistence signals: the engine's
   *  `cacheCleared 'manual'` (§4.6). */
  clear(notify?: () => void): void;
  setFinalizedUntil(t: number): void;

  // Memory budget (§2.9; "Eviction" below): what the engine's budget calls.
  readonly bytes: number;
  pageBytes(page: number): number;
  forEachPage(slots: SlotRange | undefined, fn: (page: number) => void): void;
  holdsProvisional(page: number): boolean;
  evict(page: number): number;
  flushEvicted(): void;
}
```

Rules:

- **Volatile region (§2.4, starter §3.3).** `volatileFrom = slotAtOrAfter(finalizedUntil)`; with no watermark there is no volatile region. Coverage is excluded **when it is recorded**: a put records `[claim.start, min(claim.end, volatileFrom − 1)]`, where `claim` is the put's authority (N13) or, without a range, the batch's span (N3); nothing is recorded if that is empty. Slots that were provisional when fetched are therefore never covered, and when the watermark later moves forward they are fetched once more, which is the point: provisional data may have changed. Rejected: excluding the volatile region when coverage is read, which would promote stale provisional points to authoritative the moment the watermark passes them.
- **A vast hole (N3, amended in step 188).** 2^23 (8,388,608) or more slots in a row without a point, strictly between two consecutive points of a batch, are not part of its span, whatever `segmentSlotCap` is. Wherever this document speaks of the span of a put without a range, it means the runs of slots on either side of such holes, in ascending order: the put covers each run, names each in `written` (§2.7) and in its own `write` (§4.10.4), forgets each in the evicted index, and withdraws each when its write fails. It does nothing to the slots of the hole: coverage already there stays, and the rest stays `'uncached'`, so a `get` can fetch it. (A version clear or a watermark that the same put brings, and the eviction it may cause under a memory budget (§2.9), act on them as on every other slot.) Otherwise one timestamp in the wrong unit could confirm thousands of years as empty, and persistence would write a record for each page of them (§4.10.2). An authority (N13) is taken whole, however large: the caller named it.
- **Moving the watermark.** `setFinalizedUntil(t)` sets it exactly. Moving it **backwards** subtracts coverage from the new `volatileFrom` onward (those points are provisional again); moving it forwards subtracts nothing. `t` is validated as `slotAtOrAfter` does, throwing `InvalidRangeError`. `put` with `meta.finalizedUntil` only ever **advances** the watermark (N17): a value at or below the current one is ignored, so fetch responses that arrive out of order cannot pull it back.
- **Version (starter §3.3).** `version` starts as `config.version`. A put whose `meta.version` differs from a **set** `version` first clears the cache (segments and coverage, as `clear()` does), then adopts the new version and applies the put; the result's `cleared` is true and the engine emits `cacheCleared` with `reason: 'version-mismatch'` (step ⑧). When `version` is unset, the first `meta.version` seen is adopted without clearing (N18). A put without `meta.version` never triggers any of this; in particular a restatement from a backend that reports no version is undetectable (§2.4), and only `invalidate` or `clear` recovers from it. `meta` must be an object when present, `meta.version` a non-empty string and `meta.finalizedUntil` a timestamp `slotAtOrAfter` accepts; otherwise `PutError` `'field-mismatch'` with `offenderIndex: -1`, raised after the batch's own checks and before anything changes.
- **A response's own watermark bounds its authority (N19).** When a put carries `meta.finalizedUntil`, it is authoritative only for slots below `slotAtOrAfter(meta.finalizedUntil)`: its replace authority (N11) and its coverage claim are clipped there, and its points at or beyond that slot are merged new-wins but neither replace anything nor record coverage. A response that arrives late with an older watermark therefore cannot delete, or confirm as a gap, a point it itself called provisional. A put without `meta.finalizedUntil` keeps its full authority.
- **Order inside `put`.** Validate the batch (so a rejected batch never clears anything) → version check and clear → `store.put` → advance the watermark → record coverage. If `store.put` throws (an allocation failure, §4.3), nothing is recorded, coverage over everything the put touched (provisional slots included, not only what it would have recorded) is subtracted so a half-written range is refetched, and the error is rethrown.
- **Warnings** come back in ms, dropping any inside the volatile region (§2.4), judged against the watermark **after** this put's `meta.finalizedUntil` has been applied: a response that declares points final also vouches for the differences it found there. A warning range that straddles `volatileFrom` is clipped to end at `volatileFrom − 1`; its `fields` are kept as reported for the whole run.
- **`get`** snaps the range outward (N1) and returns `read()` over the store and the index; since the index never holds volatile slots, no further filtering is needed. **`invalidate`** snaps outward and subtracts; the points stay (N16). **`clear`** drops segments and coverage and keeps config, version and watermark, which describe the dataset rather than its contents.
- **Errors.** `get`/`invalidate` throw `InvalidRangeError` for a malformed range (as `snapOut`), `setFinalizedUntil` as `slotAtOrAfter` does; `put` throws as `validateBatch` does; a `config.finalizedUntil` that `slotAtOrAfter` rejects makes the constructor throw `ConfigError`. Nothing is changed by a call that throws, except the recorded coverage withdrawal above.

- **Snapshot (N34, N36).** `snapshot(range)` builds, from the current state in one synchronous call: `range` = `toMs(snapOut(range))`; `coverage` = `covered(request)` in ms, ascending; `version` and `finalizedUntil` as the getters report them (omitted when undefined); `fields`, a copy of the schema; `segments`: for each segment of the store, ascending, that has at least one present point inside the request, the payload (§4.2 layout) of a segment holding exactly the present points of that segment inside the request, so `start` is the first of them and `count` their tight span. An implementation may build each from `slice()` into a fresh `DenseSegment`. Payloads are fresh buffers; `coverage` and `range` are fresh objects. Because the store's layout is a function of the present points (N15) and the extent is tight, the snapshot is a function of the state and the request. `get(range, { snapshot: true })` adds this snapshot to the result from the same state: its `coverage` equals the result's, and the payloads' present points, concatenated, are the result's `timestamps` and `fields`. Errors: `InvalidRangeError` as `get`.
- **Hydrate: validation (N35).** Before anything changes, in this order, each failure throwing `TscacheError` whose message starts with `invalid snapshot:` (a payload keeps `segmentFromPayload`'s own message): (1) the snapshot is an object in the format of the cache's grid, for a fixed grid `format === 1` with `interval` and `alignmentOffset` equal to the grid's, for a calendar grid `format === 2` with a `grid` that is an object naming exactly the cache's calendar interval, field by field (N114), and `fields` an object naming exactly the schema's fields with equal dtypes; (1b) on a calendar grid in a zone other than `"UTC"`, the snapshot's charge (24, plus 36 for each entry of `coverage`, 12 for each entry of `segments` and 12 when `finalizedUntil` is present; an entry list that is not an array counts as empty, and a later rule refuses it) is at most the context's lookup budget, 524,288 (N113): checked here, before the first rule that converts an instant, so a refusal makes no offset lookup, also for a snapshot that later rules would refuse; (2) `range` is an object whose `start` and `end` are aligned safe-integer timestamps (`slotOf` converts each and throws for any other; on a calendar grid they must also lie inside the calendar's domain, the years 1–9999, N117) with `start <= end`; its slots are the request, and an unaligned endpoint is a malformation (§2.8: a snapshot is never snapped), unlike a call argument; (3) `version`, when present, is a non-empty string, and `finalizedUntil`, when present, is accepted by `slotAtOrAfter` (as `put` validates `meta`); (4) `coverage` is an array of ranges with aligned safe-integer endpoints and `start <= end`, each inside the request, ascending, disjoint and not adjacent (as `CoverageIndex.ranges()` yields them), and, when `finalizedUntil` is present, each ending below `w = slotAtOrAfter(finalizedUntil)`, the snapshot's own `volatileFrom` (N69): a coverage range whose last slot is `w` or later fails with a message naming it and the watermark (for example `invalid snapshot: coverage[0] reaches past finalizedUntil 30`), checked in the same pass, so a coverage range that breaks an earlier rule reports that rule; a snapshot without `finalizedUntil` is not bound by it; (5) `segments` is an array of payloads, each accepted by `segmentFromPayload` with this cache's options and with its extent inside the request, their extents ascending and disjoint; a format 2 payload must also carry a `startSlot` equal to the slot of its `start` (§4.2); (6) for format 2 only (N113): `rangeSlots` is an array of exactly two numbers, the slots of `range.start` and `range.end`, and `coverageSlots` an array with exactly one such pair for each coverage range, in order, each the slots of that range's two ends; a missing field, another shape, a hole, or an index that is not the slot its instant has under this engine's zone data fails with a message naming the field. Each anchor is converted once: rules 2, 4 and 5 keep the slots they find, and rule 6 compares them, so the lookups of a validation stay within the charge. The charge bounds the validation, and the application into a cache that knows nothing of the snapshot's coverage, where each coverage range is one part and its two ends are converted back once for the result. It does not bound the application into a cache that already covers stretches inside a coverage range: that range splits into one part more for each such stretch, and each part's two ends are converted for the result, at most 12 lookups a part. That work is in proportion to the receiver's own state, and is outside the charge and the budget by decision (N113; a load is not affected, since `restore` applies only into a cache that knows nothing, §4.10.5). Nor does the charge bound what the worker then tells its readers: while a tab is subscribed to the cache's `cacheChanged` (§2.7), the RPC server converts every range of the call's event, written, removed and evicted, to milliseconds once more, at most 12 lookups a range (§4.7). For a `hydrate` into a cache that knows nothing that is one written range for each coverage range, so its lookups are at most the charge plus 12 for each range of its event; a load sends no event. This too is the receiver's own work, in proportion to what the call changed and to who listens, and outside the charge. Anything else, including a missing field or a value of the wrong type, fails. A failure inside the snapshot is a `TscacheError` even where the same value as a call argument would be an `InvalidRangeError`. Field values are not otherwise checked: a payload's data are arrays of the field's own dtype, which cannot hold a value N68 rejects (as a typed array of the field's dtype passes `put` unchecked), and `NaN` is legal in a float field, as in `put`. Rule (4)'s watermark bound (N69) is the snapshot analogue of N19: a put is clipped to its own watermark, while a snapshot is made by the library and crosses a trust boundary (a server's HTML), so a snapshot that claims authority over slots it calls provisional is corrupt and is refused whole, never clipped. A snapshot it rejects fails `hydrate` as any malformed snapshot does: it throws before anything changes, the version and watermark included, and nothing is applied. A snapshot whose points (not coverage) lie at or after its watermark is legal: those are the provisional tail §2.8 leaves unapplied. Stored records (§4.10.5 step 5) reuse this validation, and a page snapshot never carries `finalizedUntil`, so the rule binds no page record and changes no load: coverage of a page at or after the cache record's watermark is already clipped there, with `rewrite: true` (§4.10.5 step 6).
- **Hydrate: application (N35).** (1) Version precondition: both set and different → return `{ applied: [], skipped: 'version-mismatch' }` with nothing changed; cache unversioned and snapshot versioned → adopt it, no clear, no hook; snapshot unversioned → the cache's version is untouched. (2) Watermark: `finalizedUntil`, when present, advances the watermark exactly as a put's `meta.finalizedUntil` does (N17: a value at or below the current one is ignored). (3) Parts: for each coverage range, in order, subtract the cache's covered slots and, when the cache has a volatile region after step 2, the slots at or after `volatileFrom`; the pieces, ascending, are the parts. (4) For each part, ascending: the decoded present points inside it are written with the part as authority (`store.put(points, part)`, a replace, N11), then the part is recorded as coverage (`#cover`, which cannot clip it further). Points outside every part are not written. Warnings from `store.put` are dropped. (5) Result: `applied` = the parts in ms (`toMs`), ascending and disjoint; two parts are never adjacent, since covered or volatile slots separate them.
- **Hydrate: failure part-way.** A write that fails (an allocation failure, §4.3) withdraws coverage for its part, as a put does, and rethrows; parts already applied stay, as do the version and watermark steps; the store is then as §4.3 describes after a failed put.
- **Properties the contract tests pin.** (a) Round trip: for any state `S` and request `R`, hydrating `S.snapshot(R)` into an empty cache `E` of the same structural config, created without a version or watermark, gives `E.get(R)` whose `coverage` equals `S.get(R).coverage` and whose points are `S`'s points inside that coverage; `E.version` is `S.version` when set, and `E.finalizedUntil` is `S.finalizedUntil`. (b) Idempotence: hydrating the same snapshot again applies nothing. (c) Never overwrites: for a cache `C` that covers part of `R` with other values, `C.hydrate(S.snapshot(R))` leaves `C`'s covered points unchanged, and `applied` is exactly `S`'s coverage of `R` minus `C`'s coverage and `C`'s volatile region. (d) `get(R, { snapshot: true }).snapshot` deep-equals `snapshot(R)`. (e) `decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(s))))` deep-equals `s`, `NaN` included.

Out of step ⑦ by design: the caches map, `clearAll`, config conflicts (N4) and event emission (step ⑧); orchestration (step ⑪).

**Eviction (N92, N96, N99, N104; step 121).** With a memory budget the engine passes each `CacheState` a `memory` hook (`CacheStateHooks.memory`); without it none of the following runs. The state then switches on its store's running total, keeps a second `CoverageIndex` of the coverage it evicted, reports every read (`get`, `snapshot`: the pages the request overlaps that hold points) and write as a use: a page is used when the call wrote to it, as the store reports through `onWrite` (§4.3), for `put` (a failed write's landed prefix included), each applied part of `hydrate` and `restore`; a written page that no longer holds points leaves the order, and calls the hook's enforcement at the end of every mutating call, inside the call's reader change, and at the end of `restore`. `evict(page)` runs §2.9's safety rule in one synchronous step: drops the page's segments, records the page's covered ranges, subtracts the page's whole slot range from coverage, adds the recorded ranges to the evicted index, and reports them through a hook of its own, `onEvict(covered)`, never `onChange` or `onMutate`; it returns the bytes freed. While the cache's own mutating call collects a reader change, the ranges join its `evicted` list; otherwise they wait for `flushEvicted()`, which the engine calls once its enforcement ended and which reports them as one reader change of their own, when a reader listens. The pages a `restore` trims from its own cache are not reported (no reader has seen them, and a load sends nothing, §2.7); another cache's pages it evicts are. Nor do they enter the evicted index: `evict` skips the index while `restore` runs on its own cache, so a later removal over them lists only the coverage it withdrew (user decision 96, 2026-11-21, narrowing N104). `#withdraw` also lists the part of its slots in the evicted index and drops it from the index; a put drops its touched slots from the index before it writes (so the withdrawal after a failed put finds none of them there and lists only the coverage it withdrew), `hydrate` each part before it applies it, and a clear empties it. `holdsProvisional(page)` answers whether the page holds a point at or after the volatile region's start.

### 4.6 Internal contracts — engine assembly (N20–N22, approved 2026-10-07; N34–N36 approved 2026-10-23)

`Engine` is the `./engine` export surface (SSR/Node, tests) and what the RPC server (step ⑨) drives. Contract tests (step ⑧) pin this surface. It is a map of `CacheState` (§4.5) keyed by cache id, with the cache-scoped events; it speaks milliseconds and consumer types only. Zero DOM/worker imports at module top level (locked, §2.1).

```ts
// engine/emitter.ts
/** Minimal typed emitter: on() returns the unsubscribe; listeners added or
 *  removed during emit do not affect that emit; a throwing listener does
 *  not stop the others (the first error is rethrown after all ran). */
class Emitter<Events extends object> {
  on<E extends keyof Events>(
    event: E,
    fn: (payload: Events[E]) => void,
  ): () => void;
  off<E extends keyof Events>(event: E, fn: (payload: Events[E]) => void): void;
  emit<E extends keyof Events>(event: E, payload: Events[E]): void;
}

// engine/engine.ts
interface EngineEvents {
  /** Cache-scoped (N5). */
  cacheCleared: {
    cacheId: string;
    reason: "manual" | "clear-all" | "version-mismatch";
  };
}

class Engine {
  /** §2.9 (N100): ConfigError unless memoryBudget is a positive safe integer. */
  constructor(options?: EngineOptions);
  /** Get-or-create (N4, N20). Returns the resolved config in force. */
  cache(config: CacheConfig): ResolvedCacheConfig;
  has(cacheId: string): boolean;
  /** Current state only: no orchestration (that is step ⑪). */
  get(
    cacheId: string,
    range: Range,
    options?: { snapshot?: boolean },
  ): GetResult;
  /** §2.8. */
  snapshot(cacheId: string, range: Range): Snapshot;
  hydrate(cacheId: string, snapshot: Snapshot): HydrateResult;
  coverage(cacheId: string, range: Range): Range[];
  configOf(cacheId: string): ResolvedCacheConfig;
  put(cacheId: string, batch: PutBatch, options?: PutOptions): PutResult;
  invalidate(cacheId: string, range: Range): void;
  clear(cacheId: string): void;
  clearAll(): void;
  setFinalizedUntil(cacheId: string, t: number): void;
  /** §2.9 (N98): computed on demand; not a use. */
  memoryStats(): MemoryStats;
  on<E extends keyof EngineEvents>(
    event: E,
    fn: (e: EngineEvents[E]) => void,
  ): () => void;
  off<E extends keyof EngineEvents>(
    event: E,
    fn: (e: EngineEvents[E]) => void,
  ): void;
}
```

Rules:

- **Get-or-create (N20).** `cache(config)` first resolves the config (`resolveCacheConfig`, so a bad config throws `ConfigError` before the map is touched). With no cache under that id, a `CacheState` is created from it. With one, the resolved **structural** fields must equal the live ones: `interval`, `alignmentOffset`, `fields` (same names and dtypes; key order irrelevant), `gapSplitK`, `segmentSlotCap`, `warnOnOverlapDiff`, and since persistence `persist` (N45, §4.10); any difference throws `ConfigError` naming the field, and the live cache is untouched. `version` and `finalizedUntil` describe the dataset, not the structure: they apply only when the cache is created and are **ignored** when joining an existing cache, so a tab from an older deploy can neither clear nor rewind the live cache. The return value is the resolved config the cache was **created** with (`CacheState.config`): it carries the creation-time `version` and `finalizedUntil`, while the current ones are observable through behaviour (and, for the RPC layer, through `CacheState` — the engine exposes no getters for them in step ⑧).
- **Unknown id.** Every method that takes a `cacheId`, except `has`, throws `UnknownCacheError` for an id without a cache, before validating anything else; `has` answers `false`.
- **Delegation.** `get`, `put`, `invalidate`, `setFinalizedUntil` delegate to the `CacheState` and keep its errors and results; `put` returns `{ warnings }` (§2.4); the engine registers `onVersionClear` on each state, so a version-mismatch clear emits `cacheCleared` with `reason: 'version-mismatch'` **after** the put has been applied — or, when the write fails after the clear, before the error propagates (the cache is empty either way, and a retry emits nothing more). In that failure path the write error is the one the caller sees; an error thrown by a listener is dropped. `clear(id)` clears that cache and emits `'manual'`.
- **`clearAll` (N22).** Clears every cache's data and coverage and emits `cacheCleared` with `reason: 'clear-all'` for each, in creation order; the caches themselves, their configs, versions and watermarks stay, so handles in every tab remain valid. An engine with no caches emits nothing.
- **Events (N21).** The engine emits only cache-scoped events. Request-scoped `mergeWarning` (requestId `clientId:seq`, §2.7) is emitted by the RPC server from `put`'s return value (step ⑨); the engine never carries request identity. Listeners run synchronously inside the emitting call, after the state change they describe.
- **Reader report (N73, N76, N81, N82; step 114).** `cacheChanged` is not an `Engine` event: the engine reports each mutating call's change to its internal observers (`observeCaches`, the persister's seam, which no package entry exports), and the RPC server builds the event. An observer may answer `hasReaders(cacheId)`, asked once at the start of every mutating call (`put`, `hydrate`, `invalidate`, `clear`, each cache of `clearAll`, `setFinalizedUntil`) that passed validation; only when one answers true does the `CacheState` collect the call's `ReaderChange` (`written`, `removed` in slots, `cleared`), compute the withdrawn coverage with `CoverageIndex.covered` before each subtraction, and call `onReaderChange(cacheId, change)` once when the call ends, returned or thrown, if the change is not empty: after the call's `onMutate`, and after its `cacheCleared` (a version mismatch emits it inside the put; `clear` and `clearAll` emit it from a callback the state runs before the report). The lists are ascending, disjoint and not adjacent; `written` is unclipped and recorded before the write, so a failed write reports it; a clear empties both lists and sets `cleared`, and nothing withdrawn after it is listed. `restore` reports nothing. The persistence hooks (`onChange`, `onMutate`, §4.10.4) are unchanged and separate.
- **Memory budget (N86–N105; step 121).** `new Engine({ memoryBudget })` validates the budget (`ConfigError` unless a positive safe integer) and creates the engine's `MemoryBudget` (`engine/memory.ts`); a budget arriving later through `applyMemoryBudget(engine, bytes)`, the RPC server's `memoryBudget` op, is taken only when the engine has none and holds no cache, and the call answers the budget in force. The budget keeps the counted total (from the stores' running totals), one use order of every page that holds points (a `Set` of page entries in insertion order, where a use deletes and re-adds its entry; a replace that emptied a page takes it out), the pins of pending gets, and the count of pages evicted. Enforcement walks the order from the least recently used end, skips pinned pages (a provisional point, or a pending get's pages), evicts each other page through its state's `evict` until the total is at or below the budget, then calls `flushEvicted` on every state it evicted from; an eviction's listener cannot start a nested enforcement. `pinPages(engine, cacheId, slots)` registers a pending get's pin and returns its idempotent release, which ends in enforcement; without a budget it returns undefined at the cost of a field read. `observeCaches` observers gain `onEvict(cacheId, covered)`, through which the persister marks the evicted page (§4.10.4). `memoryStats()` computes its figures on demand: the per-cache bytes and pages from the stores, `pinnedBytes` and `evictedPages` from the budget (0 without one), the caches ascending by id. `engineMemoryInternals(engine)` reads the order's size, the pinned pages and a cache's evicted index, for tests only. None of these internals is exported from a package entry; `./engine` gains only the option, `memoryStats()` and the `EngineOptions` and `MemoryStats` types.
- **Snapshots (N34–N36).** `get` passes `options.snapshot` through; `snapshot` and `hydrate` delegate to the `CacheState` and keep its errors and results, after the id check (`UnknownCacheError`). `hydrate` emits no event: it never clears (its reader report goes to the observers, N77). All three are synchronous, so under the RPC server's one-call-per-message dispatch a `hydrate` cannot interleave with another tab's write (step ⑭ R2-2): the atomicity the public API lacked. `encodeSnapshot`, `decodeSnapshot` and the types `Snapshot`, `EncodedSnapshot`, `EncodedSegmentPayload`, `HydrateResult` and `DenseSegmentPayload` are exported from `./engine` as from `.`.
- **No DOM, no worker, no timers** at module top level or in any method: the module is importable and usable in Node.

Out of step ⑧ by design: orchestration and `cacheOnly` (step ⑪ — until then every `get` is cache-only), RPC envelopes and request ids (step ⑨), `updateAuth`/`dispose` (client and worker layers).

### 4.7 Internal contracts — RPC layer (N23, N24, approved 2026-10-07)

Not an engine step: tests are written with the code (hybrid TDD, AGENTS.md). The wire format is §3; this section fixes the module shapes.

```ts
// rpc/protocol.ts — wire types (§3.1–§3.2) and helpers; no DOM references.
const PROTOCOL_VERSION = 1;
/** Error → WireError: name, message, code (any error's string `code`:
 *  PutError, AuthInvalidError, ConfigError's 'fetcher-conflict', N141) and,
 *  for PutError, offenderIndex/offenderTimestamp/offenderField/expected in
 *  data (offenderField, N68, is additive: PROTOCOL_VERSION stays 1, and a
 *  side that does not know it leaves it unset). */
function toWireError(error: unknown): WireError;
/** WireError → the §2.6 class with that name, fields restored; an unknown
 *  name becomes a TscacheError carrying the original name in its message. */
function fromWireError(error: WireError): TscacheError;
/** The distinct buffers of a message's typed arrays, a get result's snapshot
 *  payloads included, for the postMessage transfer list. */
function transferablesOf(value: {
  timestamps?: ArrayBufferView | number[];
  fields?: Record<string, ArrayBufferView | number[]>;
  snapshot?: Snapshot;
}): ArrayBuffer[];

// rpc/server.ts — worker-side shell around Engine.
class RpcServer {
  /** `lock`: the worker's lifetime Web Lock, reported in hello (N32).
   *  `persistence`: the SharedWorker's persister, when it has one (§4.10).
   *  `options.onFirstInit`: called once, after the first init-ok, with the
   *  fetcher module installed by then and the first `script` any init
   *  brought, if any; the SharedWorker announces itself then.
   *  `options.onFirstFetcher`: called once, with the module's URL, when the
   *  worker installs its first fetcher module after the first init-ok
   *  reported none; the SharedWorker then answers other workers with it.
   *  `options.features`: the names its hello lists (N79); default
   *  'cacheChanged', 'memoryBudget' and 'calendar-grid'. */
  constructor(
    engine: Engine,
    lib: string,
    lock?: string,
    persistence?: Persistence,
    options?: {
      onFirstInit?: (
        fetcher: string | undefined,
        script: string | undefined,
      ) => void;
      onFirstFetcher?: (fetcher: string) => void;
      features?: readonly WorkerFeature[];
    },
  );
  /** Sends hello with a fresh clientId, awaits init (protocol check),
   *  then dispatches req → engine and fans out evt to every attached port. */
  attach(port: MessagePortLike): void;
  detach(port: MessagePortLike): void;
  /** This worker is superseded (N132): sends `superseded` to every ready
   *  connection, and to each later one after its init-ok, then stops the
   *  persistence (N129). Only the first call acts. */
  supersede(payload: { lib: string }): void;
  /** A clearAll heard from another worker (N135): clears memory and disk as
   *  the clearAll op does, under no request id. */
  channelClear(clearId: string): void;
  /** Tells every ready port that a cache's persistence stopped (§4.10.8). */
  persistStopped(payload: ClientEvents["persistStopped"]): void;
  /** Attached ports still alive (tests and diagnostics). */
  readonly connections: number;
}

// rpc/port-client.ts — client-side port wrapper.
class PortClient {
  /**
   * Completes the handshake; rejects with ProtocolMismatchError. `signal`
   * aborts it (handshake timeout, worker error); `afterHello` runs once a
   * hello with this protocol arrives, with `hello.lock` (N25, N32).
   */
  static connect(
    port: MessagePortLike,
    init?: { fetcher?: FetcherConfig; script?: string },
    signal?: AbortSignal,
    afterHello?: (lock: string | undefined) => void,
  ): Promise<PortClient>;
  readonly clientId: string;
  /** hello.lock, when the worker holds a lifetime lock (N32). */
  readonly lock: string | undefined;
  /** hello.lib when it is a string (N136); the handshake never acts on it. */
  readonly lib: string | undefined;
  /**
   * Every event received before this call, in port order (N132, step 135):
   * keeping ends here, or at the first `on` listener. `beforeNext` runs
   * once, when the next res or evt arrives and before it is handled (never
   * for a bye), so the caller delivers what it took first.
   */
  takeKept(beforeNext: () => void): Evt[];
  /** hello.features this client knows (N79); empty for an older worker. */
  readonly features: ReadonlySet<WorkerFeature>;
  /** Requests awaiting a response (tests and diagnostics). */
  readonly pendingCount: number;
  request(op: Op, params: unknown, transfer?: ArrayBuffer[]): Promise<unknown>;
  /** The op of this client's request `id` while it awaits its response. */
  pendingOp(id: number): Op | undefined;
  on(fn: (evt: Evt) => void): () => void;
  /** Called once when the transport fails underneath; never after dispose(). */
  onLost(fn: (error: TscacheError) => void): () => void;
  /** Releases the port; pending requests reject. Idempotent. */
  dispose(): void;
  /** The transport failed underneath (a dedicated worker's fatal error, the
   *  SharedWorker's lifetime lock granted): pending and later requests
   *  reject with `error`'s message, and onLost listeners run. Idempotent. */
  abort(error: TscacheError): void;
}

// rpc/workers-channel.ts and rpc/generations.ts — worker ↔ worker, on
// BroadcastChannel "tscache-workers".
// A message may come from any release: an unknown `t` or `v` is ignored.
type Announce = {
  t: "announce" | "present";
  v: 1;
  id: string; // the worker's lifetime lock name (N32), or a random id
  lib: string; // LIB_VERSION
  url: string; // the worker script as its pages name it: the constructor URL they sent at init (#172 A), else self.location.href; so its build
  served?: string; // self.location.href, the URL the script was served from; present only when `url` is a constructor URL (step 158)
  fetcher?: string; // the URL its import() of the module requests, before any redirect (see "The fetcher's identity" below); absent when none
  name?: string; // the SharedWorker's name: its generation key (N125)
  startedAt: number; // performance.timeOrigin of the worker
};
type ClearAll = { t: "clearAll"; v: 1; id: string; clear: string };
/** Whether two workers are of one generation (N140). */
function sameGeneration(a: Announce, b: Announce): boolean;
/** Whether `a` ranks above `b` (N128). */
function outranks(a: Announce, b: Announce): boolean;
```

Rules:

- **`MessagePortLike`** is the structural subset both `MessagePort` (browser, Node) and a dedicated worker's global/`Worker` object satisfy: `postMessage(message, transfer?)`, `addEventListener('message' | 'close', …)`, `start?()`, `close?()`. In-process mode builds a `MessageChannel` and attaches the server to one port and the client to the other (§3.2, locked), so the RPC layer has one code path and its tests run under Node.
- **Handshake.** On `attach`, the server posts `hello` with `PROTOCOL_VERSION`, `lib` and the new `clientId` (`'c' + counter`, N23). The client answers `init`; a `protocol` other than the server's gets `init-err` with a `ProtocolMismatchError` wire error and the port is detached; the client likewise rejects `connect()` with `ProtocolMismatchError` when `hello.protocol` differs. A `req` before `init-ok` is answered with an error. Right after `init-ok` the server posts what the connection missed while it was not ready: `superseded` when the worker is superseded (N132), then `authInvalid` with the last refusal's payload when auth is invalid (§4.9 Auth, step 142).
- **Dispatch.** `get`, `invalidate` and `updateAuth` go to the `Orchestrator` method of the same name (§4.9); `cache`, `put`, `clear`, `clearAll`, `setFinalizedUntil` and `hydrate` (with `params.snapshot`, §2.8) go to `Engine`'s, `clearAll` after it ends the auth episode (§4.9, Auth). `memoryBudget` and `memoryStats` are in §2.9, `subscribe` and `unsubscribe` below, and `dispose` detaches the port. Params are passed through to the engine, which validates them; any thrown error travels back as `res ok:false` with `toWireError`, so `PutError` fields and `code` survive the wire. The client rethrows the same class for the error classes `fromWireError` recognizes (those of §2.6 that cross the wire); any other error, such as a fetcher's `TypeError`, arrives as a `TscacheError` whose message starts with the original name.
- **Transfer (§3.3).** The server transfers the buffers of a `get` result (already copies) and the client transfers the batch's typed arrays on `put` where it owns them; the sender's arrays are detached afterwards (documented in `put`). A `get` result's `snapshot` payloads are fresh too and go in the same transfer list (`transferablesOf` lists each payload's mask buffer and field data); a `hydrate` request carries no transfer list, so the snapshot is cloned and stays usable (§2.8).
- **Events.** `Engine` `cacheCleared` → `evt scope:'cache'` to every attached port. `mergeWarning` (N21) is sent by the server from `put`'s warnings as `evt scope:'request'` with `requestId = clientId + ':' + req.id`, to every port (cross-tab observability, §2.7). The client re-emits `evt` to its `on` listeners as received.
- **Change subscriptions (N74, N75, N79; step 114).** The server's hello lists `'cacheChanged'` in its `features`: by default `HELLO_FEATURES`, `['cacheChanged', 'memoryBudget', 'calendar-grid']`; a SharedWorker that has the workers' channel adds `'superseded'` (N132). `subscribe` and `unsubscribe` take `{ cacheId: string }` or `{ all: true }` (anything else is answered with `TscacheError`), are idempotent, and run at once, never through the persistence (they touch no data). The server keeps, per cache, the set of subscribed connections, plus the set subscribed to every cache; it answers the engine's `hasReaders` from them, and on `onReaderChange` converts the slot ranges to ms, attaches the request id of the call that caused the change, and posts one `evt scope:'cache'` `cacheChanged` to each subscribed ready connection, once even when both sets hold it. The cause is the request id of the server call on the stack when the engine reports: each op that names a cache runs its engine call under its own id, also when the persistence defers it (N58), `clearAll` passes its memory clear to the persistence so a deferred clear runs under its id too, and the orchestrator applies a fetch under the id of the `get` that issued it. A dropped connection's subscriptions go with it.
- **Generations (N127, N128, N140; step 135).** A SharedWorker opens the `BroadcastChannel` `tscache-workers` and listens on it before it attaches any port, so before it answers any `init-ok` and before any cache of it is opened or loaded: a channel delivers a message only to the subscribers it has when the message is posted, and a `clearAll` posted later must reach a worker before that worker reads the disk. When its first connection has completed `init`, and it so knows its fetcher and its constructor URL, it posts one `announce` and none later. From then on it answers each `announce` of another `id` with one `present`, and compares itself with every `announce` and `present` of another `id`; before its own `announce` it neither answers nor compares, since its own `announce` will bring a `present` from every worker that is running. Two workers are of one generation when their script and `lib` are equal and their `fetcher`s are equal or one of them is absent, each `fetcher` the URL its worker's import of the module requests ("The fetcher's identity" below) (`./fetcher.js` and `/fetcher.js` can be one module). A worker's `url` is the constructor URL its first connections sent in `init.script`, the URL the browser finds the worker by, before any redirect, and it announces the URL its script was served from beside it as `served` (step 158, user decision #172 A); a worker whose first `init-ok` came without one (a page of 0.1.0 or 0.2.0) announces `self.location.href` as its `url` and no `served`, as does a build before step 158. The script compared is the `url` when both announcements carry `served`, and otherwise each one's `served`, or its `url` when it has none: the served URL, the one URL both sides know (step 158, pre-review 1). A worker does not act on a worker of its own generation; when that worker's `name` is not its own, a development build prints one warning naming the two keys, since a reload cannot join them. Workers of different generations are ranked: the higher `lib` by semantic version (`0.10.0` above `0.9.0`, a prerelease below its release, every numeric part by exact value at any size: major, minor, patch and numeric prerelease identifiers alike, leading zeros not counting), for equal `lib` the later `startedAt`, for equal both the greater `id`. Both sides compute the same answer from the same two messages, so two worker builds with one key (equal `lib` and `fetcher`, different `url`) are ranked like any other skew. A worker that finds a higher-ranked worker of another generation is superseded, once and for its life (N130). `name` is the one field the proposal's sketch did not have: the warning names both keys, which the resolved `fetcher` alone cannot give back. A message that is not an object of version 1 with the fields its `t` needs, each of its type, is ignored; so is one whose optional `served`, `fetcher` or `name` key is present without a string, `undefined` included, since structured clone keeps such a key (read as absent, a bad `fetcher` would make its sender another generation), and so is a message carrying the worker's own `id`. In a realm without `BroadcastChannel` there is no channel: the worker announces nothing, hears nothing and behaves as before step 135.
- **The fetcher's identity (N140, amended in step 147).** `fetcher` is the URL the worker's `import()` of the module requests, before any redirect: the orchestrator calls `import.meta.resolve` on the page's string beside the `import()`, in the module that holds the call, so both resolve against the same base, tscache's own chunk (a worker has no import map; in the in-process hosting the page's applies to both), and `load()` resolves with that URL, which the server records (`onFirstInit`, `onFirstFetcher`). Where `import.meta.resolve` is missing or hidden (an older engine without it; a bundler that hides it: Vite's `'iife'` worker format, webpack without module output, Rspack, which makes the call throw), the call throws or gives no string, the server records the string, and `Generations` resolves it against the URL the worker's script was served from (`self.location.href`, the announced `served`, or the `url` of an announcement without one; not the constructor URL of step 158), the rule before step 147. In Vite's `'iife'` format the worker is one file, so that is the import's base too, while that file is the worker script itself and not imported by a wrapper. Under webpack and Rspack it is exact while the chunk that holds tscache's code is emitted beside the worker entry. Otherwise a relative string can still announce a URL that is not the module loaded. An absolute path is immune while tscache's file is served from the worker script's origin; otherwise pass a full URL. Under Vite's dev server the `import()` of a string that starts with `.` or `/` requests that URL with an added `?import` query (Vite's `injectQuery`); the identity is the URL before that query, so a tab that passes a full URL already carrying `?import` counts as another generation (in development only, the same outcome as before step 147). A module URL that redirects is compared by the URL requested, not the one it redirects to: a fetcher that changes behind it is the unchanged-URL limit of §2.7 (Generations), not a new generation.
- **A redirected worker URL (step 158, user decision #172 A, 2026-11-27).** The browser finds a SharedWorker by its constructor URL, the one the page passes, before any redirect, while `self.location.href` is the final URL. Step 135 announced the final URL, so two constructor URLs redirected to one script (`/worker-v1.js` and `/worker-v2.js`, both to `/worker.js`) were one generation and neither was superseded; that was a known limit of step 135, shipped in no release. Since step 158 the page sends its constructor URL in `init.script` and the worker announces it, so those two workers are two generations and the earlier one is superseded, and a closing worker and its successor at one constructor URL are one generation even when the redirect target changed between them. Two constructor aliases of one build (`/w.js` and `/w-alias.js`, both redirected to one file) are two generations, as two unredirected aliases already were. A worker that received no constructor URL (one that a page of 0.1.0 or 0.2.0 started, or a server a caller builds) cannot name it, so it and any other worker compare on their served URLs, as step 135 compared every pair: such a worker and a worker of the current deploy reached through one redirected URL are one generation, and neither is superseded, while the upgrade's stale tabs run (step 158, pre-review 1). A build of `main` between steps 135 and 158, never released, compares `url` alone and ignores `served`, so beside a step-158 worker reached through one redirected URL it counts two generations where the newer worker counts one, and supersedes itself when it ranks lower; 0.1.0 and 0.2.0 have no channel, and the end state, the earlier worker superseded and the later one persisting alone, is the one decision #172 A asks for. When the pre-158 worker starts later it ranks higher, the step-158 worker counts one generation, and both keep persisting, as every such pair did before step 158; those builds were never released (step 158, round 2). Keeping the served URL in `url` and adding the constructor URL as a new optional field would make both sides agree; it was considered and not taken (step 158, round 1, option B).
- **An unnamed worker's later fetcher (step 135, gate rounds 5 and 6; known limit).** An unnamed worker (one created by a page of 0.1.0 or 0.2.0 at a fixed URL, or a server a caller builds) can announce without a fetcher, its first `init` naming none, and load a module at a later `init`. That first module is then taken as the worker's `fetcher` as soon as the orchestrator has installed it, also when the connection whose `init` loaded it was detached or closed during the import, before its `init-ok` (gate round 6); a module installed before the first `init-ok` is the one that `announce` carries, whichever connection loaded it. Its later `present` answers and its comparisons carry it, so a worker that announces after the load and runs another module is of another generation, and the two are ranked. The worker posts no second `announce` (N127), so a worker that was already running when the module loaded compared itself with the fetcher-less announcement, found one generation, and is not compared again: the two both persist and neither is told anything. The user kept this as a known limit (decision #130 A, 2026-11-25), and step 147, which takes the fetcher's identity at the import, kept it: the module's URL is what the later answers carry, and no second `announce` is posted.
- **One tscache application per origin (step 135; security lane 1, user item #118, recommended option A).** The channel is the origin's, as the database `tscache` is (§4.10.2), and an announcement names a library version, a script URL and a fetcher URL, nothing that identifies an application. So the design assumes that every tscache worker of an origin belongs to one application. Two applications under one origin, each with its own worker script or fetcher, are two generations to each other: the earlier-started one is superseded and stops persisting, its tabs are prompted to reload, and a reload that starts a new worker ranks that one later and supersedes the other application in turn, so the prompts alternate. A `clearAll` in one clears the other, and they already shared one database, where their cache ids can collide. Nothing detects it. The guide says to serve a second application from an origin of its own, or to build both with one tscache version, one worker script URL and one fetcher module, which makes them one generation. An application id in the generation key and in the announcement would tell them apart; it is F2 (d)'s later route, not built.
- **The feature list (N79, N132; step 135).** Until step 135 the hello's `features` was one constant for every hosting. The server now takes the names it lists from its entry: every hosting lists `'cacheChanged'`, `'memoryBudget'` and `'calendar-grid'` (N119), and the SharedWorker's entry adds `'superseded'` when it has opened the workers' channel, so the name is listed exactly by the workers that can send the event (DC2 of the proposal, option (a)). `WORKER_FEATURES` (`rpc/protocol.ts`) is the client's list of the names it knows, now with `'superseded'`: `featuresOf` filters every hello through it, whatever a server sends. A SharedWorker that has the channel also advertises `WORKER_FEATURES` directly, so a name added to it is offered by that worker at once; every other hosting advertises `HELLO_FEATURES` (`rpc/server.ts`).
- **Superseded (N129, N132; step 135).** The worker's entry calls `RpcServer.supersede({ lib })` with the `lib` of the higher-ranked worker's message. The server keeps the payload, posts `{ t: 'evt', scope: 'client', event: 'superseded', payload }` to every ready connection, whatever it subscribed to, and then calls the persistence's `supersede()` (§4.10.6), so the `persistStopped` events of the stop follow the `superseded` event on every port. A connection that completes `init` later is sent the event right after its `init-ok`. A second call does nothing. Superseding sends no `cacheChanged` and no `cacheCleared`: it changes no cache.
- **A clear from the channel (N135; step 135).** The entry calls `RpcServer.channelClear(clearId)` for every `clearAll` message of another `id`. The server hands its memory clear (`#clearMemory`), which ends the auth episode first (§4.9, Auth) and then runs `Engine.clearAll()` under no cause, to the persistence with the message's clear id (`clearAll(clearMemory, clearId)`, §4.10.8), or runs it at once when the worker has no persistence. Each cache therefore sends `cacheCleared { reason: 'clear-all' }` to every ready connection and then `cacheChanged { written: [], removed: [], cleared: true }` to the subscribed ones, an empty cache included (N78), with no `requestId`: the clear has no request on this worker, and a request id of another worker's connection would name the wrong tab here. Nobody awaits a channel clear, so a listener error it rethrows (N22) is dropped. A `clearAll` op from one of the worker's own tabs still names its request.
- **`hello.lib` (N136) and the refusal's code (N141); step 135.** `PortClient.connect` keeps `hello.lib` when it is a string, as `PortClient.lib`, and does nothing else with it: no value fails the handshake or changes what is sent. `toWireError` already copies an error's string `code`, so the refusal of a second fetcher module travels as `{ name: 'ConfigError', code: 'fetcher-conflict' }`; `fromWireError` restores a `ConfigError` code it knows and leaves any other unset.
- **Browser coverage (N24).** Step ⑨ is tested under Node over `MessageChannel`. A real dedicated `Worker` and transfer across a real port are covered at step ⑩ with Playwright (already a dependency; needs `bunx playwright install chromium` locally and a browser-install step in CI, on a chore branch), and the multi-tab suite at step ⑫.
- **Entries.** `entries/worker.ts` gains the dedicated-worker path: when the module runs inside a dedicated worker (a worker global without `onconnect`), it attaches the worker global as a port at load; messages the worker posts before the page listens are buffered by the browser. SharedWorker `onconnect` arrives at step ⑩. The entry imports `Engine`, `RpcServer`, `Generations`, the workers' channel (`rpc/workers-channel.ts`), the lifetime-lock functions (`rpc/lifetime.ts`), `WORKER_FEATURES` (the hello's list when the channel is open), `randomId`, and the persistence classes `HostedPersistence` and `ClearOnlyPersistence`, which load the persistence chunk on demand (§4.10.8). It is the package's one side-effecting module (`sideEffects` in `package.json`).

### 4.8 Internal contracts — client and hosting (N25–N27, approved 2026-10-08; N32, 2026-10-11; N43–N44, 2026-10-23)

Not an engine step: tests are written with the code. The public surface is §2.1 and §2.3–§2.4; this section fixes the module shapes and the fallback rules.

```ts
// client/client.ts
/** §2.1. Resolves once a hosting completed the handshake. */
function createClient(options?: ClientOptions): Promise<TscacheClient>;

// client/hosting.ts — one function per hosting, each yielding a Hosting (a
// connected PortClient, its mode, and a terminate() that releases what the
// client owns) or throwing a HostingError the chain treats as "step down".
// `fetcher` is sent in init (N30).
interface Hosting {
  mode: HostingMode;
  client: PortClient;
  terminate(): void;
}
function openShared(
  url: string | URL,
  fetcher: FetcherConfig | undefined,
  timeoutMs: number,
): Promise<Hosting>;
function openDedicated(
  url: string | URL,
  fetcher: FetcherConfig | undefined,
  timeoutMs: number,
): Promise<Hosting>;
/**
 * MessageChannel pair with RpcServer(new Engine()) in this realm (N27).
 * Loads client/in-process.ts with import(), its own chunk (step 48); a load
 * that fails is a HostingError like any other failed hosting.
 */
function openInProcess(fetcher: FetcherConfig | undefined): Promise<Hosting>;

// client/cache.ts — CacheHandle facade over PortClient.request.
// client/events.ts — ClientEvents emitter fed by evt messages (reuses engine/emitter).
```

Rules:

- **Chain (§3.4, locked).** From the pin (`mode`, default `'shared'`): shared → dedicated → in-process. A hosting **fails** (N25) when its constructor throws (no `SharedWorker`, as in Samsung Internet or Chrome for Android before 148), the worker fires `error` before the handshake completed (script failed to load or threw at top level), or no `hello` arrives within `handshakeTimeoutMs` (default 5000). The timeout bounds only the wait for `hello`: the client stops its timer when `hello` arrives, so what follows (the worker loading the fetcher module, N30, then `init-ok` or `init-err`) is not bounded by it, and a fetcher load failure rejects `createClient` with a `TscacheError` from `init-err` without stepping down. A worker `error` before `init-ok` still fails the hosting, and so does a SharedWorker whose lifetime lock (N32) is granted before `init-ok`: the client queues on `hello.lock` as soon as `hello` arrives, and the same request goes on watching the connected client. Until step 68 (2026-11-09) the timer ran until `init-ok`, so a fetcher load slower than the timeout stepped the chain down; that was an implementation defect against N25, fixed to match it. Each failure emits `modeFallback { from, to, reason }` (§2.7) and the next hosting is tried; when the last one fails, `createClient` rejects with that error. A `ProtocolMismatchError` is **not** a failure to step down from: it is a real incompatibility and rejects `createClient` at once (stale cached script, package skew — §3.1).
- **`workerUrl`** is required for `'shared'` and `'dedicated'`; omitting it with the default pin throws `ConfigError` before anything is created (the doc says: omit only when pinning `'in-process'`). Workers are created as module workers (`{ type: 'module' }`); the SharedWorker also with `extendedLifetime: true` (§4.10.8) and, since step 135, under a `name`, the page's generation key (below).
- **In-process (N27).** Every `createClient` with the in-process hosting builds its own `Engine` behind a `MessageChannel` pair in the page (no module-level singleton); two in-process clients in one page do not share data — sharing in a page is what the workers are for. The server side is the same `RpcServer`, so the RPC layer is exercised (§3.2).
- **Handles.** `client.cache(config)` sends `cache` and returns a `CacheHandle` whose methods map one-to-one onto the ops with `cacheId` filled in. `put` transfers the batch's typed-array buffers (§3.3); the TSDoc says the arrays are consumed. `hydrate(snapshot)` sends `hydrate` with the snapshot cloned, so it stays usable (§2.8). `cache.on(event, fn)` filters `client.on` by `cacheId` for cache- and request-scoped events.
- **Events.** `evt` messages re-emit as `ClientEvents`: `cacheCleared` (cache scope), `mergeWarning` (request scope, with `requestId`), `authInvalid` (client scope, step ⑪), `persistStopped` (cache scope, §4.10.8), `cacheChanged` (cache scope, step 114), `superseded` (client scope, step 135), and the client-made `modeFallback` and `workerLost`. Listeners run on the page; a throwing listener does not break the port (the emitter's rule).
- **Change listeners (N74, N80; step 114).** `PortClient.features` holds the names of `hello.features` the client knows (a malformed field counts as none), and `client.features` exposes it. The client counts its `cacheChanged` listeners per key: `client.on` listeners under every cache, `cache.on` listeners under their cache; the first listener of a key sends `subscribe`, the removal of the last one `unsubscribe`, both fire-and-forget (a rejection, after dispose or loss, is ignored). `client.on` with a listener already registered, and a second call of an unsubscribe, change no count. Against a worker without the feature nothing is posted and a development build prints one `console.warn` per client.
- **Generation key (N125, N126; step 135).** `openShared` creates the worker with `{ type: 'module', extendedLifetime: true, name }`, where `name` is `'tscache:' + LIB_VERSION + ':' + (fetcher?.module ?? '')`: the module as it crosses the wire (`String(options.fetcher.module)`), the very string the worker's guard compares (§4.9). Two pages of this release that pass different strings therefore never meet in one worker, and the guard is reached only by a connection that arrives without the name: a page of an earlier release that loads this release's worker script at a fixed URL, or a caller of the server itself. `openDedicated` and `openInProcess` pass no name. A SharedWorker created without a name has the empty name, which no key equals, so a page of this release never joins a worker that a page of 0.1.0 or 0.2.0 created, at a fixed URL either.
- **`superseded` (N132; step 135).** The client holds `superseded`, undefined until the event arrives. At the event it sets the property and then calls the listeners, so a listener finds the property set; a second event is ignored. A connection that completes `init` on a superseded worker is sent the event right after its `init-ok` (§4.7), which is before its `memoryBudget` op can be answered, and so, for a client created with a budget, before the client object exists and before anything listens on the port. The port client therefore keeps every event it receives until the client takes over (`PortClient.takeKept()`, which ends the keeping, as does the first `on` listener), as it keeps `features`; the same window holds any other event the worker broadcasts, such as an `authInvalid` another tab's refused fetch caused. When the client is built it takes the kept events: a superseded one sets the property at once, and all of them are delivered in port order, after the `modeFallback` steps, in one startup delivery that runs exactly once, on whichever comes first: the 0 ms timer set at construction, or the port's next `res` or `evt` message, before that message is handled (the `beforeNext` hook of `takeKept`; a `bye` does not run it). A later event is never queued: it is delivered live, inside the port's `message` listener, so the port's order holds against every response by construction (gate round 7 of step 135). In that delivery the `modeFallback` steps report only their first error, and each kept event reports its own first error (§2.7); no later step or event is delivered once the client has ended (every listener of the one being emitted still runs, as for any emit, §2.7), and a listener there that disposes the client also stops the message whose arrival ran the delivery. Without a budget, `createClient` waits for the answer to one `unsubscribe { all: true }` request when the worker lists `'superseded'`, a no-op of constant cost on a fresh connection, which holds no subscription, so an event sent after `init-ok` is kept the same way; the answer is not used, a worker that does not list the name is sent nothing more, and a rejection (the port went) fails `createClient` as a failed budget op does (gate rounds 5 and 6 of step 135; round 5 sent `memoryStats`, which walks every cache). For a connection that was ready when its worker was superseded, the event and a budget answer in flight can arrive in either order, and both end the same for a listener attached in the same turn as `await createClient()`: it is called once (DC4 of the proposal, option (a)). A development build prints one `console.info` naming the payload's `lib` and `PortClient.lib`, the library of this tab's worker.
- **`hello.lib` (N136; step 135).** When the client is built it compares `PortClient.lib` with its own `LIB_VERSION`. When they differ, in either direction, or the worker sent none, a development build prints one `console.warn` naming both (`client/dev.ts`); a production build prints nothing. The comparison runs in every hosting: a dedicated worker loads the script at the same URL, so a stale script reaches it too, and the in-process server is part of the page's own bundle, so there the two are always equal. Nothing else reads `lib`: the generation key is built from the page's own constant, the rank compares what each worker announces, and no capability is derived from a version (N79).
- **Rejections at connect (N137).** Unchanged: a `ProtocolMismatchError` and the `ConfigError` of a second fetcher module reject `createClient` and never step the chain down.
- **Dispose.** `client.dispose()` sends `dispose`, releases the port, terminates an owned dedicated worker, and rejects later calls with `TscacheError`; idempotent. A SharedWorker is never terminated by a client (other tabs may use it). The client also disposes itself on the page's `pagehide` event when the page is not being persisted (best effort), because browsers fire no port-close event a SharedWorker could use to notice a closed tab; a page entering the back/forward cache (`persisted: true`) keeps its client, since it may be restored with its objects intact. A tab whose renderer dies abruptly fires no `pagehide` either; its connection then stays registered in the worker until the worker is torn down with the last tab — a bounded leak accepted by N28. A handshake that times out or sees a worker `error` is aborted: its listeners go and this side's port closes, so a late `hello` completes nothing. A dedicated worker's `error` after the handshake aborts the client's pending requests (a `Worker` has no port closure to observe).
- **Worker loss (N32).** A client is lost when its transport fails underneath it after the handshake: its SharedWorker's lifetime lock is granted to it (below), a dedicated worker fires `error` (which already aborts pending requests), or the port closes or the server sends `bye`. On loss, pending and later calls reject with `TscacheError(reason)`. The client releases what it owns, as `dispose()` would: an owned dedicated worker is terminated and the `pagehide` listener removed, but no `dispose` message is sent. Then it emits `workerLost { reason }` once. `dispose()` withdraws the queued lock request and never emits it. Chromium runs a SharedWorker in the renderer of the tab that created it. A crash of that renderer kills the worker, and the other tabs get no `error` and no port `close`. In a SharedWorker scope with Web Locks, the worker entry requests an exclusive lock `tscache-worker:<random UUID>` at startup and holds it for its lifetime. Ports that connect before the grant wait, then get `hello` with `lock`. From `hello`, a shared-mode client requests that lock in `'shared'` mode with an `AbortSignal`. The browser grants it only once the worker is gone, so a grant means worker loss; a grant before `init-ok` fails the hosting instead, under the chain rule above (step 68; confirmed by the user 2026-11-10, decision 24), and the same request goes on watching the connected client. Without Web Locks (a non-secure context) or without `hello.lock` (an older worker script), nothing is watched and a host crash hangs as before. Dedicated and in-process hostings hold no lock: a dedicated worker shares its page's renderer and dies with it. Both protocol changes of N32 and N33 are additive and optional (an old client ignores `lock` and `context`; a new client facing an old worker sees no `lock` and skips the watch, and gets `authInvalid` without `context`, which the refresh snippet treats as a refusal of the stored token), so `PROTOCOL_VERSION` stays 1.
- **What loss detection assumes (N43, N44).** Same-origin scripts are inside the trust boundary: one can already connect to the worker and call `clearAll`, or terminate a dedicated worker. A script that reads the lock's name with `navigator.locks.query()` and requests it with `steal: true` is granted it ahead of the clients' queued requests; when it releases the lock, every queued client is granted it and reports `workerLost` while the worker runs on. The worker never requests its lock again, so every client that connects later is granted it at once and reports loss too, and a recovery loop that creates a client on `workerLost` reconnects until the last tab closes the worker, whose cache stays intact throughout. This is deliberate misuse and is not detected. Second, a fetcher must not close its worker (§2.5). Only code inside the worker can call `self.close()`; a dedicated worker that does fires no `error`, and dedicated and in-process hostings hold no lock by design, so the calls of its tab hang.
- **Browser coverage (N26).** A Playwright suite in Chromium runs: a real dedicated `Worker`; a real `SharedWorker` with two pages of one `BrowserContext` sharing one engine (a put in one page is read in the other); the in-process pin; and the no-`SharedWorker` fallback (the API deleted from `window` before `createClient`, expecting `modeFallback` to `'dedicated'`). CI installs Chromium with `bunx playwright install --with-deps chromium` and `scripts/ci.sh` runs the suite (chore branch). Node tests over `MessageChannel` cover the facade and the chain logic with fake hostings.

### 4.9 Internal contracts — orchestration (N29–N31, approved 2026-10-08; N33, 2026-10-11; N31 built with N62–N65, 2026-10-30; N29 amended, 2026-10-31)

Not an engine step: tests are written with the code (in-flight subtraction, §4.9.1, is the exception: its contract tests come first). The orchestrator lives in the worker (and in the in-process server) in front of `Engine`; the RPC server routes `get`, `updateAuth`, `invalidate` (§4.9.1 rule 9) and `init.fetcher` to it. Without a fetcher configured, `get` stays cache-only and `updateAuth` is a no-op.

```ts
// orchestrator/orchestrator.ts
/** Runs an engine call on behalf of a request: the RPC server names the
 *  request that caused the change events the call reports (§4.7, N75). */
type Caused = <T>(requestId: string | undefined, call: () => T) => T;
class Orchestrator {
  /** `caused` (default: runs the call) wraps the put that applies a fetch,
   *  and the release of a get's pin (N94), under the issuing get's id. */
  constructor(engine: Engine, broadcast: (evt: Evt) => void, caused?: Caused);
  /** import()s the module once; a failure rejects (N30). Resolves with the
   *  module's identity (§4.7, The fetcher's identity): the URL
   *  `import.meta.resolve` gives beside the import(), or the string itself
   *  where that call is missing or hidden. */
  load(config: FetcherConfig): Promise<string>;
  /** `requestId` names the get on the request-scoped mergeWarning events
   *  of the fetches it issues (step ⑪). */
  get(
    cacheId: string,
    range: Range,
    options?: GetOptions,
    requestId?: string,
  ): Promise<GetResult>;
  updateAuth(context: unknown): Promise<void>;
  /** engine.invalidate, then fences the fetches in flight over the range (§4.9.1, N64). */
  invalidate(cacheId: string, range: Range): void;
  /** Gets currently subscribed to auth invalidation (diagnostics and tests). */
  readonly authWaiters: number;
  /** The authInvalid payload while auth is invalid, undefined while it is
   *  valid: what the server sends a connection that becomes ready (step 142). */
  readonly authRefusal: AuthRefusal | undefined;
  /** A clearAll ran, this worker's or relayed (N135): ends the auth episode
   *  if auth is invalid (§4.9 Auth, step 142). */
  endAuthEpisode(): void;
  /** Resolves when the auth updates queued so far are applied or skipped;
   *  never rejects. An init that names no fetcher awaits it (step 142). */
  settled(): Promise<void>;
}
// orchestrator/auth.ts — AuthState: 'valid' | 'invalid'; see rules. It also
// remembers the error and context of the last flip's refused fetch until the
// next flip, or until a clearAll while invalid ends the episode, and exposes
// them only while auth is invalid:
//   wasRefused(context: unknown): boolean; // sameMaterial with that context
//   readonly refusal: AuthRefusal | undefined; // undefined while valid
//   endEpisode(): void; // while invalid: valid again, the refusal forgotten
/** The authInvalid payload: the refused fetch's error and context (N33). */
interface AuthRefusal {
  readonly error: { name: string; message: string };
  readonly context: unknown;
}
/** Whether two structured-cloned contexts are certainly the same material:
 *  primitives by Object.is, plain arrays and plain objects member by member,
 *  keys in any order. False for anything it cannot be sure of (Map, Date,
 *  typed arrays, class instances, cycles, nesting deeper than 32 levels,
 *  more than 10,000 members in all). Each pair of objects is expanded at
 *  most once, so shared references cost one walk (step 133). */
function sameMaterial(a: unknown, b: unknown): boolean;
// entries/fetcher.ts — exports Fetcher, FetchRequest, FetchResponse (§2.5).
```

Rules:

- **Loading (N30).** `init.fetcher` makes the server call `load()` before answering: `import(module)` once per worker (the first connection loads it; later connections reuse it; a different module on a later connection is a `ConfigError` in `init-err`, with `code: 'fetcher-conflict'`, N141). `load()` resolves with the module's identity, the URL `import.meta.resolve` gives for it beside the `import()`, or the string itself where that call is missing or hidden, in an older engine or under some bundlers (§4.7, The fetcher's identity). An import failure, or a module whose default export has no `fetch` function, answers `init-err` with a `TscacheError` naming the module, so `createClient` rejects at startup. The fetcher module must load or fail: an `import()` that never settles (a module server that accepts the request and never answers, a top-level `await` that never resolves) leaves `createClient` pending, and no timeout bounds it in 0.1.0 (user decision 2026-11-10, decision 25). `context` is stored and sent with every request; `updateAuth` replaces it. A tab that joins with a context that is not the identical value takes the `updateAuth` path once the module is loaded, except that a join never restores auth (user decision #106 C, step 142): its fetcher hook hears the material and the context and the generation switch, and the auth state stays as it was. A join with no context or the identical value waits for the updates queued before it, and so does a connection whose `init` names no fetcher (`settled()`), so whether auth is invalid when the tab's `init-ok` is sent is decided after them (§4.9 Auth). The wait has no bound of its own: `handshakeTimeoutMs` bounds only the wait for `hello`, so an earlier update whose fetcher hook never settles leaves the tab's `createClient` pending, as an `import()` that never settles does (decision 25; N142). Every value that is not the identical one counts as other material on purpose: the generation must advance for any credential that may be new, so that a late 401 under the credential it replaces is ignored (step 11, R4-2; step 133 restated the reason, which this sentence used to give as the lack of a cheap, cycle-safe equality). One exception (step 133): a joining tab whose context is the same material as the context the last flip to invalid refused changes nothing, whatever the auth state now. Its fetcher hook does not run, the context and the generation do not switch, and auth is not restored, so auth stays invalid until the next `updateAuth` or `clearAll` (§4.9.1 rule 4) and a refresh that took effect before the join's turn stays in place. `AuthState` remembers the refused context from the flip until the next flip replaces it, or until a `clearAll` while auth is invalid forgets it with the refusal (§4.9 Auth, step 142); nothing else forgets it, an explicit `updateAuth` with the same material included, because a join may only ever skip what was already refused, which is safe to keep for as long as the worker runs. The join's update checks the rule when its turn in the update queue comes, so the hook never hears material refused by then, and again after the hook, just before the switch, because a fetch in flight may be refused while the hook runs. A client's own `updateAuth` is always applied, so a page may deliberately send any context again. "The same material" is decided by `sameMaterial` (`orchestrator/auth.ts`): a primitive by `Object.is`, plain arrays and plain objects member by member in any key order. Anything it cannot be sure of counts as new material: a `Map`, a `Date`, a typed array, a cycle, nesting deeper than 32 levels, or more than 10,000 members in all. The comparison runs synchronously in the worker every tab shares, so its cost is bounded: structured clone keeps shared references, and a pair of objects already proven the same is not walked again, so each pair is expanded at most once and the member budget bounds the whole walk. While auth is valid, the next fetch carries a joining tab's other material; while it is invalid, nothing is fetched until a client's `updateAuth` or a `clearAll`, and the joining tab learns of the refusal from the `authInvalid` it is sent after its `init-ok`. A tab that brings no context changes nothing. Through a SharedWorker an object context is always a clone, never the identical value, so until step 133 (2026-11-21) a tab that brought a clone of the refused context restored auth, and the next get fetched with the refused credential: a defect against §4.9.1 rule 4 and the step-11 intent that the same context changes nothing (`docs/reviews/step-11.md`, R4-2). Only the last refusal is remembered, so a tab that read its context before two refreshes can still bring a credential refused earlier, which switches the context but, since step 142, no longer restores auth. DC-1 of `docs/reviews/step-133.md` was resolved with its option (c) (user decision #106 C, 2026-11-21; N142).
- **Orchestrated get (N2).** With `cacheOnly` or no fetcher, `get` reads the engine and returns that. Otherwise it plans from `engine.coverage`: the request's uncovered slots, which a read would report as `'uncached'` misses, are **coalesced**: adjacent misses merge, and a miss abutting existing coverage is extended by one interval into it (locked: the one-point overlap aids range merge). What is already in flight for the cache is subtracted first, and the `get` awaits those fetches for the overlap (§4.9.1); each coalesced range of the rest becomes one `FetchRequest`; the response is applied with `engine.put(cacheId, response, { range })`, so the fetched range is authoritative (N3, clipped by the response's own watermark, N19). The engine is then read once, after the fetches the `get` awaited, its own and those of other gets (at once when it awaits none), and the result returned; `options.snapshot` is applied to that read, so the result's columns and its `snapshot` come from one state (N36). One read per `get` is an exact budget (`test/perf/counters.test.ts`). A range whose fetch threw comes back as a miss with `reason: 'fetch-failed'` and `error: { name, message }`; a range not fetched because auth is invalid comes back `'auth-pending'`; `'uncached'` is reserved for slots nobody asked to fetch (only after the fence, below).
- **Dedup (N31).** _Replaced at step 44 by in-flight subtraction (§4.9.1)._ Until then, in-flight fetches were keyed by `(cacheId, range.start, range.end)` of the coalesced range, a second `get` from any tab that produced the same key awaited the same promise, and overlapping but different ranges fetched separately. A `get` that joins a fetch still applies nothing itself.
- **Version fence (N29, amended 2026-10-31; companion to N19).** The orchestrator counts `cacheCleared` events per cache: the cache's generation. A response whose fetch started before the latest clear is **not applied**. A `get` whose fetches end under another generation than the one it planned them under (the cache was cleared while it waited, whether the clear dropped a response it awaited or wiped one already applied) asks for what is still missing **once** more; that second answer is final, and whatever is still missing after it, because a second clear dropped or wiped it, is returned as `'uncached'`. A fetch's `put` may itself trigger a version-mismatch clear (its `meta.version` is newer): that clear happens inside the put and does not fence the response that caused it, but the fetch then ends under a new generation, so the get asks once more for what the clear wiped. With fetches shared between gets, the fence reads as §4.9.1 rule 5 says. As first written, only a dropped response led to the second request, so a get whose awaited responses were all applied, the clearing one among them, returned the wiped slots `'uncached'` (amended by user decision #10, option B; DC-1 in `docs/reviews/step-44.md`).
- **Auth (design b/y, locked).** `AuthInvalidError` (detected by `code === 'tscache:auth-invalid'`, never `instanceof`) from a fetch flips the state to `'invalid'` and broadcasts `authInvalid { error, context }` to every port once per flip, where `context` is the context the refused fetch was issued with (N33). Only a failure under the current auth generation flips the state, so this is the context in place when the broadcast is sent. A tab that connects while auth is invalid is sent the same payload once, right after its `init-ok` (after a `superseded` event, if any) and so before the answer to any of its requests; the server decides it in the step that makes the connection ready, so a port hears each flip exactly once, from the broadcast or from this replay, when it is ready at the flip or becomes ready while that episode is still open in the same worker; a port that becomes ready after an `updateAuth` or a `clearAll` ended the episode hears nothing of it (user decision #106 C, step 142). The replay names the refused context even when a joining tab has since switched the context in place (§4.9 Loading). Every tab connected to that worker during the episode receives it, including a tab that joined later and did not supply the refused context. A `clearAll` ends the auth episode (step 142, security lane 1, S1.1): when it runs while auth is invalid, called by a tab of this worker or relayed from another worker (§4.10.8, N135), auth becomes valid again and the refusal, its error and its context, is forgotten, so a tab that joins afterwards is sent neither and may bring the refused material again (§4.9 Loading). The context in place stays: the next fetch carries it, and a refusal of it starts a new episode, broadcast to the tabs connected then. While auth is valid, a `clearAll` changes neither the state nor the remembered refusal. So a tab opened after a logout in the same browser profile, under another user's session, is not sent the earlier session's refusal by a worker in which the logout's `clearAll` has already run; it is sent the earlier session's refused context if the logout did not call `clearAll` and no `updateAuth` has replaced it, and it hears a later refusal of the context still in place, as every tab connected then does, until an `updateAuth` replaces that context. The logout's `clearAll` resolves without waiting for the other workers (N135), so a tab that joins another worker before the relayed clear has run there, or a worker the relay does not reach, can still be sent that worker's refusal. That is the SharedWorker hosting: a dedicated worker serves one tab, and the in-process hosting has no worker but one engine per client (N27); in both, `authInvalid` reaches only that tab and `updateAuth` restores only that tab's worker or that client's engine. The failed range comes back `'auth-pending'`, and while invalid no fetch is issued (every miss resolves `'auth-pending'` at once). `updateAuth(context)` from any tab is applied in call order, one at a time (a joining tab's context takes the same queue but never restores auth, §4.9 Loading): the fetcher's `updateAuth` hook runs, then the context and the auth generation switch together and the state flips to `'valid'`; the next `get` fetches again. While the fetcher's hook is running (a credential transition, machine-speed), no fetch starts: the module's own state and the orchestrator's stamp could disagree, so uncached ranges come back `'auth-pending'` at once and the consumer re-gets after the switch. A fetch that was already out carries the generation it started under, and an auth failure from a superseded generation is ignored. A `get` waiting on several fetches is released the moment one of them invalidates auth: the ranges still out come back `'auth-pending'` while their fetches finish in the background. The fetcher receives a copy of the range; the orchestrator's own range object decides the authoritative write. Likewise the fetcher and its `updateAuth` hook receive copies of the context, so what later fetches carry and what `authInvalid` names cannot be changed by fetcher code. Nothing is retried on behalf of a `get` that already returned: a `get` never waits for a human.
- **Failure of the fetcher itself.** A fetch that rejects with anything else is `'fetch-failed'` for the gets that awaited it (§4.9.1 rule 7) and for no later one; nothing is cached about the failure and the next `get` tries again. A response that fails engine validation (`PutError`) is likewise `'fetch-failed'` with the error's name and message.
- **Events.** `authInvalid` is client-scoped (§2.7). Fetch lifecycle events are roadmap.
- **A get's pin (N94; step 121).** With a memory budget an orchestrated `get` pins its request plus one slot on each side (the rounds' probe) through `pinPages` before its first round, and releases the pin in the step of its read, right after the engine read copied the result, under the get's `requestId` (`caused`), so the enforcement at the release reports its evictions as caused by that get (§2.7); a `finally` releases it on every other path. A get that stops waiting on `authInvalid` reads and releases at once; its fetches' later puts are budgeted like any write. Joined gets hold independent pins. `cacheOnly` reads and reads without a fetcher take no pin.

#### 4.9.1 In-flight subtraction (N31, N62–N65, 2026-10-30; rule 5 amended, 2026-10-31)

Additive to §4.9. The rules marked _replaces_ name the §4.9 text they supersede; every other rule of §4.9 stands. Unlike the rest of §4.9 this is strict test-first: Codex writes the contract tests from this subsection (`docs/reviews/step-44.md` lists them), and the implementation follows.

Before a `get` fetches its misses, it subtracts the fetches already in flight for the cache, whichever tab's `get` issued them, awaits those fetches for the overlap, and fetches only the rest. A chart that scrolls faster than the backend answers then asks the backend for each bar once, where the exact-range dedup fetched every read's whole miss again (up to three times the bars on a fast scroll; N31). An identical range is the case where nothing is left to fetch, so the locked guarantee (starter §3.5: dedup in the worker, one fetch serves all tabs) holds and now covers overlapping ranges too.

```ts
// orchestrator/orchestrator.ts — internal, exported for tests only
/** How a fetch ended, as every get awaiting it sees it (§4.9). */
type Outcome =
  | { kind: "applied"; warnings: MergeWarning[] }
  | { kind: "dropped" } // fenced by a clear (N29)
  | { kind: "auth" } // refused; a get released by an auth flip counts its fetches still out so
  | { kind: "failed"; error: { name: string; message: string } };

/** A fetch in flight; replaces the entry keyed by (cacheId, start, end). */
interface Inflight {
  /** The coalesced slot range sent to the fetcher, and its put's authority (N3). */
  readonly range: SlotRange;
  /** The cache's clear count when the fetch was issued (N29). */
  readonly generation: number;
  /** The auth generation when the fetch was issued (§4.9 Auth). */
  readonly authGeneration: number;
  /** Set once, by an invalidate that meets `range` (N64). */
  fenced: boolean;
  readonly outcome: Promise<Outcome>;
}

/** What one round of a get does (rule 2). */
interface RoundPlan {
  /** The ranges to fetch, ascending: coalesced, flanks included. */
  fetch: SlotRange[];
  /** Indices into `inflight`, ascending: the fetches to await. */
  join: number[];
}

/**
 * Rule 2 (d); pure, in slots. `around`: the coverage of the request and of
 * one slot beyond each end, ascending, disjoint, not adjacent. `inflight`:
 * the ranges of the cache's joinable fetches, ascending by start, possibly
 * overlapping. `blocked`: ascending, disjoint.
 */
function planRound(
  request: SlotRange,
  around: readonly SlotRange[],
  inflight: readonly SlotRange[],
  blocked: readonly SlotRange[],
  grid: Grid,
): RoundPlan;
```

`planFetches` (§4.9, step 36) stays as the case without fetches in flight: `planRound(r, a, [], b, g).fetch` equals `planFetches(r, a, b, g)`.

Rules:

1. **The in-flight list (N62).** Per cache id, the orchestrator keeps its fetches in flight as an array of `Inflight`, ascending by `range.start`, equal starts in issue order.
   - _Membership._ An entry is added when its fetch is issued, in the synchronous step of the round that plans it (rule 2). It is removed in the synchronous step that decides its outcome (after the fence check and the put, or once the fetcher's rejection is classified), before `outcome` settles. So no plan sees a fetch whose outcome is decided, and every get awaiting a fetch resumes after its entry is gone.
   - _Stamps._ `generation` and `authGeneration` are those in force when the fetch was issued and never change; `fenced` only ever goes from false to true.
   - _Joinable._ An entry is joinable while its `generation` equals the cache's current one, its `authGeneration` equals the current auth generation, and it is not `fenced`. An entry that stops being joinable stays in the list until its outcome is decided, since its fetch runs on and is applied or dropped as §4.9 says. Gets that already await it go on awaiting it; no later plan subtracts it or awaits it.
   - _No slot fetched twice._ A plan never sends the fetcher a slot that was uncovered when it ran and lies inside a joinable entry, or inside `blocked`. Every slot a fetch shares with a joinable entry was covered when the later of the two was planned, and was reached by its flank or bridge (rule 3), so two joinable entries share at most two slots, both covered at that time.

2. **A round** (_replaces_ "each coalesced range becomes one `FetchRequest`", §4.9 Orchestrated get). A `get` runs one round, or two when the cache was cleared while its first round waited (rule 5). A round runs as one synchronous step from the coverage read to the registration of its fetches, so two rounds never interleave, whichever tabs they serve:
   1. `request` is the range snapped outward (N1); `around` is the coverage of the request and of one slot beyond each end, read as §4.9 reads it.
   2. `need` is `request` minus `around` minus `blocked`; `blocked` is empty in the first round.
   3. _Auth gate._ While auth is invalid, or an `updateAuth` hook is running (§4.9 Auth), the round awaits nothing and issues nothing: every slot of `need` that the read reports missing comes back `'auth-pending'`, at once, as before this rule.
   4. Otherwise `planRound` runs over the ranges of the cache's joinable entries: `join` is the entries whose range meets `need`; `fetch` is the pieces of `need` outside every joinable range, coalesced (rule 3).
   5. Each range of `fetch` is issued as one `FetchRequest`, and its entry added (rule 1).
   6. The round awaits the joined entries and its own fetches together (rule 4).

   A fetch in flight that meets the request only on covered slots is not awaited. A get whose `need` lies wholly inside fetches in flight issues nothing.

3. **Flanks and bridges (N63).** Subtraction comes before coalescing, and coalescing extends into coverage only, as locked (starter §3.5). This is `coalesce` (§4.9) unchanged: a piece abutting a covered slot is extended one slot into it, and extended pieces that then touch or overlap merge. Two pieces one or two covered slots apart therefore merge into one fetch across the gap (each extends one slot into it), and pieces three or more covered slots apart stay separate. This holds when the covered slots lie inside a joinable entry too, which is the overlap of at most two slots rule 1 allows. A covered slot inside `blocked` is extended into in the same way; only uncovered blocked slots are never fetched. A piece abutting an in-flight range is not extended into it: the two fetches meet edge to edge, and once both have landed the coverage index merges the adjacent ranges (§4.1). Pieces separated by in-flight slots are separate fetches, so a round can issue more, smaller requests than `planFetches` would for the same request, coverage and `blocked` with nothing in flight: at most one more for each maximal range of the joinable ranges' union that meets `need`, so at most `join.length` more.

4. **Awaiting, the read and the miss annotation.** A round's fetches, joined and its own, are awaited as one set. Any auth flip releases the get at once (§4.9 Auth), and the fetches still out count as `'auth'`. The one engine read follows the get's last round with no await between them, and `options.snapshot` applies to it (N36); one engine read per `get` remains an exact budget. The annotation of §4.9 takes every fetch the get awaited, in every round, with its range and outcome: a `'failed'` fetch labels the missing slots of its range `'fetch-failed'` with its error, an `'auth'` fetch labels them `'auth-pending'`, `'applied'` and `'dropped'` label nothing, and missing slots left unlabelled are `'uncached'`. Where two labelled ranges meet one missing slot, the one that starts first labels it; on equal starts, the one from the earlier round, then the one issued first.

5. **Version fence** (N29 as amended 2026-10-31, read with shared fetches). Every clear of the cache (`cacheCleared`: a version mismatch inside a put, `clear` or `clearAll`) advances its generation, makes every entry issued before it not joinable, and each such fetch's response is dropped on arrival, except that the fetch whose own put caused a version clear is applied (§4.9). Every get awaiting a dropped fetch sees `'dropped'`, whether it issued that fetch or joined it.
   - _Who re-plans._ A get plans a second round when its first round ends under another generation than the one it was planned under. A round is planned under the generation in force in its synchronous step (rule 2). It ends when the get stops awaiting, because every fetch it awaited has settled or an auth flip released it (rule 4), and the generation is compared in the continuation of that await, the same synchronous step in which the get then either reads (rule 4) or plans its second round. Every fetch a round awaits was issued under the generation the round planned under (its own fetches, and the joined ones, which are joinable, rule 1), so a `'dropped'` outcome implies a clear, and the trigger as first written is one case of this one. The others are a clear that wiped fetches the get awaited after they were applied, its own or joined ones, by whichever put or call caused it, the put of the get's own response included. Its `blocked` is then the ranges of the fetches it awaited in the first round that came back `'failed'` or `'auth'`. The second round is an ordinary round (rule 2): it subtracts and joins among the entries issued after the clear, so the gets that re-plan after one clear share the refetch: the first to re-plan issues it, the others join it. While auth is invalid or a hook is running, the second round is gated like any other (rule 2, step 3), and the slots it would fetch come back `'auth-pending'`. A get never plans a third round, and its second round's result is final: when a fetch it awaited in its second round is dropped, or a clear during its second round wipes what that round fetched, its missing slots come back `'uncached'`, even if the get that issued that fetch is still in its first round and fetches once more.
   - _What is refetched._ Every slot still missing inside the get's request when it re-plans, outside `blocked`: what was in flight at the clear and what the clear wiped, whether the get fetched it itself or joined it. Each such slot is fetched once across the gets that re-plan after the clear (rule 1). When nothing in the request is missing by then (the clear wiped only slots outside it, or the clearing response covered what it wiped), the second round issues nothing and joins nothing, and the get reads at once: one more coverage read and plan, no request.
   - _What each get sees._ The cache after its last round: points put after the clear, never a response fetched before it.
   - _As first written_ (until 2026-10-31): a get planned its second round only when a fetch it awaited in its first came back `'dropped'`, so a get whose awaited fetches were all applied, the clearing one among them, planned no second round and reported the slots the clear wiped `'uncached'`. User decision #10, option B (DC-1 in `docs/reviews/step-44.md`), replaced that trigger with the generation comparison above; `docs/reviews/step-47.md` records the change.

6. **Auth** (§4.9 unchanged, read with shared fetches).
   - A get never joins a fetch issued under an earlier auth generation (rule 1). After `updateAuth` switches the generation, a get fetches those slots again with the new context, while the old fetch runs on and is applied if it succeeds.
   - While auth is invalid or a hook is running, a get joins nothing and fetches nothing (rule 2, step 3): it never waits, not even on fetches in flight that may still succeed.
   - Any auth flip releases every waiting get. The fetches each still awaits, its own and joined ones, come back `'auth'`, their missing slots `'auth-pending'`, and they finish in the background. A get released in its first round after the cache was cleared still plans its second round, under the gate, so the slots the clear wiped come back `'auth-pending'` too (rule 5). Auth stays invalid until a client's next `updateAuth` or a `clearAll` (a join never restores it, step 142); the first also switches the auth generation and the second clears every cache, which moves the cache's generation on, so no get joins them again.
   - A joined fetch refused with `tscache:auth-invalid` under the current generation flips the state and broadcasts `authInvalid` with that fetch's context (N33), whichever get issued it. If the get's own fetch had already been applied, its slots come back present and the joined fetch's slots `'auth-pending'`. If the get's own fetch is still out at the flip, its slots come back `'auth-pending'` too, and its later success is applied for the next get.
   - A joined fetch issued under a generation that `updateAuth` has since replaced, refused with the marker, flips nothing and comes back `'auth'` (§4.9). Its slots are `'auth-pending'` although auth is valid, and the consumer's next `get` fetches them with the new context, as for a get's own fetch before this rule.

7. **Errors** (_replaces_ "`'fetch-failed'` for that `get` only", §4.9). A joined fetch that rejects, or whose response the put rejects (`PutError`), comes back `'failed'` to every get awaiting it; each reports the missing slots of its range `'fetch-failed'` with that error. Nothing is cached about the failure, and the entry has left the list before any of those gets resumes (rule 1), so the next get plans those slots afresh. In a second round a get neither refetches nor joins a fetch for the uncovered slots it saw fail in its first (`need` excludes `blocked`); a blocked slot that has since been covered can still be the flank or bridge of a new fetch, as `planFetches` extends into it today (rule 3).

8. **Abort, dispose, and fetches that never settle (N65).** There is no abort: `GetOptions` and `FetchRequest` carry no signal, and the orchestrator never cancels a fetch, before this rule or after it. A fetch belongs to the worker, not to the get or the connection that issued it. When a client disposes, or its tab goes away, its pending gets go unanswered, but the fetches they issued stay in the list, joinable, and are applied when they land; the gets of other tabs awaiting them resolve as usual. Their `mergeWarning` events carry the request id of the get that issued the fetch (§2.7): when that tab has gone, no console prints them, and a get that joined prints nothing, as for an identical range before. A fetch that never settles holds every get awaiting it, which is now every get that needs one of its slots rather than every get of the identical range. The orchestrator adds no timeout (N32, N44); a fetcher bounds its own requests (§2.5).

9. **Invalidate fences joins (N64).** `Orchestrator.invalidate` calls `engine.invalidate(cacheId, range)`, whose errors propagate before anything is fenced, then sets `fenced` on every entry of the cache whose range meets the range snapped outward. A get issued after an invalidate therefore fetches the invalidated slots anew rather than await a fetch issued before it. Fencing is per entry: a fetch meeting the range in one slot is no longer joinable for any of its slots, which over-fetches as `invalidate` over-invalidates (N1). The fenced fetch is still applied when it lands, as before this rule, so a fetch in flight across an invalidate can cover the range again with what it fetched before (decision concern DC-2). `put`, `hydrate` and `setFinalizedUntil` fence nothing; `clear` and `clearAll` act through the generation (rule 5).

10. **`cacheOnly` and no fetcher** (unchanged). Such a get reads at once: it plans nothing, awaits nothing and adds no entry, and fetches in flight neither delay it nor see it.

11. **Several tabs.** One orchestrator serves every connection of its worker, so a cache's list spans tabs: a get from one tab awaits fetches issued for another, and its own fetches serve theirs. A dedicated worker or an in-process client serves one page, where subtraction applies between that page's concurrent gets, as in a fast scroll. Separate workers share nothing.

12. **Bounds (N62).** A round reads each coverage range around the request, each entry of the cache's list and each range of `blocked` a bounded number of times. One pass over the list in start order keeps the joinable entries and the running union of their ranges; one two-pointer pass over those and the pieces of `need` finds `join`; `fetch` comes from the sweeps of `planFetches`, with the union and `blocked` as the cuts. A round is therefore linear in those counts plus its pieces, as step 36 made the coverage sweep. Its fetches are merged into the list in one pass, and an entry is removed by identity in one pass. Binary search over the list does not work: ends are not ordered by start (an entry of one or two slots can sit inside one that bridged over it, and entries that are no longer joinable overlap anything), and the list holds only the fetches outstanding for one cache. There is no cap on the fetches a get awaits: each costs one promise reaction, and a cap would need a fallback that fetches in-flight slots again, the duplicate traffic this rule removes. A round awaits at most the joinable entries of the cache plus its own fetches.

13. **Budgets.** Exact, in `test/perf/counters.test.ts`: a fast scroll, each read issued before the earlier fetches resolve, fetches what its reads need plus the one-interval flank and nothing more, with one fetch and one engine read per read; and a round over thousands of in-flight entries and coverage fragments reads each of them a few times. The end-to-end scenario `fast-scroll` counts the bars the backend serves for the same scroll in Chromium, checked; its timing is report-only. The numbers and setups are in `docs/reviews/step-44.md`.

### 4.10 Internal contracts — IndexedDB persistence (N45–N61, 2026-10-30; redesigned after review round 2; narrowed to the SharedWorker hosting 2026-10-31)

Persistence keeps a cache's authoritative data in IndexedDB, so a reload or a new tab starts from what earlier sessions fetched: immutable history, the primary use (N11), is fetched once per device instead of once per session. It realises the settled notes of starter §3.7 (write-behind, volatile region excluded, coverage reconciled against what is stored, a schema version on every record) and the sketch in `docs/roadmap.md`, through decisions N45–N61. **Only the SharedWorker hosting persists** (user decision of 2026-10-31, N52): one engine then owns the database of its origin and is its only writer. In the dedicated-worker and in-process hostings, where each tab has an engine of its own, `persist: true` does nothing (§4.10.1, §4.10.7); their `clearAll` still empties the database, with a clear-only call (N66, user decision #11 of 2026-11-02). It was built in two slices (`docs/reviews/step-38.md`): (a) records, loading and write-behind in the SharedWorker hosting; (c) the quota stop and the SharedWorker's extended lifetime (step 57, `docs/reviews/step-57.md`). Slice (b), which let several engines share the database, was retired on 2026-10-31 (N52).

Two rules carry the design, and every later paragraph follows from them. **Memory is canonical:** the disk is never merged with live memory slot by slot. A load applies records only into a cache that knows nothing yet, and a cache that changed while its load was pending starts without the records and rewrites them from memory (§4.10.5); a flush writes what memory holds and never reads the disk (§4.10.6), except that a superseded worker's deletion reads the cache record's layout inside its own transaction, only to choose what it deletes (N57). **One deadline:** every write transaction is a job of one writer per persister, due at a known time and failed for good `timeoutMs` later, whatever it was waiting for: the queue, a store call or a retry (§4.10.6). A call that waits for a removal therefore waits for at most two deadlines, about 10 s, once the persistence code has loaded; an op held behind an open that still waits for that code, or a `clearAll` made before it has loaded, first waits for the import, up to its own `timeoutMs`, so up to about 15 s in all (§4.10.1).

Strict test-first applies to `CacheState.restore`, the `Persister` and the store contract (§4.10.3–§4.10.6): their contract tests are written from this section before the code. The hosting wiring (§4.10.8) is tested with the code.

Dependency rule, extended: `persist/` imports `engine/`, `grid`, `coverage`, `segment/`, `types` and, since step 135, `random-id` (the default clear ids of `persist/clear-posts.ts`, §4.10.8), a leaf that imports nothing and has no DOM, worker or timer reference: it reads only the `crypto` global, which every realm the package runs in has; nothing under `engine/`, `grid`, `coverage` or `segment/` imports `persist/`, and none of them gains a DOM, worker or timer reference (§4.6). Timers and IndexedDB live in `persist/` and in the hostings. Nothing an application loads without a persisted cache carries the persistence code (§4.10.8): `engine/restore.ts` is imported only by the persister, and the persister, the record builder, the IndexedDB adapter and the clear-only call are a chunk loaded on demand: by the SharedWorker at its first persisted cache or `clearAll`, by the other hostings at their first `clearAll`.

#### 4.10.1 Public surface (all additive)

```ts
interface CacheConfig {
  // …§2.2, plus:
  /**
   * Keep this cache in IndexedDB across sessions (§4.10). Structural (N20):
   * every tab must pass the same value. Default false. Acts only when the
   * client's mode is 'shared' (N52); elsewhere accepted and ignored (N45).
   */
  persist?: boolean;
}

interface ResolvedCacheConfig {
  // …plus:
  persist: boolean;
}

interface ClientEvents {
  // ── cache-scoped ──, plus:
  /**
   * Persistence of this cache stopped (N47). The cache goes on in memory;
   * its worker (or page) starts no new data write for it. A transaction
   * already issued can still commit, and deletions can still run.
   * 'superseded' (N131): a newer generation's worker owns the records now.
   */
  persistStopped: {
    cacheId: string;
    reason: "quota-exceeded" | "unavailable" | "error" | "superseded";
    /** The underlying failure, when there is one. */
    error?: { name: string; message: string };
  };
}

// client/cache.ts
type CacheEvent = "cacheCleared" | "mergeWarning" | "persistStopped";
```

Rules:

- **Validation.** `persist` resolves to `false` when omitted; a value that is not a boolean throws `ConfigError` (`persist must be a boolean when set, got …`). It is structural under N20's rule (every resolved field except `version` and `finalizedUntil`): joining a live cache with another value throws `ConfigError` naming `persist`, and the live cache is untouched. There is no new error class or code: a persistence failure never rejects a call (below).
- **Where it acts.** A persisted cache is loaded and written by the SharedWorker's persister, the only hosting that has one (N52). Everywhere else `persist: true` is accepted, validated and kept structural, and does nothing, without an event (N45): in the dedicated-worker and in-process hostings (on a browser without `SharedWorker`, after a fallback, or when `ClientOptions.mode` pins them), where the realm has no IndexedDB (Node, so every server render), and for an `Engine` used directly through `./engine`. A consumer tells the cases apart by `client.mode` (§2.1): a persisted cache persists when it is `'shared'` and the browser has IndexedDB. Where it does not, `cache()` does not wait for a load and nothing is written. `clearAll` still empties the disk from a dedicated-worker or in-process client whose realm has IndexedDB (N66, §4.10.7); without IndexedDB (Node) it clears memory only. No event is emitted, as in Node: the configuration is not a failure, and an event at every open in every such tab would only be noise.
- **What persists.** The covered ranges below the watermark and the points inside them (§4.10.2). The volatile region never reaches the disk (starter §3.7); after a reload the provisional tail is fetched again, as in a running session. A cache opened with `persist: true` starts from the stored records, unless something changed it before they were applied, or its worker has run a `clearAll` (the logout fence, §4.10.5 rule 3). A range the stored records do not cover, including one whose record the browser evicted, reads as uncached, never as a confirmed gap.
- **When calls wait for the disk.** `cache()` of a persisted cache resolves after its records are loaded and applied, after the load gave up (5000 ms, §4.10.6), or after the load was abandoned because the cache changed meanwhile, so the first `get` through its handle sees the records. A persisted cache that a SharedWorker opens for the first time after a `clearAll` in that worker's life loads nothing, and `cache()` resolves without reading the disk; once the persistence chunk has loaded, at once: the logout fence (§4.10.5 rule 3). The 5000 ms bound the store's opening and its read (N46, amended 2026-11-21, reading (i)); applying the records follows, as it always did: one synchronous call in proportion to the stored points, and, for a calendar cache in a zone, at most one budget of offset lookups (N113; §4.10.5), about 1.5 s at the worst measured rate and 38 lookups for a full daily page of bars. So `cache()` answers within `timeoutMs`, plus the time of its points, plus at most one lookup budget. A load that gave up, or whose read failed, stops the cache's persistence (`persistStopped`) and leaves its records on disk, so a later session can load them (user decision 95, 2026-11-21), unless the cache's coverage is removed first: its first later removal tries to delete them, strict, and that call waits for the attempt as for any removal (user decision 113 A, 2026-11-21). A call that removes coverage of a persisted cache resolves only once the removal is durable (N58): the per-cache removals `invalidate`, `clear`, a `setFinalizedUntil` that moves the watermark back or sets the first one, and a `put`, `hydrate` or orchestrated `get` whose data cleared the cache for a newer version or set its first watermark; and `clearAll`, which resolves once the disk is empty or its clear gave up (§4.10.6, `clearAll`). Durable means that a strict write deleting the removed records has committed, a superseded worker's deletion included (§4.10.6, Superseding), or that a deletion found no database; failing that, the call answers after the cache's persistence has stopped, when the persister releases it (§4.10.6, Durability of removals, says what the call waits for after a stop; What can outlive a removal, below, says what the answer then guarantees). The wait is bounded by one deadline (§4.10.6): the write has `timeoutMs` (5000 ms) from the removal to land, retries included; then the cache stops, and the wait after the stop is bounded the same way. On a failing disk such a call therefore takes at most about 10 s, or up to about 15 s when it also waited for the persistence code to load (the import has its own `timeoutMs`, §4.10.8), and a persistence failure never makes it reject. Nothing else waits: additions are written behind (§4.10.6), and a persistence failure emits `persistStopped` instead of rejecting. A stop during `cache()` is emitted before the handle exists: subscribe with `client.on('persistStopped', …)` to hear it.
- **What can outlive a removal.** Where a cache persists (Where it acts, above), a call that removes its coverage (When calls wait for the disk, above) answers once the removal is durable, or after the cache's persistence has stopped, within the bound above. The answer guarantees no more than this:
  - The call guarantees that the removed records are gone from the disk only when a strict write that deletes them has committed by the time it answers, or a deletion found no database, since there is nothing to delete. The call does not say whether that happened: `persistStopped` reports a stop, not a deletion.
  - Otherwise what the disk holds when the call answers is unspecified. Records can remain: something may still delete them later, such as a write or a store opening still under way, a later removal, or a later `clearAll`, or nothing may; nothing bounds when, and until they are deleted a later session that can read the store can load them, with nothing in it to tell. They may also already be gone for another reason, for example a newer worker's relaxed write that deleted an evicted page (N95).
  - On a superseded worker, a per-cache removal (`invalidate`, `clear`, a watermark moved back or set first, a version clear) tries to delete its pages, strictly, and its call answers once the removal is durable, at the removal's own deadline, or when a `clearAll` that took it over settles, with no stop after it (§4.10.6, Superseding, says what makes it durable there; user decision #146 B). When it answers at its deadline, records can remain as above: its pages stay marked for a later deletion of the cache, and a store that never opens leaves them all; when a `clearAll` took it over and failed, records can remain without those pages staying marked. A worker whose persistence chunk failed to load deletes nothing for a per-cache removal (§4.10.8).
  - Another engine of the origin can still write back what it holds (One writer, below; §4.10.7). What a superseded worker deletes, the current generation's worker puts back while its memory still holds that range, at its next flush of those pages, and a later load can serve it until that worker removes it itself.

  The persister's `close()`, which no hosting calls, ends the recording of removals (§4.10.6, Close).

  A persistence failure never makes such a call reject. The call answers as its operation does, after that wait: it resolves with the operation's result, or rejects with the operation's own error, such as an allocation failure in the engine after a version clear, or the error of a `cacheCleared` listener that `clearAll` rethrows (N22).

  A `clearAll` whose job fails at its deadline can leave every record of every cache this way. The worker that failed to clear loads nothing more for the rest of its life (§4.10.6), so it never serves the data a failed logout left on disk; another worker that can read the store can load it: one started later, or a worker already running that the clear does not reach (One writer, below; §4.10.7). A failed clear-only call of a dedicated-worker or in-process client can leave every record too; that hosting never reads the disk, so it never serves them, and a SharedWorker that can read the store can load them: one started later, or a worker already running that the clear does not reach (One writer, below; §4.10.7; N66).

- **Version honesty across sessions** (§2.4). A restatement without a version signal is undetectable, and persistence carries that across reloads: a stored range is served without asking the backend in every later session. Set `CacheConfig.version` when the dataset has one, and stored records of another version are never loaded (N56). TTL stays a consumer pattern: `invalidate` or `clear` on your own clock removes stored ranges too, also in a tab whose worker is superseded (§4.10.6, Superseding); what can remain on disk is under What can outlive a removal, above.
- **One writer.** Every tab of a generation (one worker URL, one library version, one fetcher string; §2.7, Deploy skew) reaches one SharedWorker, so one engine writes the database, and a `clearAll` from any of those tabs clears that engine's memory and the disk together. Since step 135 a `clearAll` from any hosting also reaches the other SharedWorkers of the origin, which clear their memory and the disk too (N135, §4.10.7); a worker of 0.1.0 or 0.2.0 is not reached and writes back what it holds at its next flushes. Two SharedWorkers write the database only for a moment: from the start of a newer generation's worker until the older one hears of it and stops persisting (N129), while a worker that lost its last tab is still closing as a new tab starts the next, or for as long as pages of one deploy pass different fetcher strings (N140). Each writes from its own memory, and page records are self-contained, so the overlap costs coverage, never a wrong point; what one engine removed, the other may still hold and write back once (§4.10.7).
- **Durable storage is the app's call (N48).** Browsers evict best-effort storage under pressure, an origin at a time, and the load rule absorbs it. An app that wants its cache kept calls `navigator.storage.persist()` itself; the library never does, since some browsers prompt the user.
- **Sensitive data.** Stored records are readable by every script of the origin and outlive the session until a `clearAll` empties the store. Keep per-user or sensitive caches in memory; that is why `persist` is per cache (N45).
- **Protocol.** No new op. `persistStopped` travels as `{ t: 'evt', scope: 'cache', cacheId, event: 'persistStopped', payload }`. `PROTOCOL_VERSION` stays 1 (as N37): an older worker ignores `persist` (config validation keeps only the fields it knows, `engine/validate.ts`) and never emits the event; an older client ignores the unknown event name (`ClientEmitter.receive`, `client/events.ts`).

#### 4.10.2 Database and records (N51, N53, N55)

One database per origin, named `tscache`, at IndexedDB version 1. Its upgrade from version 0 creates two object stores without indexes: `caches`, key path `'cacheId'`, and `pages`, key path `['cacheId', 'page']`. Keys sort by cache id, then numerically by page, so one key range reads or deletes every page of a cache, or a run of its pages (lazy loading, later, §4.10.10).

```ts
// persist/records.ts
/** Store 'caches': one per persisted cache, in the format of its grid. */
type CacheRecord = FixedCacheRecord | CalendarCacheRecord;

interface FixedCacheRecord {
  cacheId: string;
  /** Schema version of the persisted records. */
  format: 1;
  /** The structural config (N20) the records were written under. */
  config: {
    interval: number;
    alignmentOffset: number;
    fields: Record<string, Dtype>;
    gapSplitK: number;
    segmentSlotCap: number;
    warnOnOverlapDiff: boolean;
  };
  /** The dataset version and the watermark when written; each omitted when unset. */
  version?: string;
  finalizedUntil?: number;
}

/** A calendar cache's record (N114): `grid`, the resolved calendar interval,
 *  in place of `interval` and `alignmentOffset`. Its only instant, the
 *  watermark, names no slot, so it stores no slot index. */
interface CalendarCacheRecord {
  cacheId: string;
  format: 2;
  config: {
    grid: ResolvedCalendarInterval;
    fields: Record<string, Dtype>;
    gapSplitK: number;
    segmentSlotCap: number;
    warnOnOverlapDiff: boolean;
  };
  version?: string;
  finalizedUntil?: number;
}

/** Store 'pages': one per page that holds coverage. */
interface PageRecord {
  cacheId: string;
  /** floor(slot / segmentSlotCap) of every slot of `snapshot` (N15); may be negative. */
  page: number;
  /** The page's covered slots and the points inside them (§2.8). */
  snapshot: Snapshot;
}
```

**Canonical records.** `recordsOf(S)`, for the state `S` of a persisted cache, is what a flush writes and, with a single writer, what the disk holds after it (§4.10.6); it has the shape of a `StoredCache` (§4.10.3), pages ascending. When `S` covers nothing, it is empty (`{ cache: undefined, pages: [] }`), so a cleared cache leaves nothing on disk. Otherwise:

- One cache record: `cacheId`; `format: 1` and `config`, the six fields of `S.config`, for a fixed cache; `format: 2` and `config` with `grid` (a copy of the resolved calendar interval) in place of `interval` and `alignmentOffset`, five fields, for a calendar cache (N114); `fields` a fresh object in schema order; `version` and `finalizedUntil` as `S` reports them, each omitted when undefined.
- One page record for each page `p` that holds coverage. Page `p` spans slots `[p · cap, p · cap + cap − 1]` with `cap = segmentSlotCap`: the pages of the segment store (§4.3, N15). Let `cov_p` be `S`'s covered slot ranges clipped to page `p`. When it is not empty, its _hull_ runs from its first slot to its last, and the record's `snapshot` is the _page snapshot_: the envelope of `S.snapshot(toMs(hull))` (§4.5) without its `finalizedUntil`, whose `segments` are the payloads of `S.snapshot(toMs(r))` for each range `r` of `cov_p`, in order. Its `range` is therefore the hull in ms, its `coverage` is `cov_p` in ms, its `segments` hold exactly the present points inside `cov_p` (one payload per store segment per covered range; a segment never crosses a page edge, N15), and its `version` is `S`'s.
- Nothing else: a page without coverage has no record.

Consequences the tests rely on:

- **A record holds exactly what a load applies.** No point outside coverage is stored: not a point whose coverage was invalidated, not one that was provisional when fetched, not one at or after the watermark (coverage never reaches the volatile region, §4.5, so no hull does). Restoring `recordsOf(S)` into a cache that knows nothing (§4.10.5) therefore gives a cache whose records are `recordsOf(S)` again.
- A covered page without points, a confirmed gap, is a record with `segments: []`, so the gap survives a reload.
- Equal states have equal records (§2.8: a snapshot is a function of the state and the range). A format 2 page snapshot's slot indices are those of the slots it is written from, so they are a function of the state too.
- The buffers are fresh copies and IndexedDB clones them on write; cache-owned memory never leaves (§3.3).
- A page record is self-contained: it names its grid, schema, version, range and coverage, so it is checked and applied on its own, whoever wrote it (§4.10.5). This is why coverage is stored per page rather than in the cache record (N55).

The page snapshot omits `finalizedUntil` so that a watermark change rewrites the cache record only; a load applies the cache record's watermark.

**Format and versioning.** Each layer carries its own version, and each mismatch has one outcome:

| Layer                 | Version                                                                                                  | On a mismatch at load                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Database layout       | IndexedDB version 1                                                                                      | A database at a higher version (a newer deploy) cannot be opened: persistence is `'unavailable'` for this engine. A later layout bumps the version and migrates in its upgrade |
| Records               | `CacheRecord.format`: 1 for a fixed cache, 2 for a calendar cache (N114)                                 | The cache's records are not applied; the cache rewrites them at its next flush                                                                                                 |
| Structure             | `CacheRecord.config` against the cache's N20 fields (`fields` by names and dtypes, key order irrelevant) | Not applied; rewritten                                                                                                                                                         |
| Dataset               | `CacheRecord.version` against the cache's version (N56)                                                  | Not applied; rewritten                                                                                                                                                         |
| Snapshot and payloads | `Snapshot.format` and each payload's `format`: those of the cache's grid (§2.8, §3.4)                    | That page is skipped; the cache is rewritten                                                                                                                                   |

A mismatch clears nothing in memory and emits nothing: the cache starts without the stored records, and its own records replace them at its next flush, a full rewrite (§4.10.6).

#### 4.10.3 Store interface and test seam (N60)

Persistence reaches IndexedDB through one narrow interface. The logic above it is tested against an in-memory fake; the IndexedDB adapter is held to the same contract by a conformance suite.

```ts
// persist/store.ts
/** Inclusive range of page indices; ±Infinity allowed. */
interface PageRange {
  start: number;
  end: number;
}

/** The stored records of one cache. */
interface StoredCache {
  cache: CacheRecord | undefined;
  /** Ascending by page. */
  pages: PageRecord[];
}

/** One atomic write: deletions, then page puts, then the cache record. */
interface WritePlan {
  /** Every page record of the cache whose page lies in one of these ranges goes. */
  deletePages: PageRange[];
  /** Each replaces the record under its key; every cacheId is the write's. */
  putPages: PageRecord[];
  /** The cache record to put, null to delete it, or undefined to leave it as it is (a superseded worker's deletion, §4.10.6). */
  putCache: CacheRecord | null | undefined;
  /** Strict durability: set when the plan carries a removal (N49, N58). */
  strict: boolean;
  /**
   * A superseded worker's deletion (§4.10.6, N57 amendment of 2026-11-28): the layout its pages are
   * numbered by. When the cache record this write's own transaction finds has another format or
   * structural config (N20), or there is none, every page of the cache goes instead of `deletePages`;
   * a record found stays.
   */
  deleteAllOnConfigMismatch?: Pick<CacheRecord, "format" | "config">;
}

interface PersistStore {
  /** One read-only transaction: the cache record and its page records, all of them or those in `pages`. */
  read(cacheId: string, pages?: PageRange[]): Promise<StoredCache>;
  /**
   * One read-write transaction, with strict durability when `plan.strict`
   * and relaxed otherwise (N49): all of the plan or none of it. Resolves when
   * the transaction completed. Rejects with the transaction's error, whose
   * `name` is 'QuotaExceededError' when the origin's quota is exceeded.
   */
  write(cacheId: string, plan: WritePlan): Promise<void>;
  /** One read-write transaction with strict durability: every record of every cache goes. */
  clearAll(): Promise<void>;
  /** Releases the connection; every later call rejects with an error named 'InvalidStateError'. */
  close(): void;
}

// persist/idb-store.ts
/**
 * Opens the database through `factory`, creating or upgrading it (§4.10.2).
 * With `ifExists`, resolves undefined and creates nothing when
 * `factory.databases()` does not list it. Rejects when it cannot be opened.
 */
function openIdbStore(
  factory: IDBFactory,
  options?: { name?: string; ifExists?: boolean },
): Promise<PersistStore | undefined>;
```

The store takes no signal and no timeout: a call the persister has given up on (§4.10.6) is left to settle on its own, and its result is ignored. The store contract, which the conformance suite checks against `MemoryStore` and against `openIdbStore` over `fake-indexeddb`:

- **Copies.** Records are structured-cloned in and out: changing a record after `write`, or a result of `read`, changes nothing stored. `ArrayBuffer`, `Uint8Array` and `NaN` survive with their types and bytes.
- **Read.** An unknown cache reads `{ cache: undefined, pages: [] }`. Pages come ascending by page number, negative ones first. With `pages`, only records whose page lies in one of the inclusive ranges, ascending, each once even where ranges overlap.
- **Write.** Deletions, then page puts, then the cache record; records of other caches are never touched. Atomic: when any part fails (a record that cannot be cloned, say), nothing of the plan is stored and the promise rejects with an error whose `name` is the failure's (`DataCloneError` in that example).
- **Clear all.** Afterwards every cache reads empty.
- **Close.** Later calls reject with an error named `'InvalidStateError'`. The IndexedDB store also closes itself on its database's `versionchange` event, so a newer deploy's upgrade is not blocked, and is closed when the browser closes the connection itself (the database's `close` event, after site data is cleared or the disk fails): later calls then reject the same way.
- **`openIdbStore` alone.** The database it creates has the name, version, stores and key paths of §4.10.2. With `ifExists`, against a factory without the database, it resolves `undefined` and the factory still lists no such database.

`MemoryStore` (`packages/tscache/test/persist-memory-store.ts`, a test helper) implements the interface over maps, cloning with `structuredClone`, and adds what the tests need: a log of every `read`, `write` (with its plan, `strict` included, since durability itself cannot be observed) and `clearAll`; failure injection (the next `n` calls of a kind reject with an error of a given `name`, or every call does); gates that hold a call pending until the test releases it; and direct access to the stored records, to inspect them or to plant foreign, corrupt or other-version records.

Why this seam: the logic under test (the load and its abandon rule, scheduling, the writer's deadlines, failure handling) needs what a real or emulated IndexedDB does not give: failing a chosen transaction with a chosen error (`fake-indexeddb` has no quota to exceed), holding a transaction open while engine calls run, and counting transactions, all deterministic under Vitest's fake timers, which would also capture the `setImmediate` that `fake-indexeddb` schedules its work with. `fake-indexeddb` (a dev dependency, first imported in slice (a)) tests the adapter only: compound keys, key ranges with ±Infinity bounds, atomic abort and clone semantics. Playwright covers Chromium's own IndexedDB (`docs/reviews/step-38.md`).

#### 4.10.4 What a change marks (N57, N58)

`CacheStateHooks` (§4.5) gains `onChange`, called synchronously after each change to what persistence stores, in slot terms. It reports; it never alters the operation. The interface below is an excerpt, the hooks persistence builds on; §4.5 has all eight.

```ts
// engine/cache.ts
type CacheChange =
  /** Points or coverage below the watermark may have changed in these slots. */
  | { kind: "write"; slots: SlotRange }
  /** Coverage was subtracted over these slots. */
  | { kind: "remove"; slots: SlotRange }
  /** Every point and all coverage went. */
  | { kind: "clear" }
  | { kind: "version" }
  | { kind: "watermark" };

interface CacheStateHooks {
  onVersionClear?: () => void;
  onChange?: (change: CacheChange) => void;
  /**
   * Called once at the end of every mutating call (put, hydrate, invalidate,
   * clear, setFinalizedUntil) that passed validation, after that call's
   * onChange calls and before it returns or rethrows; never by get, snapshot,
   * coverage or restore. The load's abandon signal (§4.10.5), independent of
   * whether the call changed anything the disk holds.
   */
  onMutate?: () => void;
  // …plus hasReaders, onReaderChange, memory, onEvict and grid (§4.5).
}
```

| Operation                        | Changes reported, in order                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `put`                            | A version-mismatch clear: `clear`, then `version`; a first version adopted (N18): `version`. The write: `write` over the touched slots (the authority, N13, or else the batch's span, N3) clipped below `volatileFrom` after the put, when anything remains. A watermark advance: `watermark`, and `remove [volatileFrom, MAX_SAFE_INTEGER]` when the advance subtracted coverage (the cache had no watermark: `#setWatermark` in `engine/cache.ts`) |
| `put` whose write fails (§4.3)   | `remove` over the withdrawn slots                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `hydrate`                        | `version` when adopted; `watermark` (and `remove`, as for `put`) on an advance; `write` for each applied part                                                                                                                                                                                                                                                                                                                                        |
| `invalidate`                     | `remove` over the snapped range, covered or not                                                                                                                                                                                                                                                                                                                                                                                                      |
| `clear`, `clearAll` (each cache) | `clear`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `setFinalizedUntil`              | `watermark`; `remove [volatileFrom, MAX_SAFE_INTEGER]` when it subtracted coverage (moved back, or the first watermark)                                                                                                                                                                                                                                                                                                                              |
| `restore` (§4.10.5)              | `watermark` when the watermark after it differs from the record's; nothing for what it applied, which is what the disk holds                                                                                                                                                                                                                                                                                                                         |
| `get`, `snapshot`, `coverage`    | nothing                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`onMutate` is independent of the table: it fires for every mutating call that passed validation, including one that reports no change (a put wholly inside the volatile region, with or without a range; an empty put; a `setFinalizedUntil` to the current value; a `hydrate` that applies nothing, skipped for its version or not). It exists so that a pending load observes every mutation of its cache, not only those the disk cares about (round 3, R3-2); for a running cache the persister ignores it.

The persister maps slots to pages (`floor(slot / segmentSlotCap)`, computed exactly as the segment store does) and keeps, per cache: whether it is _loading_, _running_ or _stopped_; the dirty pages; a `rewrite` flag; and the number of removals (`remove` and `clear` changes) recorded and the number of them durable (§4.10.6). A `write` or `watermark` change makes the cache's flush due after a quiet spell; a `remove` or `clear` at once (N58); a `clear` or `version` change also sets `rewrite`, since every page record names the version (§4.10.2) and a cleared cache leaves nothing on disk. The first `onChange` or `onMutate` of a cache whose load is pending abandons the load (§4.10.5). A put wholly inside the volatile region marks nothing, so a live tail costs no disk write.

The persister reaches a cache's `CacheState` and its change hook through an internal accessor of `engine/engine.ts` that no package entry exports; the surface of `./engine` does not change.

**Eviction (N95; step 121).** An eviction is not a `CacheChange`: the engine reports it to the observers' `onEvict(cacheId, covered)` (§4.6). The persister marks the pages of the covered ranges dirty as a `write` marks them and schedules the cache's debounced flush, which deletes the page's range and puts what memory holds there, which is nothing. It counts no removal, so the flush is relaxed and `durable` waits for nothing (N58). An evicted page without coverage has no record: the change that withdrew its coverage already marked it. Eviction never reaches a loading cache, which holds nothing; the enforcement after `restore` runs once the cache is running, so the pages it trims are marked like any running cache's.

#### 4.10.5 Loading: memory is canonical (N56, N57)

A load reads a cache's records in one read-only transaction (every page, at open: N46) and applies them in one synchronous call, `CacheState.restore`, into a cache that knows nothing yet. The disk is never merged with live memory:

1. **Handles wait.** `cache()` of a persisted cache resolves only after its load has settled (§4.10.8), so no call through a handle reaches the cache while its load is pending; a second tab opening the same cache waits for the same load.
2. **A mutating call abandons the load.** Any mutating call on the cache while its load is pending, `put`, `hydrate`, `invalidate`, `clear` or `setFinalizedUntil`, whatever it changed and whether or not the disk would care (a put wholly inside the volatile region included; round 3, R3-2), abandons it: the persister hears the call through `onChange` or `onMutate` (§4.10.4), nothing stored is applied, the read's result is ignored when it comes, and the cache is marked for a full rewrite, so its next flush replaces the stored records with its own (§4.10.6). What reaches a loading cache this way is a `clearAll` from another tab, whose `clear` reaches every cache; a raw request by cache id without a handle; or anything an `Engine` driven directly does. Memory is canonical; the cost is a cold start, in a case that handles make unreachable in ordinary use.
3. **A load never starts after a `clearAll` call: the logout fence.** From a `clearAll()` call on, for the rest of the persister's life, the disk is not read for a load; until the job settles, through every retry, the writer also holds every flush: the barrier (§4.10.6, N54). A cache opened after the call reads nothing; what its open does instead is stated once, in §4.10.6 (Open). Were it to load, its read transaction, created before the clear's write transaction, would see the records the clear is about to delete, and the cache would serve and later persist data the `clearAll` removed (round 5, R5-1). After the clear has settled the disk can hold pre-logout pages again, flushed late by another worker that had not yet heard the clear; a worker that loaded them would be a worker that has cleared yet holds pre-logout data, which the relay's argument excludes (§4.10.7; step 135 gate round 10, decision #151 D, step 152). A load already pending at the call is abandoned by the engine's `clear` (rule 2).
4. **`restore` applies records only into a cache that knows nothing**: one that covers nothing and holds no point. It throws `TscacheError` before anything changes when the cache holds either, a programming error: every mutation abandons the load first (rule 2), so the persister calls it in no other state, and treats a throw as a stop with `'error'` (§4.10.6). No path therefore exists on which stored and live data of one slot are reconciled.

```ts
// engine/cache.ts
interface RestoreResult {
  /** The ranges covered by the load, in ms: ascending, disjoint, adjacent ones merged. */
  applied: Range[];
  /** The stored records are not what the cache now holds (a record invalid,
   *  skipped, of another version or clipped, or an orphan page): the next
   *  flush rewrites the cache. */
  rewrite: boolean;
}

class CacheState {
  // …§4.5, plus:
  /** Applies stored (untrusted) records into a cache that knows nothing; one synchronous call. */
  restore(stored: {
    cache: unknown;
    pages: readonly unknown[];
    /** The caller gives the records up; the cache may keep their buffers
     *  (step 187). The persister sets it: IndexedDB made the clones for it. */
    owned?: boolean;
  }): RestoreResult;
}
```

`restore` takes the records as `unknown`, since they come from disk, and `engine/` imports no type from `persist/`. Its implementation is `engine/restore.ts`, which reaches the cache's store, coverage, version and watermark through an internal seam of `engine/cache.ts` (`cacheInternals`, exported by no entry) and which the persister installs when it is built (`installRestore`), so `index`, `engine` and the worker's initial load do not carry it (§4.10.8). Called before that, `restore` throws `TscacheError`. Its steps, in order:

1. **Precondition.** The cache covers nothing and holds no point (provisional or not); otherwise `TscacheError` whose message starts with `restore:`, and nothing changes.
2. **Cache record.** Absent (`undefined`) → nothing is applied, and `rewrite` is true when `pages` is not empty (orphans). Otherwise it must be an object whose `cacheId` is the cache's, in the format of the cache's grid: `format === 1` and a `config` whose six fields equal the cache's for a fixed cache, `format === 2` and a `config` of five fields whose `grid` names the cache's calendar interval, field by field, for a calendar cache (`fields` naming exactly the schema's fields with equal dtypes, key order irrelevant); `version` absent or a non-empty string; `finalizedUntil` absent or accepted by `slotAtOrAfter`. Any failure → nothing is applied; `rewrite: true`. One exception, for a calendar cache (user decision 83, the design's §5.2; director's ruling B4, step 129): a stored `finalizedUntil` that is a number and that `slotAtOrAfter` rejects with `InvalidRangeError`, an instant outside the calendar's domain (`NaN` and `±Infinity` included), is _set aside_: the record is otherwise accepted, no watermark is applied, the pages are loaded as below, and `rewrite` is true, so the next flush writes a cache record without it. A fixed cache refuses such a record whole, as before.
3. **Version (N56).** With `C` the cache's version now and `R` the record's: when `C` is set and `R !== C` (an unversioned record included) → nothing is applied; `rewrite: true`. When `C` is unset and `R` is set, the cache adopts `R` without clearing (as N18). This is stricter than `hydrate`, which applies an unversioned snapshot to a versioned cache (N35): a record written without a version may hold any version's data, while a server's snapshot is as fresh as its page.
4. **Watermark.** The record's `finalizedUntil` advances the watermark as a put's `meta.finalizedUntil` does (N17: forwards only; a value at or below the cache's is ignored). The cache covers nothing, so the advance subtracts nothing. When the watermark after this step differs from the record's (`finalizedUntil` absent counting as a value of its own), `restore` reports a `watermark` change through `onChange` (§4.10.4), so the next flush writes the cache record; it reports nothing else.
5. **Pages,** ascending. On a calendar grid in a zone other than `"UTC"`, a load first bounds its offset lookups (N113, amended 2026-11-21): the page records' charges (§4.5, rule 1b, each from the shape of its `snapshot` alone) are added newest first, after 12 for the cache record's watermark when it has one, and every page from the one that takes the sum past the context's lookup budget (524,288) is skipped, as an invalid page is, with no lookup made for it; `rewrite` is then true (`firstWithinBudget`). The skipped pages are not kept for later sessions: `Persister#load` requests a full rewrite, which deletes every stored page of the cache (`deletePages: [EVERY_PAGE]`) and writes what memory holds, so they are gone from IndexedDB once that rewrite succeeds. A page charges 24, plus 36 for each coverage range and 12 for each payload (`chargeOf`), and a page record has at least one payload for each coverage range that holds points: one per store segment in it (§4.10.2). A page of bars with one coverage range and no gap longer than `gapSplitK` charges 72, so the budget holds at most about 7,280 pages of bars. Ranges that hold points, packed many to a page, charge at least 48 each, so it holds at most about 10,900 of them; only ranges that hold no points, at 36 each, reach about 14,500. Each longer gap inside a range adds a payload, and so lowers these figures. A fixed grid and a calendar grid in `"UTC"` have no lookup budget. A cache beyond the budget loads its newest pages only; a forged record can exceed it too. A page record is valid when it is an object whose `cacheId` is the cache's, whose `page` is a safe integer, and whose `snapshot` passes `hydrate`'s validation (§4.5, steps (1)–(6)) against this cache, with every slot of its `range` in page `page`, `snapshot.version` equal to `R` (both absent counts as equal), and no `snapshot.finalizedUntil` (a page snapshot never carries one, §4.10.2). An invalid page is skipped and sets `rewrite: true`; the others are still applied. Only the cache record moves the watermark (step 4): nothing a page record holds can.
6. **Parts.** For each valid page, ascending: its coverage ranges in slots, minus the slots at or after `volatileFrom` (after step 4) when the cache has a watermark, are the parts. Each part is written with the page's decoded points inside it as authority (`store.put(points, part)`, a replace, N11) and then covered, exactly as `hydrate` applies a part (§4.5, application steps (3)–(4)); since the cache covers nothing and pages are disjoint, nothing else is subtracted. A part clipped by the volatile region (a record written by a session without a watermark, under a config that sets one) sets `rewrite: true`: memory refuses coverage the record claims. Points outside every part are not written; warnings are dropped.
   With `owned` (step 187; each page record a clone of its own, as IndexedDB makes them) the cache may keep a page's decoded segments as they are instead of writing their points, when each lies inside one part and they already follow the store's layout (§4.3, N14, N15). Nothing observable differs from the same `restore` without `owned`, except `bytes` (§4.2).
7. **Result.** `applied` lists every part in ms, ascending, with adjacent ones (on neighbouring pages) merged. `rewrite` is false exactly when every record was applied in full, and then `recordsOf(S)` (§4.10.2) equals `stored`, apart from the cache record's `finalizedUntil` where step 4 reported a change, and from the bits of a `NaN` that an earlier version stored in another form (step 187, §4.2). Such a page holds the same values and stays readable, so it is not rewritten for that alone: finding one would mean scanning every value of every load.

A write that fails part-way (an allocation failure, §4.3) withdraws its part's coverage and rethrows, as in `hydrate` (§4.5); the persister then stops the cache with `'error'`.

**Atomicity.** The read is asynchronous; the apply is one synchronous call, so under the RPC server's one-call-per-message dispatch (§4.7) no other write runs inside it, and rule 2 covers everything that happened between the read and the apply: whatever changed the cache meanwhile, by whatever path, made the load moot. `hydrate` from a page runs after `cache()` resolved, so after the load, and fills only what the load left unknown (N35).

Properties the contract tests pin:

- (a) **Round trip.** For any state `S` of a persisted cache that covers something, and records `recordsOf(S)`, restoring them into a fresh cache `E` of the same structural config, created without a version or watermark: for every range `R`, `E.coverage(R)` equals `S.coverage(R)` and `E`'s points inside it are `S`'s; `E.version` is `S.version`; `E.finalizedUntil` is `S.finalizedUntil`; `rewrite` is false; no change is reported; and `recordsOf(E)` deep-equals `recordsOf(S)`.
- (b) **Knows nothing, or throws.** `restore` into a cache with a covered slot, or with a point, covered or not, provisional or not, throws `TscacheError` and changes nothing. That includes the state of review round 1 (R1-1): watermark 100, a provisional point at 150 with value 20, stored records with watermark 200 covering 150 with value 10: afterwards the point is 20, slot 150 is uncovered, and the watermark is 100.
- (c) **Versions.** The cases of step 3: equal; both unset; cache unset (adopts); cache set and record unset or different (nothing applied, `rewrite`).
- (d) **Robustness.** A cache record failing any check of step 2, a differing structural field included, applies nothing; a page record failing any check of step 5 (a snapshot carrying `finalizedUntil` included: with the cache record at watermark 100 and a page snapshot saying 200 over coverage of 150, slot 150 stays uncovered and the watermark stays 100) is skipped, the others are applied, and `rewrite` is true; orphan pages without a cache record give `rewrite` with nothing applied.
- (e) **Gaps.** A page whose snapshot has coverage and no segments restores a confirmed gap: `get` over it returns coverage, no point and no miss.
- (f) **Watermarks.** A cache created with `finalizedUntil` above the record's keeps its own, and `restore` reports `watermark`; one created below the record's advances to the record's and reports nothing; a record without a watermark restored into a cache with one applies no coverage at or after it, and `rewrite` is true.
- (g) **Convergence** (with the persister, §4.10.6): after `open` and one flush, the store holds `recordsOf(S)` in every case above.

#### 4.10.6 The persister: open, the writer, write-behind and flush (N46, N49, N50, N54, N58, N59, N61)

```ts
// persist/persister.ts
interface PersisterOptions {
  /** Quiet time before a flush is due, and the delay before a retry. Default 1000 ms. */
  debounceMs?: number;
  /** Longest a change waits before its flush is due. Default 5000 ms. */
  maxDelayMs?: number;
  /**
   * The one deadline (N61): how long a load may take from open(), and how
   * long a job of the writer (a flush, a clearAll, a cleanup) has from the
   * moment it is due, whatever it waits for. Default 5000 ms.
   */
  timeoutMs?: number;
  /** Called once for each cache whose persistence stops. */
  onStopped?: (event: ClientEvents["persistStopped"]) => void;
}

class Persister {
  /**
   * `openStore` is called lazily, and only while no store is kept. Without
   * options it is called by the first open(), when no clearAll() or
   * supersede() came before it (an open after a clearAll() calls no opener;
   * §4.10.6, Open), and by a flush's attempt before supersede(). With
   * { ifExists: true } it is called by a clearAll()'s job, by a deferred
   * cleanup and, after supersede(), by a flush's attempt, which only
   * deletes (§4.10.6, Superseding). Callers that overlap share one call.
   * A store it returns is kept for the persister's life. An `undefined`
   * result with `ifExists` (no database yet) keeps nothing, so a later
   * caller calls it again; a caller without `ifExists` that waited on that
   * call calls it again at once. An `undefined` result or a rejection
   * without `ifExists` stops every tracked cache and every later open with
   * 'unavailable', unless the persister already persists nothing more, whose
   * reason stays (§4.10.6, Open); from then on only the callers with
   * `ifExists` call it.
   */
  constructor(
    engine: Engine,
    openStore: (options?: {
      ifExists?: boolean;
    }) => Promise<PersistStore | undefined>,
    options?: PersisterOptions,
  );
  /**
   * Starts persisting a cache: loads and applies its records, unless the
   * persister persists nothing more (its store failed to open, a clearAll()
   * failed, or supersede() was called) or a `clearAll()` was called in its
   * life; then it reads nothing (§4.10.5 rule 3; what the open does instead
   * is §4.10.6, Open). Idempotent.
   * `startedAt` (performance.now() time, default now) starts the load's
   * deadline earlier: the hosting's lazy loading of this module counts
   * against the same bound (§4.10.8).
   */
  open(cacheId: string, startedAt?: number): Promise<void>;
  /**
   * Makes the flush of one cache, or of every running cache, due now when
   * it has dirty state; resolves when those jobs settled, a flush job
   * already running included, even with nothing dirty. Acknowledges
   * nothing: that is durable()'s job.
   */
  flush(cacheId?: string): Promise<void>;
  /** How many removals (`remove` and `clear` changes) have been recorded for the cache; 0 when untracked. */
  removals(cacheId: string): number;
  /**
   * Resolves once every removal recorded for the cache so far is durable, or
   * once its persistence has stopped and its cleanup, if any, or the clear
   * standing in for it, has settled (N58); after `supersede()`, a stopped
   * cache's removals wait for their deletion, each up to its own deadline
   * (§4.10.6, Superseding).
   */
  durable(cacheId: string): Promise<void>;
  /**
   * Empties the disk (N54), holding every flush until its job settles; no
   * open loads after the call, for the persister's life (the logout fence,
   * §4.10.5 rule 3); resolves once the disk is empty, or once every
   * tracked cache has stopped. The caller runs `Engine.clearAll()` in the
   * same synchronous step, just before.
   */
  clearAll(): Promise<void>;
  /**
   * This worker is superseded (N129, §4.10.6): a newer generation's worker
   * owns the stored records now. Every tracked cache stops with
   * 'superseded' and without a cleanup, every persisted cache opened later
   * stops the same way and reads nothing, no data write, no cleanup and no
   * cleanup's deletion at a late opening starts for any cache again, and
   * each later per-cache removal is flushed as a strict deletion of its
   * pages (step 150). The engine is not touched. `clearAll` still empties
   * the disk, and a clear pending now runs to its end. Idempotent.
   */
  supersede(): void;
  /** Flushes, then closes the store. */
  close(): Promise<void>;
}
```

None of these rejects for a persistence failure; failures stop the cache (below). `open` rejects with `UnknownCacheError` for an id the engine has no cache under, a programming error.

**Open.**

- For a cache whose `persist` is false, `open` resolves at once and does nothing.
- The first call for a cache starts tracking it: the cache is _loading_, and from then on its changes (§4.10.4) are observed. The hosting calls `open` in the same synchronous step that creates the cache (§4.10.8), so no change precedes it.
- **A persister that persists nothing more stops a new cache at once,** and this comes before every other rule about an open below. That is the case after a store that failed to open (`'unavailable'`, its cleanup deferred to a removal; next bullet), after a `clearAll` that failed (that job's reason, no cleanup; `clearAll`, below) and after `supersede()` (`'superseded'`, no cleanup; Superseding, below). The cache reads nothing and opens no store.
- **Otherwise, after a `clearAll()` call, a new cache reads nothing** (§4.10.5, rule 3), for the persister's life, whether the clear is pending or has succeeded: it is _running_ at once, `open` resolves, and it is marked for a full rewrite (`rewrite` set). It starts no store opening of its own. The mark is dirty state like any other: while the barrier is pending, the flush the cache makes due after the quiet spell is held (`clearAll`, below); a later `clearAll()` takes the mark over and drops it, as it drops all dirty state, since that clear deletes every record itself, and the cache's next flush follows the ordinary rules (a version adoption can set a rewrite again, N18); and a stop drops it (Failures, below). This is the one statement of what an open after a `clearAll` does; the other sections say only that the cache reads nothing, and link here.
- Otherwise the store is opened, once per persister (concurrent opens share the attempt; `open` never passes `ifExists`). When `openStore` rejects (or throws, which counts as a rejection: the next opening calls it again; step 132, Codex gate round 3, R3-3), or resolves `undefined`, every tracked cache and every persisted cache opened later stop with `'unavailable'`; their cleanup waits for a removal (Failures, below), since no store is open, unless the cache holds a removal not yet durable and no `clearAll` is pending: its cleanup is then queued at the stop (Stopping, below; user decisions 131 A and 156 A1). Every tracked cache includes the running ones: a cache opened during a `clearAll` barrier, one whose load was abandoned while the opening was pending, and every cache when a flush's attempt opens the store after a `clearAll` found no database (the writer, below).
- Then one `store.read(id)` for every page; a rejection stops the cache with `'error'`, its cleanup deferred to a removal (Failures, below). On success, if the cache is still loading, `restore(stored)` in one synchronous step: the cache is _running_; `rewrite: true` sets the cache's `rewrite` flag and makes its flush due at once; a `watermark` change it reports is dirty state as any other. An error thrown by `restore` (an allocation failure, §4.3, or its precondition) stops the cache with `'error'`.
- **A mutating call abandons the load.** The first `onChange` or `onMutate` of a loading cache (§4.10.5, rule 2) makes it _running_ at once with `rewrite` set, cancels its load timer, and resolves `open`; the changes of that call and of later ones are recorded as for a running cache. The abandonment itself makes the cache's flush due as a `write` change would, after the quiet spell; a `remove` or `clear` among the call's changes makes it due at once, strict. A read not yet issued is not issued; a pending store opening or read goes on, and its result for this cache is ignored.
- `open` resolves after the restore, or when `timeoutMs` passes first (the store's opening and the read counted together): the cache then stops with `'unavailable'`, its cleanup deferred to a removal (Failures, below), and the read's result, should it come, is ignored. The timer bounds the opening and the read only (N46, amended 2026-11-21): the restore that follows a read that ended inside it is one synchronous call, which takes time in proportion to the stored points and, for a calendar cache in a zone, at most one budget of offset lookups (§4.10.5 step 5). A read that ends just inside the timer therefore lets `open` resolve after `timeoutMs` by that much.
- A later call for the same id made before `close()` has settled returns the first call's promise, so a cache is read once per persister; for a stopped cache that promise has resolved. Once `close()` has settled, a call for a tracked id returns a new promise that resolves at once, even while the first call's promise is still pending (a held read; Close, below).

**The writer (N61).** One per persister. It runs the persister's write transactions one at a time: flushes, `clearAll`, and the cleanup that follows a stop. Each is a _job_ with a due time and a deadline `timeoutMs` after it. Jobs run in order of due time, except that a job carrying a removal (a flush whose dirty state holds a removal not yet durable, a `clearAll`, a cleanup) runs before any queued job that carries none. A pending `clearAll` job is also a barrier: from its call until it settles, no flush job starts, and the job running at the call makes a final attempt, with no retry and no stop (`clearAll`, below); the rules that follow hold apart from that. The writer takes no lock: it is the database's only writer (§4.10.7). An attempt waits for the store's opening, counted against its deadline; when the persister has no store and none is opening, which happens before `supersede()` only after a `clearAll` found no database, a flush's attempt opens it as `open` does (Open, above); after `supersede()`, a deletion opens only an existing database (Superseding, below). An attempt whose store call rejects puts its dirty state back and schedules a retry: a request for the same cache due `debounceMs` later, coalesced into the cache's one queued job like any other request (Scheduling, below) and keeping the failed job's deadline; when that retry would be due after the deadline, the job fails at the deadline instead. A store call still pending at the deadline is abandoned: its result is ignored, and a transaction that completes later is harmless, since the cleanup queued after it runs after it (IndexedDB runs overlapping read-write transactions in creation order). An attempt still waiting for the store's opening at the deadline is abandoned too: a flush then writes nothing when the opening resolves, while a cleanup or a `clearAll` job still runs its deletion then (Stopping and `clearAll`, below; user decision 164 A, 2026-11-26). At the deadline the job fails for good: a flush or a cleanup job stops its cache, with `'error'` and the last rejection's name and message when an attempt was rejected, else `'unavailable'`; a `clearAll` job stops every tracked cache the same way. Queue wait, store calls and retries all count against the one deadline, so every job settles within `timeoutMs` of being due, and no call waits for the disk longer than two deadlines: a job, and the cleanup after its stop.

**Scheduling.**

- A `write`, `version` or `watermark` change of a running cache makes its flush due `debounceMs` after the latest such change, and no later than `maxDelayMs` after the first change not yet flushed: a feed pushing every 500 ms is still written every 5 s.
- A `remove` or `clear` makes it due at once (a zero-delay timer, so the operation's own call completes first; N58), and the job carries a removal.
- A loading cache has nothing dirty, since a change abandons its load; no flush runs during a load.
- During a `clearAll` barrier every request (from a change, `flush` or `close`) is held. When the barrier settles, a held request becomes due at the later of its own due time and the settling, and its deadline is `timeoutMs` after that, so time spent behind the barrier never counts against it (`clearAll`, below).
- At most one queued flush job per cache: a request while one is queued joins it (the earlier due time, the earlier deadline, and the removal when either had one); a request while the cache's job is running queues the next, which runs after it. One flush per cache at a time. A retry is such a request (The writer, above), so a failed job and a removal that arrived meanwhile become one job, bounded by the earlier of the two deadlines.
- `flush(id)` makes the cache's flush due now and resolves when that job settled, success or failure at its deadline. When nothing is dirty and the cache's flush job is already running, it resolves when that job settles; it resolves at once when nothing is dirty and no job is running, when the cache is stopped, or when it was never opened. `flush()` does so for every running cache. A resolved `flush` acknowledges nothing: acknowledging a removal is `durable`'s job (below).

**Durability of removals (N58).** Each `remove` or `clear` change increments the cache's removal count. A flush job takes the count when it builds its plan, and a successful write makes every removal up to that count durable; a failed attempt makes none durable, and its retry carries them on. `durable(id)` resolves when the durable count reaches the count recorded at the call, or when the cache's persistence has stopped and its cleanup, if it has one, or the clear standing in for it, has settled (Failures, below), whichever comes first (after `supersede()` a stopped cache's removals count as a running cache's do, and their deletion-only flush makes them durable, Superseding below); at once when the cache is not tracked, or nothing is pending. It never rejects. The removal's flush is due at once and settles within `timeoutMs`; a stop's cleanup, if one runs, settles within another; so a call waits at most about 10 s with the defaults, through any number of retries or queued jobs.

A `clearAll` settles removals too, and keeps that bound (`clearAll`, below). On success it makes every removal recorded until its job settled durable, those recorded during the barrier included; on failure its stops release them, since the failed clear was their deletion. A removal recorded during the barrier is therefore answered when the job settles: under one deadline after the removal, since the job's deadline is `timeoutMs` after its call. Superseding the worker leaves it waiting for the clear, which deletes the cache's records, except a removal waiting for a cleanup queued before the call: `supersede()` drops that cleanup and answers it at once (Superseding, below). The hosting's fallback after a chunk failure (§4.10.8) answers every waiting removal at once: its `supersede()` releases them, and the pending clear still deletes the records. A removal whose flush job is queued or running at the call is answered when that job's attempt succeeds or when the `clearAll` job settles; the call came before that flush job's deadline, so this is within two deadlines of the removal. A removal of a cache stopped before the call waits for its cleanup, if one runs, which keeps its place ahead of the `clearAll` job.

**Flush.** In the synchronous step that starts the job's attempt, before the attempt waits for anything (the store's opening included), the dirty state is taken (and reset) and the plan built from the cache's state `S` at that instant. The transaction therefore writes one state, and the attempt running at a `clearAll()` call writes only state that predates the call (round 9, R9-1). The plan:

- `rewrite` → `deletePages: [{ start: -Infinity, end: Infinity }]` and `putPages`: every page record of `recordsOf(S)`.
- Otherwise → `deletePages`: the dirty page ranges, merged and ascending; `putPages`: the page records of `recordsOf(S)` whose page lies in one of them.
- `putCache`: the cache record of `recordsOf(S)`, or `null` when there is none (`S` covers nothing).
- `strict`: true when the removal count taken exceeds the durable count; false otherwise.

Then one `store.write(id, plan)`. The plan comes from memory alone: a flush never reads the disk, so nothing stored can reach the next write. The one read inside a write is a superseded worker's deletion, whose transaction reads the cache record to choose only what it deletes (Superseding, below; N57). With nothing dirty there is no job. Changes made during the transaction are dirty for the next flush. A failed attempt puts the taken dirty state back, merged with what changed meanwhile, so that the retry writes the union; the one exception is the attempt running when a `clearAll` is called, which is final (`clearAll`, below).

**Failures (N59).**

- A `write` that rejects with `name === 'QuotaExceededError'` stops the cache at once with `'quota-exceeded'` and that error, without a retry: a retry would meet the same full disk. The stop follows the rule below, and its cleanup is a deletion, which needs no quota. Two writes keep their own rules: a cleanup's failure is ignored, a quota error included, and the attempt running at a `clearAll()` call is final (`clearAll`, below). A `store.clearAll()` rejected with a quota error is retried like any other rejection of the `clearAll` job.
- Any other rejection is retried after `debounceMs`, until the job's deadline (the writer, above).
- **A lost connection.** When the browser closes the database connection (its `close` event), or the store closes itself for a newer deploy's upgrade (`versionchange`, §4.10.3), every later store call rejects with an error named `'InvalidStateError'` (§4.10.3, Close), and the persister does not open the store again. A load then stops its cache with `'error'`; a flush is retried until its deadline and then stops its cache with `'error'` and that error; the cleanup that follows fails as well, so records can remain.
- **Stopping** a cache, for any reason: its dirty state is dropped and its timers cancelled, its queued or running job is abandoned, and the persister never writes data for it again (later changes are ignored, except the removals of a cache once the worker is superseded, Superseding below; `flush` resolves at once); `onStopped` is called once with `{ cacheId, reason, error? }`; and, when the reason is not `'superseded'`, the stop is not a failed `clearAll`'s (`clearAll`, below), and either a store is open and the stop did not end the cache's load or the cache holds a removal not yet durable and no `clearAll` is pending, one _cleanup_ job follows: a `write` of `{ deletePages: [{ start: -Infinity, end: Infinity }], putPages: [], putCache: null, strict: true }`, due at once, with its own deadline and no retry. Its failure is ignored, and its settling releases the cache's pending `durable` calls; a removal made while it is due or running counts, so its call waits for it too (N58). The disk may still cover what memory has withdrawn (a removal that never landed), and a later session must not load that; a deletion needs no quota. When it fails too, records can remain (§4.10.1, What can outlive a removal). A `'superseded'` stop runs no cleanup; the cache's later removals try to delete their pages instead (Superseding, below; §4.10.1, What can outlive a removal). A stop other than `'superseded'` or a failed `clearAll`'s never defers the cleanup of a cache holding a removal not yet durable, unless a `clearAll` is pending, whose clear settles that removal: a removal that abandoned the load before the store failed to open, or whose flush reached its deadline while the opening hung, has its cleanup queued at the stop, which opens a store that exists when none is open, and its call waits for it, within one deadline after the stop (user decisions 131 A, 2026-11-25, and 156 A1, 2026-11-26, amending N59). Otherwise, a stop that ends the load (its deadline, a rejected read, or a store that fails to open, also for a cache opened after it failed), and any other stop with no store open, such as a flush of additions that reached its deadline while the opening hung (user decision 157 B, 2026-11-26), defers its cleanup, and its `durable` calls are released at once, or with the job when a `clearAll` is pending, since that clear deletes its records (user decisions 95 and 113 A, 2026-11-21, amending N59; step 132, round 5, R5-1): a loading cache has changed nothing (§4.10.5 rule 2), and a running cache with no removal pending has made every removal durable, so the disk covers nothing memory withdrew, and its records can remain for a later session to load. The cache's first later removal (`invalidate`, `clear`, `clearAll`, a watermark moved back, a version clear) queues that cleanup, due at once with its own deadline and no retry, and the removal's call, with every removal of the cache until the cleanup settles, waits for it (N58). When no store is open the cleanup opens one that exists (`ifExists`); an opening that fails fails the cleanup, and the records can remain. One cleanup at most: later removals of the stopped cache wait for nothing. A cleanup that the engine's clear of a `clearAll` queues, in the same synchronous step, is absorbed by that clear, which deletes the same records, and the cache's `durable` calls settle with the clear; one queued by an earlier removal runs first, as every cleanup queued before the call does. A stop that defers its cleanup and sees no later removal deletes nothing. Every other stop runs its cleanup at once, a `restore` that throws after a successful read included; a failed `clearAll` stops caches without one (`clearAll`, below), as before. **A late opening** (user decision 164 A, 2026-11-26): a cleanup whose deadline passes while the store's opening is under way, running or still queued, has issued no delete, and its call does not wait for one; when that opening resolves with a store, the cleanup's `write` is issued then, once, before any other call on that store, with its failure ignored and nothing waiting for it. It is not issued when the opening fails or finds no database, when `supersede()` came first (Superseding, below), when `close()` has settled (Close, below), or when a failed `clearAll` is owed at the same opening and either its clear runs or a later `clearAll` job then clears in its place, one that is the writer's running job or its next job still inside its deadline (`clearAll`, Failure, below). A cleanup whose opening fails still fails for good: one cleanup at most.

**`clearAll` (N54): a barrier.** The caller runs `Engine.clearAll()` and calls `clearAll()` in the same synchronous step, so the engine's `clear` changes have marked every tracked cache and abandoned any pending load (§4.10.5 rule 2). From the call until its job settles, through every retry, the `clearAll` job is a _barrier_: no flush is written and no load reads the disk, for any cache. Nothing the clear deletes can then be loaded before it (round 5, R5-1), and nothing written after the call can be deleted by it (round 6, R6-1). No load reads the disk after the job either, for the persister's life: the logout fence (§4.10.5 rule 3, step 152).

- **The job.** `clearAll()` queues one `clearAll` job, due now, carrying a removal. It opens the store if no `open` did, with `{ ifExists: true }`: an origin without the database has nothing to clear and is given none, and the job then succeeds at once. Then it runs `store.clearAll()`: every record of every cache goes, those of caches this engine never opened included, with strict durability. A failed attempt is retried after `debounceMs`, until the job's deadline; a store that fails to open fails the job at once, with `'unavailable'`.
- **At the call.** `clearAll()` takes over the dirty state of every tracked cache (its dirty pages, its `rewrite` flag and its removal count at that instant), so no cache has anything dirty. Every queued flush job is absorbed: it never runs, a scheduled retry included, and a `flush` waiting for it resolves when the `clearAll` job settles. The job running at the call, whose plan predates the call, finishes its attempt first, and that attempt is final: when it is rejected, for any reason (a quota error included), or is still pending at its deadline, the job ends without a retry and without a stop, and its taken state is not put back, since the clear holds it. Cleanup jobs queued before the call keep their place ahead of the `clearAll` job, as their earlier due time and their removal give them: a cleanup only deletes the records of a stopped cache, which writes nothing again, so it cannot put back what the clear removes. The queue then holds those cleanups and the `clearAll` job, and nothing else.
- **During the barrier.** The writer starts no flush. A request made meanwhile is held, and becomes due when the barrier settles (Scheduling, above). A cache opened meanwhile reads nothing (§4.10.5 rule 3; Open, above), and a flush request it makes is held like any other. A second `clearAll()` joins the pending job: it takes over the dirty state again, and its call resolves when the job settles; the job keeps its attempts, its retry time and its deadline. Nothing has been written since the first call, so the attempt that empties the disk serves both calls, and later calls cannot extend the barrier. No cache stops during the barrier except through a store that fails to open (Open, above), through the job's own failure, or through `supersede()` (Superseding, below); none of them creates a cleanup job: the first two leave no store to clean, and a `'superseded'` stop runs none.
- **Success.** The dirty state taken over is dropped. A cache stopped during the barrier with its cleanup deferred keeps none: the clear deleted its records, and every removal it recorded, before the stop or after it, settled with the job, with no write of its own (step 132, Codex gate rounds 3 and 5, R3-2 and R5-1). Every removal recorded for a tracked cache until the job settled is durable: the clear left the disk empty with strict durability, and nothing has been written since its transaction was created. The held requests become due; loads do not resume (§4.10.5 rule 3): a cache opened later reads nothing, as during the barrier (Open, above). The flushes that follow write `recordsOf(S)` from memory as always, and carry no removal recorded before the settling.
- **Failure,** at the job's deadline, or at once when the store fails to open: every tracked cache stops (`'error'` with the last rejection's name and message, or `'unavailable'` when no attempt settled), those opened during the barrier included, without a cleanup of its own, and no cache keeps a deferred one: a cache stopped just before by a failed store opening that the job shared has none left for a later removal (step 132, Codex gate round 2, R2-1); a cleanup queued before the call keeps its place. The failed `clearAll` was the cleanup, and a disk that refused it for a deadline would refuse per-cache deletions too. Held requests go with their caches, and the `flush` calls waiting for them resolve. The persister then persists nothing for the rest of its life: every persisted cache opened later stops at once with the same reason, reads nothing and has no cleanup, since the disk still holds what the clear was to delete and a load would serve it back; the failed clear was its cleanup too. After `supersede()` the reason stays `'superseded'`, and later removals still write their deletions (Superseding, below). A later `clearAll()` still runs a job, which may empty the disk, and stops nothing more. A store call still pending at the deadline is abandoned; should it commit later, it empties the disk then, and nothing this persister writes follows it. A job still waiting for the store's opening at its deadline has made no attempt; when that opening resolves with a store, one `store.clearAll()` is issued then, with no retry and its failure ignored, also after `supersede()` but not once `close()` has settled (Close, below), unless a later `clearAll` job is the writer's running job then, or its next job still inside its deadline, which clears in its place, or, should it reach its deadline before calling `store.clearAll()`, issues the owed clear then; a later job queued behind another, such as a page deletion after `supersede()`, does not take its place, since that job could hold it past its deadline, nor does a next job already past its deadline, which fails without a clear (user decision 164 A, 2026-11-26; step 153, round 1, R1-DC1, round 2, R2-1, and security run 3, S3.1; as the hosting does after a chunk failure, §4.10.8). It stands in for the deletions cleanups owe at that opening (Stopping, above), which are then not issued.
- `clearAll()` resolves when the job settles: on success, or once the failure's stops are done, when the records of every cache can remain (Failure, above). Every call answers within `timeoutMs` of the first call of its barrier. It never rejects.

**Superseding (N129–N131; step 135).** `supersede()` stops the persister for the rest of its life, by the path a failed `clearAll` takes, with two differences: the reason is `'superseded'`, and once set it is kept.

- Every tracked cache that has not stopped stops with `{ cacheId, reason: 'superseded' }` and without a cleanup job: the records belong to the current generation's worker now. Its dirty state is dropped, the relaxed deletion an evicted page was waiting for included (N95). Its queued flush job never runs, and its running attempt is abandoned as by any stop: its result changes no state, nothing is retried, and IndexedDB may still commit it. A removal waiting for durability keeps waiting: the cache's dirty pages and the pages its abandoned attempt took are flushed as one deletion (below), each removal under its own deadline, `timeoutMs` after it was made, after the abandoned transaction, which IndexedDB commits first. A cache with no removal waiting releases its waiters as before. The current generation's engine never held this engine's memory, so the disk is no worse than the current generation's own state.
- A cleanup job still queued for a cache that had stopped earlier never starts. One that is running is either still opening the store (a deferred cleanup, or one queued at the stop for a removal not yet durable, with no store open), and then never issues its delete, or has already issued its delete of the cache's records, at once when a store was open or as soon as that cleanup's store opened, and that transaction may still commit: the persister only stops waiting for it. The `durable` waiters of both are released. A cleanup whose deadline passed before the call while the store's opening was under way issues no delete when that opening resolves after the call (Stopping, above; user decision 164 A). The writer is stepped in the same call, so a `clearAll` job queued behind an abandoned cleanup starts at once, not at the cleanup's old deadline, and a `close()` waiting for the writer to drain is answered. After `supersede()` the persister starts no cleanup and no data write for any cache: a cleanup deletes every record of its cache, and those records may be the current generation's by now. The writes it still starts are the deletions of later removals (below) and `clearAll`. A delete already issued can still land on them, which costs coverage and never a wrong point: the overlap of two writers that §4.10.7 accepts until the older one has stopped.
- A persisted cache opened later stops at once with `'superseded'`, reads nothing and opens no store. For later opens the reason replaces an earlier one (a store that failed to open, a failed `clearAll`), and nothing replaces it: a `clearAll` that fails afterwards leaves it. A cache that had already stopped, for any reason, is not reported again (N59).
- `clearAll` still empties the disk, with strict durability, and answers when its job settles (N54): a logout from an old tab must not leave records behind. A `clearAll` job pending at the call runs on to its end. When such a job fails, no tracked cache is left running, so nothing more is reported.
- **Removals after the stop** (user decision #146 B; step 150). Each `remove` or `clear` change of a tracked cache, whatever its stop's reason, counts as a removal and marks its pages (`clear`: every page), and its flush is due at once (N58, N61). The plan writes no data: `{ deletePages: the marked page ranges, putPages: [], putCache: undefined, strict: true, deleteAllOnConfigMismatch: { format, config } }`, so the cache record, which holds the current generation's version and watermark, stays. The pages are numbered by this worker's structural config (N20), which a newer deploy may have changed without a `version`; so the store reads the cache record inside the deletion's own read-write transaction and, when its `format` or `config` differs from the plan's, or the record is absent, deletes every page of the cache instead of the marked ranges (N57, amendment of 2026-11-28; step 150, Codex round 1). An absent record says nothing of the layout: with two writers of one cache, a flush whose memory covers nothing deletes the record but only its own pages, so another writer's pages stay, and that writer's next flush puts the record back over them. The read only chooses what the transaction deletes: nothing read reaches memory or another write, and no newer write can come between the read and the deletion. A deletion can remove only records of those pages, the current generation's included: that costs coverage, never a wrong point. The deletion opens the store only if the database exists (`ifExists`): without one there is nothing to delete, and its removals are durable at once. The check needs `IDBFactory.databases()`; a browser without it (Firefox before 126) cannot tell, so the deletion opens the database, and creates it empty when there was none, as the clear job and the clear-only call do there (§4.10.7). A rejected attempt is retried after `debounceMs`, a quota error or a store that fails to open included, since the cache has stopped already. Each removal keeps its own deadline, `timeoutMs` after it was made: a deletion job's deadline is the earliest of the removals it carries, and when it passes, the removals whose deadline has passed answer, the job's pages stay marked, and the removals still inside their own deadline are requested again as a deletion of those pages, under the earliest of their deadlines, at the time the missed job's retry was due or at once. Each removal therefore answers when a deletion of its pages succeeds or at its own deadline. A store opener that always rejects makes every removal wait for its own deadline, a limit kept as it is (§4.10.1). During a `clearAll` barrier, and for the removals the engine's clear of that `clearAll` makes, the clear is the deletion: no deletion is written, and the removal answers when the clear settles. A deletion running at the `clearAll` call finishes as the call's final attempt (property (j)): when it commits, its removals answer then. A removal whose deletion fails or stays pending, or was queued at the call, is taken over by the clear, and answers when the clear settles or at its own deadline, whichever comes first; for a `clearAll` in the same step, a removal waiting at the `supersede()` call counts as made at that call, and its deadline stays the one it had. A deletion requested in a synchronous step starts after that step, as every requested flush does, so a `clearAll` in the same step takes it over. `durable(id)` waits for these removals as for a running cache's; `flush` does not.
- Any other change marks nothing, an eviction included (§4.10.4, N95): after the stop no data is written for any cache, and the records of the pages this worker evicts stay for the current generation, which keeps or evicts them under its own budget.
- Nothing in the engine is touched: no cache loses a point or coverage, so no `cacheCleared` and no `cacheChanged` is sent (N73), and the memory budget, the use order, the pins and the eviction counter stay as they were. A second `supersede()` does nothing.

**Close.** `close()` makes every running cache's flush due, waits for the writer's queue to drain, then closes the store. A later call returns the first call's promise, so it resolves when the first one does. Once `close()` has settled, `open`, `flush` and `clearAll` resolve at once and write nothing (`open` still rejects for an unknown id), and changes are no longer recorded. A store whose opening resolves after `close()` has settled is closed at once, unused, and the deletions owed at that opening (Stopping and `clearAll`, above) do not run.

Properties the contract tests pin (one engine per store):

- (a) After `await flush()`, `store.read(id)` deep-equals `recordsOf(S)` for every running persisted cache, over random sequences of `put` (with and without a range, with `meta`), `hydrate`, `invalidate`, `clear`, `clearAll` and `setFinalizedUntil` both ways. The test derives `recordsOf(S)` from public calls: `Engine.coverage` for the covered ranges, and `Engine.snapshot` for each covered range of each page.
- (b) **Reload.** A second `Engine` and `Persister` over the same store, the cache created with the same structural config: after `await open(id)`, every range reads the coverage and the covered points the first engine had at its last flush, and `recordsOf` the second engine's state equals the store.
- (c) **Incremental.** A flush puts only the page records of the pages that changed: a put inside one page puts that page's record and the cache record; a put wholly inside the volatile region writes nothing.
- (d) **Removals are acknowledged only when durable** (round 1, R1-3). With the store failing the next `k` writes, `k` small enough for a retry to fit before the deadline: `durable(id)` after an `invalidate` stays pending through the failures and resolves after the successful write, which is `strict`, holds the removal, and leaves the store not covering the range. With every write failing, it resolves only after the deadline stop and the cleanup settled, and the store then holds no record of the cache. With the write held past the deadline, after the `'unavailable'` stop and the cleanup. With the cleanup failing too, it still resolves, and records can remain. With the store's opening held past the flush's deadline and the cleanup's, it resolves at the cleanup's deadline, and when the opening then resolves the cleanup's strict write follows at once and leaves no record of the cache; after `supersede()` or a settled `close()`, no write follows (user decision 164 A). The same holds for `clearAll()`, except that no cleanup follows its stop; a failed clear's own late clear is property (n).
- (e) **Strict when it matters.** A plan is `strict` exactly when it carries a removal or a clear; a flush of additions alone is relaxed.
- (f) **One deadline** (round 2, R2-2). Under fake timers, a removal's `durable` resolves within `2 × timeoutMs` of the removal whatever the store does: writes rejected, a write held forever, ten addition flushes of other caches due ahead of it, one of them held forever; a `clearAll` pending at the removal, or called after it, its attempts rejected or held (round 6). A removal-carrying job runs before queued jobs that carry none.
- (g) **Convergence.** After `open` and one `flush`, the store holds `recordsOf(S)`, for every load outcome of §4.10.5: records applied in full, a skipped page, a cache record of another version or config, orphan pages, a clipped part, a watermark above or below the record's.
- (h2) **No load during the barrier or after it** (round 5, R5-1; changed at round 6). With the `clearAll` write held by a gate and the store holding records of caches B and C, which this engine has not opened: `open(B)` resolves at once without a `store.read` and without a store opening of its own, B starts cold, and a `get` through B's handle never returns a stored point. When the gate is released and the clear succeeds, B's first flush, which runs only after that, writes `recordsOf(S)` with a full rewrite, and a later `open(C)` reads nothing either: C issues no `store.read`, and a `get` through its handle never returns a stored point (the logout fence, step 152). When the clear fails until its deadline instead, B stops with every other tracked cache, nothing of B is ever written, and a later `open(C)` issues no `store.read` either; what each open does is §4.10.6 (Open).
- (h) **Abandon.** With the read held by a gate, any mutating call on the cache (a `put` below the watermark, a `put` wholly inside the volatile region with and without a range, an empty `put`, a `hydrate` that applies something and one that applies nothing, an `invalidate`, a `setFinalizedUntil` forwards, backwards and to the current value, a `clear`, a `clearAll`) resolves `open` at once, applies nothing from the read when it is released, and the next flush writes `recordsOf(S)` with a full rewrite (for a cache holding only a provisional point: every stored record deleted, so the round 3 state R3-2 leaves no stored authority behind); a removal among those changes makes that flush due at once and strict, is durable only after it, and its call waits for it; a mutation that reports no change makes it due after the quiet spell. For a `clearAll`, its job takes that flush's place: once it succeeds the store holds `recordsOf(S)`, which is nothing, and the removal is durable then (property (j)). The same mutating calls on a running cache that reports no change write nothing (property (c)).
- (i) **The barrier** (round 6, R6-1). R6-1's interleaving, under fake timers with the defaults: the store fails the first `clearAll` call, so the job's retry is due at 1000 ms and its deadline is 5000 ms; at 100 ms an open cache A takes a `put` covering slot 0 and then an `invalidate` of slot 1. The store's log holds no `write` between the `clearAll()` call and the retry's successful `clearAll`; the `invalidate`'s `durable` resolves when the retry succeeds, before any write for A; after `await flush()` the store holds `recordsOf(S)` of A, which covers slot 0, and a reload (property (b)) reads slot 0. With every attempt failing instead, the log holds no `write` for any cache after the call, A stops at 5000 ms with every tracked cache and no cleanup, and the `invalidate` answers then. Over random sequences of operations, `flush`, `clearAll`, failure injection and gates, the log never holds a `write` started between a `clearAll()` call and its job's settling, other than the attempt running at the call and cleanups queued before it, nor a `read` started in that time.
- (j) **Jobs at the call.** A flush attempt running at the call finishes and is final: when it is rejected, or held past its deadline, its cache does not stop on its account, and no second write of its taken state follows; when it succeeds, its removals are durable as usual. Queued flush jobs, a scheduled retry included, never run, and a `flush(id)` waiting for one resolves when the `clearAll` job settles. A cleanup queued before the call runs before the job's first attempt. Every removal recorded before the call, queued or running, is durable once the clear succeeds.
- (k) **Deadlines across the barrier.** With the clear held for `timeoutMs − 1` ms and then succeeding, a `put` made 10 ms after the call has its flush due at the settling and its deadline `timeoutMs` after that: with that flush's write then held for 2000 ms and released, the cache does not stop. With `maxDelayMs: 2000`, a put every 500 ms from 10 ms after the call, through a clear held for 4999 ms, makes its flush due at the settling, not at its cap.
- (l) **Removals during the barrier.** A removal recorded during the barrier (`invalidate`, `clear`, `setFinalizedUntil` back, a version-mismatch clear) is durable when the job settles: on success with no write of its own, the next write for its cache being relaxed, and on failure through the stop; in both cases within `timeoutMs` of the `clearAll()` call.
- (m) **A second `clearAll()`.** Called while the job is queued, between attempts or during an attempt, it joins the job: one sequence of `store.clearAll` attempts, both calls resolve when the job settles, the job's deadline is the first call's, and on success every removal recorded before the settling is durable.
- (n) **After a failed `clearAll`.** Every tracked cache has stopped, those opened during the barrier included, each with one `onStopped` call and no cleanup write; every persisted cache opened later stops at once with the same reason (`'superseded'` once the worker is superseded) and issues no `read` and no cleanup write; a later `clearAll()` calls `store.clearAll()` again and resolves when its job settles. When the failed job's store opening resolves after its deadline, one `store.clearAll()` follows then, and no per-cache write (user decision 164 A), also after `supersede()`; not once `close()` has settled (Close), and when a later `clearAll` job is the writer's running job then, or its next job still inside its deadline, that job's clear takes its place, or its deadline issues the owed clear if it calls none (`clearAll`, Failure). After `supersede()` a later per-cache removal still writes its deletion (property (o)).
- (o) **Superseding** (step 135; tests 1–6 and 25–27 of `docs/design/m5-deploy-skew.md` §6, and the step 150 tests, `docs/reviews/step-150.md`). After `supersede()`, every tracked cache that had not stopped has reported `'superseded'` once, and a cache stopped earlier is not reported again; the store's log holds no later `write` that puts a page or a cache record, whatever is put, hydrated or evicted afterwards; each per-cache removal made afterwards is one strict `write` whose `deletePages` cover its pages, with no `putPages`, `putCache` undefined and this worker's layout in `deleteAllOnConfigMismatch`, which deletes every page of a cache whose stored record names another layout or is absent, and its call answers once a deletion of its pages succeeded or at its own deadline, unless a `clearAll` absorbs it; with no database the deletion opens none and the call answers at once, except on a browser without `IDBFactory.databases()` (Firefox before 126), where it opens the database and creates it empty when there was none (§4.10.7); every record outside those pages stays; a removal waiting for durability at the call answers only after a deletion of its pages that follows the abandoned attempt, at its own deadline, or when a `clearAll` pending at the call or called before it answers settles; a flush attempt running at the call is abandoned, whether its transaction later commits, rejects or hits its quota; a cleanup that reached its deadline before the call while the store's opening was under way issues no write when that opening resolves; a persisted cache opened later reports `'superseded'` and issues no `read`, also after a `clearAll` that failed since; a `clearAll()` still empties the store and answers when its job settles, and one pending at the call runs to its end; a second `supersede()` reports nothing; and no observer of the engine is called, every range reads as before, and `memoryStats()` is unchanged by the call.
- (p) **A stop with no store open** (step 153, user decision 157 B). An addition flush whose store opening hangs past its deadline stops its cache with no write, and `durable(id)` resolves at once; the cache's first later removal waits for one strict `write` deleting every record, opening an existing store (`ifExists`) when none is open, or answers at that cleanup's deadline; a later removal made after that cleanup settled waits for nothing, one made before waits for it too; a `clearAll` in the same step as the first removal absorbs the cleanup and the removal settles with it; after `supersede()` the removal is a deletion of its pages (property (o)), not that cleanup.

#### 4.10.7 One writer per origin (N52)

Every tab of a generation (one worker URL and one generation key, §4.8) that reaches the SharedWorker hosting shares one worker, one engine and one persister, so one writer owns the database: what it writes is what its memory holds (§4.10.6), and no rule here reads the disk to combine it with another engine's state. That is why persistence is confined to this hosting (user decision of 2026-10-31). The dedicated-worker and in-process hostings give each tab an engine of its own; were they to persist, each flush would replace page records another tab had written, and combining them correctly means reading, merging and writing across engines, which four design rounds did not settle (`docs/reviews/step-38.md`). They have no persister: they neither load nor write the database, and `persist: true` does nothing there (§4.10.1). They clear it, though, below.

Two SharedWorkers can still write the database for a short while:

- **Deploy skew.** A SharedWorker is found by the URL its page passes, before any redirect, and its name, the generation key (N125, §4.8), so tabs of two deploys share a worker only when the worker URL, the library version and the fetcher string are all unchanged. A deploy that changes any of them has a SharedWorker of its own until the older tabs are gone, and both write the database from the newer worker's start until the older one is superseded (Superseding, below), which happens once the newer worker's first connection has completed `init`. The key carries the fetcher string because the worker URL does not see the fetcher: a hashed worker URL changes only when the worker bundle does (a new tscache version, another worker format, other build output), since `fetcherUrl()` emits the fetcher as a chunk of the page's build (`packages/tscache/src/vite/fetcher-url.ts`, `load`) and the client sends its URL at `init` (§4.8). Before step 135 a deploy that changed only the fetcher joined the old SharedWorker and was refused with `ConfigError` until the old tabs were closed (step 101 corrected this item to say so, 2026-11-14; before that it said each deploy has its own SharedWorker, which step 135 makes true of every deploy that changes what the worker runs). A worker of 0.1.0 or 0.2.0 takes no part: it has the empty name, never announces and never listens, so beside a newer worker it writes until its tabs are gone, as before step 135. Tabs of a release from before slice (c) created the SharedWorker without `extendedLifetime`, and the HTML standard makes a `SharedWorker` whose `extendedLifetime` differs from the running worker's fire `error` rather than connect, so at a fixed worker URL the first upgrade to slice (c) made a new tab step down to the dedicated worker (`modeFallback`) until the old tabs were closed; a release with the generation name never meets that case, since its name differs from the empty name of every earlier worker. With the same database layout both workers write; a newer layout's upgrade closes the older worker's connection (§4.10.3), whose persistence then stops.
- **Two keys within one deploy (N140).** Pages of one deploy that pass different fetcher strings (a page without a fetcher beside pages with one, or two strings for one module) get a worker each. They are one generation, so neither is superseded, and both write for as long as both run. Their records have one structure and one version and so interoperate; the cost is coverage, as below. Passing the same fetcher string on every page avoids it.
- **A worker that is closing.** When a worker's last tab goes, the browser may close it while a new tab of the same deploy already starts the next one, and the closing worker's final flush can land after its successor's load.

In each case each writer writes plainly from its own memory, and the rules above keep the result correct: every page record is self-contained and checked on its own at load (N55, §4.10.5), only the cache record moves the watermark (§4.10.5 step 4), and a record of another version or config is never applied (§4.10.2). What the overlap can cost is coverage: a full rewrite by one engine deletes the other's pages. At worst it also brings back a range one engine removed, when the other engine still covers it in memory and flushes that page before it goes; its own tabs are served that range from memory meanwhile anyway. A dataset whose restatements carry a `version` loses nothing this way, since a record of another version is never applied (N56). Nothing is locked for this: a lock would only order two writes that each stand on their own.

Persistence for the dedicated-worker and in-process hostings is later work (§4.10.10).

**Superseding (N127–N130; step 135).** The SharedWorkers of an origin find each other on the `BroadcastChannel` `tscache-workers`, and of two workers of different generations the lower-ranked one is superseded (§4.7, Generations). Its server tells its tabs (§2.7) and its persister stops persisting for the worker's life (`supersede()`, §4.10.6). From that moment the database has one writer of data again; the superseded worker only deletes what its tabs remove (§4.10.6). The current generation's worker changes nothing: it loads and writes as before, and the records the superseded worker wrote are stored records like any others, which it loads at its opens under its own structure, version and budget (§4.10.5; a load is a write under its budget, §2.9). A superseded worker never becomes current again (N130): an old tab that outlives the newer ones persists no data until it reloads, and tabs that rejoin a superseded worker (a fetcher rolled back while its old worker still runs) persist no data until that worker ends. Its engine is untouched, so its memory budget, or its lack of one, holds until it ends (N88), and its evictions after the stop write nothing (N95). No lock is taken and no flush reads the disk, beyond the layout a superseded worker's deletion reads inside its own transaction to choose what it deletes (§4.10.6; N57): N52's single-writer design is kept, and what changes is how long two workers of different generations both write. The channel is the origin's (more exactly the storage key's, the same partition as the database), so it reaches exactly the workers that write that database.

**The clear-only call (N66; user decision #11 (1), option (b), 2026-11-02).** A logout from a page pinned to a dedicated worker, or served in-process, must not leave behind what a SharedWorker session of the same origin stored. So the `clearAll` of those hostings, after emptying its engine (N22), empties the database too, with one call that writes nothing else, `clearDisk` (`persist/clear-disk.ts`, in the lazy chunk, §4.10.8):

- It opens the database only if it exists (`openIdbStore(indexedDB, { ifExists: true })`): a browser that never persisted gets no database. The check needs `IDBFactory.databases()`; a browser without it (Firefox before 126) cannot tell, so the database is opened, and created empty when there was none, as the persister's clear job does there (§4.10.6). The clear is kept on those browsers, since they have SharedWorker and so can hold persisted records. Then one `store.clearAll()`, every record of every cache with strict durability (N49), and the connection is closed: a hosting that never reads or writes the disk keeps no connection open.
- It is bounded as the persister's `clearAll` job is (N61): a rejected clear is tried again after `debounceMs` (1000 ms) while the retry is due before the deadline, `timeoutMs` (5000 ms) from the call, the chunk's import included; a database that fails to open, or a realm whose `indexedDB` throws, fails it at once. A call still pending at the deadline is abandoned and its connection closed then (IndexedDB lets the pending transaction finish: should it commit later, it empties the disk then, as the persister's would, §4.10.6). No disk call starts at or after the deadline: the clock is checked before the database is opened and before each attempt, not left to the deadline's timer, which can run after a late continuation, so a chunk imported after the deadline opens nothing and a database that opens at or after it is closed unused. Every connection that opens is closed exactly once.
- The `clearAll` call answers once the disk is empty or the clear has failed, at most `timeoutMs` after the call, and never rejects for it (N59). The deadline has one owner at a time: a timer while the chunk is loading, which answers with no connection yet open, and `clearDisk` once the chunk has arrived (the timer is then cancelled), whose end closes the connection before it resolves; so the call never answers while a connection it opened is still open. A chunk that arrives after the timer fired is dropped. Two calls each run their own clear; nothing in this hosting writes between them, so neither needs the other.
- A realm without IndexedDB (Node, so every server render) has nothing to clear: no call is made and the chunk is never loaded.

**What "off" means after a failed clear.** In the SharedWorker hosting a failed clear turns persistence off for the worker's life (§4.10.6, D27 of step 38): its tracked caches stop, and no later open loads, so that worker never serves back what the logout was to delete; a later `clearAll` still tries again; a later worker can load the records (§4.10.1). Mapped to a hosting that does not persist, each part is already the case or carries over unchanged, so a failed clear-only call changes nothing else: there is no tracked cache to stop and no event to emit (as in a SharedWorker that tracks none; `persist: true` is inert here, N45), the hosting never loads, so it never serves the records back, and the next `clearAll` tries again. A SharedWorker started later can load what the failed clear left, the same limit as for the SharedWorker path. A marker that would make a later SharedWorker distrust the store was rejected: it needs a durable write to the storage that has just refused one, and a record kind or layout version of its own (N51).

**`clearAll` across workers: the relay (N135; step 135).** Before step 135 a SharedWorker alive at another hosting's `clearAll` was another engine, out of the call's reach: it kept its memory and wrote back the pages it changed. Now every `clearAll` carries a clear id, chosen where the call was made, and is posted on the workers' channel as `{ t: 'clearAll', v: 1, id, clear }` (§4.7):

- **The originator** posts twice: in the synchronous step that clears its memory, and when its own disk clear has settled, whether it succeeded, failed or reached its deadline (N59, N61, N66). A `clearAll` that the SharedWorker's persistence holds behind its loading chunk (§4.10.8) posts when it runs, not at the call.
- **A receiver** is a SharedWorker that gets a message carrying another worker's `id`. It runs `clearAll` as if one of its own tabs had called it, for each message it receives, the originator's second as well as its first: its engine clears, and when it persists its disk clear runs behind its own barrier (§4.10.6).
- **The relay.** A worker that clears for a clear id it did not originate posts once, with that id, when its first disk clear for that id settles (success, failure or deadline), and never again for that id. It keeps the clear ids it has seen, its own included, so a later message with a known id clears again and posts nothing, and two workers cannot echo each other. The set is kept for the worker's life and never forgets an id: each worker posts a foreign id at most once, so the messages for one clear are finite. A set bounded by a count would loop: with one id more in flight between two workers than the set holds, the next id to arrive at each worker is always the one it forgot last, so every id is relayed again on every lap with no new call by the application (gate round 1 of step 135). The cost is one id string, a few tens of bytes, per `clearAll` the worker hears in its life; a dedicated-worker or in-process hosting hears none and keeps only its own.
- The posts are made by the hosting's persistence, through a callback its entry injects (§4.10.8). The call that posts does not wait for other workers, whose number is unknown and any of which may be closing: it answers as before, once its own disk clear is done or failed (N54, N66).
- A dedicated-worker or in-process hosting only posts: it opens the channel at the call and closes it after its second post. In a realm without IndexedDB it has no persistence, opens no channel and posts nothing. A SharedWorker without IndexedDB still clears its memory when it hears a message, and posts nothing.

Three cases need a worker to hear of a clear after the first post. A worker that starts while the clear is pending never got the first post and may load records the clear has not yet deleted; it subscribed before it opened anything, so the originator's second post reaches it and clears what it loaded. A lagging writer R flushes from its own memory on a timer, a task separate from the channel's messages, so R can write pre-logout pages after the originator's disk clear has committed and before R has handled either post; a worker N that subscribes after the originator's second post then loads R's records. N read them before R's clear deleted them, so N had subscribed before R's clear settled, and R's relay post, sent when R's clear settles, reaches N. A chain of late workers is covered link by link, by the same argument, since no worker that has cleared loads pre-logout records from the disk again: a persister loads nothing after a `clearAll` call (the logout fence, §4.10.5 rule 3), so what a cleared worker holds and writes afterwards comes from its own tabs and fetches. Without the fence a worker that had cleared could load a lagging writer's late flush and write it back after the laggard's clear, and its next clear for the seen id posts nothing (step 135 gate round 10). Two posts without a relay miss the lagging writer (the proposal's F11 (a), not taken).

The argument rests on four premises: a worker subscribes to the channel before it answers any `init-ok`, so before it opens or loads anything (§4.7); within one persister a flush already running finishes before the clear job and no flush starts while the clear is pending (the barrier, §4.10.6), so a worker's settle post follows every write it made before the clear, with a memory budget too, since an eviction marks its page through the same request a write makes and a load's own evictions happen inside `restore`, which the barrier does not let start; the logout fence: from its first `clearAll` call on, a persister loads nothing (§4.10.5 rule 3), and a hosting without a persister never loads; and a `BroadcastChannel` delivers a message to every subscriber eligible to receive it when the message is posted.

What remains: a clear that failed or reached its deadline leaves the records it did not delete, which a worker started later can load, as after any failed clear (above); every worker that heard a message has cleared its memory and tried its own disk clear, and the next `clearAll` tries again. The logout fence costs coverage only: a worker that has cleared skips the disk load of every persisted cache it first opens afterwards, also one that another worker wrote after the logout (what the open does instead is §4.10.6, Open; what a read then fetches is §2.3), and what it then writes for that cache lands over or beside the other worker's pages (the overlap cost above). With one worker it costs no coverage. A worker started later loads as usual. A SharedWorker of 0.1.0 or 0.2.0, and one in a realm without `BroadcastChannel`, is out of the call's reach as before: its memory still holds its caches, and its next flushes write back the pages it changes, each with its cache record. Its records stay self-contained, so this costs nothing but the data the call could not reach; a `clearAll` from one of its own tabs clears both. A SharedWorker the browser has made suspendable (for example, one whose only owning tabs are in the back-forward cache) is excluded from `BroadcastChannel` delivery by the HTML Standard while suspended; if both logout posts happen then and the browser keeps the worker alive, it hears neither and keeps its memory until its next `clearAll`. The cost of the relay: with k other workers running, each worker clears about k + 1 times for one call (the originator's two posts and one relay post from each other worker), and its tabs get as many `cacheCleared` events and, when subscribed, as many `cacheChanged` events per cache; what a tab fetched between two of those clears is cleared again. The count is bounded, since each worker relays a clear id once, and k is 0 unless workers of two generations or two keys run side by side. Any script of the origin can post on the channel and so clear every worker; it gains nothing it lacks today, since it can create a client and call `clearAll`, or delete the database.

#### 4.10.8 Hosting wiring

| Hosting          | Persister                                                                                                                           | Final flush                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SharedWorker     | One per worker, when `indexedDB` exists                                                                                             | When the last connection goes (its `dispose`, or its port closing). The worker is created with `extendedLifetime: true`, which keeps it about 30 s after its last tab so that flush can land |
| Dedicated worker | None: `persist: true` does nothing; `clearAll` empties the database with the clear-only call when `indexedDB` exists (§4.10.7, N66) | —                                                                                                                                                                                            |
| In-process       | None: `persist: true` does nothing; `clearAll` empties the database with the clear-only call when `indexedDB` exists (§4.10.7, N66) | —                                                                                                                                                                                            |
| `./engine`, Node | None                                                                                                                                | —                                                                                                                                                                                            |

A flush that never ran loses the last debounce window: the disk still holds an earlier consistent state, and what was not written is not covered on disk either. Removals are not exposed to this: their calls answer only once they are durable, or released (§4.10.6, Durability of removals).

`RpcServer` (§4.7) takes an optional persistence, `new RpcServer(engine, lib, lock?, persistence?, options?)`, through a narrow interface of four calls, `open`, `durably`, `clearAll` and `flush`, and since step 135 an optional fifth, `supersede`, which the SharedWorker hosting implements around its persister (`HostedPersistence`, below) and the other two hostings with the clear-only call (`ClearOnlyPersistence`, `persist/clear-only.ts`: `open`, `durably` and `flush` do nothing; `clearAll` is `engine.clearAll()`, then `clearDisk`, §4.10.7); the rules each call follows are these:

- `cache`: `engine.cache(config)`; when the resolved config has `persist` and there is a persister, it awaits `persister.open(id)` before answering. No call through a handle therefore reaches a cache whose load is pending (§4.10.5).
- Every op that names a cache (`put`, `get`, `hydrate`, `invalidate`, `clear`, `setFinalizedUntil`): the server reads `persister.removals(cacheId)` before it, and when the count has grown by the time the op is done, success or failure, it awaits `persister.durable(cacheId)` before answering (N58). So an `invalidate`, a `clear` and a `setFinalizedUntil` that moved the watermark back answer after their removal is durable, or released (§4.10.6, Durability of removals), as do a `put`, a `hydrate` or an orchestrated `get` whose data cleared the cache for a new version or set its first watermark; any other op answers as before. A removal another op made meanwhile is waited for too; removals are rare. `clearAll`: `engine.clearAll()`, then `await persister.clearAll()`.
- A connection dropped (its `dispose`, its port closing, a detach) that leaves none: `void persister.flush()`.
- `onStopped` broadcasts `{ t: 'evt', scope: 'cache', cacheId, event: 'persistStopped', payload }` to every ready port, as `cacheCleared` is.
- `clearAll` and the workers' channel (N135; step 135). `HostedPersistence` and `ClearOnlyPersistence` take two more options: `post(clearId)`, which the entry wires to the channel, and `nextClearId()`, the source of this hosting's clear ids (by default a random id, `random-id.ts`). Their call is `clearAll(clearMemory?, fromClearId?)`. Without `fromClearId` the call is the hosting's own: it takes a new id, posts it in the synchronous step that clears memory, right after the memory clear, and posts it again when the disk part has settled, on every path (success, a rejected clear, the deadline, a chunk that failed or timed out). With `fromClearId` the call runs on behalf of a channel message: it posts nothing at its start and once at its settling, unless that id was seen before (`ClearPosts`, `persist/clear-posts.ts`; §4.10.7). The memory clear the caller passes runs exactly once per call. `post` is called and never awaited, and a `post` that throws is ignored, so a broken channel neither fails nor delays the clear on this worker. Without a `post` nothing changes from before step 135.
- `supersede()` (N129; step 135): `HostedPersistence` forwards it to its persister, or remembers it until the chunk has loaded (Lazy loading, below). `ClearOnlyPersistence` has none: those hostings are never superseded (N138).

Client side: `ClientEmitter.receive` re-emits a cache-scoped `persistStopped`, and `CacheHandle.on` filters it by cache id like the other cache-scoped events. `openShared` passes `{ type: 'module', extendedLifetime: true, name }`, `name` being the generation key (N125, §4.8). A browser without `extendedLifetime` ignores the unknown dictionary member, and every tab of a generation passes the same options and the same name, so they reach one worker. Tabs of a release from before slice (c) passed no `extendedLifetime`; before step 135, at a fixed worker URL their worker and a new tab's options differed, so a new tab fell back until those tabs closed. A tab of this release passes the generation name, which no earlier worker has, so it starts a worker of its own name beside the unnamed one (see Deploy skew, §4.10.7). In Chromium the worker now lingers about 30 s after its last tab, so after closing a generation's tabs a reload of that generation joins its lingering worker until that has passed.

Entries: the SharedWorker path of `entries/worker.ts` builds a `HostedPersistence` when `indexedDB` exists (a presence check: the factory is read when the store first opens) and passes it to its `RpcServer`. Its dedicated path and `connectInProcess` (`client/in-process.ts`) build a `ClearOnlyPersistence` under the same check (N66), and none without IndexedDB, so a server render behaves exactly as before persistence. Since step 135 the SharedWorker path also opens the workers' channel before it attaches a port (§4.7, Generations), gives its `HostedPersistence` a `post` on that channel, announces itself at the server's `onFirstInit`, and calls `RpcServer.supersede` and `RpcServer.channelClear` for what it hears. The dedicated path and `connectInProcess` give their `ClearOnlyPersistence` a `post` that opens the channel at the call and closes it after the second post (N135); in a realm without `BroadcastChannel` no hosting gets a `post`.

**Lazy loading** (clarified 2026-10-31, step 38: the persistence code is paid for only by an application that persists). The persister, `restore`, the record builder and the IndexedDB adapter are `persist/lazy.ts`, which `entries/worker.ts` imports with `import()`, so the build emits them as a chunk of their own. `HostedPersistence` (`persist/hosted.ts`, in the worker's initial load) imports it once, at the first `open` of a persisted cache or the first `clearAll` (which must empty the disk of earlier sessions even when this one persists nothing), then builds `new Persister(engine, (o) => openIdbStore(indexedDB, o))` and forwards every call to it. Until the chunk has loaded:

- `open` waits for it, and passes its own call time to `Persister.open(cacheId, startedAt)`: the import and the load share the load's deadline (N61), so `cache()` of a persisted cache still answers within `timeoutMs`.
- An op on a cache whose open waits for the chunk is held, and so, once one op is held, is every later op and `clearAll`; they reach the persister in arrival order once it exists, so it sees each where it would have seen it had it been loaded all along (a held mutation abandons the pending load, §4.10.5 rule 2). Ops on other caches run at once: no persisted cache is tracked yet, so they concern nothing on disk.
- `clearAll` clears memory at once and holds its disk part; `flush` is held.
- A chunk that fails to load, or has not loaded `timeoutMs` after its import started, turns persistence off for the worker's life, as a store that fails to open does (§4.10.6): every waiting and later open stops with `'unavailable'` (with the import's error when it failed), or with `'superseded'` and no error after `supersede()` (`#stopUnloaded`, N131), held ops run as they come, and `clearAll` clears memory and empties the whole store once through the store opener: `ifExists`, strict, under `timeoutMs`, with no retry and its failure ignored (a store opener that throws counts as one that rejects), and the call answers once it settled (user decision 123 A, 2026-11-21). The stops of the calls that waited are reported once they have all run, in arrival order, so a removal made when a stop is reported finds its cache stopped and waits for its cleanup; a listener's failure is ignored, as the persister ignores it (step 144). Which deletion is a cache's cleanup follows one rule, arrival order: the calls made while the chunk loaded take effect in the order they arrived, so an order in which the import fails leaves the store as the same calls, in the same order, leave when they are made after the failure (step 132, Codex gate round 4, R4-1). So the whole-store clear is the cleanup of every cache opened before the `clearAll` call, a cache whose open was still waiting for the chunk included (round 3, R3-1); a cache opened after the call keeps its own deferred cleanup, also when a `clearAll` held for the chunk cleared it in memory; and cleanups started before the call are waited for too. A `clearAll` whose own import of the chunk fails empties the store the same way after it, so it answers within two deadlines, the import's and the clear's. A store whose opening resolves after the clear's deadline still has the clear run then, after the call has answered, and that clear can fail as any clear can (§4.10.1, What can outlive a removal): for a logout, deleting more is the safe direction, and the cost is at most coverage that another deploy's worker wrote meanwhile (step 132, security lane 3, S3.2). The same holds for a per-cache cleanup, unless the worker has been superseded. The persister does the same at a late opening (§4.10.6, Stopping and `clearAll`; user decision 164 A). Each such cache was stopped by its load, so, while the worker has not been superseded, its cleanup is deferred as the persister defers it (§4.10.6, Failures; user decision 113 A): its first later removal runs one strict deletion of its records through the store opener, without the persister, under `timeoutMs` and with no retry, and that call, or the `clearAll`, answers once it settled or reached its deadline, checked again when an op that returns a promise settles, since its removal may come after an await (a fetch that brings a new version). In the worker the store opener imports the same chunk; when that import fails again the deletion fails, its failure is ignored and records can remain. Once the worker is superseded, before the import failed (its caches then report `'superseded'`) or after, a removal starts no per-cache cleanup (next item).
- `supersede()` before the chunk has loaded (N129; step 135) imports nothing itself. A persisted cache opened afterwards imports the chunk as a first open does, reads nothing, and stops with `'superseded'` once the chunk has arrived, failed or timed out, so that its later removals can be deleted (step 150). An open already waiting for the chunk stops with `'superseded'` when the chunk arrives, reading nothing, and the ops held behind it run in arrival order; a second open of that cache meanwhile joins the waiting one, superseded or not, so the cache is reported once (N59; pre-review 1 of step 135 found it reported twice). A later `clearAll` still imports the chunk and empties the disk, and the persister built then is superseded from its first moment. A cache already reported `'unavailable'` because the chunk failed or timed out is not reported again, and a cache opened after that stops with `'superseded'`. After a chunk failure, `supersede()` releases any waiting deferred cleanup at once and starts no per-cache cleanup write; a per-cache removal then deletes nothing, since the store opener needs the chunk that failed (a known limit, §4.10.1).

The clear-only call of the other hostings is in the same chunk: `ClearOnlyPersistence` imports it at each `clearAll` (the module system keeps it once loaded) and nowhere else, so a page that never calls `clearAll` never loads it. The import counts against the clear's deadline, and a chunk that fails to load, or has not loaded `timeoutMs` after the call, fails that clear only: memory is cleared, the call answers, and the next `clearAll` imports again (N66). In the in-process hosting, itself a chunk of `index` (§4.8), the persistence chunk is an import of that chunk, measured on the `index (lazy, nested)` row of `scripts/size.ts`.

With a bundler that inlines dynamic imports (Vite's default worker format, `'iife'`), the chunk is part of the worker file and only its evaluation waits; with `worker.format: 'es'`, or `dist/` served as it is, it is a file of its own, loaded only by a worker that persists (`docs/guides/worker-setup.md`).

#### 4.10.9 Interactions

| Operation                                                                                                                                                                                          | On disk                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `put`, an orchestrated fetch                                                                                                                                                                       | The changed pages below the watermark, at the next debounced flush                                                                                                                                                                                                                                                                                                                                                                                                            |
| `invalidate(range)`                                                                                                                                                                                | At once, strict, and the call answers as §4.10.6 (Durability of removals) says: the range's pages are deleted and rewritten with what is still covered                                                                                                                                                                                                                                                                                                                        |
| `clear()`                                                                                                                                                                                          | At once, strict, and the call answers as §4.10.6 (Durability of removals) says: every record of the cache goes (a cache without coverage has none, §4.10.2)                                                                                                                                                                                                                                                                                                                   |
| `clearAll()`                                                                                                                                                                                       | At once, strict, and the call resolves once the disk is empty, or once every tracked cache has stopped (N54). Until then no cache is flushed; from the call on, for the persister's life, no cache is loaded (§4.10.5 rule 3). Changes made meanwhile are written after the clear. When the clear fails, the worker persists nothing more. Posted to the other SharedWorkers of the origin, which clear too (N135)                                                            |
| `clearAll()` from a dedicated-worker or in-process client                                                                                                                                          | The clear-only call: the database emptied at once, strict, if it exists, and the call resolves once it is empty or the clear failed (N66). Posted to the SharedWorkers of the origin, which clear their memory and the disk too (N135); a worker of 0.1.0 or 0.2.0 keeps its memory and writes back what it changes                                                                                                                                                           |
| A cache opened after a `clearAll` call, for the persister's life                                                                                                                                   | Nothing is loaded (§4.10.5 rule 3); what the open does instead is §4.10.6 (Open)                                                                                                                                                                                                                                                                                                                                                                                              |
| A `clearAll` heard from another worker (N135)                                                                                                                                                      | As a `clearAll()` from one of this worker's own tabs, once for each message: memory cleared, the disk emptied behind the barrier; relayed once per clear id (§4.10.7)                                                                                                                                                                                                                                                                                                         |
| A superseded worker (N129)                                                                                                                                                                         | Every persisted cache stops (`persistStopped`, `'superseded'`) and its records can remain; no data is written again, and a cache opened later loads nothing. A per-cache removal (rows above) tries to delete the stored pages it withdrew, strictly, writes no data, and answers once that deletion is durable, at its deadline, or when a `clearAll` that took it over settles (§4.10.6, Superseding). `clearAll` still empties the disk and answers once its clear settles |
| Version-mismatch clear (a put or a fetch reporting a newer `meta.version`)                                                                                                                         | At once, strict: every page goes and the new version's records follow; the `put`, or the `get` whose fetch it was, answers as §4.10.6 (Durability of removals) says                                                                                                                                                                                                                                                                                                           |
| A first version adopted (N18)                                                                                                                                                                      | The whole cache is rewritten at the next flush, so every page names the version                                                                                                                                                                                                                                                                                                                                                                                               |
| A stored version that is not the cache's, at load                                                                                                                                                  | Nothing is loaded; the cache's own records replace the stored ones at its next flush                                                                                                                                                                                                                                                                                                                                                                                          |
| A cache changed while its load was pending                                                                                                                                                         | Nothing is loaded; the cache's own records replace the stored ones at its next flush, at once when the change was a removal                                                                                                                                                                                                                                                                                                                                                   |
| A removal after a stop that deferred its cleanup: the cache's load stopped, or another stop with no store open (113 A, 157 B); not a failed `clearAll`'s stop or a `'superseded'` one (rows above) | At once: the call answers as §4.10.6 (Durability of removals; Stopping) says; removals made after that cleanup settled write nothing. With no removal the records can remain for a later session                                                                                                                                                                                                                                                                              |
| `setFinalizedUntil` back, or the first watermark (by any call)                                                                                                                                     | At once, strict, and the call answers as §4.10.6 (Durability of removals) says: the pages from the watermark on lose their coverage                                                                                                                                                                                                                                                                                                                                           |
| The watermark forwards (`meta`, `hydrate`, `setFinalizedUntil`)                                                                                                                                    | The cache record at the next flush. It promotes nothing (§4.5), so no page changes                                                                                                                                                                                                                                                                                                                                                                                            |
| `hydrate`                                                                                                                                                                                          | The applied parts at the next flush: a seeded range is persisted like a fetched one                                                                                                                                                                                                                                                                                                                                                                                           |
| Server rendering                                                                                                                                                                                   | The server runs in Node and persists nothing. In the browser `cache()` resolves only after any disk load has settled (§4.10.1), so the app's `hydrate` runs after it and applies what §2.8 allows to the ranges the cache does not cover                                                                                                                                                                                                                                      |
| Quota exceeded                                                                                                                                                                                     | The cache stops (`persistStopped`, `'quota-exceeded'`) and one cleanup tries to delete its records (not when the worker is superseded before that deletion ran, §4.10.6); when it fails, they can remain (§4.10.6 Stopping)                                                                                                                                                                                                                                                   |
| Eviction (memory budget, §2.9)                                                                                                                                                                     | Marks the page dirty as a write does, and is not a removal: the next flush deletes its record, relaxed, and no call waits for it (N95). Keeping evicted pages on disk needs lazy loading and a disk budget (M3, E11)                                                                                                                                                                                                                                                          |

#### 4.10.10 Later

Not in these slices: persistence in the dedicated-worker and in-process hostings, which needs several engines to share one database (designed as slice (b) and retired on 2026-10-31 after four review rounds without converging, N52 and `docs/reviews/step-38.md`; Chrome for Android before version 148 and pinned dedicated modes are the hostings it would serve); lazy loading of pages on first read (it would let an evicted page cost a disk read instead of a fetch, with a disk budget, N95; `read(id, pages)` and the page keys already serve it, but an asynchronous step inside `get` needs its own atomicity design, and the abandon rule of §4.10.5 does not carry over to a cache that already holds data); a byte budget for the eager load; compression; and encryption at rest.

## 5. Testing hooks (how this layout maps to the locked strategy)

- Vitest/Node against `engine/`, `coverage`, `segment/` directly (~90% of logic), plus RPC protocol over an in-memory port pair; property-style tests for coverage merge/subtraction and segment merge.
- Vitest browser mode (single page): worker construction, fallback chain, transferable round-trips.
- Playwright (one `BrowserContext`, multiple pages → shared SharedWorker): cross-tab dedup of identical and of overlapping ranges (§4.9.1), `authInvalid` broadcast + Web Locks recovery, a tab opened while auth is invalid told once and recovering through its own handler (step 142), version-mismatch clear propagation, tab death mid-fetch, loss of the SharedWorker with its host tab (N32).
- Benchmarks: a paired sampler that interleaves two revisions in one process and runs in Chromium, Bun and Node, with Vitest for the exact budgets (`docs/benchmarking.md`). Starter §4 named mitata micro-benches and Vitest bench for regression gating; both were set aside at step 21 (D1 in `docs/reviews/step-21.md`).
- Persistence (§4.10): Vitest/Node against `CacheState.restore` and the `Persister` over an in-memory `PersistStore` fake, under fake timers, plus a conformance suite that holds the IndexedDB adapter to the same contract over `fake-indexeddb` (N60); Playwright for reloads, `clearAll` and the quota in Chromium's IndexedDB.

## 6. Decision register — locked (starter §3, unchanged)

Summary pointers only; the starter text is normative: coverage separated from data · sorted-array coverage index · authoritative-response semantics minus volatile region · `Segment` interface day one, DenseSegment v1, ColumnarSegment fast-follow · K-gap split, size-capped self-describing segments · `finalizedUntil` watermark · `invalidate`/`clear`/`clearAll` · opt-in `version` auto-clear · TTL rejected · SharedWorker→Worker→in-process with pinning · one engine three hostings · same-origin only · transferables, no SAB · protocol handshake · pull primitive + worker orchestration · fetcher via dynamic import, cloneable context · in-flight dedup + flank coalescing · auth design (b) + design (y) · present-points-only read shape · never-reject-for-availability · one-format-three-uses.

### 6.1 Coverage index — rejected alternatives (doc-debt, committed)

| Approach                                           | Pros                                                                                                     | Cons                                                                                    | Verdict                                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Sorted disjoint array + binary search** (chosen) | O(log n) lookup, O(n) splice with tiny n (tens of ranges), trivially serializable, easy to property-test | O(n) insert/remove worst case                                                           | n stays small by construction (ranges merge aggressively; real gaps don't split coverage) — array wins on simplicity |
| Interval tree                                      | O(log n) insert/stab                                                                                     | Pointer-heavy, allocation churn, serialization cost, complexity unjustified at n≈10–100 | rejected                                                                                                             |
| Skip list                                          | O(log n) ops, ordered iteration                                                                          | Same complexity objection; probabilistic structure harder to test deterministically     | rejected                                                                                                             |

### 6.2 Auth designs compared (doc-debt, committed)

| Design                        | Mechanism                                                 | Pros                                                   | Cons                                                       | Status   |
| ----------------------------- | --------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------- | -------- |
| (a) initiating-tab-only       | Only the tab whose `get` hit the 401 is told              | Minimal noise                                          | Other tabs stay silently stale; duplicate refresh attempts | rejected |
| **(b) broadcast to all tabs** | `authInvalid` event fans out; any tab may `updateAuth`    | Simple, no election; Web Locks snippet dedupes refresh | Possible thundering-herd without the lock                  | **v1**   |
| (c) worker-elected handler    | Worker elects one tab to refresh, fails over on tab death | Cleanest UX at scale                                   | Election + failover complexity                             | roadmap  |

## 7. Resolved open decisions (starter §9 — user-confirmed 2026-06-11)

One line per decision: the number links to the decision's file under `docs/decisions/`, which holds its full text; the summary is the resolution's first clause.

| #                                       | Decision               | Summary                                                                    |
| --------------------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| [1](decisions/01-name-scope-license.md) | Name / scope / license | `tscache`, unscoped (npm name verified free), MIT. Scope superseded by N67 |
| [2](decisions/02-default-interval.md)   | Default interval       | Required, no default (ms, or a calendar interval since N109)               |
| [3](decisions/03-alignment-anchor.md)   | Alignment anchor       | per-cache `alignmentOffset`, default 0 (fixed intervals only, N109)        |
| [4](decisions/04-gap-split-slot-cap.md) | Gap-split / slot cap   | K = 4, cap = 32 768                                                        |
| [5](decisions/05-changelog.md)          | Changelog              | git-cliff                                                                  |
| [6](decisions/06-module-format.md)      | Module format          | ESM-only                                                                   |
| [7](decisions/07-examples-mapping.md)   | Examples mapping       | starter §7 table confirmed                                                 |
| [8](decisions/08-overlap-warning.md)    | Overlap warning        | emitted `mergeWarning` event + `console.warn` in dev builds                |

## 8. New decision points — RESOLVED (N1–N8 user-confirmed 2026-06-11; later rows dated in each row, to N142: N142 on 2026-11-28, N125–N141 on 2026-11-16, N106–N124 on 2026-11-21)

These emerged while making the API concrete (N9–N33 later, at steps ③–⑫; N34–N44 at the post-build architecture review, `docs/architecture-review.md`, 2026-10-23; N62–N65 with in-flight subtraction at step 44, 2026-10-30, numbered after N45–N61) (working process §2.3: alternatives presented, user decided). N45–N61 cover IndexedDB persistence (§4.10, step 38, 2026-10-30) and were taken while the user was away, under the user's grant of 2026-10-30: N45–N54 are the performance plan's decision points P1–P10, settled by the director with the recommended options; N55–N60 were taken by the step 38 design with its recommended options and confirmed by the user on 2026-10-30 (`docs/reviews/step-38.md`). After design review round 2 the concurrency core was redesigned (`docs/reviews/step-38.md`, convergence check): N52, N55, N57, N58 and N59 changed in substance, N60 was amended, and N61 was added; the user was told of those changes and did not veto them (decision #7, an FYI with a veto window, 2026-10-30), then on 2026-10-31 chose to build the redesigned design's SharedWorker slice (decision #8, option A, below). On 2026-10-31 the user narrowed persistence to the SharedWorker hosting (decision #8): N52 changed, the parts of N54, N60 and N61 that served several engines were retired, and N45 widened to the hostings that no longer persist. On 2026-11-02 the user chose option (b) of decision #11 (1): those hostings' `clearAll` empties the disk too (N66, step 52), and N45, N52 and N54 say so. N68 and N69 came from the November 2026 review: the user decided them on 2026-11-10 (decisions 29 and 30; decision 38 settled N68's integer rule), and step 75 specifies them (`docs/reviews/step-75.md`). N70 records what a put that fails part-way may leave behind, the reading the library already implements; the user decided it on 2026-11-13 (decision 42, option A), and step 80 records it (`docs/reviews/step-80.md`). N71–N84 specify change events (finding M7): the user decided the design proposal's rows D1–D13 and accepted its read rule on 2026-11-16 (decision 65), including the amendments to §2.8 (N77) and to the locked §3.1 handshake (N79), and step 114 records and builds them (`docs/reviews/step-114.md`). N85 records that Effect is not adopted in this repository; the user decided it on 2026-11-15 and 2026-11-16 (decision 75), and step 115 records it (`docs/reviews/step-115.md`). N86–N105 specify memory bounds and reporting (finding M3): the user decided the design proposal's rows E1–E22 on 2026-11-16 (decision 67), each as recommended (E10 and E12 moot under E11 (b)), including E11 (b)'s amendment of the §4.10.9 eviction row and the qualification of N82 by E21; step 121 records and builds them (`docs/reviews/step-121.md`). N106–N124 are the calendar grid's rows G1–G19 (`docs/design/calendar-grid.md`, step 118), each with its recommended option, taken by the user on 2026-11-21 (decision 83) and recorded in step 129; the same decision amended decisions 2 and 3 and N34, N35, N38, N46, N53 and N57, each with a dated note in its file. N125–N141 specify the handling of deploy skew (finding M5): the user decided the design proposal's rows F1–F16 on 2026-11-16 (decision 71), F11 with its option (b), the relay, and every other row as recommended, including F1's amendment of the approved text of §4.8 and §4.10.8, F5's amendment of N52 and §4.10.7, and F11's amendment of N54, N66 and §4.10.7; the same decision gave the refusal of a second fetcher module an identity of its own, which N141 records as a code. Step 135 records and builds them (`docs/reviews/step-135.md`), and N52, N54 and N66 each carry a dated note.

One line per decision: the number links to the decision's file under `docs/decisions/`, which holds its full text; the summary is the resolution's first clause.

| #                                                         | Decision                                                                         | Summary                                                                                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [N1](decisions/N1-range-endpoints.md)                     | Range endpoint semantics                                                         | Inclusive `[start, end]`                                                                                                                  |
| [N2](decisions/N2-get-orchestration.md)                   | `get` orchestration                                                              | With a fetcher configured, `get` awaits the deduplicated fetches for its misses                                                           |
| [N3](decisions/N3-put-authority-range.md)                 | `put` authority range                                                            | `options.range` optional                                                                                                                  |
| [N4](decisions/N4-cache-config-conflict.md)               | `cache()` config conflict                                                        | Get-or-create; structural mismatch rejects                                                                                                |
| [N5](decisions/N5-event-surface.md)                       | Event surface                                                                    | Three scopes                                                                                                                              |
| [N6](decisions/N6-fetcher-subpath.md)                     | `./fetcher` subpath                                                              | Added                                                                                                                                     |
| [N7](decisions/N7-dtype-set.md)                           | Dtype set                                                                        | `f64 f32 i32 u32 i16 u16 i8 u8`                                                                                                           |
| [N8](decisions/N8-auth-failure-signal.md)                 | Auth-failure signal                                                              | Fetcher throws `AuthInvalidError`                                                                                                         |
| [N9](decisions/N9-grid-coverage-internals.md)             | Grid and coverage internals                                                      | `grid.ts` holds every ms↔slot conversion                                                                                                  |
| [N10](decisions/N10-segment-internals.md)                 | Segment internals                                                                | `Segment` interface in slot terms                                                                                                         |
| [N11](decisions/N11-what-a-put-removes.md)                | What a put removes                                                               | Replace only when the range is explicit                                                                                                   |
| [N12](decisions/N12-segment-slot-cap-bound.md)            | Upper bound on `segmentSlotCap`                                                  | At most 2^31 − 1                                                                                                                          |
| [N13](decisions/N13-unaligned-put-range.md)               | Unaligned `put` range                                                            | Snaps inward                                                                                                                              |
| [N14](decisions/N14-k-gap-count.md)                       | How the K gap is counted                                                         | A segment splits where more than K consecutive slots hold no point                                                                        |
| [N15](decisions/N15-slot-cap-pages.md)                    | How the slot cap is applied                                                      | Fixed pages                                                                                                                               |
| [N16](decisions/N16-what-get-returns.md)                  | What `get` returns                                                               | Every present point in the request                                                                                                        |
| [N17](decisions/N17-watermark-direction.md)               | `meta.finalizedUntil` direction                                                  | Forwards only                                                                                                                             |
| [N18](decisions/N18-first-version-unversioned.md)         | First version seen by an unversioned cache                                       | Adopt without clearing                                                                                                                    |
| [N19](decisions/N19-response-watermark-authority.md)      | Authority of a response with its own watermark                                   | Clipped to its own watermark                                                                                                              |
| [N20](decisions/N20-config-conflict-scope.md)             | Scope of the `cache()` config conflict                                           | Every resolved field except the dataset ones must match                                                                                   |
| [N21](decisions/N21-merge-warning-emitter.md)             | Who emits `mergeWarning`                                                         | The RPC server, from `put`'s result                                                                                                       |
| [N22](decisions/N22-clear-all.md)                         | `clearAll`                                                                       | Empties every cache and keeps the configs                                                                                                 |
| [N23](decisions/N23-client-id.md)                         | Where `clientId` comes from                                                      | The worker assigns it in `hello`                                                                                                          |
| [N24](decisions/N24-rpc-browser-coverage.md)              | Browser coverage for the RPC layer                                               | Node over `MessageChannel` at step ⑨; real Worker and ports with Playwright at steps ⑩ and ⑫                                              |
| [N25](decisions/N25-hosting-failover.md)                  | When a hosting fails over                                                        | Constructor throw, worker `error` before the handshake, or no `hello` within `handshakeTimeoutMs`                                         |
| [N26](decisions/N26-browser-coverage.md)                  | Browser coverage from step ⑩                                                     | Playwright in Chromium                                                                                                                    |
| [N27](decisions/N27-in-process-engine-scope.md)           | In-process engine scope                                                          | One `Engine` per `createClient`                                                                                                           |
| [N28](decisions/N28-tab-death.md)                         | Tab death without `pagehide`                                                     | Accept the bounded leak                                                                                                                   |
| [N29](decisions/N29-version-fence.md)                     | Version fence outcome                                                            | Refetch once, then report                                                                                                                 |
| [N30](decisions/N30-broken-fetcher-module.md)             | When a broken fetcher module surfaces                                            | At `createClient`                                                                                                                         |
| [N31](decisions/N31-dedup-granularity.md)                 | Dedup granularity                                                                | Subtract in-flight ranges                                                                                                                 |
| [N32](decisions/N32-shared-worker-loss.md)                | Loss of the SharedWorker                                                         | Per-instance lifetime Web Lock                                                                                                            |
| [N33](decisions/N33-auth-invalid-context.md)              | What `authInvalid` says                                                          | The refused fetch's `context`                                                                                                             |
| [N34](decisions/N34-snapshot-contents.md)                 | What a snapshot carries                                                          | Segment payloads clipped to the range, in an envelope                                                                                     |
| [N35](decisions/N35-snapshot-apply.md)                    | How a snapshot is applied                                                        | One `hydrate` engine call                                                                                                                 |
| [N36](decisions/N36-snapshot-api.md)                      | Where snapshots live in the API                                                  | A `get` option                                                                                                                            |
| [N37](decisions/N37-snapshot-protocol-version.md)         | Protocol version for the snapshot ops                                            | Stays 1                                                                                                                                   |
| [N38](decisions/N38-snapshots-in-html.md)                 | Snapshots in HTML                                                                | `encodeSnapshot` and `decodeSnapshot` ship from the `.` entry                                                                             |
| [N39](decisions/N39-snapshot-migration.md)                | Migration to snapshots                                                           | In the step that adds the API, with no legacy path                                                                                        |
| [N40](decisions/N40-vite-fetcher-plugin.md)               | The Vite fetcher plugin                                                          | A `@anishbenji/tscache/vite` subpath exporting `fetcherUrl()`                                                                             |
| [N41](decisions/N41-vite-subpath-scope.md)                | Scope of `@anishbenji/tscache/vite`                                              | `fetcherUrl()` only                                                                                                                       |
| [N42](decisions/N42-refresh-token-renewal.md)             | Refresh snippet with an access token renewed in place (DC-1, step ⑫)             | State the precondition                                                                                                                    |
| [N43](decisions/N43-stolen-lifetime-lock.md)              | A stolen lifetime lock (DC-2 i, step ⑫)                                          | Same-origin scripts are inside the trust boundary                                                                                         |
| [N44](decisions/N44-fetcher-closes-worker.md)             | A dedicated worker closed by its fetcher (DC-2 ii, step ⑫)                       | A fetcher must not close its worker                                                                                                       |
| [N45](decisions/N45-persist-opt-in.md)                    | Opting in to persistence (P1)                                                    | Per cache: `CacheConfig.persist`, default false, structural under N20                                                                     |
| [N46](decisions/N46-persist-load-time.md)                 | When stored records load (P2)                                                    | Eagerly, when the cache opens; the persister loads nothing after a `clearAll` (step 152)                                                  |
| [N47](decisions/N47-quota-exceeded.md)                    | Quota exceeded (P3)                                                              | Stop persisting that cache and emit the cache-scoped `persistStopped { cacheId, reason, error? }`                                         |
| [N48](decisions/N48-storage-persist.md)                   | `navigator.storage.persist()` (P4)                                               | The app calls it                                                                                                                          |
| [N49](decisions/N49-durability.md)                        | Durability (P5)                                                                  | Relaxed for flushes                                                                                                                       |
| [N50](decisions/N50-flush-triggers.md)                    | Flush triggers (P6)                                                              | About 1 s of quiet, at most 5 s after the first unflushed change, plus a flush when the last connection goes                              |
| [N51](decisions/N51-database-layout.md)                   | Database layout (P7)                                                             | One database `tscache` at IndexedDB version 1, stores `caches`                                                                            |
| [N52](decisions/N52-persisting-hostings.md)               | Which hostings persist (P8; first "One engine per tab")                          | Only the SharedWorker hosting, where one engine owns the database of its origin                                                           |
| [N53](decisions/N53-record-format.md)                     | Record format (P9)                                                               | Records mirror the `Snapshot` envelope and the §3.4 payloads                                                                              |
| [N54](decisions/N54-clear-on-logout.md)                   | Clearing on logout (P10)                                                         | `clearAll` empties the disk; the persister loads nothing after it (step 152)                                                              |
| [N55](decisions/N55-stored-coverage.md)                   | Where stored coverage lives                                                      | With its page: each page record is the snapshot of its page's covered ranges                                                              |
| [N56](decisions/N56-stored-version.md)                    | A stored version at load                                                         | Applied only when it equals the cache's version, or when the cache has none, which then adopts it (as N18)                                |
| [N57](decisions/N57-load-atomicity.md)                    | Load atomicity                                                                   | Memory is canonical                                                                                                                       |
| [N58](decisions/N58-removals-at-once.md)                  | Removals reach the disk at once                                                  | Every removal is flushed at once, strict; on a superseded worker a deletion only ([N129](decisions/N129-superseded-stops-persisting.md))  |
| [N59](decisions/N59-persistence-failures.md)              | Persistence failures                                                             | Never a rejected call                                                                                                                     |
| [N60](decisions/N60-persist-test-seam.md)                 | Test seam                                                                        | A narrow `PersistStore` interface                                                                                                         |
| [N61](decisions/N61-writer-deadline.md)                   | The writer and its one deadline                                                  | One writer per persister runs every write transaction                                                                                     |
| [N62](decisions/N62-in-flight-list.md)                    | The in-flight list, and what a `get` awaits                                      | Per cache, the fetches in flight in start order                                                                                           |
| [N63](decisions/N63-subtraction-flank-rule.md)            | Subtraction and the flank rule                                                   | Subtract before coalescing; extend into coverage only                                                                                     |
| [N64](decisions/N64-invalidate-in-flight.md)              | `invalidate` and fetches in flight                                               | `invalidate` fences joins over its range                                                                                                  |
| [N65](decisions/N65-unsettled-fetch.md)                   | A fetch that never settles                                                       | The fetcher bounds its own requests                                                                                                       |
| [N66](decisions/N66-clear-all-non-persisting.md)          | `clearAll` in the hostings that do not persist                                   | A dedicated-worker or in-process client's `clearAll` also empties the database, with one clear-only call                                  |
| [N67](decisions/N67-npm-package-name.md)                  | npm package name                                                                 | `@anishbenji/tscache`, public, under the author's npm user scope                                                                          |
| [N68](decisions/N68-field-values.md)                      | Field values a put accepts                                                       | Only values the field can hold; anything else rejects the whole batch with `PutError` `'field-mismatch'`                                  |
| [N69](decisions/N69-snapshot-coverage-watermark.md)       | A snapshot's coverage lies below its own watermark                               | A snapshot whose `finalizedUntil` is set and whose `coverage` reaches a slot at or after `slotAtOrAfter(finalizedUntil)` is malformed     |
| [N70](decisions/N70-failed-put-runs.md)                   | What a failed put may leave behind                                               | A put that fails part-way has applied an ascending prefix of its write runs, each run whole, and nothing of the rest                      |
| [N71](decisions/N71-change-event-notify-only.md)          | What a change event carries                                                      | Notify-only: `cacheChanged` names ranges, never values                                                                                    |
| [N72](decisions/N72-change-event-lists.md)                | How precise a change event is                                                    | Three fields: `written` and `removed` range lists, and `cleared`                                                                          |
| [N73](decisions/N73-change-event-per-call.md)             | When changes are reported                                                        | Once per mutating call, synchronously, before the call's response                                                                         |
| [N74](decisions/N74-change-subscriptions.md)              | How the worker knows who listens                                                 | Two ops, `subscribe` and `unsubscribe`; `cacheChanged` goes to subscribed connections only                                                |
| [N75](decisions/N75-writer-hears-own-change.md)           | Whether the writing tab hears its own change                                     | Yes: every subscriber hears every change, the writer's own connection included, with `requestId`                                          |
| [N76](decisions/N76-volatile-writes-reported.md)          | Whether writes in the volatile region are reported                               | Yes: `written` lists every slot the call touched, provisional ones included                                                               |
| [N77](decisions/N77-hydrate-change-event.md)              | Whether `hydrate` sends a change event                                           | Yes, for its applied parts and the coverage its first watermark withdraws; still no other event                                           |
| [N78](decisions/N78-clear-change-event.md)                | How a clear is reported to readers                                               | `cacheChanged { cleared: true }` as well as `cacheCleared`                                                                                |
| [N79](decisions/N79-hello-features.md)                    | How the change events are versioned                                              | Additive: `PROTOCOL_VERSION` stays 1, and the hello gains an optional `features: string[]`                                                |
| [N80](decisions/N80-missing-change-feature.md)            | Subscribing against a worker without the feature                                 | Nothing happens: the listener is never called, `client.features` reports the gap, a development build warns once                          |
| [N81](decisions/N81-engine-internal-observer.md)          | Whether the change event is part of the engine's public surface                  | No: the engine reports changes to an internal observer, and the RPC server builds the event                                               |
| [N82](decisions/N82-removed-is-withdrawn-coverage.md)     | What a removed range reports                                                     | The coverage actually withdrawn, never slots that were not covered                                                                        |
| [N83](decisions/N83-no-view-helper.md)                    | Whether the library ships a view helper                                          | No: the library ships the event and the read rule; the integrations own the view logic                                                    |
| [N84](decisions/N84-reading-after-a-change.md)            | Reading after a change event                                                     | Written something: re-read with `cacheOnly`; wrote nothing and cleared or removed overlapping coverage: fetching `get`; otherwise nothing |
| [N85](decisions/N85-effect-adoption.md)                   | Effect is not adopted                                                            | Effect (`effect`, `@effect/*`) is not adopted in this repository, in any layer, and no pilot is run                                       |
| [N86](decisions/N86-memory-budget.md)                     | Whether tscache bounds the memory its caches hold                                | A byte budget with eviction, and a stats call                                                                                             |
| [N87](decisions/N87-budget-per-engine.md)                 | What a memory budget bounds                                                      | One budget per engine, shared by every cache of it                                                                                        |
| [N88](decisions/N88-first-budget-wins.md)                 | Which budget holds when clients disagree                                         | The first budget an engine receives holds for its life                                                                                    |
| [N89](decisions/N89-no-default-budget.md)                 | Whether there is a default memory budget                                         | None: nothing is evicted unless a budget is set; the guide recommends one                                                                 |
| [N90](decisions/N90-counted-bytes.md)                     | What the budget counts                                                           | The bytes the segments' typed arrays have allocated, spare capacity included                                                              |
| [N91](decisions/N91-page-eviction-unit.md)                | What is evicted                                                                  | A page: every segment on it, never part of a segment                                                                                      |
| [N92](decisions/N92-least-recently-used.md)               | Which pages go first, and what counts as a use                                   | Least recently used; reads and writes of points are uses, `restore` included                                                              |
| [N93](decisions/N93-volatile-pages-pinned.md)             | Whether the volatile region can be evicted                                       | No: a page holding a provisional point is pinned                                                                                          |
| [N94](decisions/N94-pending-get-pinned.md)                | Whether a pending orchestrated get's pages can be evicted                        | No: its request and one slot on each side are pinned from its first round to its read                                                     |
| [N95](decisions/N95-eviction-deletes-record.md)           | What eviction does to a persisted page's record                                  | The next flush deletes it, relaxed; it is not a removal                                                                                   |
| [N96](decisions/N96-whole-page-coverage.md)               | How much coverage an eviction withdraws                                          | The page's whole slot range                                                                                                               |
| [N97](decisions/N97-soft-budget.md)                       | Whether the budget may be exceeded                                               | Soft: pinned pages may hold the engine above it; reported, and evicted at their release                                                   |
| [N98](decisions/N98-memory-stats-call.md)                 | How memory is reported                                                           | A `memoryStats()` call, no event                                                                                                          |
| [N99](decisions/N99-evicted-list.md)                      | How `cacheChanged` reports an eviction                                           | A separate `evicted` list that needs no re-read                                                                                           |
| [N100](decisions/N100-engine-budget.md)                   | Whether `./engine` takes a budget too                                            | Yes: `new Engine({ memoryBudget })` and `engine.memoryStats()`                                                                            |
| [N101](decisions/N101-budget-ops.md)                      | How the protocol carries the budget and the stats                                | Two additive ops; `PROTOCOL_VERSION` stays 1; announced in `hello.features`                                                               |
| [N102](decisions/N102-own-writes-unprotected.md)          | Whether a call's own writes are protected from its own enforcement               | No: they are the most recent, so they go last, within the same call                                                                       |
| [N103](decisions/N103-budget-before-caches.md)            | A budget for an engine that already holds a cache                                | Nothing: only an engine that holds no cache takes a budget                                                                                |
| [N104](decisions/N104-evicted-coverage-index.md)          | How a later removal over an evicted range reaches a view                         | With a budget, each cache keeps the coverage it evicted, and a removal reports its part of it                                             |
| [N105](decisions/N105-coverage-only-pages.md)             | Whether pages that hold coverage and no point are bounded                        | Not now: they count 0 bytes, are never evicted, and keep their small records                                                              |
| [N106](decisions/N106-calendar-approach.md)               | How data on a calendar is cached                                                 | Built-in calendar grids, by unit and IANA time zone                                                                                       |
| [N107](decisions/N107-calendar-units.md)                  | Which calendar units exist                                                       | Day, week, month, quarter and year                                                                                                        |
| [N108](decisions/N108-zone-rules-source.md)               | Where time-zone rules come from                                                  | The runtime's `Intl`; nothing is bundled                                                                                                  |
| [N109](decisions/N109-calendar-in-interval.md)            | Where the calendar goes in the config                                            | In `interval`: `number \| CalendarInterval`; no `alignmentOffset` with a calendar                                                         |
| [N110](decisions/N110-weekends-holidays.md)               | How weekends and holidays are modelled                                           | Every calendar day is a slot; a day without a session is an empty slot                                                                    |
| [N111](decisions/N111-skipped-repeated-local-time.md)     | A slot start whose local time is skipped or repeated                             | As `Temporal`'s `"compatible"`: after the shift, or the earlier instant                                                                   |
| [N112](decisions/N112-zone-compared-as-written.md)        | How a zone is compared                                                           | As written, after checking that the runtime resolves it                                                                                   |
| [N113](decisions/N113-anchor-slot-indices.md)             | What a reader checks against differing zone data                                 | The slot index of each anchor, within a budget of 524,288 offset lookups                                                                  |
| [N114](decisions/N114-format-2.md)                        | How snapshots, payloads and records name a calendar grid                         | `format: 2`, for calendar caches only; fixed caches keep `format: 1`                                                                      |
| [N115](decisions/N115-fetch-request-grid.md)              | How the fetch request names the grid                                             | As the config does: `interval` is a number or the resolved calendar interval                                                              |
| [N116](decisions/N116-grid-entry.md)                      | How the page does grid arithmetic                                                | A new entry, `@anishbenji/tscache/grid`                                                                                                   |
| [N117](decisions/N117-calendar-domain.md)                 | The supported domain of a calendar grid                                          | The slots whose first local date lies in the years 1 to 9999                                                                              |
| [N118](decisions/N118-calendar-code-in-grid.md)           | Where the calendar code lives                                                    | In `grid.ts`, beside the fixed-grid functions                                                                                             |
| [N119](decisions/N119-calendar-grid-feature.md)           | How a page learns that its worker lacks calendar grids                           | `'calendar-grid'` in `hello.features`; the client refuses the config itself                                                               |
| [N120](decisions/N120-no-sub-day-units.md)                | Whether sub-day units in a zone are supported                                    | Not now                                                                                                                                   |
| [N121](decisions/N121-recipes-after-calendar.md)          | What happens to the fixed-grid recipes                                           | The daily-DST and monthly recipes give way to the calendar grid; weekly (UTC) and jitter stay                                             |
| [N122](decisions/N122-calendar-release.md)                | How the calendar grid ships                                                      | In 0.3.0, together with the memory budgets (M3) and deploy skew (M5) (amended 2026-11-21)                                                 |
| [N123](decisions/N123-skipped-local-date.md)              | The start of a day slot whose local date the zone skipped                        | One millisecond before the next slot's start                                                                                              |
| [N124](decisions/N124-slot-start-tables.md)               | How slot starts in a zone are kept between conversions                           | Tables of 512 starts per descriptor, filled only when more than half is needed, 256 per engine                                            |
| [N125](decisions/N125-worker-generation-name.md)          | How a SharedWorker's identity is chosen                                          | A `name` from the page's generation key                                                                                                   |
| [N126](decisions/N126-generation-key.md)                  | What is in the generation key                                                    | `LIB_VERSION` and the fetcher module string                                                                                               |
| [N127](decisions/N127-workers-channel.md)                 | How workers of different generations find each other                             | A `BroadcastChannel`, `tscache-workers`, that every SharedWorker opens                                                                    |
| [N128](decisions/N128-generation-rank.md)                 | Which generation is current                                                      | The higher library version, then the later start, then the greater id                                                                     |
| [N129](decisions/N129-superseded-stops-persisting.md)     | What a superseded worker does with the database                                  | It stops persisting data for its life; its per-cache removals still try to delete strictly; `clearAll` still empties the disk             |
| [N130](decisions/N130-superseded-for-life.md)             | Whether a superseded worker can become current again                             | No, for its life                                                                                                                          |
| [N131](decisions/N131-superseded-stop-reason.md)          | How the superseded stop is reported                                              | A new `persistStopped` reason, `'superseded'`                                                                                             |
| [N132](decisions/N132-superseded-event.md)                | What the application is told of a newer generation                               | A client-scoped event, `superseded { lib }`, and a `client.superseded` property                                                           |
| [N133](decisions/N133-superseded-side-only.md)            | Who is told of a deploy skew                                                     | Only the tabs of the superseded worker                                                                                                    |
| [N134](decisions/N134-no-automatic-reload.md)             | Whether the library reloads a superseded tab                                     | Never; the guide recommends a prompt                                                                                                      |
| [N135](decisions/N135-clear-all-relay.md)                 | Whether `clearAll` reaches other workers                                         | Yes, by a relay on the workers' channel; a persister loads nothing after a `clearAll` (step 152)                                          |
| [N136](decisions/N136-hello-lib-warning.md)               | What the client does with `hello.lib`                                            | It warns once in a development build when the worker's library version is not its own                                                     |
| [N137](decisions/N137-skew-rejections-unchanged.md)       | What changes for a protocol mismatch or a fetcher conflict at connect            | Nothing: both still reject (N25, N30); only the guide's advice changes                                                                    |
| [N138](decisions/N138-per-tab-hostings-not-superseded.md) | Whether the dedicated-worker and in-process hostings take part beyond `clearAll` | No                                                                                                                                        |
| [N139](decisions/N139-m5-own-release.md)                  | Which release carries the deploy-skew design                                     | 0.3.0, together with the memory budgets (M3) and the calendar grid (M4) (amended 2026-11-21)                                              |
| [N140](decisions/N140-same-generation.md)                 | What happens when pages of one deploy pass different keys                        | They are one generation: neither supersedes the other                                                                                     |
| [N141](decisions/N141-fetcher-conflict-code.md)           | How the refusal of a second fetcher module is identified                         | By a code: `ConfigError.code` is `'fetcher-conflict'`                                                                                     |
| [N142](decisions/N142-auth-on-join.md)                    | What a tab joining while auth is invalid hears; whether a join may restore auth  | A join never restores auth; while auth is invalid the joining tab is sent the current `authInvalid` once after its `init-ok`              |

## 9. What happens after sign-off

Implementation follows the starter §11 commit plan (① scaffolding → ⑭ docs), each step green under `bun run ci`, hybrid TDD (strict test-first for `coverage`/`segment`/`engine`; pragmatic for scaffolding, RPC wiring, examples). Documentation debts (starter §8) ship with their related steps; this document seeds `docs/` and is updated only through review.
