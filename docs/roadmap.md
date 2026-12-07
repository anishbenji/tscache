# Roadmap

Work deliberately left out of v1, with design sketches where a design exists. A sketch records the
direction and the constraints the v1 design already protects; each still needs its decision points
settled with the user before it is built, as every step of the commit plan did.

## Reference clients (requested 2026-10-22)

Three reference clients that show how to use tscache in an application, one each for **vanilla
JavaScript**, **React** and **Solid**. Each covers the whole client lifecycle: connect once, replace the
client on `workerLost`, dispose on teardown; read with `get` and render coverage and misses; `put` pushed
data; refresh credentials through `authInvalid` and `updateAuth`; and hydrate from a server render. The
bar is the one the examples set, raised to reference quality: best practices for each platform, high
performance, idiomatic code, and clean, clear code a reader can copy as it stands.

**Shape (user decision, 2026-10-22): tested source to copy, not packages.** They grow out of the step ⑭
integration snippets (`integrations/`), whose framework-neutral core (`integrations/shared/`) already
holds the lifecycle and the hydration, and add what a snippet leaves out: the auth refresh, pushed data,
a chart, and tests that run each one. Nothing is published, so the one-package rule (starter §5) is
untouched and no adapter API needs versioning; the library's framework surface (lifecycle, then
promise to reactivity) is small enough for an application to own. Subpath adapters with optional peers
(`@anishbenji/tscache/react`, `@anishbenji/tscache/solid`) stay possible later if copying proves a burden.

**Decisions (user, 2026-10-26).** They live in a `reference/` workspace of their own, next to the
examples rather than in place of them. Each draws with both Lightweight Charts and uPlot behind one
small chart interface, switched on the page. Each has a client-only page and a server-rendered one,
vanilla included. Pushed bars come over Server-Sent Events, held by one tab per browser elected with a
Web Lock; WebSocket and polling variants of the feed follow the three clients (step 20: a menu and
`?feed=` choose the feed for every tab of the origin; polling is a fetching cache read of the newest
bars, with no push endpoint). They land one pull
request each: vanilla first, carrying the shared pieces, then React, then Solid. The vanilla client
landed in step 17, the React client in step 18 and the Solid client in step 19
(`reference/README.md`).

## Performance measurement and gate (requested 2026-10-26)

Benchmarks and a regression gate, designed by three independent proposals that critiqued each other
and settled their differences with experiments; method and reasoning in `docs/benchmarking.md`.

- **Landed:** exact budgets that gate every pull request in `bun run ci`:
  - compressed bytes per package entry;
  - memory per cached bar;
  - fetches per scroll-back;
  - messages and moved bytes per read through the port;
  - segments a read looks at;
  - reallocations while a segment grows.

  Hot-path timings compare each pull request with a rebuild of its base in one job, in Chromium (V8)
  and Bun (JSC), paired and interleaved, with an A/A control and a fresh-process confirmation. In
  Bun, the eight cases listed in `packages/tscache/bench/gated.json` block: a confirmed regression
  in one of them fails the required `bench` check unless a `Perf-Accepted` trailer allows it. Every
  other case, and all of Chromium, reports only (`docs/benchmarking.md`, "The gate"). Chromium
  end-to-end scenarios (a new tab's first read, a read through a SharedWorker, two tabs sharing a
  fetch) are paired the same way and report only; a smoke run in `bun run ci` fails on a wrong
  result or an extra fetch.
- **Done:**
  1. Calibration on GitHub's runner (`bench-calibrate.yml`): a case gates in a runtime once it
     fired in none of 20 same-revision runs and caught at least 90 % of runs with a 25 % slowdown
     injected. The calibrations before chore 43 kept timing report-only; the recalibration after
     the engine optimisations (chore 43) gated the eight Bun cases. Chromium stayed report-only after
     the confirming calibration (chore 45), and `read-year` in Bun after both
     (`docs/benchmarking.md`, calibration log).
  2. Step 22: a fast path in `DenseSegment.slice` for fully present spans (`read-viewport`
     about 6.7 times faster in Bun and 1.7 times in Chromium; `docs/benchmarking.md`).

## Design sketch: IndexedDB persistence

**Specified in `docs/architecture.md` §4.10 (step 38, decisions N45–N61); where this sketch and §4.10
differ, §4.10 governs.** The main differences: only the SharedWorker hosting persists (N52, user
decision of 2026-10-31); coverage is stored in each page record rather than in the cache record (N55);
and removals are written at once rather than debounced (N58). It shipped as slice (a), records, loading
and write-behind in the SharedWorker, then slice (c), the quota stop and the worker's extended lifetime
(step 57).

**Goal.** A reload or a new tab starts from what an earlier session fetched. Immutable history, the
primary use (N11), is then fetched once per device rather than once per session.

