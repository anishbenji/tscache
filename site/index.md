# What tscache is

tscache caches timestamp-aligned time series in the browser: candles, metrics, sensor readings, event
counts. It is built for a chart that scrolls through history and follows a live tail, in several tabs at
once.

- **One cache for every tab.** The cache runs in a `SharedWorker`, so every same-origin tab reads the same
  data. Where there is no `SharedWorker` (Samsung Internet, Chrome for Android before 148), it falls back to a dedicated `Worker`,
  then to the page itself; those give each tab a cache of its own, shared with no other tab.
- **The worker fetches.** You give it a fetcher module, and a `get` fetches only the ranges its cache
  neither holds nor already has in flight, widened by one interval where a miss meets cached data so the
  series joins up (that edge point is fetched again). Under the SharedWorker, concurrent reads of a range from
  several tabs wait on one fetch, and finalized history one tab fetched is not fetched again by
  another. Points at or after the `finalizedUntil` watermark are provisional: every read that includes
  them fetches them again.
- **Known gaps are first-class.** The cache records what it _knows_ (coverage) separately from the points
  that _exist_. A weekend without candles, or an hour a sensor was offline, is a confirmed gap: it is
  never fetched again, and it is not confused with "not loaded yet".
- **Columns, not objects.** A read returns one typed array per field, which chart libraries take as they
  are, and moves them from the worker to the page without copying.
- **Honest freshness.** A watermark marks the provisional tail that is always fetched again; a dataset
  version clears the cache when the backend says history changed; `invalidate` forgets a range on your
  own clock. There is no TTL.

<figure class="demo-video">
  <video autoplay muted loop playsinline controls width="960" height="600" aria-describedby="demo-sharing" style="width: 100%; height: auto">
    <source src="/media/multi-tab-sharing.webm" type="video/webm" />
    <source src="/media/multi-tab-sharing.mp4" type="video/mp4" />
  </video>
  <figcaption id="demo-sharing">Two tabs of one origin. Tab 1 opens with an empty cache, and its SharedWorker fetches the history in one fetch; when its live feed opens, one more fetch reads the newest bars. Tab 2 opens on the same SharedWorker and draws the same chart at once from the shared cache; the backend serves it only the newest bars, the one forming now and the one that just closed. Recorded headless with Playwright from the demo hub's vanilla reference client; the counters above the page are its mock backend's. The two tabs are two frames of one page, which share the SharedWorker as two tabs do.</figcaption>
</figure>

## A first look

<<< @/snippets/getting-started.ts#cache{ts}

<<< @/snippets/getting-started.ts#get{ts}

[Getting started](/guide/getting-started) sets up the worker and the fetcher;
[Coverage and gaps](/concepts/coverage) explains the result.

## What it leaves out

Version 1 has no aggregation or resampling (a series at one minute and at one hour are two caches), and
no irregular timestamps. Change events (`cacheChanged`) arrived in 0.2.0
([Change events](/concepts/events#change-events)). Memory has no default limit; since 0.3.0 an
opt-in memory budget evicts the least recently used pages above it, and
`memoryStats()` reports what the caches hold ([Memory](/guides/patterns#memory)). The [roadmap](https://github.com/anishbenji/tscache/blob/main/docs/roadmap.md) lists what is planned.

### Known limits

The limits of 0.3.0 that an application has to design around:

- **Memory is bounded only by a budget you set.** Without `memoryBudget` nothing bounds it: a cache
  keeps everything it was asked for until its worker ends, and a SharedWorker runs while any tab of the
  origin uses it. A year of one-minute OHLCV bars is about 21 MB per series. `memoryBudget` bounds it
  by evicting the least recently used pages, softly and counting only the cached points' bytes: pages a pending
  `get` is reading or that hold a provisional bar are never evicted and can keep it above the budget; `memoryStats()` reports it; there is no default
  budget, and evicted history is fetched again rather than reloaded from the disk.
  [Memory](/guides/patterns#memory) says how to keep it in check.
- **A deploy can leave tabs on two versions.** Each deploy that changes the worker URL, the tscache
  version or the fetcher module has a SharedWorker of its own; of two workers of different generations
  the lower-ranked one (the lower tscache version, else the one that started earlier) stops persisting and
  its tabs hear `superseded`, but keep running their own code until they reload, and a logout's
  `clearAll` reaches every worker of 0.3.0 or later, within the
  [logout limits](/guides/persistence#sensitive-data-and-logout). A worker of 0.2.0 or earlier takes no
  part, workers that differ only in having a fetcher, or in the string that names one module, are one generation
  (neither is superseded and both persist), a fetcher changed behind an unchanged URL is not seen, and a stale worker script still rejects
  `createClient` with `ProtocolMismatchError` when its protocol version differs; a script of another
  tscache version alone connects, with a development warning.
  [Stale scripts after a deploy](/guides/workers#stale-scripts-after-a-deploy) has the details.
- **Change events reach other tabs only through a SharedWorker.** Since 0.2.0 `cacheChanged` tells a
  view where a read's result may have changed ([Change events](/concepts/events#change-events)). With a
  dedicated worker or in-process, each tab has a cache of its own and hears only its own changes:
  another tab's data must still be sent to it
  ([Redrawing when the cache changes](/guides/live-feeds#redrawing-when-the-cache-changes)).

## Status

tscache is at 0.x and follows semantic versioning within it: a minor release may break the API, a
patch release never does. Pin a minor range (`~0.3.0`) to take fixes without breaking changes. The
design is recorded in the
[architecture document](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md); [Architecture for contributors](/contributing)
summarises it.
