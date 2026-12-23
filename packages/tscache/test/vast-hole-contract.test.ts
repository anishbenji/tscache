import { describe, expect, it, vi } from "vitest";
import { CacheState, type CacheStateHooks } from "../src/engine/cache";
import { Engine } from "../src/engine/engine";
import { SegmentStore } from "../src/engine/merge";
import { resolveCacheConfig } from "../src/engine/validate";
import { Orchestrator } from "../src/orchestrator/orchestrator";
import { pageRecordsOf } from "../src/persist/records";
import { PortClient } from "../src/rpc/port-client";
import { RpcServer } from "../src/rpc/server";
import type { CacheConfig, Range } from "../src/types";
import { PAGE_BYTES, wire } from "./m3-memory-helpers";
import { batch } from "./persist-test-helpers";

const holeSlots = 2 ** 23;
const right = holeSlots + 1;
const span = (start: number, end = start): Range => ({ start, end });
const uncached = (start: number, end: number) => ({
  range: span(start, end),
  reason: "uncached",
});
const config = {
  id: "vast-hole",
  interval: 1,
  fields: { value: "f64" },
} satisfies CacheConfig;

function state(overrides: Partial<CacheConfig> = {}, hooks?: CacheStateHooks) {
  return new CacheState(resolveCacheConfig({ ...config, ...overrides }), hooks);
}

describe.each([4, 2 ** 24])("unranged put with segmentSlotCap %i", (cap) => {
  it("claims a gap of 2^23 - 1 empty slots", () => {
    const cache = state({ segmentSlotCap: cap });
    cache.put(batch([0, holeSlots]));
    const range = span(0, holeSlots);
    expect(cache.get(range)).toMatchObject({ coverage: [range], misses: [] });
  });

  it("leaves 2^23 empty slots uncached between two single points", () => {
    const cache = state({ segmentSlotCap: cap });
    cache.put(batch([0, right]));
    expect(cache.get(span(0, right))).toMatchObject({
      timestamps: new Float64Array([0, right]),
      coverage: [span(0), span(right)],
      misses: [uncached(1, holeSlots)],
    });
  });
});

it("leaves both vast holes uncached and claims the shorter gaps in the same batch", () => {
  const cache = state();
  const middleEnd = right + 3;
  const last = middleEnd + right + 1;
  cache.put(batch([-2, 0, right, middleEnd, last]));
  expect(cache.get(span(-2, last))).toMatchObject({
    coverage: [span(-2, 0), span(right, middleEnd), span(last)],
    misses: [uncached(1, holeSlots), uncached(middleEnd + 1, last - 1)],
  });
});

it.each([
  { source: "cache", cachedUntil: right + 2, putUntil: undefined },
  { source: "put", cachedUntil: right + 5, putUntil: right + 2 },
])(
  "clips a claimed run at the $source watermark",
  ({ cachedUntil, putUntil }) => {
    const cache = state({ finalizedUntil: cachedUntil });
    const timestamps = [0, right, right + 4];
    const data = batch(timestamps);
    cache.put(
      putUntil === undefined
        ? data
        : { ...data, meta: { finalizedUntil: putUntil } },
    );
    expect(cache.get(span(0, right + 4))).toMatchObject({
      timestamps: new Float64Array(timestamps),
      coverage: [span(0), span(right, right + 1)],
      misses: [uncached(1, holeSlots), uncached(right + 2, right + 4)],
    });
  },
);

it("counts the whole hole when the watermark falls inside it", () => {
  const cache = state({ finalizedUntil: 100 });
  cache.put(batch([0, right]));
  expect(cache.coverage(span(0, right))).toEqual([span(0)]);
});

it("preserves covered gaps and uncovered points inside the hole", () => {
  const cache = state();
  cache.put(batch([]), { range: span(100, 200) });
  cache.put(batch([300], [7]));
  cache.invalidate(span(300));

  cache.put(batch([0, right]));

  expect(cache.get(span(0, right))).toMatchObject({
    timestamps: new Float64Array([0, 300, right]),
    fields: { value: new Float64Array([0, 7, right]) },
    coverage: [span(0), span(100, 200), span(right)],
    misses: [uncached(1, 99), uncached(201, holeSlots)],
  });
});

it("claims an explicit range with a vast hole and empty flanks", () => {
  const cache = state();
  const range = span(-1, right + 1);
  cache.put(batch([0, right]), { range });
  expect(cache.get(range)).toMatchObject({ coverage: [range], misses: [] });
});

