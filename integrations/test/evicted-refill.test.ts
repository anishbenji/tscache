import {
  type CacheConfig,
  type CacheHandle,
  type ClientEvents,
  createClient,
  type GetResult,
  InvalidRangeError,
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

/** One macrotask: every microtask queued before it has run. */
function turn(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });
}

/** `ranges`, with each read of a bound counted: a cost no clock measures. */
function counted(ranges: Range[]): { ranges: Range[]; reads(): number } {
  let reads = 0;
  return {
    ranges: ranges.map(({ start, end }) => ({
      get start() {
        reads++;
        return start;
      },
      get end() {
        reads++;
        return end;
      },
    })),
    reads: () => reads,
  };
}

describe("ViewReads and evicted ranges", () => {
  const shown: Range = { start: 100, end: 200 };
  const page: Range = { start: 100, end: 130 };
  const tail: Range = { start: 200, end: 200 };

  /** A view of a cache whose events and answers the test writes itself. */
  function scripted(interval: CacheConfig["interval"] = 10) {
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
      interval,
      reread: () => void read(),
      frame: clock.frame,
    });
    opened.push(views);
    async function read(
      mode?: ReadMode,
      cache: CacheHandle | Promise<CacheHandle> = handle,
    ): Promise<void> {
      await views.read(cache, range, owner, mode).answer;
    }
    /** Runs frames until none is queued: what the view does by itself. */
    async function settle(): Promise<void> {
      // Each answer here resolves in microtasks, so one macrotask ends them.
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
      handle,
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

  it("keeps the rest of a calendar eviction across a clock change", async () => {
    // New York opens at 14:30Z on 7 March and 13:30Z on the 8th: 23 hours.
    const v = scripted({ unit: "day", zone: "America/New_York", at: "09:30" });
    const open = (day: number) => Date.UTC(2026, 2, day, day < 8 ? 14 : 13, 30);
    v.move({ start: open(6), end: open(10) });
    await v.read("fetch");
    v.missing({ start: open(8), end: open(8) });
    v.emit({ evicted: [{ start: open(7), end: open(8) }] });
    v.emit({ written: [{ start: open(7), end: open(7) }] });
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

  it.each<{ name: string; events: Partial<Changed>[] }>([
    {
      name: "in the clear's own event",
      events: [{ written: [tail], cleared: true, evicted: [page] }],
    },
    {
      name: "in a later event",
      events: [
        { written: [tail], cleared: true },
        { evicted: [page] },
        { written: [tail] },
      ],
    },
  ])(
    "an eviction after a version clear is not refilled until a fetching read ($name)",
    async ({ events }) => {
      const v = scripted();
      await v.read("fetch");
      v.missing(shown);
      for (const event of events) v.emit(event);
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache"]);

      await v.read("fetch");
      v.emit({ evicted: [page] });
      v.emit({ written: [tail] });
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache", "fetch", "cache", "fetch"]);
    },
  );

  /** A view whose refill waits for its frame. */
  async function refillQueued(parts: Range[] = [page], evicted = parts) {
    const v = scripted();
    await v.read("fetch");
    v.missing(...parts);
    v.emit({ evicted });
    v.emit({ written: [tail] });
    v.clock.run();
    await until(() => v.clock.count() === 1);
    expect(v.reads).toEqual(["fetch", "cache"]);
    return v;
  }

  it("a version clear withdraws a refill still waiting for its frame (N84)", async () => {
    const v = await refillQueued();
    v.emit({ written: [tail], cleared: true });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache"]);

    // A removal's fetch ends the clear's hold on refills, but allows none
    // itself: the one below is the withdrawn one, which fetched nothing.
    v.emit({ removed: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
    v.reads.length = 0;
    for (let i = 0; i < 2; i++) {
      v.emit({ evicted: [page] });
      v.emit({ written: [tail] });
      await v.settle();
    }
    expect(v.reads).toEqual(["cache", "fetch", "cache"]);
  });

  it.each<{ name: string; events: Partial<Changed>[] }>([
    { name: "a clear that wrote nothing", events: [{ cleared: true }] },
    {
      name: "a removal before the version clear",
      events: [{ removed: [tail] }, { written: [tail], cleared: true }],
    },
    {
      name: "a removal after the version clear",
      events: [{ written: [tail], cleared: true }, { removed: [tail] }],
    },
  ])(
    "the frame of a withdrawn refill still fetches for $name (N84)",
    async ({ events }) => {
      const v = await refillQueued();
      for (const event of events) v.emit(event);
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
    },
  );

  it("a cache-only read leaves a refill waiting for its frame in place", async () => {
    const v = await refillQueued();
    v.missing();
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
  });

  it("a cache-only move takes back a refill queued for the range it left", async () => {
    const v = await refillQueued();
    v.move({ start: 300, end: 400 });
    v.missing({ start: 350, end: 350 });
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache"]);

    // It fetched nothing, so the one fetch is still there.
    v.reads.length = 0;
    const evicted = { start: 300, end: 330 };
    v.missing(evicted);
    v.emit({ evicted: [evicted] });
    v.emit({ written: [{ start: 400, end: 400 }] });
    await v.settle();
    expect(v.reads).toEqual(["cache", "fetch"]);
  });

  it("a cache-only move refills a part evicted while the refill it takes back waited", async () => {
    const v = await refillQueued();
    const next = { start: 150, end: 200 };
    v.emit({ evicted: [next] });
    v.move(next);
    v.missing(next);
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
  });

  it.each<{ name: string; event: Partial<Changed>; missing: Range[] }>([
    {
      name: "withdrawn",
      event: { written: [tail], removed: [page] },
      missing: [page],
    },
    { name: "written back", event: { written: [page] }, missing: [] },
  ])(
    "a refill still waiting for its frame is taken back when its part is $name",
    async ({ event, missing }) => {
      const v = await refillQueued();
      v.missing(...missing);
      v.emit(event);
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache", "cache"]);
    },
  );

  it("a write beside the evicted part leaves the waiting refill in place", async () => {
    // Or a live feed that writes in every frame would put it off for ever.
    const v = await refillQueued();
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it.each<{ side: string; missing: Range; evicted: Range; written: Range }>([
    {
      side: "before",
      missing: page,
      evicted: { start: 0, end: 130 },
      written: { start: 0, end: 90 },
    },
    {
      side: "after",
      missing: { start: 170, end: 200 },
      evicted: { start: 170, end: 300 },
      written: { start: 210, end: 300 },
    },
  ])(
    "a write $side the view leaves the refill of an eviction that reaches there in place",
    async ({ missing, evicted, written }) => {
      const v = await refillQueued([missing], [evicted]);
      v.emit({ written: [written] });
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
    },
  );

  it("a write to what a narrowing cache-only move left leaves the refill in place", async () => {
    const v = scripted();
    await v.read("fetch");
    v.emit({ evicted: [shown] });
    const narrow = { start: 130, end: 170 };
    v.move(narrow);
    v.missing(narrow);
    await v.read("cache");
    await until(() => v.clock.count() === 1);
    v.emit({ written: [{ start: 100, end: 120 }] });
    v.emit({ written: [{ start: 180, end: 200 }] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it("a refill taken back for one part is queued again for another still missing", async () => {
    const other = { start: 150, end: 170 };
    const v = await refillQueued([page, other]);
    v.emit({ written: [tail], removed: [page] });
    v.clock.run();
    await until(() => v.clock.count() === 1);
    expect(v.reads).toEqual(["fetch", "cache", "cache"]);
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
  });

  it("a cache-only move to an invalid range rejects and leaves the refill to the next valid one", async () => {
    const v = await refillQueued();
    const invalid = { start: 200, end: 100 };
    const rejecting = {
      ...v.handle,
      get: () => Promise.reject(new InvalidRangeError("start > end")),
    } as unknown as CacheHandle;
    v.move(invalid);
    const { answer } = v.views.read(rejecting, invalid, "client", "cache");
    await expect(answer).rejects.toBeInstanceOf(InvalidRangeError);
    // A frame left here would read the invalid range again.
    expect(v.clock.count()).toBe(0);

    v.move(shown);
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
  });

  it("a cache-only read of a wider range queues the refill again", async () => {
    const v = await refillQueued();
    v.move({ start: 100, end: 210 });
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
  });

  it("a cache-only move keeps an eviction at the new range's snapped edge", async () => {
    const v = scripted();
    v.move({ start: 105, end: 195 });
    await v.read("fetch");
    v.emit({ evicted: [{ start: 0, end: 100 }] });
    v.move({ start: 105, end: 205 });
    v.missing({ start: 100, end: 100 });
    await v.read("cache");
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it("a view that slides by cache-only reads forgets the evictions behind it", async () => {
    const pages = 200;
    const at = (n: number): Range => ({ start: n * 100, end: n * 100 + 90 });
    const v = scripted();
    v.move(at(0));
    await v.read("fetch");
    for (let n = 1; n <= pages; n++) {
      // Page n's put evicts the page on screen.
      v.emit({ written: [at(n)], evicted: [at(n - 1)] });
      v.move(at(n));
      await v.read("cache");
    }

    // A miss is compared with each noted part before it: none is left.
    const miss = counted([at(pages)]);
    v.missing(...miss.ranges);
    await v.read("cache");
    await v.settle();
    expect(miss.reads()).toBeLessThan(20);

    v.move(at(0));
    v.missing(at(0));
    await v.read("cache");
    await v.settle();
    expect(v.reads.filter((how) => how === "fetch")).toHaveLength(1);
  });

  it("a write that withdraws the evicted part does not fetch it", async () => {
    // As a put that sets the first watermark: it removes what lies past it.
    const v = scripted();
    await v.read("fetch");
    v.emit({ evicted: [page] });
    v.missing(page);
    v.emit({ written: [tail], removed: [page] });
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

  it("an older answer leaves the refill to a show() still waiting for its handle", async () => {
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ evicted: [page] });
    const older = v.read("cache");
    let connected: (handle: CacheHandle) => void = () => {};
    const show = v.read(
      "fetch",
      new Promise<CacheHandle>((resolve) => {
        connected = resolve;
      }),
    );
    await older;
    expect(v.reads).toEqual(["fetch", "cache"]);
    expect(v.clock.count()).toBe(0);

    connected(v.handle);
    await show;
    v.emit({ evicted: [page] });
    v.emit({ written: [tail] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch", "cache", "fetch"]);
  });

  it.each<{
    name: string;
    evicted: Range;
    written: Range[];
    missing: Range;
    refills: boolean;
  }>([
    {
      name: "all of it, then withdrawn",
      evicted: page,
      written: [page],
      missing: page,
      refills: false,
    },
    {
      name: "its middle, then withdrawn",
      evicted: shown,
      written: [{ start: 140, end: 160 }],
      missing: { start: 140, end: 160 },
      refills: false,
    },
    {
      name: "its middle, the bar before it still evicted",
      evicted: shown,
      written: [{ start: 140, end: 160 }],
      missing: { start: 130, end: 130 },
      refills: true,
    },
    {
      name: "its middle, the bar after it still evicted",
      evicted: shown,
      written: [{ start: 140, end: 160 }],
      missing: { start: 170, end: 170 },
      refills: true,
    },
    {
      // No bar lies between 130 and 140, so nothing evicted is left there.
      name: "its middle and the piece before, then withdrawn",
      evicted: shown,
      written: [{ start: 140, end: 160 }, page],
      missing: { start: 100, end: 160 },
      refills: false,
    },
    {
      name: "its middle and the piece after, then withdrawn",
      evicted: shown,
      written: [
        { start: 140, end: 160 },
        { start: 170, end: 200 },
      ],
      missing: { start: 140, end: 200 },
      refills: false,
    },
  ])(
    "another reader writes back $name: refills $refills",
    async ({ evicted, written, missing, refills }) => {
      const v = scripted();
      await v.read("fetch");
      v.emit({ evicted: [evicted] });
      for (const part of written) v.emit({ written: [part] });
      await v.settle();
      expect(v.reads).toEqual(["fetch", "cache"]);

      v.missing(missing);
      // A part still evicted is missing without a removal.
      v.emit({ written: [tail], removed: refills ? [] : [missing] });
      await v.settle();
      expect(v.reads).toEqual([
        "fetch",
        "cache",
        "cache",
        ...(refills ? ["fetch"] : []),
      ]);
    },
  );

  it("a part written and then evicted by one call is evicted", async () => {
    // The budget is enforced after the write (N99).
    const v = scripted();
    await v.read("fetch");
    v.missing(page);
    v.emit({ written: [page], evicted: [page] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "fetch"]);
  });

  it("notes and matches thousands of separate parts in linear work", async () => {
    const parts = 2_500;
    const v = scripted();
    v.move({ start: 0, end: parts * 20 });
    await v.read("fetch");
    /** Every other bar: `offset` 0 for the evicted ones, 10 for the rest. */
    const bars = (offset: number) =>
      Array.from({ length: parts }, (_, i) => ({
        start: i * 20 + offset,
        end: i * 20 + offset,
      }));
    const last = { start: parts * 20, end: parts * 20 };

    const evicted = counted(bars(0));
    v.emit({ evicted: evicted.ranges });
    expect(evicted.reads()).toBeLessThan(parts * 20);

    const others = counted(bars(10));
    v.missing(...others.ranges);
    v.emit({ written: [last] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
    expect(others.reads()).toBeLessThan(parts * 20);

    // All but one are written back; the one left is still found.
    const kept = 1_234;
    v.emit({ written: bars(0).filter((_, i) => i !== kept) });
    v.missing(...bars(0).filter((_, i) => i !== kept));
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache"]);
    v.missing(...bars(0));
    v.emit({ written: [last] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "cache", "fetch"]);
  });

  it("joins overlapping evictions, none of which contains another", async () => {
    const events = 2_500;
    const v = scripted();
    v.move({ start: 0, end: 100_000 });
    await v.read("fetch");
    for (let i = 0; i < events; i++) {
      v.emit({ evicted: [{ start: i * 10, end: i * 10 + 1_000 }] });
    }
    const end = (events - 1) * 10 + 1_000;

    // A miss past them is compared with the one joined part, not with each.
    const past = counted([{ start: end + 10, end: end + 10 }]);
    v.missing(...past.ranges);
    v.emit({ written: [{ start: 100_000, end: 100_000 }] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache"]);
    expect(past.reads()).toBeLessThan(20);

    v.missing({ start: end, end });
    v.emit({ written: [{ start: 100_000, end: 100_000 }] });
    await v.settle();
    expect(v.reads).toEqual(["fetch", "cache", "cache", "fetch"]);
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
  /** Holds every fetch from now on, until the function it returns is called. */
  function holdFetches(): () => void {
    let release: () => void = () => {};
    (globalThis as unknown as { __held: Promise<void> }).__held = new Promise(
      (resolve) => {
        release = resolve;
      },
    );
    return () => release();
  }
  const fetcher = `data:text/javascript,${encodeURIComponent(`
    export default {
      async fetch({ cacheId, range }) {
        globalThis.__evicted.push({ cacheId, range });
        await globalThis.__held;
        const timestamps = [];
        for (let t = range.start; t <= range.end; t++) timestamps.push(t);
        return { timestamps, fields: { value: timestamps } };
      },
    };
  `)}`;

  async function charted(pages: number) {
    (globalThis as unknown as { __evicted: Fetched[] }).__evicted = [];
    holdFetches()();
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

  it("a new version's write that evicts its own first page fetches nothing (N84)", async () => {
    const c = await charted(2);
    const put = (start: number, end: number, version: string) =>
      c.cache.put({
        timestamps: times(start, end),
        fields: { value: times(start, end) },
        meta: { version },
      });
    const view: Range = { start: 0, end: 7 };
    await put(0, 7, "1");
    c.chart.show(view);
    await until(() => c.answers.length === 1);
    await c.settle();
    expect(Array.from(c.last().timestamps)).toEqual(times(0, 7));
    const before = c.fetches();

    await put(4, 15, "2");
    expect(c.evictions).toEqual([{ start: 4, end: 7 }]);
    await c.settle();
    expect(c.last().misses).toEqual([{ range: view, reason: "uncached" }]);
    expect(c.fetches()).toBe(before);
  });

  it("refresh() of an invalid range after an eviction reaches fail()", async () => {
    const c = await charted(4);
    c.chart.show(shown);
    await until(() => c.answers.length === 1);
    await c.settle();
    const other = await c.client.cache(cacheConfig("other"));
    await other.get({ start: 0, end: 7 });
    expect(c.evictions).toEqual([{ start: 0, end: 3 }]);

    expect(() => c.chart.refresh({ start: 200, end: 100 })).not.toThrow();
    await until(() => failures.length === 1);
    expect(failures.splice(0)).toEqual([expect.any(InvalidRangeError)]);
  });

  it("a waiting refresh() of an invalid range reaches fail() after an eviction in flight", async () => {
    // Smaller than the view: the show()'s own write evicts part of it, and
    // that event arrives before the show()'s answer.
    const c = await charted(2);
    const release = holdFetches();
    c.chart.show(shown);
    await until(() => c.fetches() === 1);
    c.chart.refresh({ start: 200, end: 100 });
    expect(failures).toEqual([]);

    release();
    await until(() => c.answers.length === 1);
    expect(c.evictions.length).toBeGreaterThan(0);
    await until(() => failures.length === 1);
    expect(failures.splice(0)).toEqual([expect.any(InvalidRangeError)]);
  });

  /** A view whose refill waits for its frame. */
  async function refillQueued() {
    const c = await charted(4);
    c.chart.show(shown);
    await until(() => c.answers.length === 1);
    await c.settle();
    const other = await c.client.cache(cacheConfig("other"));
    await other.get({ start: 0, end: 7 });
    expect(c.evictions).toEqual([{ start: 0, end: 3 }]);

    await c.cache.put({ timestamps: [11], fields: { value: [99] } });
    const drawn = c.answers.length;
    c.clock.run();
    await until(() => c.answers.length > drawn && c.clock.count() === 1);
    expect(c.fetches()).toBe(1);
    return c;
  }

  it("refresh() of an invalid range fails once and keeps the waiting refill for a valid one", async () => {
    const c = await refillQueued();
    c.chart.refresh({ start: 200, end: 100 });
    await until(() => failures.length === 1);
    c.clock.run();
    // The same two calls as a read of the view, so they are answered after
    // one that the frame had started; the turn lets its failure be reported.
    const cache = await c.client.cache(cacheConfig("view"));
    await cache.get(shown, { cacheOnly: true });
    await turn();
    expect(failures.splice(0)).toEqual([expect.any(InvalidRangeError)]);
    expect(c.fetches()).toBe(1);

    const drawn = c.answers.length;
    c.chart.refresh(shown);
    await until(() => c.answers.length > drawn && c.clock.count() === 1);
    await c.settle();
    expect(c.last().misses).toEqual([]);
    expect(c.fetches()).toBe(2);
  });

  /** A view whose refill is in flight, held until `release` is called. */
  async function refilling() {
    const c = await refillQueued();
    const release = holdFetches();
    c.clock.run();
    await until(() => c.fetches() === 2);
    const before = c.answers.length;
    return {
      ...c,
      /** What was rendered since the refill started. */
      rendered: () => c.answers.slice(before),
      /** Lets the refill land, then waits for all the view reads after it. */
      async land() {
        release();
        // Asked after the refill, so answered after it.
        await c.cache.get(shown);
        // The view opens its cache, then reads it. The same two calls on the
        // same port end after a read the view had started: one for a show(),
        // one for a refresh() after that, one for the frame's read.
        for (let i = 0; i < 3; i++) {
          c.clock.run();
          const cache = await c.client.cache(cacheConfig("view"));
          await cache.get(shown, { cacheOnly: true });
        }
        expect(c.clock.count()).toBe(0);
      },
    };
  }

  it("a refresh() during the refill is read once the refill lands", async () => {
    const c = await refilling();
    // The last batch before the market closes: no later one repeats it.
    await c.cache.put({ timestamps: [12], fields: { value: [12] } });
    const wider = { start: shown.start, end: shown.end + 1 };
    c.chart.refresh(wider);
    await c.land();
    expect(c.rendered()[0]?.range).toEqual(shown);
    expect(c.answers.at(-1)?.range).toEqual(wider);
    expect(Array.from(c.last().timestamps)).toEqual(times(0, 12));
    expect(c.fetches()).toBe(2);
  });

  it("a show() after it takes the place of a refresh() that waits", async () => {
    const c = await refilling();
    c.chart.refresh({ start: shown.start, end: shown.end + 1 });
    const next = { start: 4, end: 11 };
    c.chart.show(next);
    await c.land();
    expect(c.rendered().length).toBeGreaterThan(0);
    for (const { range } of c.rendered()) expect(range).toEqual(next);
  });

  it("dispose() drops a refresh() that waits", async () => {
    const c = await refilling();
    c.chart.refresh({ start: shown.start, end: shown.end + 1 });
    c.chart.dispose();
    await c.land();
    expect(c.rendered()).toEqual([]);
  });
});
