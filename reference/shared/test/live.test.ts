import type {
  ClientEvents,
  GetResult,
  PutBatch,
  Range,
  TscacheClient,
} from "@anishbenji/tscache";
import type { Connection } from "@tscache/integrations/shared/connection";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  feedScope,
  type Holder,
  liveFeed,
  polling,
  socketAddress,
} from "../src/live";
import { MINUTE, market } from "../src/market";

/** The one worker generation of the tests that need no second. */
const SCOPE = "deploy 1";
/** The name of its feed's channel, for a test posting as the holder. */
const FEED = `tscache-reference:feed:${market.id}:${SCOPE}`;

describe("socketAddress", () => {
  it("turns the page's scheme into a socket's, and keeps a socket's", () => {
    const page = "https://example.com/app/";
    expect(socketAddress("/api/live", page).href).toBe(
      "wss://example.com/api/live",
    );
    expect(socketAddress("/api/live", "http://localhost:5173/").href).toBe(
      "ws://localhost:5173/api/live",
    );
    expect(socketAddress("wss://feed.example.com/live", page).href).toBe(
      "wss://feed.example.com/live",
    );
    expect(socketAddress("ws://127.0.0.1:9000/", page).href).toBe(
      "ws://127.0.0.1:9000/",
    );
  });
});

describe("liveFeed on a cache of its own", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  /** A connected tab on a dedicated worker, whose reads fail when told. */
  function dedicatedTab(failing: () => boolean) {
    const reads: Range[] = [];
    const get = vi.fn(async (range: Range) => {
      reads.push(range);
      const misses = failing()
        ? [{ range, reason: "fetch-failed" as const }]
        : [];
      return { misses } as unknown as GetResult;
    });
    const client = { mode: "dedicated" } as TscacheClient;
    const connection = {
      state: { status: "connected", client },
      cache: async () => ({ get }),
      subscribe: () => () => {},
    } as unknown as Connection;
    return { connection, reads };
  }

  it("reads again from where its own read of a poll failed", async () => {
    let failing = true;
    const { connection, reads } = dedicatedTab(() => failing);
    const drawn: Range[] = [];
    stops.push(
      liveFeed({
        connection,
        config: market,
        scope: SCOPE,
        // A source that brings nothing: the polls below come as from
        // another tab holding the feed.
        source: () => () => {},
        onBatch: (span) => drawn.push(span),
        onOpened: () => {},
      }),
    );
    // The holder's polls, as it passes them on.
    const holder = new BroadcastChannel(FEED);
    stops.push(() => holder.close());
    holder.postMessage({
      kind: "polled",
      span: { start: 59_000, end: 61_000 },
    });
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    failing = false;
    holder.postMessage({
      kind: "polled",
      span: { start: 61_000, end: 63_000 },
    });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    // The failed span is read again with the next one.
    expect(reads[1]).toEqual({ start: 59_000, end: 63_000 });
    holder.postMessage({
      kind: "polled",
      span: { start: 63_000, end: 65_000 },
    });
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2]).toEqual({ start: 63_000, end: 65_000 });
    expect(drawn.at(-1)).toEqual({ start: 63_000, end: 65_000 });
  });
});

