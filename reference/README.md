# Reference clients

Complete applications built on tscache, written to be copied: one each for vanilla JavaScript,
React and Solid (`docs/roadmap.md`, "Reference clients"). Each one charts one-minute candles of a
market that trades around the clock, live, and shows the whole client lifecycle. Nothing here is
published. The integration snippets (`integrations/`) show the smallest wiring for six frameworks;
these clients add what an application needs on top of it.

| Folder     | Status                                                 |
| ---------- | ------------------------------------------------------ |
| `shared/`  | What every client uses, whatever its framework (below) |
| `vanilla/` | Done                                                   |
| `react/`   | Done                                                   |
| `solid/`   | Done                                                   |

## How they are built

Every client is the same page. What the page does lives once, in `shared/src/session.ts`: the
session owns the connection, the reads, the live feed and the credential refresh, and holds the
page's state as one immutable object, replaced on each change. A client only binds that state to
its framework and draws the chart:

| Client     | Binds the session's state with                                    | Draws the chart in                                                                 |
| ---------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `vanilla/` | a subscription that writes it into the markup                     | the page's own functions                                                           |
| `react/`   | `useSyncExternalStore` (`react/src/session.ts`)                   | effects on a ref'd element (`Chart.tsx`)                                           |
| `solid/`   | one signal the session's changes replace (`solid/src/session.ts`) | effects on a ref'd element, after an async memo of the chart library (`Chart.tsx`) |

The session starts before the framework renders and ends after it tears down, so StrictMode's
doubled effects never start a second one. A server-rendered page starts from `initialState`, which
depends on nothing but the server's read, so the browser's hydration render matches the server's.

## What every client does

- **Connects once** and replaces the client when the worker behind it is lost
  (`connect` from `integrations/shared/connection.ts`).
- **Reads around the screen.** The opening read covers the last six hours and one screen before
  them. Scrolling, after a pause of 150 ms, reads what is then on screen plus a screen on each side,
  and the cache fetches only what it does not hold. Only the latest answer is drawn.
- **Draws with either chart library.** Lightweight Charts and uPlot implement one small interface
  (`shared/src/chart/view.ts`). The page switches between them with a menu or `?chart=uplot`, and
  loads only the library it shows. While the newest bar is on screen, the chart follows the market;
  while the user reads history, it stays put. An answer that differs from the last one only in its
  newest bars, as a live bar does, is drawn by those bars alone where the library can
  (`appendedFrom` in `view.ts`): Lightweight Charts takes them with `series.update()`; uPlot, which
  has no such call, redraws from the cache's arrays as it always does.
- **Takes new bars from a live feed**, one of three, chosen with a menu or `?feed=`; every tab of
  the origin takes the latest choice (`shared/src/feed.ts`):
  - **Server-Sent Events** (`sse`, the default): the backend streams the bar forming now.
  - **WebSocket** (`ws`): the same bars, on a socket that subscribes with the access token. A
    refused token is refreshed under the same lock as a refused fetch, and the socket reconnects;
    unlike an `EventSource`, it reconnects by hand after a drop.
  - **Polling** (`poll`): no push endpoint at all. Every two seconds the feed reads the time since
    its last poll with a normal, fetching read, and the cache fetches only what it lacks there: the
    provisional end, the bar forming now and the one that closed since.

  One tab holds the feed, elected with a Web Lock, and brings each new bar into the cache. The
  election is among the tabs of one worker generation, those that pass the same worker URL and
  fetcher module: a deploy that changes either has a SharedWorker of its own while tabs of the
  old one are open, so it has a feed of its own too (`feedScope` in `shared/src/live.ts`; pass
  `startSession` the same two values as `createClient`). With a SharedWorker every tab hears of it from the cache's `cacheChanged` event and reads it
  back from the cache alone, without a fetch; a tab with a cache of its own (a dedicated worker, or
  in-process) hears of it on a BroadcastChannel and puts it into its own cache
  (`shared/src/live.ts`). When that tab closes, another takes the feed over. Each
  time the feed opens again, after an outage or under another tab, a tab that follows the market
  reads its newest bars with a fetch, which mends what the feed missed: whole bars, or the final
  values of the bar that was forming when it broke.
- **Refreshes credentials once across tabs.** An expired access token reaches every tab as
  `authInvalid`; one tab rotates the tokens under a Web Lock, every tab hands the new token to its
  client, and the reads that came back `auth-pending` are asked again (`shared/src/auth.ts`).