**The unit stored is the page.** Segments never cross a multiple of `segmentSlotCap` (N15), so a page
(slot index divided by the cap) is a stable key while the segments inside it split and merge. One record
per `[cacheId, page]` holds the page's segment payloads in the §3.4 format, unchanged: the "one format,
three uses" invariant is what makes this cheap. A page that is covered but holds no point is stored as a
record with no segments, so a confirmed gap survives a reload. One record per cache holds the resolved
config, the dataset `version`, the watermark, the coverage and the payload `format`.

**Write-behind only.** A merge marks its pages dirty; a flush writes the dirty pages and the cache record
in one IndexedDB transaction, so coverage and data on disk always agree. Flushes are debounced (about a
second of quiet). A worker sees no `pagehide`; the client's dispose message on `pagehide` (§4.8) is the
trigger for a final flush when the last tab leaves. A crash loses at most the debounce window, which is
harmless: what was not written is not covered on disk either.

**The volatile region stays in memory.** Only points below `finalizedUntil` are written; coverage never
includes the volatile region anyway. After a reload the provisional tail is fetched again, as it would be
in a running session.

**Loading reconciles coverage with what is present.** A cache record whose `format` is unknown, whose
structural config differs (the N20 fields) or whose `version` differs from the configured one is
discarded with its pages. Otherwise the coverage is loaded, and any covered range whose page record is
missing (an interrupted write, a partial clear) is subtracted from it, so a lost page reads as uncached,
never as a confirmed gap. Browsers evict best-effort storage for a whole origin at once, which the same
rule handles.

**One writer per origin.** In a SharedWorker one engine owns the database, and only that hosting
persists. With dedicated workers (Chrome on Android before 148, pinned dedicated modes) and in-process
clients each tab has its own engine, and one tab's flush would replace pages another tab had written;
those hostings do not persist until combining several engines' records is designed (§4.10.10).

**Clearing.** `clear`, `clearAll` and a version-mismatch clear delete the cache's records in the next
flush; `invalidate` reaches disk through the cache record's coverage. Logging out on a shared device is a
`clearAll`, which therefore also empties the disk.

**Decision points to settle before building.** Opt-in per cache (`CacheConfig.persist`, a structural
field under N20, so per-user caches can stay in memory) or per client; loading every page when a cache
opens or pages lazily on first read (lazy keeps start-up flat but puts an asynchronous step inside the
read path); what happens when the quota is exceeded (proposed: stop persisting that cache and emit an
event); whether to request `navigator.storage.persist()`. The snapshot API, built in step ⑮, was designed
with this sketch: its envelope is the cache record above and its segments the page content (architecture
§2.8, N34).

## Design sketch: subscriptions (dirty notifications)

**Specified in `docs/architecture.md` §2.7 (decisions N71–N84, user decision 65 of 2026-11-16) and
built in step 114; where this sketch and the architecture differ, the architecture governs.** The
proposal [`docs/design/m7-change-events.md`](design/m7-change-events.md) (step 92, finding M7) records
the alternatives. It keeps this sketch's notify-only,
cache-scoped event and changes three things: one event per mutating call rather than per macrotask; the
payload separates written ranges from withdrawn coverage; and a reader re-reads a written range with
`cacheOnly`, because a fetching re-read on every event loops wherever a cache has a volatile region.

A cache-scoped event, `cacheChanged { cacheId, range }`, emitted after any merge, invalidation or clear
with the range it touched. It carries no data: every tab would otherwise receive a copy of every merge.
A consumer whose shown range overlaps calls `get` again, and the in-flight dedup keeps the fan-out to one
fetch. Changes are coalesced per cache and macrotask. The event fits the cache scope of §2.7 unchanged,
and an integration's series would subscribe for live charts across tabs without polling.

## Design sketch: eviction and memory limits

**Specified in `docs/architecture.md` §2.9 (decisions N86–N105, user decision 67 of 2026-11-16) and
built in step 121; where this sketch and the architecture differ, the architecture governs.** The
proposal [`docs/design/m3-memory.md`](design/m3-memory.md) (step 98, finding M3) records the
alternatives. It keeps this sketch's engine-wide byte budget, page granularity, least-recently-used
order and coverage subtraction, and adds three things: pages a pending `get` or the volatile region
needs are never evicted; until lazy loading and a disk budget exist, an evicted page leaves the disk
too, so the disk and the next load stay bounded by the budget in segment bytes; and an eviction is
reported apart from a removal, so readers do not refetch what they already show.

A byte budget per worker, enforced by evicting least-recently-read pages. The invariant that makes it
safe: evicting a page subtracts the page's extent from coverage. Otherwise its points would read as a
confirmed gap that is never refetched, the one way eviction could corrupt answers. With persistence, an
evicted page stays on disk and is loaded again on demand, which needs the lazy loading path above.

