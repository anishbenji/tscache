// The live feed: new bars from the backend, put into the cache as they
// arrive, by one of three sources: Server-Sent Events, a WebSocket, or
// polling.
//
// One tab holds the feed, elected with a Web Lock among the tabs of one
// worker generation: when it closes, the lock passes to a waiting tab, which
// starts the source again. During a deploy that starts a new worker, tabs of
// the old and the new one run two SharedWorkers on one origin (N125), and a
// put into one never reaches the other, so each feed scope (worker URL and
// fetcher module: feedScope) has a lock, a channel and a holder of its own.
// The holder brings each new bar into the cache. With a SharedWorker every
// tab reads the one cache the holder filled, and the cache's cacheChanged
// event tells every tab, the holder's own included, where new bars landed
// (architecture §2.7), so they redraw; a SharedWorker script from before
// that event redraws through the channel instead. A tab with a cache of its own (a
// dedicated worker, or in-process) hears no other tab's change: the holder
// passes each batch on a BroadcastChannel, and the tab fills its cache
// itself. The channel also carries every opening of a source. All tabs of
// a browser get the same hosting mode, so a holder and its readers agree on
// which case they are in.
//
// A pushing source (SSE, WebSocket) brings put batches. A put without a
// range only adds and overwrites points, and a pushed bar at or after the
// batch's finalizedUntil stays provisional: the cache stores it, but a read
// that fetches still asks the backend for it. A polling source needs no
// push endpoint: it reads the time since its last poll with a fetch, and
// the cache fetches only what it lacks there, which is the provisional
// end: the bar forming now, and the one that closed since.
//
// That is also how a page catches up after the feed breaks. Each time a
// source opens (a reconnect, or another tab taking the feed over), bars
// may have been missed: whole bars, or the final values of the bar that
// was forming, which a new stream does not send again. Every tab hears of
// the opening (onOpened) before the source's first bar, and a read that
// fetches over the provisional end mends both.

import type {
  CacheConfig,
  CacheHandle,
  PutBatch,
  Range,
  TscacheClient,
} from "@anishbenji/tscache";
import type { Connection } from "@tscache/integrations/shared/connection";
import { formingBar } from "./market";

/** What a source reports while its tab holds the feed. */
export interface Holder {
  /** The source opened, after an outage or under a new holder. */
  opened(): void;
  /** A pushed batch: put into the cache, and passed to the other tabs. */
  pushed(batch: PutBatch): void;
  /**
   * Reads `span` with a fetch, into the cache, and tells the other tabs.
   * Resolves whether every bar of it arrived (no failed or held-back
   * fetch), so the next poll can start where this one ended.
   */
  polled(span: Range): Promise<boolean>;
}

/**
 * A source of new bars, started when its tab takes the feed. Returns the
 * stop, called when the tab gives the feed up.
 */
export type Source = (holder: Holder) => () => void;

/** What tells a page's SharedWorker from another's: its createClient options. */
export interface WorkerIdentity {
  /** The `workerUrl` it passes; an in-process client needs none. */
  workerUrl?: string | URL | undefined;
  /** The `fetcher.module` it passes, when it passes a fetcher. */
  fetcherModule?: string | URL | undefined;
}

/**
 * The feed scope of a page's worker generation, equal for two pages when
 * their workers are one, as far as a page can tell. A browser finds a
 * SharedWorker by its resolved URL and its name, and tscache puts the
 * fetcher module into the name as the string it was given (N126): so the
 * worker URL is resolved here, and the module is not, since two spellings
 * of one module start two workers. The name also holds the library's
 * version, which the package does not export; a hashed worker URL changes
 * with it.
 *
 * In a page the URL's query is encoded in the document's encoding, as the
 * SharedWorker constructor encodes it. With a `base`, or without a DOM,
 * `new URL` encodes it as UTF-8, which can differ from the worker's URL
 * when the page is in another encoding and the query is not ASCII.
 *
 * A session resolves its scope once, when it starts, from the URL string it
 * is given: where a Trusted Types default policy rewrites the worker URL,
 * pass the URL the policy returns.
 */