- **Says where each read came from.** The session reads through cache handles instrumented for the
  demo's insights (`@examples/mock-backend/read-insights`), and each client reports its draws, so the
  page shows how many of the drawn bars came from the cache and how many from the network, and the
  read's time to chart. Leave this out when copying a client: it is demo instrumentation.
- **Renders on the server too.** `/ssr` is the same page rendered on the server, which reads with a
  credential of its own; the browser draws the server's read before it connects and starts its cache
  from it, so it fetches only the bar still forming.

## Running one

```sh
bun run build                      # the clients use the built package
bun run --cwd reference/vanilla dev   # or reference/react, reference/solid
```

Open `/` for the client-only page and `/ssr` for the server-rendered one. The mock backend
(`examples/mock-backend`) runs inside the dev server and requires a token, as a real backend would.
`e2e/reference/` drives each client in several tabs, both chart libraries included.

## Copying a client

Take the client's folder, `shared/`, and the parts of `integrations/shared/` it imports
(`connection.ts`, `hydration.ts`, `server.ts`), with `integrations/vanilla/series.ts`, which the
session reads through, and `integrations/shared/changes.ts`, which `series.ts` imports.
Then replace what belongs to the demo:

- the fetcher (`examples/mock-backend/src/fetcher.ts`) with one for your backend
  (`docs/architecture.md` §2.5);
- `shared/src/market.ts` with your series' cache config, and the live feed's URLs;
- `shared/src/auth.ts` with your sign-in and refresh endpoints, or drop it if your backend uses
  cookies, which reach the worker's fetches by themselves;
- the server's credential (`shared/src/server.ts`) with one from the server's environment;
- the dev server's mock backend and server rendering (`mockBackend` and `ssrPage` from
  `@examples/mock-backend/vite`, in the client's `vite.config.ts` and the types its
  `entry-server` imports) with your backend and your own server;
- the demo's insights with nothing, since an application has no counterpart: the `read-insights`
  instrumentation in `shared/src/session.ts` (`createInsights`, `insights.instrument`), each
  client's panel and draw reports (`Insights.tsx` in `react/` and `solid/`, `mountInsights` in
  `vanilla/src/page.ts`, the `insights.drawn` calls), `pageContext` in `shared/src/auth.ts`, and
  the `@import "@examples/mock-backend/insights.css"` at the top of `shared/src/style.css`.

## Limits

- The event stream is unauthenticated: `EventSource` cannot send an authorization header. A real
  feed takes a cookie or a short-lived ticket in its URL, or uses the WebSocket, which presents
  the token in its first message. The mock backend checks that token when the socket subscribes
  only, as many servers do; one that closes sockets when their token expires needs nothing more
  from the page, since a refused reconnect refreshes it.
- A pushed bar at or after the batch's `finalizedUntil` stays provisional, so a read that fetches
  (a scroll that reaches the newest bar) asks the backend for it again. That keeps the cache right
  if a push goes missing.
- All tabs of a browser are assumed to get the same hosting mode, so the feed's holder and its
  readers agree on whether one cache serves them all.
- The feed's scope is the worker URL and the fetcher module. tscache also starts a new SharedWorker
  for another version of the library, which the scope cannot see. With an unhashed worker URL kept
  across a tscache upgrade, and an unchanged fetcher URL, tabs of both versions share one feed but
  not one cache, and a tab on the worker that the holder does not fill shows no live bars until it
  holds the feed. Vite's hashed worker URL avoids that; with a fixed one, put the version in its
  path, or in its query where [no chunk imports the worker file](../site/guides/workers.md#vite).
- Ship the switch from an unscoped feed name (a copy of `shared/src/live.ts` from before
  `feedScope`) to a scoped one together with a new worker (a tscache upgrade, or a changed worker or
  fetcher URL); otherwise old tabs on the same worker keep a second feed into the same cache until
  they close.
- In a page, `feedScope` encodes the worker URL's query in the document's encoding, as the browser
  does for the worker. Called with an explicit `base`, or outside a DOM, it uses `new URL`, which
  encodes the query as UTF-8. The scope is resolved once, when the session starts, from the URL
  string passed: where a Trusted Types default policy rewrites the worker URL, pass `feedScope` the
  URL the policy returns.
- While tabs of two feed scopes are open, the backend serves one feed for each.
- The clients do not listen for the `superseded` event or read `client.superseded`, so a tab of an
  older deploy is not asked to reload. To handle deploys cleanly, see
  [Older tabs are told: `superseded`](../site/guides/workers.md#older-tabs-are-told-superseded).
- With polling, a tab on a cache of its own (a dedicated worker, or in-process) reads each poll's
  span itself, so the backend answers one fetch per such tab per poll; on a SharedWorker it
  answers one per poll.
