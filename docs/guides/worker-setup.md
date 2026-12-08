# Worker entry setup

`createClient` needs the URL of the worker script, `@anishbenji/tscache/worker`, as your
bundler serves it. The URL is resolved by the browser at runtime, so a bare
package specifier does not work: each bundler has its own way to turn the
package entry into a served file. If the URL is wrong, both worker hostings
fail to start and the client falls back to an in-process engine that no other
tab shares; watch the `modeFallback` event during development.

The worker is an ES module (`{ type: 'module' }`), so the setup must produce a
module worker.

## Vite

```ts
import { createClient } from "@anishbenji/tscache";
// `?worker&url` bundles the module worker and gives its served URL.
import workerUrl from "@anishbenji/tscache/worker?worker&url";

const client = await createClient({ workerUrl });
```

The worker loads its persistence code (the persister and the IndexedDB
adapter) with `import()`, only once a cache with `persist: true` opens or
`clearAll` runs (in a dedicated worker or in-process, at `clearAll` only,
to empty the database). Vite's default worker format, `'iife'`, inlines that code
into the worker file, where it is downloaded with the worker but not run.
With `worker: { format: "es" }` in `vite.config.ts`, it becomes a chunk of
its own that an app persisting nothing never downloads. The `@anishbenji/tscache/vite`
plugin, `fetcherUrl()`, warns once in `vite build` when the format is
`'iife'`; it never changes the format itself. Pass the URL as Vite
gives it: the worker's chunks import the worker file by that URL, so a query
or fragment added to it would load the worker's code a second time.
This repository's benchmarks and tests add a query on purpose, for a fresh
SharedWorker per run (there is one per script URL), and can because nothing
there loads the persistence chunk from a Vite-built worker: the Vite-built
benchmark (`examples/benchmark`) persists no cache and never calls
`clearAll`, and the other suites load the package's own build, whose chunks
never import the worker file. A test of your own that persists a cache in a
Vite-built worker under such a query loads the worker twice.

## webpack 5 (and Rspack)

webpack bundles a worker only when it sees `new Worker(new URL(...))` in your
code; `createClient` creates the worker internally, so that syntax is not
available, and a bare `new URL("@anishbenji/tscache/worker", import.meta.url)` emits the
entry file as a single asset **without** the chunks it imports (the worker
then fails to start and the client falls back to in-process). Serve the whole
`dist/` directory instead, for example with `copy-webpack-plugin`:

```js
// webpack.config.js
import CopyPlugin from "copy-webpack-plugin";
export default {
  plugins: [
    new CopyPlugin({
      patterns: [
        { from: "node_modules/@anishbenji/tscache/dist", to: "vendor/tscache" },
      ],
    }),
  ],
};
```

```ts
const client = await createClient({ workerUrl: "/vendor/tscache/worker.js" });
```

The copied worker files are served as they are, but the library's own code
is still bundled into the application. That includes the in-process hosting,
which loads the fetcher module with a runtime `import()` of the configured
URL (architecture §4.9, N30). The import carries `/* webpackIgnore: true */`
beside `/* @vite-ignore */`, so webpack, Rspack and Turbopack leave it to the
runtime instead of replacing it with a stub that always rejects; without the
hint, `createClient` with a fetcher rejected on the in-process hosting
("fetcher module … failed to load: Cannot find module …"). A probe on
2026-11-10, run by hand against a copy of the built package with the hint
added, verified it with webpack 5.112.2, Rspack 2.3.2 and Next.js 16.4.6
with Turbopack (`next build --webpack` showed the failure; the hinted build
was not run there); the results are recorded in
`docs/reviews/step-69.md`. The repository's own tests build with Vite only;
no test runs webpack, Rspack or Next.js.

## No bundler

Serve `node_modules/@anishbenji/tscache/dist/worker.js` (and the chunks next to it) from
your origin, or copy `dist/` into your static assets, and pass that path:

```ts
const client = await createClient({ workerUrl: "/vendor/tscache/worker.js" });
```

## The fetcher module

`fetcher.module` is a URL too: the worker loads it with `import()` and uses
its default export (`docs/architecture.md` §2.5). Serve it as an ES module
from your origin, with that export intact. A relative URL resolves against
tscache's own file, not the page; that file sits beside the worker script
unless you wrap the worker or re-chunk tscache's code. Pass an absolute URL
or path.

Bound how long each request may take, for example with
`AbortSignal.timeout()` on the fetcher's `fetch`, and throw when the bound
passes. The worker never cancels a fetch, and one fetch serves every `get`
that needs one of its slots, from every tab, so a request that never
settles holds all of them (`docs/architecture.md` §4.9.1, N65). The thrown
error comes back as a `'fetch-failed'` miss, and the next `get` tries again.

