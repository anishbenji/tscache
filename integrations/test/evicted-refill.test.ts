import {
  type CacheConfig,
  type CacheHandle,
  type ClientEvents,
  createClient,
  type GetResult,
  type Range,
  type TscacheClient,
} from "@anishbenji/tscache";
import { afterEach, describe, expect, it } from "vitest";
import { type Frame, type ReadMode, ViewReads } from "../shared/changes";
import { connect } from "../shared/connection";
import { type Answer, series } from "../vanilla/series";
import { until } from "./helpers";

// A view whose range the memory budget evicted in part (step 173, E4): the
// eviction alone reads nothing (N99), the cache-only read after a later
// write shows the evicted part as missing, and the view then fetches it
// back, at most once until it is next shown (N84: no loop).

type Changed = ClientEvents["cacheChanged"];

const opened: { dispose(): unknown }[] = [];
const failures: unknown[] = [];
afterEach(async () => {
  expect(failures.splice(0)).toEqual([]);
  for (const item of opened.splice(0).reverse()) await item.dispose();
});

/** A frame scheduler the test runs by hand. */
function frames(): { frame: Frame; run(): void; count(): number } {
  const queued: (() => void)[] = [];
  return {
    frame: (callback) => {
      queued.push(callback);
      return () => {
        const at = queued.indexOf(callback);
        if (at !== -1) queued.splice(at, 1);
      };
    },
    run: () => {
      for (const callback of queued.splice(0)) callback();
    },
    count: () => queued.length,
  };
}