export function feedScope(
  { workerUrl = "", fetcherModule = "" }: WorkerIdentity,
  base?: string,
): string {
  let url = String(workerUrl);
  const page =
    base === undefined && typeof document !== "undefined"
      ? document
      : undefined;
  const from = page === undefined ? base : page.baseURI;
  try {
    // An empty URL resolves to the page's own, query included, and would
    // part tabs that differ only in what they show.
    if (url !== "") {
      if (typeof page?.createElementNS === "function") {
        // Only an anchor applies the document's encoding, and in an SVG or
        // other XML document only the XHTML namespace makes one.
        const anchor = page.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "a",
        ) as HTMLAnchorElement;
        anchor.href = url;
        url = anchor.href;
      } else {
        url = new URL(url, from).href;
      }
    }
  } catch {
    // A URL that does not parse starts no worker, and the client falls back
    // to in-process: the feed must not throw where the client goes on.
  }
  // JSON quotes both parts, so no two pairs give one string.
  return JSON.stringify([url, String(fetcherModule)]);
}

export interface LiveFeedOptions {
  connection: Connection;
  config: CacheConfig;
  /**
   * The worker generation whose tabs share this feed (feedScope). Required,
   * since a tab sharing a feed with another worker's tabs would wait for
   * one that never fills its cache.
   */
  scope: string;
  /** What the holder runs. */
  source: Source;
  /**
   * New bars are in the cache; `span` is the time they cover. With a
   * SharedWorker it is the time any write to the cache covered, whichever
   * tab made it: a feed bar, or a fetch.
   */
  onBatch(span: Range): void;
  /**
   * A source opened, after an outage or under another tab: read the newest
   * bars with a fetch, since bars may have been missed.
   */
  onOpened(): void;
}

/** What the holder passes to the other tabs. */
type FeedMessage =
  | { kind: "opened" }
  | { kind: "batch"; batch: PutBatch }
  | { kind: "polled"; span: Range };

/** A pushed batch, checked at the edge: the cache rejects anything else. */
function parseBatch(data: string): PutBatch | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { timestamps, fields } = value as Record<string, unknown>;
  if (!Array.isArray(timestamps) || timestamps.length === 0) return undefined;
  if (typeof fields !== "object" || fields === null) return undefined;
  return value as PutBatch;
}

function spanOf({ timestamps }: PutBatch): Range {
  return {
    start: Number(timestamps[0]),
    end: Number(timestamps[timestamps.length - 1]),
  };
}

/**
 * Whether the client's cache tells this tab of every tab's writes: one
 * SharedWorker cache whose worker offers cacheChanged. A worker script
 * from before the event (N80) offers none, and the channel carries the
 * redraws as before it.
 */
function evented(client: TscacheClient): boolean {
  return client.mode === "shared" && client.features.has("cacheChanged");
}

/** The time a cacheChanged event's written ranges cover, ascending and disjoint. */
function hullOf(written: readonly Range[]): Range | undefined {
  const first = written[0];
  const last = written[written.length - 1];
  return first === undefined || last === undefined
    ? undefined
    : { start: first.start, end: last.end };
}

/**
 * Starts the feed for this tab: it waits for the lock, runs the source
 * while it has it, and applies what any tab holding the feed passes on,
 * whichever source that tab runs. Returns the teardown, which releases the
 * lock to the next tab.
 */
