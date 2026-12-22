// What the block paths of a put and a load must not depend on: how often a
// timestamp is read, what a caller's buffer overrides, how the same bars were
// batched, and how many segments a page has (architecture §4.2, §4.3, §4.10.5).
import { describe, expect, it, vi } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { PutError } from "../src/errors";
import { cacheRecordOf, pageRecordsOf } from "../src/persist/records";
import { DenseSegment } from "../src/segment/dense";
import type { CacheConfig, Dtype } from "../src/types";
import "./setup-restore";

const N = 64;
const cache = (dtype: Dtype = "f64", options: Partial<CacheConfig> = {}) =>
  new CacheState(
    resolveCacheConfig({
      id: "c",
      interval: 1,
      fields: { v: dtype },
      ...options,
    }),
  );
const slots = (n: number, step = 1) =>
  Array.from({ length: n }, (_, i) => i * step);
const everything = { start: 0, end: 100_000 };

/** `values`, whose element `at` reads as each of `reads` in turn, then as the last. */
function changing(values: number[], at: number, reads: number[]): number[] {
  let k = 0;
  return Object.defineProperty(values, at, {
    get: () => reads[Math.min(k++, reads.length - 1)],
  });
}

describe("timestamps that change between reads", () => {
  it("rejects a batch whose timestamp was misaligned when it was converted", () => {
    const state = cache();
    const timestamps = changing(slots(16), 15, [15.5, 15]);
    expect(() => state.put({ timestamps, fields: { v: slots(16) } })).toThrow(
      PutError,
    );
    expect(state.get(everything).timestamps).toHaveLength(0);
  });

  it("rejects a batch that was out of order when it was converted", () => {
    const state = cache();
    // The first and the last still span as many slots as there are points.
    const timestamps = changing(slots(16), 7, [12, 7]);
    expect(() => state.put({ timestamps, fields: { v: slots(16) } })).toThrow(
      PutError,
    );
    expect(state.get(everything).timestamps).toHaveLength(0);
  });
});

describe("a range and timestamps that change between reads", () => {
  const range = { start: 0, end: 15 };
  const put = (reads: number[]) => {
    const state = cache();
    state.put({ timestamps: slots(16), fields: { v: slots(16) } }, { range });
    const batch = {
      timestamps: changing(slots(16), 15, reads),
      fields: { v: slots(16).map(() => 7) },
    };
    return { state, again: () => state.put(batch, { range }) };
  };

  it("rejects a point converted outside it, and keeps the coverage", () => {
    const { state, again } = put([40, 15]);
    expect(again).toThrow(
      expect.objectContaining({
        code: "range-mismatch",
        offenderIndex: 15,
        offenderTimestamp: 40,
      }),
    );
    expect(state.coverage(everything)).toEqual([range]);
    expect(state.get(range).fields.v?.[3]).toBe(3);
  });

  it("accepts points converted inside it", () => {
    const { state, again } = put([15, 99]);
    again();
    expect(state.get(range).fields.v?.[15]).toBe(7);
  });
});

it("hydrates the bytes of a mask, whatever length it claims", () => {
  const source = cache();
  source.put({ timestamps: slots(N), fields: { v: slots(N) } });
  const snapshot = source.snapshot({ start: 0, end: N - 1 });
  const mask = new Uint8Array(N / 4).fill(0xff);
  Object.defineProperty(mask, "length", { value: N / 8 });
  for (const segment of snapshot.segments) segment.mask = mask;
  const into = cache();
  into.hydrate(snapshot);
  expect(into.get(everything)).toEqual(source.get(everything));
});

it("hydrates the bytes of a buffer, whatever its slice returns", () => {
  const source = cache("f32");
  source.put({ timestamps: slots(N), fields: { v: slots(N).map(() => 17) } });
  const snapshot = source.snapshot({ start: 0, end: N - 1 });
  for (const { mask, fields } of snapshot.segments) {
    for (const { data } of fields) {
      Object.assign(data, { slice: () => new ArrayBuffer(data.byteLength) });
      Object.assign(data, { constructor: undefined });
    }
    Object.assign(mask, { slice: () => new Uint8Array(mask.length) });
  }
  const into = cache("f32");
  into.hydrate(snapshot);
  const got = into.get({ start: 0, end: N - 1 });
  expect(Array.from(got.fields.v ?? [])).toEqual(slots(N).map(() => 17));
});

describe("NaN in a payload", () => {
  const bytes = (state: CacheState) =>
    state
      .snapshot({ start: 0, end: N - 1 })
      .segments.flatMap((s) =>
        s.fields.map((f) => Array.from(new Uint8Array(f.data))),
      );

  it.each([
    ["f32", new Uint32Array(N).fill(0x7f80_0001), Float32Array],
    ["f64", new BigUint64Array(N).fill(0xfff0_0000_0000_0001n), Float64Array],
  ] as const)(
    "has one form for %s, however the bars were batched",
    (dtype, bits, Values) => {
      const v = new Values(bits.buffer);
      const once = cache(dtype);
      once.put({ timestamps: slots(N), fields: { v } });
      const single = cache(dtype);
      for (let i = 0; i < N; i++) {
        single.put({ timestamps: [i], fields: { v: v.slice(i, i + 1) } });
      }
      const plain = cache(dtype);
      plain.put({
        timestamps: slots(N),
        fields: { v: slots(N).map(() => Number.NaN) },
      });
      expect(bytes(once)).toEqual(bytes(plain));
      expect(bytes(single)).toEqual(bytes(plain));
    },
  );
});

it("looks at few segments for each part of a page it takes over", () => {
  const PARTS = 2000;
  const options = { gapSplitK: 1 };
  const source = cache("f64", options);
  for (const t of slots(PARTS, 3)) {
    source.put({ timestamps: [t], fields: { v: [t] } });
  }
  const records = structuredClone({
    cache: cacheRecordOf(source),
    pages: pageRecordsOf(source),
  });
  const into = cache("f64", options);
  const extent = vi.spyOn(DenseSegment.prototype, "extent", "get");
  into.restore({ ...records, owned: true });
  const looks = extent.mock.calls.length;
  extent.mockRestore();
  expect(looks / PARTS).toBeLessThan(60);
  expect(into.get(everything)).toEqual(source.get(everything));
});
