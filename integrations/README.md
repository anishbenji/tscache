# Integration snippets

How to wire tscache into an application, one folder per framework, each in a client-only and a
server-rendered variant with hydration (starter §7). They are source to copy, not a package: nothing
here is published. Every snippet type-checks against the built package
(`bun run build && bun run check:integrations`).

tscache couples to a framework in two places only: the client's lifecycle, and the step from a
promise to the framework's reactivity. The lifecycle is the same everywhere, so it lives once in
`shared/`; each framework folder adds the second step in its own idiom.

## The shared core (`shared/`)

- `connection.ts`: `connect(open, seeds?)` connects once, replaces the client when the worker behind it
  is lost (a crashed tab hosting the SharedWorker), and disposes it on teardown. Every client, a
  replacement included, gets the server's seeds: `hydrate` refuses a snapshot of another dataset
  version and never touches what a cache covers (architecture §2.8, N39).
  A snapshot that fails to apply (a malformed or foreign snapshot, a failed write) counts as "not
  seeded" (architecture §2.8): `cache()` still hands out the cache, which fetches instead, and a
  development build warns once per client and cache with the error's name, never its message, which can
  quote the snapshot. A client lost or disposed while its seed applies is not warned about.
  A worker without `hydrate` is not seeded either, silently. Only a seed's cache that cannot be
  opened (a config the worker refuses) rejects that cache's `cache()` calls on that client until a
  replacement client seeds afresh. Each seed is applied at most once per client.
  `open` runs once per client, so it can read the fetcher's current credentials.
- `hydration.ts`: `dehydrate` and `rehydrate` carry a server's read through JSON: its columns (typed
  arrays as base64, so NaN survives), which the hydration render shows, and its snapshot
  (`encodeSnapshot`); `hydrateRead`, which `connection.ts` calls, applies the snapshot with
  `cache.hydrate`, which fills only what the browser's cache does not cover yet, so the browser
  fetches only the rest, such as a provisional tail.
  "Not seeded" above covers a malformed snapshot, not a script element whose text is not JSON (a
  truncated response, say): `readJson(SERVER_READ)` parses the text at once, before `rehydrate`, and
  throws. The SSR examples' `readHydration` parses later, so there such text counts as not seeded.
  The element's id is `tscache-read`. The worker setup guide's snippet (`tscache-snapshot`) and the SSR
  examples (`tscache-hydration`) carry other shapes under their ids, and the three do not interoperate.
- `server.ts`: `serverReader(options)` reads through one in-process client per server process, shared
  by every render. Every visitor reads the same cache: public data only.
- `candles.ts`: the dataset every snippet shows, and the one line of text that stands in for a chart.
- `changes.ts`: `ChangeWatch` follows a cache's `cacheChanged` events for one view and reads the range
  it shows again, at most once per animation frame, by the read rule of architecture §2.7 (N84): from
  the cache alone when the frame's events wrote something, with a fetch when one wrote nothing and
  cleared or withdrew coverage over the view. Each adapter subscribes before it reads, so no change
  is missed. `ViewReads` owns a view's reads in the
  order no adapter may change: a cache-only change waits while the view's fetching read is in
  flight, comes back through the frame only after that read's answer landed, and its answer keeps
  the failure labels (`fetch-failed`, `auth-pending`) of the answer before it (`keepFailures`).
  With a `memoryBudget`, an eviction alone reads nothing (N99). When a later cache-only answer misses
  a part of the view that was evicted, `ViewReads` fetches the range in the next frame, so the gap
  shows only until that fetch lands. It does so at most once until the view next makes a fetching read
  of its own (a new range, a new client, `show()` again), so views that do not fit the budget never
  fetch in a loop: a later eviction then leaves its gap until that read. Misses with another cause,
  such as a new dataset version, or a write that also withdrew the part after its eviction, do not
  lead to that fetch (N84). After a new version cleared the cache, evictions do not lead to it either,
  until the view's next fetching read.
  Adapters only call `read` from their reactivity and apply latest-wins. In React, whose reads start
  while rendering, each client, cache and range a component shows is a view with a `ViewReads` of its
  own, which reads again only while the component shows it (`react/series.tsx`).