describe("ViewReads and evicted ranges", () => {
  const shown: Range = { start: 100, end: 200 };
  const page: Range = { start: 100, end: 130 };
  const tail: Range = { start: 200, end: 200 };

  /** A view of a cache whose events and answers the test writes itself. */
  function scripted() {
    let listener: (event: Changed) => void = () => {};
    let range: Range = shown;
    let owner: unknown = "client";
    let misses: GetResult["misses"] = [];
    let failed: GetResult["misses"] = [];
    const reads: ("fetch" | "cache")[] = [];
    const handle = {
      on: (_: string, fn: (event: Changed) => void) => {
        listener = fn;
        return () => {
          listener = () => {};
        };
      },
      get: async (_: Range, options?: { cacheOnly?: boolean }) => {
        reads.push(options?.cacheOnly === true ? "cache" : "fetch");
        return {
          timestamps: new Float64Array(),
          fields: {},
          coverage: [],
          misses: options?.cacheOnly === true ? misses : failed,
        };
      },
    } as unknown as CacheHandle;
    const clock = frames();
    const views = new ViewReads({
      shown: () => range,
      interval: 10,
      reread: () => void read(),
      frame: clock.frame,
    });
    opened.push(views);
    async function read(mode?: ReadMode): Promise<void> {
      await views.read(handle, range, owner, mode).answer;
    }
    /** Runs frames until none is queued: what the view does by itself. */
    async function settle(): Promise<void> {
      // Each answer here resolves in microtasks, so one macrotask ends them.
      const turn = () =>
        new Promise<void>((resolve) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            port1.close();
            resolve();
          };
          port2.postMessage(0);
        });
      await turn();
      for (let i = 0; clock.count() > 0; i++) {
        if (i === 20) throw new Error("the view reads in a loop");
        clock.run();
        await turn();
      }
    }
    return {
      read,
      reads,
      clock,
      views,
      settle,
      emit(event: Partial<Changed>) {
        listener({
          cacheId: "h",
          written: [],
          removed: [],
          cleared: false,
          ...event,
        });
      },
      /** What the next cache-only reads miss. */
      missing(...ranges: Range[]) {
        misses = ranges.map((r) => ({ range: r, reason: "uncached" }));
      },
      /** What the next fetching reads fail to fetch. */
      failing(...ranges: Range[]) {
        failed = ranges.map((r) => ({
          range: r,
          reason: "fetch-failed",
          error: { name: "Error", message: "backend down" },
        }));
      },
      move(next: Range) {
        range = next;
      },
      own(next: unknown) {
        owner = next;
      },
    };
  }

  it("an eviction alone reads nothing (N99)", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    expect(v.clock.count()).toBe(0);
    await v.settle();
    expect(v.reads).toEqual(["fetch"]);
  });

  it.each([
    { name: "in a later event", events: [{ evicted: [page] }, {}] },
    { name: "in the write's own event", events: [{ evicted: [page] }] },
  ])(
    "fetches an evicted part a write's re-read misses ($name)",
    async ({ events }) => {
      const v = scripted();
      await v.read("fetch");
      v.missing(page);
      const last = events.length - 1;
      events.forEach((event, i) => {
        v.emit(i === last ? { ...event, written: [tail] } : event);
      });
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
    },
  );

  it("judges an eviction at the snapped edge of an unaligned view", async () => {
    const v = scripted();
    v.move({ start: 105, end: 195 });
    await v.read("fetch");
    const edge = { start: 100, end: 100 };
    v.missing(edge);
    v.emit({ evicted: [{ start: 0, end: 100 }] });
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it.each<{ name: string; evicted: Range[]; missing: Range[] }>([
    {
      name: "no eviction, as after a version clear (N84)",
      evicted: [],
      missing: [page],
    },
    {
      name: "an eviction beside the view",
      evicted: [{ start: 0, end: 90 }],
      missing: [page],
    },
    {
      name: "misses only outside the evicted part",
      evicted: [page],
      missing: [{ start: 140, end: 190 }],
    },
    {
      name: "an evicted part refilled before the re-read",
      evicted: [page],
      missing: [],
    },
  ])("does not fetch: $name", async ({ evicted, missing }) => {
    const v = scripted();
    await v.read("fetch");
    v.missing(...missing);
    if (evicted.length > 0) v.emit({ evicted });
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
  });

  it("a version clear after the eviction does not fetch (N84)", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    v.emit({ written: [tail], cleared: true });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
  });

  it("fetches at most once until the view is shown again", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    for (let i = 0; i < 4; i++) {
      v.emit({ evicted: [page] });
      v.emit({ written: [tail] });
      await v.settle();
    }
    expect(v.reads).toEqual([
      "fetch",
      "cache",
      "fetch",
      "cache",
      "cache",
      "cache",
    ]);
  });

  it.each<{
    name: string;
    show(v: ReturnType<typeof scripted>): Promise<void>;
  }>([
    { name: "the same range shown again", show: (v) => v.read("fetch") },
    { name: "an adapter's new range object", show: (v) => v.read() },
    {
      name: "another range",
      show: (v) => {
        v.move({ start: 100, end: 300 });
        return v.read();
      },
    },
    {
      name: "a replaced client",
      show: (v) => {
        v.own("another client");
        return v.read();
      },
    },
  ])(
    "forgets old evictions and may fetch once more after $name",
    async ({ show }) => {
      const v = scripted();
      await v.read("fetch");
      v.missing(page);
      v.emit({ evicted: [page] });
      v.reads.length = 0;
      await show(v);
      // The eviction before it is forgotten: this miss has another cause.
      v.emit({ written: [tail] });
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache"]);

      const evictThenWrite = async () => {
        v.reads.length = 0;
        v.emit({ evicted: [page] });
        v.emit({ written: [tail] });
        await v.settle();
        return v.reads;
      };
      expect(await evictThenWrite()).toEqual(["cache", "fetch"]);
      expect(await evictThenWrite()).toEqual(["cache"]);
      await show(v);
      expect(await evictThenWrite()).toEqual(["cache", "fetch"]);
    },
  );

  it("leaves a part whose fetch failed to the next ordinary read", async () => {
    const v = scripted();
    v.failing(page);
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
  });

  it("a change's own fetch does not allow another refill", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    v.emit({ written: [tail] });
    await v.settle();
    v.emit({ removed: [tail] });
    await v.settle();
    v.emit({ evicted: [page] });
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch", "fetch", "cache"]);
  });

  it("a cache-only read that widens the range keeps the evictions and the bound", async () => {
    // As the reference clients' refresh(): each live bar extends the range.
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    for (const end of [210, 220, 230]) {
      v.move({ start: 100, end });
      await v.read("cache");
      await v.settle();
      v.emit({ evicted: [page] });
    }
    expect(v.reads).toEqual(["fetch", "cache", "fetch", "cache", "cache"]);
  });

  it("a fetch of the view's own takes the place of the scheduled one", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    await v.read("cache");
    await until(() => v.clock.count() === 1);
    await v.read("fetch");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it("a disposed view schedules nothing when its read lands", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    const landing = v.read("cache");
    v.views.dispose();
    await landing;
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
    expect(v.clock.count()).toBe(0);
  });
});