describe("liveFeed on a SharedWorker's cache", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  it("redraws from cacheChanged, not from the holder's messages", async () => {
    let listener: ((event: ClientEvents["cacheChanged"]) => void) | undefined;
    const put = vi.fn();
    const cache = {
      put,
      get: vi.fn(),
      on: (_event: string, fn: typeof listener) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    };
    const client = {
      mode: "shared",
      features: new Set(["cacheChanged"]),
    } as unknown as TscacheClient;
    const connection = {
      state: { status: "connected", client },
      cache: async () => cache,
      subscribe: () => () => {},
    } as unknown as Connection;
    const drawn: Range[] = [];
    const stop = liveFeed({
      connection,
      config: market,
      scope: SCOPE,
      source: () => () => {},
      onBatch: (span) => drawn.push(span),
      onOpened: () => {},
    });
    stops.push(stop);
    await vi.waitFor(() => expect(listener).toBeDefined());
    // The holder's batch, as it passes it on: one cache, nothing to apply.
    const holder = new BroadcastChannel(FEED);
    stops.push(() => holder.close());
    holder.postMessage({
      kind: "batch",
      batch: { timestamps: [60_000], fields: {} },
    });
    // Its write reaches every tab as cacheChanged.
    listener?.({
      cacheId: market.id,
      written: [
        { start: 60_000, end: 60_000 },
        { start: 120_000, end: 180_000 },
      ],
      removed: [],
      cleared: false,
    });
    listener?.({
      cacheId: market.id,
      written: [],
      removed: [{ start: 0, end: 60_000 }],
      cleared: false,
    });
    await vi.waitFor(() => expect(drawn).toHaveLength(1));
    expect(drawn).toEqual([{ start: 60_000, end: 180_000 }]);
    expect(put).not.toHaveBeenCalled();
    stop();
    expect(listener).toBeUndefined();
  });
});

describe("liveFeed on a SharedWorker without cacheChanged (PR-5)", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  it("redraws from the holder's messages, as before change events", async () => {
    const on = vi.fn(() => () => {});
    const put = vi.fn();
    // A worker script from before change events: no features (N80).
    const client = {
      mode: "shared",
      features: new Set(),
    } as unknown as TscacheClient;
    const connection = {
      state: { status: "connected", client },
      cache: async () => ({ put, get: vi.fn(), on }),
      subscribe: () => () => {},
    } as unknown as Connection;
    const drawn: Range[] = [];
    stops.push(
      liveFeed({
        connection,
        config: market,
        scope: SCOPE,
        source: () => () => {},
        onBatch: (span) => drawn.push(span),
        onOpened: () => {},
      }),
    );
    const holder = new BroadcastChannel(FEED);
    stops.push(() => holder.close());
    holder.postMessage({
      kind: "batch",
      batch: { timestamps: [60_000, 120_000], fields: {} },
    });
    await vi.waitFor(() => expect(drawn).toHaveLength(1));
    expect(drawn).toEqual([{ start: 60_000, end: 120_000 }]);
    // One cache: the holder's put already went in; nothing listens for events.
    expect(put).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
  });
});