With Vite, `?worker&url` does not fit the fetcher: Vite bundles a worker
entry without its exports, so the module loads but has no default export.
`fetcherUrl()` from `@anishbenji/tscache/vite` emits the fetcher as a chunk of its own
instead, with its exports intact, and serves it from source in dev. It needs
Vite 8 (`vite` is an optional peer dependency of tscache):

```ts
// vite.config.ts
import { fetcherUrl } from "@anishbenji/tscache/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [fetcherUrl()] });
```

The fetcher's code must import statically: Vite wraps every bundled
`import()` in its module-preload helper, which reads `document` and, when
the import fails, calls `window.dispatchEvent`; a worker has neither, so the
fetch would throw a `ReferenceError` instead of its own error (an
expired-token error included, which would then never reach the other
tabs). `fetcherUrl()` fails the build when the fetcher, or any code it
reaches, uses `import()`, naming the chunk. `build.modulePreload: false`
does not remove the helper. To keep a lazy import, build the fetcher on
its own (below).

```ts
import { createClient } from "@anishbenji/tscache";
import workerUrl from "@anishbenji/tscache/worker?worker&url";
import fetcherUrl from "./fetcher.ts?fetcher";

const client = await createClient({
  workerUrl,
  fetcher: { module: fetcherUrl },
});
```

For TypeScript, declare the import once:
`declare module "*?fetcher" { const url: string; export default url; }`.

In a build, Vite's default chunk names carry a content hash, so a changed
fetcher is emitted at a new URL, which
starts a new SharedWorker. In `vite dev` the URL is a fixed path
(`/@fs/<path>`, under `base`): after an edit, a reloaded tab joins a
SharedWorker that is still running, with the fetcher it loaded before. In
Chromium that includes the 30 seconds or so the worker outlives its last tab
(`extendedLifetime`). Stop the worker (`chrome://inspect/#workers`), or close
its tabs and wait for it to end, to run the edited fetcher.

Without a bundler, write the fetcher as a plain ES module and import
`AuthInvalidError` from your served copy of `dist/fetcher.js`
(`import { AuthInvalidError } from "/vendor/tscache/fetcher.js"`).

### Building the fetcher on its own

A fetcher that needs `import()`, for example to load a large decoder
only when a fetch needs it, can be built as a separate step and served as
a static file. Use a bundler that keeps the entry's exports and adds no
DOM code to the output. Bun and Vite's library mode both qualify; Vite
adds its preload helper only to an app's own client build. Put the output
where your app serves files as they are, such as Vite's `public/`, and
pass the absolute path it is served at:

```sh
bun build src/fetcher.ts --splitting --format esm --outdir public/fetcher
```

```ts
// vite.fetcher.config.ts, run with `vite build --config vite.fetcher.config.ts`
import { defineConfig } from "vite";

export default defineConfig({
  // The output goes inside public/, so public/ must not be copied into it.
  publicDir: false,
  build: {
    outDir: "public/fetcher",
    // A fixed name: a string gets `.mjs` outside a `"type": "module"` package.
    lib: {
      entry: "src/fetcher.ts",
      formats: ["es"],
      fileName: () => "fetcher.js",
    },
  },
});
```

```ts
const client = await createClient({
  workerUrl,
  // Vite serves public/ under `base`; here `base` is "/" or "/app/".
  fetcher: { module: `${import.meta.env.BASE_URL}fetcher/fetcher.js` },
});
```

This works when `base` is an absolute path. With a relative `base`
(`"./"` or `""`), `BASE_URL` is relative, and no URL built from it at
runtime finds `public/` from every page: the worker resolves it against
its own script, and the page resolves it against its own folder, which
differs for a page in a subfolder. Give the deployed path yourself
instead, for example from an environment variable
(`import.meta.env.VITE_FETCHER_URL`).

Bun's output carries its own preload code, but that code touches
`document` only when it exists, so it runs in a worker. The lazily
imported chunks load relative to the fetcher's URL. The build bundles its
own copy of `AuthInvalidError`, which is fine: the worker recognises the
error by its `code`, not by its class (`docs/architecture.md` §2.5).

The trade-offs:

- The step runs outside your app's build. Rebuild the fetcher when it
  changes (`bun build --watch`, `vite build --watch`); there is no HMR for
  it in dev.
- Your app's aliases, `define` values and plugins do not apply unless you
  repeat them in that build.
- The file name carries no content hash, so give its URL a version that
  changes with its contents: a versioned path, or a query such as
  `?v=3`. tscache starts a new SharedWorker for a new fetcher URL, while
  a worker that is already running keeps the module it loaded from an
  unchanged URL, whatever the file is replaced with
  (`docs/architecture.md` §2.7, Deploy skew).
