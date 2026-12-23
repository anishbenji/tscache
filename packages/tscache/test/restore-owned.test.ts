// A load that gives its records up (`owned`) must leave the cache exactly as
// one that copies them, on pages long enough for the store to keep their
// buffers (architecture §4.10.5).
import { describe, expect, it } from "vitest";
import { batchOf, MINUTE, pages, type Shape, series } from "../bench/fixtures";
import { CacheState, cacheInternals } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { cacheRecordOf, pageRecordsOf } from "../src/persist/records";
import type { DenseSegment } from "../src/segment/dense";
import { segmentFromPayload } from "../src/segment/payload";
import type { DenseSegmentPayload } from "../src/types";
import "./setup-restore";

const DAYS = 40;
const recordsOf = (state: CacheState) => ({
  cache: cacheRecordOf(state),
  pages: pageRecordsOf(state),
});
const fields = { open: "f64", close: "f64", volume: "u32" } as const;
const fresh = () =>
  new CacheState(resolveCacheConfig({ id: "c", interval: MINUTE, fields }));

function source(shape: Shape) {
  const s = series(shape, DAYS);
  const state = fresh();
  for (const { batch, range } of pages(s, 1)) {
    const { open, close, volume } = batch.fields as Record<
      keyof typeof fields,
      Float64Array
    >;
    state.put(
      { timestamps: batch.timestamps, fields: { open, close, volume } },
      { range },
    );
  }
  return { s, state };
}

const restored = (records: ReturnType<typeof recordsOf>, owned: boolean) => {
  const state = fresh();
  const result = state.restore({ ...structuredClone(records), owned });
  return { state, result };
};

const layout = (state: CacheState) =>
  cacheInternals(state).store.segments.map((s) => [s.extent, s.size]);

describe.each(["allDay", "sessions", "dropout"] as const)("%s", (shape) => {
  const { s, state } = source(shape);
  const records = recordsOf(state);

  it("restores the same cache whether or not it keeps the buffers", () => {
    const copied = restored(records, false);
    const owned = restored(records, true);
    expect(owned.result).toEqual(copied.result);
    expect(owned.result.rewrite).toBe(false);
    expect(owned.state.get(s.range)).toEqual(state.get(s.range));
    expect(layout(owned.state)).toEqual(layout(state));
    expect(recordsOf(owned.state)).toEqual(records);
  });

  it("keeps the buffers of a long segment without absent slots, and no other", () => {
    const stored = structuredClone(records);
    const longest = stored.pages
      .flatMap((p) => p.snapshot.segments)
      .reduce((a, b) => (a.count > b.count ? a : b));
    const into = fresh();
    into.restore({ ...stored, owned: true });
    new Float64Array(longest.fields[0]?.data as ArrayBuffer)[0] = 12_345;
    const t = longest.start;
    const kept = into.get({ start: t, end: t }).fields.open?.[0] === 12_345;
    // The longest segment of a series with dropouts has absent slots.
    expect(kept).toBe(shape !== "dropout");
  });

  it("takes the same writes afterwards", () => {
    const a = restored(records, true).state;
    const b = restored(records, false).state;
    const { end } = s.range;
    const day = 1440 * MINUTE;
    for (const cache of [a, b]) {
      // An overwrite, a hole cut in the middle, and an append.
      const middle = { start: end - 20 * day, end: end - 19 * day };
      const { batch } = { batch: batchOf(s, middle) };
      const n = batch.timestamps.length;
      const ones = Array.from({ length: n }, () => 1);
      cache.put(
        {
          timestamps: batch.timestamps,
          fields: { open: ones, close: ones, volume: ones },
        },
        { range: middle },
      );
      cache.put(
        { timestamps: [], fields: { open: [], close: [], volume: [] } },
        { range: { start: end - 10 * day, end: end - 10 * day + 99 * MINUTE } },
      );
      cache.put({
        timestamps: [end + MINUTE],
        fields: { open: [7], close: [8], volume: [9] },
      });
    }
    expect(recordsOf(a)).toEqual(recordsOf(b));
    const all = { start: s.range.start, end: end + MINUTE };
    expect(a.get(all)).toEqual(b.get(all));
  });
});

it("zeroes values stored under absent slots", () => {
  const { state } = source("dropout");
  const records = structuredClone(recordsOf(state));
  let poisoned = 0;
  for (const { mask, count, fields: columns } of records.pages.flatMap(
    (p) => p.snapshot.segments,
  )) {
    for (let i = 0; i < count; i++) {
      if ((((mask as Uint8Array)[i >> 3] as number) >> (i & 7)) & 1) continue;
      new Float64Array(columns[0]?.data as ArrayBuffer)[i] = 666;
      poisoned++;
    }
  }
  expect(poisoned).toBeGreaterThan(0);
  const into = fresh();
  into.restore({ ...records, owned: true });
  for (const segment of cacheInternals(into).store.segments) {
    const { mask, fields: columns } = (
      segment as DenseSegment
    ).transferPayload();
    const open = new Float64Array(columns[0]?.data as ArrayBuffer);
    open.forEach((v, i) => {
      if (((mask[i >> 3] as number) >> (i & 7)) & 1) return;
      expect(v).toBe(0);
    });
  }
});