describe("liveFeed beside another worker generation's", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  const bar = (t: number): PutBatch => ({ timestamps: [t], fields: {} });

  /** A connected tab whose feed is `scope`'s, and what it put into its worker. */
  function tab(mode: "shared" | "dedicated", scope: string) {
    const puts: PutBatch[] = [];
    const cache = {
      put: async (batch: PutBatch) => {
        puts.push(batch);
      },
      on: () => () => {},
    };
    const client = {
      mode,
      features: new Set(mode === "shared" ? ["cacheChanged"] : []),
    } as unknown as TscacheClient;
    const connection = {
      state: { status: "connected", client },
      cache: async () => cache,
      subscribe: () => () => {},
    } as unknown as Connection;
    let hold: (holder: Holder) => void = () => {};
    const held = new Promise<Holder>((resolve) => {
      hold = resolve;
    });
    const holding = { now: false };
    const stop = liveFeed({
      connection,
      config: market,
      scope,
      source: (holder) => {
        holding.now = true;
        hold(holder);
        return () => {
          holding.now = false;
        };
      },
      onBatch: () => {},
      onOpened: () => {},
    });
    stops.push(stop);
    return { puts, held, holding, stop };
  }

  it("each generation holds a feed and fills its own worker", async () => {
    const before = tab("shared", "deploy 1");
    const after = tab("shared", "deploy 2");
    // The tab of the new deploy does not queue behind the old deploy's.
    const [old, current] = await Promise.all([before.held, after.held]);
    old.pushed(bar(60_000));
    current.pushed(bar(60_000));
    await vi.waitFor(() => {
      expect(before.puts).toEqual([bar(60_000)]);
      expect(after.puts).toEqual([bar(60_000)]);
    });
  });

  it("passes no batch to another generation's tabs", async () => {
    const before = tab("dedicated", "deploy 1");
    const after = tab("dedicated", "deploy 2");
    const [old, current] = await Promise.all([before.held, after.held]);
    const reader = tab("dedicated", "deploy 2");
    current.pushed(bar(60_000));
    await vi.waitFor(() => expect(reader.puts).toEqual([bar(60_000)]));
    // Puts are applied in order: the other generation's would come first.
    old.pushed(bar(120_000));
    await vi.waitFor(() => expect(before.puts).toContainEqual(bar(120_000)));
    expect(before.puts).toEqual([bar(120_000)]);
  });

  it("elects one holder among the tabs of one generation", async () => {
    const first = tab("shared", "deploy 1");
    const holder = await first.held;
    const second = tab("shared", "deploy 1");
    // Were the second tab's lock another one, it would be granted before
    // this later request for it, which queues behind no one.
    await tab("shared", "deploy 2").held;
    expect(second.holding.now).toBe(false);
    holder.pushed(bar(60_000));
    await vi.waitFor(() => expect(first.puts).toEqual([bar(60_000)]));
    first.stop();
    // The feed passes on, and the one cache got the bar once.
    await second.held;
    expect(first.holding.now).toBe(false);
    expect(second.puts).toEqual([]);
  });
});