export function liveFeed({
  connection,
  config,
  scope,
  source,
  onBatch,
  onOpened,
}: LiveFeedOptions): () => void {
  const name = `tscache-reference:feed:${config.id}:${scope}`;
  const channel = new BroadcastChannel(name);
  const stop = new AbortController();
  /** Messages are applied one at a time, in the order they came. */
  let queue = Promise.resolve();
  /**
   * Where this tab's own reads of the holder's polls stopped being
   * complete (a cache of its own only): the next poll reads from there,
   * as the holder's next poll does after a failed one of its own.
   */
  let unread: number | undefined;

  function opened(): Promise<void> {
    queue = queue.then(() => {
      if (!stop.signal.aborted) onOpened();
    });
    return queue;
  }

  /**
   * Brings a message's bars into this tab's cache, unless the holder's
   * put or read already did (one SharedWorker cache), then redraws.
   * Resolves whether every bar arrived.
   */
  function apply(
    message: Exclude<FeedMessage, { kind: "opened" }>,
    held: boolean,
  ): Promise<boolean> {
    const applied = queue.then(async () => {
      const state = connection.state;
      if (state.status !== "connected") return false;
      // One cache for every tab of the scope: its cacheChanged redraws them.
      const shared = evented(state.client);
      if (shared && !held) return true;
      let complete = true;
      let failed = false;
      let span =
        message.kind === "batch" ? spanOf(message.batch) : message.span;
      if (held || state.client.mode !== "shared") {
        // The holder's span already starts where its last complete poll
        // ended; this tab's own starts where its own did.
        if (message.kind === "polled" && !held && unread !== undefined) {
          span = { start: Math.min(unread, span.start), end: span.end };
        }
        try {
          const cache = await connection.cache(state.client, config);
          if (message.kind === "batch") {
            await cache.put(message.batch);
          } else {
            const { misses } = await cache.get(span);
            complete = misses.every((miss) => miss.reason === "uncached");
          }
        } catch (error) {
          // A lost worker fails the put; the next client fetches instead.
          if (connection.state === state) reportError(error);
          complete = false;
          failed = true;
        }
        if (message.kind === "polled" && !held) {
          unread = complete ? undefined : span.start;
        }
        if (failed) return false;
      }
      if (!shared && !stop.signal.aborted) onBatch(span);
      return complete;
    });
    queue = applied.then(() => {});
    return applied;
  }

  function pass(message: FeedMessage): void {
    if (!stop.signal.aborted) channel.postMessage(message);
  }

  // With a SharedWorker, each client's cache tells this tab of every write.
  let watched: CacheHandle | undefined;
  let unwatch = () => {};
  function watch(): void {
    const state = connection.state;
    if (state.status !== "connected" || !evented(state.client)) return;
    connection.cache(state.client, config).then(
      (cache) => {
        if (stop.signal.aborted || cache === watched) return;
        unwatch();
        watched = cache;
        unwatch = cache.on("cacheChanged", ({ written }) => {
          const span = hullOf(written);
          if (span === undefined) return;
          queue = queue.then(() => {
            if (!stop.signal.aborted) onBatch(span);
          });
        });
      },
      (error: unknown) => {
        // A lost worker fails it; the client replacing it is watched instead.
        if (connection.state === state) reportError(error);
      },
    );
  }
  const stopWatching = connection.subscribe(watch);
  watch();

  channel.onmessage = ({ data }: MessageEvent<FeedMessage>) => {
    void (data.kind === "opened" ? opened() : apply(data, false));
  };

  const holder: Holder = {
    opened() {
      void opened().then(() => pass({ kind: "opened" }));
    },
    pushed(batch) {
      const message: FeedMessage = { kind: "batch", batch };
      void apply(message, true).then(() => pass(message));
    },
    async polled(span) {
      const message: FeedMessage = { kind: "polled", span };
      const complete = await apply(message, true);
      pass(message);
      return complete;
    },
  };

  navigator.locks
    .request(
      name,
      { signal: stop.signal },
      () =>
        new Promise<void>((released) => {
          const stopSource = source(holder);
          stop.signal.addEventListener("abort", () => {
            stopSource();
            released();
          });
        }),
    )
    .catch((error: unknown) => {
      // Aborting while waiting for the lock rejects; that is the teardown.
      if (!stop.signal.aborted) reportError(error);
    });

  return () => {
    stop.abort();
    stopWatching();
    unwatch();
    channel.close();
  };
}

/** Server-Sent Events from `url`, whose `bar` events carry put batches. */
export function eventSource(url: string): Source {
  return ({ opened, pushed }) => {
    const source = new EventSource(url);
    // Fires again on each reconnect, before its first batch.
    source.addEventListener("open", () => opened());
    source.addEventListener("bar", (event) => {
      const batch = parseBatch(event.data);
      if (batch !== undefined) pushed(batch);
    });
    return () => source.close();
  };
}