it("claims the full fetched range with a vast hole and empty flanks", async () => {
  const engine = new Engine();
  engine.cache(config);
  const orchestrator = new Orchestrator(engine, () => {});
  const range = span(-1, right + 1);
  const response = batch([0, right]);
  await orchestrator.load({
    module: `data:text/javascript,${encodeURIComponent(
      `export default { fetch() { return ${JSON.stringify(response)}; } };`,
    )}`,
  });
  await orchestrator.get(config.id, range);
  expect(engine.get(config.id, range)).toMatchObject({
    timestamps: new Float64Array([0, right]),
    coverage: [range],
    misses: [],
  });
});

it("reports each run in its own persistence write change", () => {
  const onChange = vi.fn();
  state({}, { onChange }).put(batch([-2, 0, right, right + 3]));
  expect(onChange.mock.calls).toEqual([
    [{ kind: "write", slots: span(-2, 0) }],
    [{ kind: "write", slots: span(right, right + 3) }],
  ]);
});

it("reports each run in one cacheChanged.written list", async () => {
  const server = new RpcServer(new Engine(), "0.0.0");
  const { port1, port2 } = new MessageChannel();
  server.attach(port1);
  const client = await PortClient.connect(port2, {});
  try {
    const changed = vi.fn();
    client.on((event) => {
      if (event.event === "cacheChanged") changed(event.payload);
    });
    await client.request("cache", config);
    await client.request("subscribe", { cacheId: config.id });
    await client.request("put", {
      cacheId: config.id,
      batch: batch([-2, 0, right, right + 3]),
    });
    expect(changed.mock.calls).toEqual([
      [
        expect.objectContaining({
          cacheId: config.id,
          written: [span(-2, 0), span(right, right + 3)],
        }),
      ],
    ]);
  } finally {
    client.dispose();
  }
});

it("reports removal over an evicted page inside a vast hole after the put", async () => {
  const engine = new Engine({ memoryBudget: PAGE_BYTES });
  const { client, events, close } = await wire(new RpcServer(engine, "0.0.0"));
  const cacheId = config.id;
  const page = span(100, 103);
  try {
    await client.request("cache", {
      ...config,
      segmentSlotCap: 4,
      finalizedUntil: right + 1,
    });
    await client.request("subscribe", { cacheId });
    await client.request("put", {
      cacheId,
      batch: batch([page.start]),
      options: { range: page },
    });
    events.length = 0;
    await client.request("put", { cacheId, batch: batch([-4]) });
    expect(events).toMatchObject([
      { event: "cacheChanged", payload: { cacheId, evicted: [page] } },
    ]);

    // An older response watermark keeps fresh coverage from masking lost history.
    await client.request("put", {
      cacheId,
      batch: { ...batch([0, right]), meta: { finalizedUntil: 1 } },
    });
    expect(engine.coverage(cacheId, page)).toEqual([]);

    events.length = 0;
    await client.request("invalidate", { cacheId, range: page });
    expect(events).toMatchObject([
      { event: "cacheChanged", payload: { cacheId, removed: [page] } },
    ]);
  } finally {
    close();
  }
});

it("withdraws both runs and preserves coverage inside the hole when the write fails", () => {
  const cache = state();
  const range = span(-3, right + 5);
  cache.put(batch([]), { range });

  const failure = new RangeError("Array buffer allocation failed");
  const write = vi
    .spyOn(SegmentStore.prototype, "put")
    .mockImplementationOnce(() => {
      throw failure;
    });
  try {
    expect(() => cache.put(batch([-2, 0, right, right + 3]))).toThrow(failure);
  } finally {
    write.mockRestore();
  }

  expect(cache.coverage(range)).toEqual([
    span(-3),
    span(1, holeSlots),
    span(right + 4, right + 5),
  ]);
});

it.each([
  { empty: holeSlots - 1, split: false },
  { empty: holeSlots, split: true },
])("counts $empty empty slots on an offset grid", ({ empty, split }) => {
  const cache = state({ interval: 10, alignmentOffset: 3 });
  const start = -7;
  const end = 3 + 10 * empty;
  const range = span(start, end);
  cache.put(batch([start, end]));
  expect(cache.coverage(range)).toEqual(
    split ? [span(start), span(end)] : [range],
  );
});

it.each([
  { empty: holeSlots - 1, records: 257 },
  { empty: holeSlots, records: 2 },
])(
  "stores $records page records for $empty empty slots",
  ({ empty, records }) => {
    const cache = state({ segmentSlotCap: 32_768, persist: true });
    cache.put(batch([0, empty + 1]));
    expect(pageRecordsOf(cache)).toHaveLength(records);
  },
);