describe("feedScope", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const page = "https://example.com/app/";
  const scope = (workerUrl: string | URL, fetcherModule?: string | URL) =>
    feedScope({ workerUrl, fetcherModule }, page);

  it("is one scope for every spelling of one worker URL", () => {
    const expected = scope("https://example.com/app/w-1.js", "/f.js");
    expect(scope("w-1.js", "/f.js")).toBe(expected);
    expect(scope("/app/w-1.js", "/f.js")).toBe(expected);
    expect(scope(new URL("w-1.js", page), "/f.js")).toBe(expected);
  });

  it("tells worker URLs and fetcher modules apart", () => {
    const scopes = [
      scope("/w-1.js", "/f-1.js"),
      scope("/w-2.js", "/f-1.js"),
      scope("/w-1.js", "/f-2.js"),
      scope("/w-1.js?v=2", "/f-1.js"),
      // Two spellings of one module start two workers (N126).
      scope("/w-1.js", "https://example.com/f-1.js"),
    ];
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("takes a page without a fetcher as tscache does, as an empty module", () => {
    expect(scope("/w.js")).toBe(scope("/w.js", ""));
    expect(scope("/w.js")).not.toBe(scope("/w.js", "/f.js"));
  });

  it("never joins two pairs whose parts run together the same", () => {
    const pairs: [string, string][] = [
      ["https://example.com/ab", "c"],
      ["https://example.com/a", "bc"],
      ["https://example.com/a:b", "c"],
      ["https://example.com/a", "b:c"],
      ["https://example.com/a,b", "c"],
      ["https://example.com/a", "b,c"],
      ['https://example.com/a","b', "c"],
      ["https://example.com/a", 'b","c'],
      ["https://example.com/a", "b\\"],
      ["https://example.com/a", 'b"'],
      ["https://example.com/", ""],
      ["", ""],
    ];
    const scopes = pairs.map(([url, module]) => scope(url, module));
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("keeps a worker URL that does not parse as given", () => {
    // No worker starts from it, and tscache falls back to in-process: the
    // page must still start its feed.
    expect(
      feedScope({ workerUrl: "https://", fetcherModule: "/f.js" }, "not-a-url"),
    ).toBe(JSON.stringify(["https://", "/f.js"]));
  });

  /**
   * An XML document, such as an SVG one: only an element made in the XHTML
   * namespace is an anchor, and any other keeps its `href` as assigned.
   * `eAcute` is how the document's encoding writes \u00e9 in a query.
   */
  const xmlDocument = (baseURI: string, eAcute = "%C3%A9") => ({
    baseURI,
    createElement: () => ({ href: "" }),
    createElementNS: (namespace: string, tag: string) => {
      if (namespace !== "http://www.w3.org/1999/xhtml" || tag !== "a") {
        return { href: "" };
      }
      let resolved = "";
      return {
        set href(value: string) {
          const { href } = new URL(value, baseURI);
          resolved = href.replaceAll("%C3%A9", eAcute);
        },
        get href() {
          return resolved;
        },
      };
    },
  });

  it("tells apart the workers of two document encodings", () => {
    // The SharedWorker constructor encodes a query in the document's
    // encoding, as an anchor does: one string names two workers.
    const worker = { workerUrl: "/w.js?build=\u00e9", fetcherModule: "/f.js" };
    const scopeIn = (eAcute: string, base?: string) => {
      vi.stubGlobal("document", xmlDocument(page, eAcute));
      return feedScope(worker, base);
    };
    const scopeOf = (encoded: string) =>
      JSON.stringify([`https://example.com/w.js?build=${encoded}`, "/f.js"]);
    expect(scopeIn("%E9")).toBe(scopeOf("%E9"));
    expect(scopeIn("%C3%A9")).toBe(scopeOf("%C3%A9"));
    // A given base is resolved without the document, always as UTF-8.
    expect(scopeIn("%E9", page)).toBe(scopeOf("%C3%A9"));
  });

  it("tells two worker URLs apart in a page", () => {
    vi.stubGlobal("document", xmlDocument(page));
    const scopes = ["/w1.js", "/w2.js"].map((workerUrl) =>
      feedScope({ workerUrl, fetcherModule: "/f.js" }),
    );
    expect(scopes).toEqual([
      JSON.stringify(["https://example.com/w1.js", "/f.js"]),
      JSON.stringify(["https://example.com/w2.js", "/f.js"]),
    ]);
  });

  it("resolves a relative worker URL against an XML document's base", () => {
    const scopes = ["/a/", "/b/"].map((path) => {
      vi.stubGlobal("document", xmlDocument(`https://example.com${path}`));
      return feedScope({ workerUrl: "worker.js", fetcherModule: "/f.js" });
    });
    expect(scopes).toEqual([
      JSON.stringify(["https://example.com/a/worker.js", "/f.js"]),
      JSON.stringify(["https://example.com/b/worker.js", "/f.js"]),
    ]);
  });

  it("is one scope for every page without a worker URL", () => {
    // An in-process client needs none, and the page's query holds only what
    // it shows.
    const pages = [
      "https://app.example/?feed=ws",
      "https://app.example/?chart=uplot",
    ];
    for (const workerUrl of [undefined, ""]) {
      for (const base of pages) {
        expect(feedScope({ workerUrl, fetcherModule: "/f.js" }, base)).toBe(
          JSON.stringify(["", "/f.js"]),
        );
      }
    }
  });
});

describe("polling", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads up to the bar forming now, never past it", async () => {
    // A poll ending between grid points would snap outward to the next
    // bar, which cannot exist yet: across a minute boundary the fetch
    // would then take the bar before, the bar that closed, the one
    // forming and that one.
    vi.useFakeTimers({ now: 57_000 });
    const spans: Range[] = [];
    const holder: Holder = {
      opened: () => {},
      pushed: () => {},
      polled: async (span) => {
        spans.push(span);
        return true;
      },
    };
    const stop = polling(2000, market)(holder);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(2000);
    stop();
    expect(spans).toEqual([
      { start: 0, end: 0 },
      { start: 0, end: MINUTE },
      { start: MINUTE, end: MINUTE },
    ]);
  });
});