## The frameworks

| Folder     | Adapter                             | Promise to reactivity                                     | Server's read reaches the browser as |
| ---------- | ----------------------------------- | --------------------------------------------------------- | ------------------------------------ |
| `vanilla/` | `series(connection, options)`       | a request counter: latest wins                            | a JSON script element                |
| `react/`   | `TscacheProvider`, `useSeries`      | `use()` under Suspense, inputs through `useDeferredValue` | a JSON script element                |
| `solid/`   | `createConnection`, `createSeries`  | an async derived signal (Solid 2.0)                       | a JSON script element                |
| `vue/`     | `createTscache` plugin, `useSeries` | `watch` with `onWatcherCleanup` into `shallowRef`s        | a JSON script element                |
| `svelte/`  | `tscacheContext`, `Series`          | `$effect` into `$state.raw`, `createSubscriber`           | a JSON script element, then props    |
| `angular/` | `provideTscache`, `cacheResource`   | `resource()`                                              | `TransferState`                      |

Each framework folder has a README on its idioms and limits. The vanilla snippet is `vanilla/series.ts`
(a series shows the answer for the latest range it was asked for and drops answers a newer range has
overtaken), `client-only.ts`, and `ssr-server.ts` with `ssr-browser.ts`.

## What every snippet keeps

- One connection per app, created where the framework keeps app-lifetime things, disposed with the app.
  A page that simply closes needs no teardown: a client disposes itself on `pagehide`.
- Reads go through `connection.cache(client, config)`, which opens each cache once per client.
- Only the latest range's answer shows, and the previous answer stays on screen while the next loads.
- A read rejected because the worker was lost is not an error; the next client reads again. A
  connection that failed, or a read that failed on a live client, is surfaced the framework's way.
- Typed arrays are never made deeply reactive or copied.
- A view follows its cache: a change over its range, from this tab or another tab of a SharedWorker,
  reads the range again (`shared/changes.ts`), at most once per frame and never in a loop.
- A server-rendered page's hydration render shows the server's read, so it matches the server's markup;
  the live answer then replaces it. The server half and the browser half are separate files, so no
  server code reaches the browser bundle. Without the browser half, a page is rendered on the server
  alone.

## Checks and limits

The shared core and the vanilla snippet run under Vitest (`integrations/test/`), and so do the Vue,
Solid and React series adapters, without a DOM: Vue through its custom renderer, Solid's browser
build (its reactive core needs no DOM), React through `react-dom/client` on a stub container (step
114). The other framework snippets are type-checked only in CI; during step ⑭ each was also run in
throwaway probes (the server
half under Node or Bun, the browser half in Chromium) whose results are recorded in
`docs/reviews/step-14.md`. Svelte and Angular templates, and the Svelte component in its README, are
not type-checked.

Limits every variant shares:

- A seed's snapshot carries the dataset version the server's cache held, and `hydrate` applies it
  in one engine call: it refuses a snapshot of another version and fills only what the browser's
  cache does not cover, so another tab's fetch is never replaced (architecture §2.8, N35). A
  dataset without a version gets no such check: if the backend changed covered history after the
  server's read, the seed still carries the old points, as the server's render did.
- `get` takes no abort signal: an overtaken read is dropped, not cancelled, and its fetch still fills
  the cache.
- Reading a range again (after `updateAuth`, say) means asking for it again: the vanilla series reads
  on each `show`, and its `refresh` reads from the cache alone (after a put of pushed data, say), with
  at most the one fetch for evicted bars described above after it. A `refresh` of another range
  waits while a fetching read is in flight, and is read once that read settles. The
  Solid, Vue, Svelte and Angular adapters read again when given a new range object. React's
  `useSeries` compares the range by value, so it reads again only when the range, the cache or the
  client changes; going back to an earlier range is such a change.
  The reference clients (`reference/`) add the credential refresh and pushed data.