- This path works with any bundler, or none, since the output is a plain
  ES module.

## Server rendering

A server reads with an in-process client (`mode: 'in-process'`, no
`workerUrl`), which imports the fetcher module in the server's own process.
Two things differ from the browser:

- The module URL must be one the server can `import()`. Vite renders an
  emitted chunk's URL as a path under `base`, which only a browser can load,
  so `fetcherUrl()` gives server code a file URL in a server build instead.
  In dev, server code gets the file's absolute path, which Vite's module
  runner resolves; the plugin adds `@anishbenji/tscache` to `ssr.noExternal`, so
  the library's `import()` of the fetcher goes through that runner rather
  than plain Node.
  Nothing to configure.
- A server has no page origin, so a fetcher that requests relative paths
  needs the backend's origin from its context. The examples' fetcher reads
  `context.origin`; the browser's client omits it.

The server hands its answer to the browser as a snapshot (`docs/architecture.md`
§2.8). Read with `snapshot: true`, and the result carries a `Snapshot` taken
from the same state as its columns. The page carries both: the columns for the
render, and the snapshot for the cache, encoded for JSON:

```ts
// Server: one read gives the page's data and the cache's snapshot.
const { snapshot, ...result } = await cache.get(range, { snapshot: true });
const html = render(result); // your framework's renderer
const json = JSON.stringify(encodeSnapshot(snapshot!)).replaceAll(
  "<",
  "\\u003c",
);
page.head += `<script id="tscache-snapshot" type="application/json">${json}</script>`;

// Browser: before the first live read.
const text = document.getElementById("tscache-snapshot")!.textContent!;
const { applied, skipped } = await cache.hydrate(
  decodeSnapshot(JSON.parse(text)),
);
```

`hydrate` writes only where the browser's cache neither covers anything nor
holds a provisional point, in one call inside the worker, so another tab's
newer fetch is never replaced. A snapshot of another dataset version is
refused (`skipped: 'version-mismatch'`), and the snapshot's own provisional
tail is left for the browser to fetch. The snapshot stays usable after
`hydrate`, so the client that replaces a lost one can be seeded from it too.
A worker from before `hydrate` (a stale cached script) rejects the call with
"unknown op"; treat that as nothing applied, and the cache fetches instead.
Escape every `<` in the JSON, as above, so no string in it can close the
script element.

The SSR examples (`examples/react-ssr`, `examples/solid-ssr`) and the
integration snippets (`integrations/`) show the whole flow. Each uses a
script element of its own, and the three carry different shapes that do not
interoperate: `tscache-snapshot` above holds the encoded snapshot alone,
`tscache-read` (`integrations/`, except Angular, which uses `TransferState`)
the read's columns with its snapshot, and `tscache-hydration` (the SSR
examples) the range with its snapshot. Copy the server half and the browser
half from the same place.

## Notes

- Same origin only: a worker script on another origin is refused by the
  browser, and `SharedWorker` is shared only among same-origin tabs.
- A browser without `SharedWorker` (Samsung Internet, Opera Mobile, Chrome for
  Android before 148) makes the chain fall back to a dedicated `Worker` per tab
  (one `modeFallback` event). Nothing to configure. The support table is in
  `site/guides/workers.md` ("Browser support").
- Check the setup once with `client.mode`: `'shared'` (or `'dedicated'` where
  SharedWorker is unavailable) means the URL resolved.
- Chromium runs a `SharedWorker` in the process of the tab that created it.
  If that tab crashes, the worker and its cache go with it; every other tab's
  client then rejects its calls and emits `workerLost` once. Create a new
  client to go on (it starts a new worker, with an empty cache). Detection
  uses Web Locks, so it needs a secure context (HTTPS or `localhost`);
  elsewhere the calls of those tabs hang.

  ```ts
  let client = await createClient(options);
  const recover = () => {
    void createClient(options).then((next) => {
      client = next;
      client.on("workerLost", recover);
    });
  };
  client.on("workerLost", recover);
  ```

  Detection assumes two things (architecture §4.8, N43, N44). First, no
  script of your origin takes the worker's lock. Its name is readable with
  `navigator.locks.query()`; a script that requests it with `steal: true`
  and later releases it makes every client report `workerLost` while the
  worker runs on. The worker never requests its lock again, so every client
  that connects to it afterwards reports loss at once, and the loop above
  reconnects until the last tab closes. Second, the fetcher module never
  closes its worker: a dedicated worker that calls `self.close()` fires no
  `error`, so the calls of its tab hang.