export interface SocketOptions {
  /** The socket's URL, absolute or relative to the page. */
  url: string;
  /** The first message, which subscribes with the access token. */
  subscribe(token: string): string;
  /** The close code of a refused token. */
  refusedCode: number;
  /** The access token to subscribe with. */
  token(): Promise<string>;
  /** The token that replaces `refused`; throws when the session is lost. */
  refresh(refused: string): Promise<string>;
  /**
   * The session could not be recovered. Calls `retry` once another tab
   * signs in; returns the stop of that wait.
   */
  lost(error: unknown, retry: () => void): () => void;
}

/**
 * A socket's URL: `url` resolved against the page's, with an HTTP scheme
 * turned into its WebSocket counterpart; `ws:` and `wss:` stay as given.
 */
export function socketAddress(url: string, base: string): URL {
  const address = new URL(url, base);
  if (address.protocol === "http:") address.protocol = "ws:";
  if (address.protocol === "https:") address.protocol = "wss:";
  return address;
}

/** How soon a dropped socket reconnects, as the SSE stream's retry. */
const RECONNECT_MS = 500;

/**
 * A WebSocket that subscribes with the access token, whose messages are
 * put batches. Unlike an EventSource it does not reconnect by itself: it
 * reconnects after a drop, and after refreshing a refused token.
 */
export function webSocket({
  url,
  subscribe,
  refusedCode,
  token,
  refresh,
  lost,
}: SocketOptions): Source {
  return ({ opened, pushed }) => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopWaiting: (() => void) | undefined;

    function connect(access: string): void {
      if (stopped) return;
      const current = new WebSocket(socketAddress(url, location.href));
      socket = current;
      let first = true;
      current.addEventListener("open", () => current.send(subscribe(access)));
      current.addEventListener("message", ({ data }) => {
        // The backend answers a subscription with its first batch: the
        // socket is open for bars from then on.
        if (first) {
          first = false;
          opened();
        }
        const batch = parseBatch(String(data));
        if (batch !== undefined) pushed(batch);
      });
      current.addEventListener("close", ({ code }) => {
        if (stopped || socket !== current) return;
        if (code === refusedCode) void renew(access);
        else timer = setTimeout(() => void start(), RECONNECT_MS);
      });
    }

    async function start(): Promise<void> {
      try {
        connect(await token());
      } catch (error) {
        reportError(error);
      }
    }

    async function renew(refused: string): Promise<void> {
      let access: string;
      try {
        access = await refresh(refused);
      } catch (error) {
        if (stopped) return;
        stopWaiting = lost(error, () => {
          // Once, however many ways the sign-in is heard of.
          if (stopWaiting === undefined) return;
          stopWaiting();
          stopWaiting = undefined;
          void start();
        });
        return;
      }
      connect(access);
    }

    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stopWaiting?.();
      socket?.close();
    };
  };
}

/**
 * Polls every `everyMs`: reads the time since the last complete poll with
 * a fetch, up to the bar forming now. Its first poll is the opening, when
 * every tab that follows the market reads its newest bars.
 *
 * A span ending between grid points would snap outward to the next one, a
 * bar that cannot exist yet, so both ends lie on the grid of `config`.
 */
export function polling(everyMs: number, config: CacheConfig): Source {
  const forming = () => formingBar(Date.now(), config);
  return ({ opened, polled }) => {
    opened();
    let since = forming();
    let polling = false;
    const timer = setInterval(() => {
      // A slow poll is not overtaken by the next.
      if (polling) return;
      polling = true;
      const span = { start: since, end: forming() };
      void polled(span)
        .then((complete) => {
          // Otherwise the next poll asks for this span again.
          if (complete) since = span.end;
        })
        .finally(() => {
          polling = false;
        });
    }, everyMs);
    return () => clearInterval(timer);
  };
}