## Design sketch: deploy skew

**Specified in `docs/architecture.md` §2.7, §4.7–§4.8 and §4.10.6–§4.10.8 (decisions N125–N141, user
decision 71 of 2026-11-16) and built in step 135; where this sketch and the architecture differ, the
architecture governs.** The proposal [`docs/design/m5-deploy-skew.md`](design/m5-deploy-skew.md) (step
100, finding M5) records the alternatives. It names each SharedWorker by its
generation (the tscache version and the fetcher module), so a deploy that changes what the worker
runs starts a worker of its own instead of being refused by the running one; lets the workers of
different generations find each other over a `BroadcastChannel`; has the older one stop writing the
database and tell its tabs with a `superseded` event; and lets a `clearAll` reach every worker. It adds
no message to the handshake and keeps the protocol at version 1.

Before step 135 a protocol mismatch rejected `createClient`, a fetcher whose URL changed was refused by
the running worker, and a worker whose URL changed ran beside the old one, unreported, both writing the
origin's database (architecture §4.10.7, N52).

## Design sketch: calendar grid

**Specified in `docs/architecture.md` (§2.2, §2.8, §2.10, §4.1; decisions N106–N124) and built in step
129, from the proposal [`docs/design/calendar-grid.md`](design/calendar-grid.md) (step 118, finding
M4), whose rows the user decided on 2026-11-21 (decision 83).** It adds built-in calendar intervals to the
config: one slot per day, week, month, quarter or year, starting at a local time in an IANA zone, with
the zone rules taken from the runtime's `Intl` and nothing bundled. Inside the engine the range
arithmetic changes in `grid.ts` alone, since coverage, segments and pages run on slot indices; the
config, the payload, the snapshot and its JSON form, the cache record and the fetch request change
where they name the grid. Snapshots, payloads and records of a calendar cache gain a second format,
while those of a fixed cache stay byte for byte as they are.

Zone data differs between runtimes, so a record written under one can be read under another. In the
design as decided a record stores the slot index of each instant that names a slot, and a reader whose
zone data places one elsewhere refuses the record and fetches again (N113); an exact check of every slot
stays specified in the proposal, unbuilt, for a later decision if an application needs it (row G8).

The calendar grid shipped in 0.3.0 (step 129). Before it the grid was fixed milliseconds only (N9), so
daily bars stamped at a session open in a daylight-saving zone were rejected as `'misaligned'` for half
the year, and weekly and monthly bars relied on recipes (decision 32 A, step 71): dates at 00:00 UTC,
and months as ordinals.

## Deferred features (starter §10)

- Aggregation and resampling across intervals, likely with user-defined rules per dataset. Today a series
  at 1 m and at 1 h are two caches.
- `ColumnarSegment` for sparse data (explicit timestamps, no mask), and a third segment layout for
  irregular timestamps. The payload's `layout` field already admits them.
- SharedArrayBuffer as an opt-in (it needs COOP/COEP headers).
- Per-field presence masks, so integer fields can represent a missing value; the self-describing payload
  leaves room for them.
- An elected auth handler, design (c) in architecture §6.2.
- Node `worker_threads` hosting.

## Deferred decisions (architecture §8)

- **N28.** A heartbeat so the SharedWorker can drop a tab that died without `pagehide`, if real tab churn
  shows the bounded leak matters.

N31, subtracting in-flight ranges from new fetch requests, left this list at step 44: it is designed in
architecture §4.9.1 (rows N31, N62–N65).

## Decided at the post-build architecture review

The review held on 2026-10-23 (agenda: `docs/architecture-review.md`) decided these items; the decisions
are rows N34–N44 in `docs/architecture.md` §8.

- A snapshot API over the segment payload (§3.4) that carries the dataset version and watermark, so SSR
  hydration is exact and a seed can no longer outlive a restatement (`docs/reviews/step-13.md`, ⑬b),
  applied in one engine step only where the browser's cache covers nothing, so another tab's fetch
  cannot land between the check and the put (`docs/reviews/step-14.md`, R2-2). N34–N39; built in
  step ⑮ (`get(range, { snapshot: true })`, `CacheHandle.hydrate`, `encodeSnapshot`/`decodeSnapshot`).
- A `@anishbenji/tscache/vite` entry exporting the fetcher-URL plugin, with file URLs for server builds. The SSR page
  plugin stays in the examples. N40–N41; built in step ⑯ (`import { fetcherUrl } from "@anishbenji/tscache/vite"`).
- DC-1 and DC-2 from step ⑫ (`docs/reviews/step-12.md`): the refresh snippet's assumption that a refresh
  issues a new access token, and the two ways a client can stop being served that N32 does not detect,
  are documented as assumptions (N42–N44), not changed.