it("gives two segments of a page that name one buffer their own values", () => {
  const state = fresh();
  const at = (slot: number) => ({
    timestamps: Array.from({ length: 100 }, (_, i) => (slot + i) * MINUTE),
    fields: {
      open: Array.from({ length: 100 }, () => 1),
      close: Array.from({ length: 100 }, () => 2),
      volume: Array.from({ length: 100 }, () => 3),
    },
  });
  state.put(at(0));
  state.put(at(600));
  const records = structuredClone(recordsOf(state));
  const [a, b] = records.pages.flatMap((p) => p.snapshot.segments);
  const shared = a?.fields[0]?.data as ArrayBuffer;
  (b?.fields[0] as { data: ArrayBuffer }).data = shared;
  const into = fresh();
  // One record, one clone: IndexedDB keeps the shared identity too.
  into.restore({ ...structuredClone(records), owned: true });
  into.put({
    timestamps: [0],
    fields: { open: [777], close: [2], volume: [3] },
  });
  const t = 600 * MINUTE;
  expect(into.get({ start: t, end: t }).fields.open?.[0]).toBe(1);
});

it("asks for no rewrite when a removal split a page's coverage", () => {
  const { state } = source("allDay");
  const middle = 600 * MINUTE + (state.config.alignmentOffset ?? 0);
  const { start } = cacheInternals(state).coverage.ranges()[0] as {
    start: number;
  };
  const t = start * MINUTE + middle;
  state.invalidate({ start: t, end: t });
  const records = recordsOf(state);
  const { state: into, result } = restored(records, true);
  expect(result).toEqual(restored(records, false).result);
  expect(result.rewrite).toBe(false);
  expect(recordsOf(into)).toEqual(records);
});

it("does not wipe a buffer another segment of the page still reads", () => {
  const make = () => {
    const state = fresh();
    for (const from of [0, 1000]) {
      const slots = Array.from({ length: 100 }, (_, i) => from + i).filter(
        (slot) => from > 0 || slot < 8 || slot > 10,
      );
      const column = slots.map((slot) => slot % 1000);
      state.put({
        timestamps: slots.map((slot) => slot * MINUTE),
        fields: { open: column, close: column, volume: column },
      });
    }
    const records = structuredClone(recordsOf(state));
    const [a, b] = records.pages.flatMap((p) => p.snapshot.segments);
    // The whole segment's buffer, named by the one with absent slots as well.
    (a?.fields[0] as { data: unknown }).data = b?.fields[0]?.data;
    return structuredClone(records);
  };
  const into = fresh();
  into.restore({ ...make(), owned: true });
  const t = { start: 1008 * MINUTE, end: 1010 * MINUTE };
  expect(Array.from(into.get(t).fields.open ?? [])).toEqual([8, 9, 10]);
});

it("drops the provisional points of a page without absent slots", () => {
  const { s, state } = source("allDay");
  const records = structuredClone(recordsOf(state));
  const finalizedUntil = s.range.end - 1000 * MINUTE;
  const into = new CacheState(
    resolveCacheConfig({ id: "c", interval: MINUTE, fields, finalizedUntil }),
  );
  into.restore({ ...records, owned: true });
  const after = { start: finalizedUntil, end: s.range.end };
  expect(into.get(after).timestamps).toHaveLength(0);
  const before = { start: s.range.start, end: finalizedUntil - MINUTE };
  expect(into.get(before)).toEqual(state.get(before));
});

describe("a payload changed after it was decoded", () => {
  const grid = { interval: 1, alignmentOffset: 0 };
  const COUNT = 100;
  const decoded = (owned: boolean) => {
    const a = new Float64Array(COUNT).fill(1);
    const mask = new Uint8Array(Math.ceil(COUNT / 8)).fill(0xff);
    mask[12] = 0x0f;
    const payload: DenseSegmentPayload = {
      format: 1,
      layout: "dense",
      ...grid,
      start: 0,
      count: COUNT,
      mask,
      fields: [{ name: "a", dtype: "f64", data: a.buffer }],
    };
    const segment = segmentFromPayload(
      payload,
      { grid, fields: { a: "f64" }, slotCap: 1024 },
      owned,
    );
    return { segment, a, mask };
  };

  it("leaves a copied segment as it was", () => {
    const { segment, a, mask } = decoded(false);
    a.fill(9);
    mask.fill(0);
    expect(segment.lookup(5)).toEqual({ a: 1 });
  });

  it("leaves the mask of an owned segment as it was", () => {
    const { segment, mask } = decoded(true);
    mask.fill(0);
    expect(segment.lookup(5)).toEqual({ a: 1 });
    expect(segment.lookup(COUNT - 1)).toEqual({ a: 1 });
  });
});