describe("a vanilla series under a real memory budget", () => {
  const PAGE_SLOTS = 4;
  /** One page: four f64 values and one byte of presence bits. */
  const PAGE_BYTES = PAGE_SLOTS * 8 + 1;
  const cacheConfig = (id: string): CacheConfig => ({
    id,
    interval: 1,
    fields: { value: "f64" },
    segmentSlotCap: PAGE_SLOTS,
  });
  const times = (start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const shown: Range = { start: 0, end: 11 };

  interface Fetched {
    cacheId: string;
    range: Range;
  }
  const fetched = (): Fetched[] =>
    (globalThis as unknown as { __evicted: Fetched[] }).__evicted;
  const fetcher = `data:text/javascript,${encodeURIComponent(`
    export default {
      async fetch({ cacheId, range }) {
        globalThis.__evicted.push({ cacheId, range });
        const timestamps = [];
        for (let t = range.start; t <= range.end; t++) timestamps.push(t);
        return { timestamps, fields: { value: timestamps } };
      },
    };
  `)}`;

  async function charted(pages: number) {
    (globalThis as unknown as { __evicted: Fetched[] }).__evicted = [];
    let client: TscacheClient | undefined;
    const connection = connect(async () => {
      client = await createClient({
        mode: "in-process",
        fetcher: { module: fetcher },
        memoryBudget: pages * PAGE_BYTES,
      });
      return client;
    });
    opened.push(connection);
    await until(() => connection.state.status === "connected");
    const live = client as TscacheClient;
    const clock = frames();
    const answers: Answer[] = [];
    const chart = series(connection, {
      config: cacheConfig("view"),
      render: (answer) => answers.push(answer),
      fail: (error) => failures.push(error),
      frame: clock.frame,
    });
    opened.push(chart);
    const cache = await live.cache(cacheConfig("view"));
    const evictions: Range[] = [];
    cache.on("cacheChanged", ({ evicted }) => {
      evictions.push(...(evicted ?? []));
    });
    /** Runs the view's frames until it asks for no more reads. */
    async function settle(): Promise<void> {
      for (let i = 0; clock.count() > 0; i++) {
        if (i === 20) throw new Error("the view reads in a loop");
        const before = answers.length;
        clock.run();
        await until(() => answers.length > before);
        // A later answer on the same port: the view's events have arrived.
        await live.memoryStats();
      }
    }
    return {
      chart,
      client: live,
      cache,
      clock,
      answers,
      evictions,
      settle,
      fetches: () => fetched().filter((f) => f.cacheId === "view").length,
      last: () => answers.at(-1)?.result as GetResult,
    };
  }

  it("heals the evicted bars after a live bar (E4)", async () => {
    const c = await charted(4);
    c.chart.show(shown);
    await until(() => c.answers.length === 1);
    await c.settle();
    expect(Array.from(c.last().timestamps)).toEqual(times(0, 11));
    expect(c.fetches()).toBe(1);

    // Another view's read takes the room of this view's oldest page.
    const other = await c.client.cache(cacheConfig("other"));
    await other.get({ start: 0, end: 7 });
    expect(c.evictions).toEqual([{ start: 0, end: 3 }]);
    // The eviction alone reads nothing (N99).
    expect(c.clock.count()).toBe(0);
    const drawn = c.answers.length;

    await c.cache.put({ timestamps: [11], fields: { value: [99] } });
    await c.settle();
    expect(c.answers.length).toBeGreaterThan(drawn);
    expect(c.last().misses).toEqual([]);
    expect(Array.from(c.last().timestamps)).toEqual(times(0, 11));
    expect(c.last().fields.value?.at(-1)).toBe(99);
    expect(c.fetches()).toBe(2);
  });

  it("a budget smaller than the view fetches once more per show(), never in a loop", async () => {
    const c = await charted(2);
    c.chart.show(shown);
    await until(() => c.answers.length === 1);
    await c.settle();
    for (let i = 0; i < 4; i++) {
      await c.cache.put({ timestamps: [11], fields: { value: [i] } });
      await c.settle();
    }
    expect(c.evictions.length).toBeGreaterThan(0);
    expect(c.fetches()).toBe(2);
  });
});
