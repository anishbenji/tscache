// What the block paths of a put and a load must not depend on: how often a
// timestamp is read, what a caller's buffer overrides, how the same bars were
// batched, and how many segments a page has (architecture §4.2, §4.3, §4.10.5).
import { describe, expect, it, vi } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { PutError, TscacheError } from "../src/errors";
import {
  createCalendarGrid,
  createCalendarGridContext,
  slotsOf,
} from "../src/grid";
import { cacheRecordOf, pageRecordsOf } from "../src/persist/records";
import { DenseSegment } from "../src/segment/dense";
import type { DenseSegmentPayload } from "../src/segment/types";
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

type Resizable = ArrayBuffer & { resize(byteLength: number): void };

/** A resizable buffer (ES2024, which the TypeScript lib here predates). */
const resizable = (byteLength: number) =>
  new (
    ArrayBuffer as unknown as new (
      byteLength: number,
      options: { maxByteLength: number },
    ) => Resizable
  )(byteLength, { maxByteLength: byteLength });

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

it.each(["a fixed grid", "a calendar grid"])(
  "names the misaligned timestamp it read, not a later answer, on %s",
  (grid) => {
    const interval =
      grid === "a fixed grid" ? 1 : ({ unit: "day", zone: "UTC" } as const);
    const timestamps = changing([0], 0, [0.5, 0]);
    expect(() =>
      cache("f64", { interval }).put({ timestamps, fields: { v: [1] } }),
    ).toThrow(
      expect.objectContaining({
        code: "misaligned",
        offenderIndex: 0,
        offenderTimestamp: 0.5,
      }),
    );
  },
);

it("rejects a misaligned first read on a calendar grid in a zone", () => {
  const interval = { unit: "day", zone: "America/New_York" } as const;
  const state = new CacheState(
    resolveCacheConfig({ id: "c", interval, fields: { v: "f64" } }),
  );
  // Midnights in New York in January 2026: five hours behind UTC.
  const days = slots(20).map((d) => Date.UTC(2026, 0, 1 + d, 5));
  for (const at of [0, 7, 19]) {
    const aligned = days[at] as number;
    const timestamps = changing([...days], at, [aligned + 1, aligned]);
    expect(() => state.put({ timestamps, fields: { v: slots(20) } })).toThrow(
      expect.objectContaining({ code: "misaligned", offenderIndex: at }),
    );
  }
  expect(state.coverage({ start: 0, end: Date.UTC(2027, 0) })).toEqual([]);
});

it("compares and stores one copy of a column in shared memory", () => {
  const state = cache("i32", { warnOnOverlapDiff: true });
  const range = { start: 0, end: 15 };
  state.put({ timestamps: slots(16), fields: { v: slots(16) } }, { range });
  const shared = new Int32Array(new SharedArrayBuffer(64));
  shared.set(slots(16));
  // Stands in for another agent: writes once the warnings were computed.
  const { mergeFrom } = DenseSegment.prototype;
  const seen = vi.spyOn(DenseSegment.prototype, "mergeFrom");
  seen.mockImplementation(function (this: DenseSegment, ...args) {
    shared.fill(9);
    mergeFrom.apply(this, args);
  });
  const { warnings } = state.put(
    { timestamps: slots(16), fields: { v: shared } },
    { range },
  );
  seen.mockRestore();
  expect(warnings).toEqual([]);
  expect(Array.from(state.get(range).fields.v ?? [])).toEqual(slots(16));
});

it("counts no bytes for a page it takes over without a memory budget", () => {
  const source = cache();
  source.put({ timestamps: slots(N), fields: { v: slots(N) } });
  const records = structuredClone({
    cache: cacheRecordOf(source),
    pages: pageRecordsOf(source),
  });
  const bytes = vi.spyOn(DenseSegment.prototype, "bytes", "get");
  const into = cache();
  into.restore({ ...records, owned: true });
  const reads = bytes.mock.calls.length;
  bytes.mockRestore();
  expect(reads).toBe(0);
  expect(into.get(everything)).toEqual(source.get(everything));
});

it("reports the first bad timestamp without reading past it", () => {
  const timestamps = Object.defineProperty([0.5, ...slots(16)], 1, {
    get: () => {
      throw new Error("read too far");
    },
  });
  expect(() => cache().put({ timestamps, fields: { v: slots(17) } })).toThrow(
    expect.objectContaining({ code: "misaligned", offenderIndex: 0 }),
  );
});

it("converts the typed timestamp it read when a zone lookup changes it", () => {
  const DAY = 86_400_000;
  const zone = -5 * 3_600_000;
  // More than half of one block of 512 days, so its table is computed.
  const days = Float64Array.from(
    slots(257),
    (d) => (512 * 40 + d) * DAY - zone,
  );
  const right = days[0] as number;
  days[0] = right + 1;
  const context = createCalendarGridContext({
    offsetAt: () => {
      days[0] = right;
      return zone;
    },
  });
  const interval = { unit: "day", zone: "America/New_York" } as const;
  const grid = createCalendarGrid(interval, context);
  const found = slotsOf(days, days.length, grid, new Float64Array(257));
  expect(found).toEqual({ index: 0, timestamp: right + 1 });
});

it("reads no timestamp after the first bad one on a UTC calendar grid", () => {
  const next = vi.fn(() => 86_400_000);
  const timestamps = Object.defineProperty([1, 0], 1, { get: next });
  const interval = { unit: "day", zone: "UTC" } as const;
  expect(() =>
    cache("f64", { interval }).put({ timestamps, fields: { v: [1, 2] } }),
  ).toThrow(expect.objectContaining({ code: "misaligned", offenderIndex: 0 }));
  expect(next).not.toHaveBeenCalled();
});

describe("a getter that throws after a bad timestamp", () => {
  const thrown = new Error("read too far");
  const throwing = {
    get() {
      throw thrown;
    },
  };

  it.each(["UTC", "America/New_York"])(
    "is not reported in its place on a calendar grid in %s",
    (zone) => {
      const state = new CacheState(
        resolveCacheConfig({
          id: "c",
          interval: { unit: "day", zone },
          fields: { v: "f64" },
        }),
      );
      const days = slots(3).map((d) => Date.UTC(2026, 0, 1 + d, 5));
      const late = days.map((t) => t + 1);
      const put = (values: number[], at: number) => () =>
        state.put({
          timestamps: Object.defineProperty([...values], at, throwing),
          fields: { v: slots(3) },
        });
      expect(put(late, 1)).toThrow(
        expect.objectContaining({ code: "misaligned", offenderIndex: 0 }),
      );
      // Nothing before it is wrong: what it threw is the caller's to see.
      expect(put(days, 0)).toThrow(thrown);
      if (zone !== "UTC") expect(put(days, 2)).toThrow(thrown);
      expect(state.coverage({ start: 0, end: Date.UTC(2027, 0) })).toEqual([]);
    },
  );

  it("is not reported in its place by an end of the range", () => {
    const range = Object.defineProperty({ start: 0, end: 1 }, "end", throwing);
    const put = (t: number) => () =>
      cache().put({ timestamps: [t], fields: { v: [1] } }, { range });
    expect(put(0.5)).toThrow(
      expect.objectContaining({ code: "misaligned", offenderIndex: 0 }),
    );
    expect(put(0)).toThrow(thrown);
  });
});

describe("a payload whose last field's getter shrinks what was checked", () => {
  const make = () =>
    new CacheState(
      resolveCacheConfig({
        id: "c",
        interval: 1,
        fields: { a: "f64", b: "f64" },
      }),
    );
  /** A snapshot of `N` points, with `swap` applied to its one segment. */
  const snapshotWith = (swap: (segment: DenseSegmentPayload) => Resizable) => {
    const source = make();
    source.put({ timestamps: slots(N), fields: { a: slots(N), b: slots(N) } });
    const snapshot = source.snapshot({ start: 0, end: N - 1 });
    const segment = snapshot.segments[0] as DenseSegmentPayload;
    const shrinking = swap(segment);
    const last = segment.fields[1] as DenseSegmentPayload["fields"][number];
    const { data } = last;
    Object.defineProperty(last, "data", {
      get() {
        shrinking.resize(0);
        return data;
      },
    });
    return snapshot;
  };

  it("is refused for a field's buffer", () => {
    const snapshot = snapshotWith((segment) => {
      const data = resizable(N * 8);
      (segment.fields[0] as { data: ArrayBuffer }).data = data;
      return data;
    });
    const into = make();
    expect(() => into.hydrate(snapshot)).toThrow(TscacheError);
    expect(into.get(everything).timestamps).toHaveLength(0);
  });

  it("is not looked at again by a check that can run a proxy of the caller's", () => {
    const source = make();
    source.put({ timestamps: slots(N), fields: { a: slots(N), b: slots(N) } });
    const snapshot = source.snapshot({ start: 0, end: N - 1 });
    const { fields } = snapshot.segments[0] as DenseSegmentPayload;
    const [first, last] = fields as unknown as { data: ArrayBuffer }[];
    const data = resizable(N * 8);
    Object.assign(first ?? {}, { data });
    let looks = 0;
    const proxy = new Proxy(ArrayBuffer.prototype, {
      getPrototypeOf(target) {
        if (++looks === 2) data.resize(0);
        return target;
      },
    });
    Object.setPrototypeOf(last?.data, proxy);
    const into = make();
    into.hydrate(snapshot);
    // Looked at once, so it had no second chance to shrink the other.
    expect(looks).toBe(1);
    expect(into.get(everything).timestamps).toHaveLength(N);
  });

  it("keeps every point for the mask, which was read before", () => {
    const snapshot = snapshotWith((segment) => {
      const bits = resizable(N / 8);
      segment.mask = new Uint8Array(bits).fill(0xff);
      return bits;
    });
    const into = make();
    into.hydrate(snapshot);
    expect(into.get(everything).timestamps).toHaveLength(N);
  });
});

it("accepts an empty put whose empty column was detached", () => {
  const state = cache();
  const v = new Float64Array(0);
  const range = {
    start: 0,
    get end() {
      structuredClone(null, { transfer: [v.buffer] });
      return 9;
    },
  };
  state.put({ timestamps: [], fields: { v } }, { range });
  expect(state.coverage(everything)).toEqual([{ start: 0, end: 9 }]);
});

it.each<[string, () => ArrayBuffer]>([
  [
    "is shorter than it claims",
    () =>
      Object.defineProperty(new ArrayBuffer((N - 1) * 8), "byteLength", {
        value: N * 8,
      }),
  ],
  [
    "is detached",
    () => {
      const data = new ArrayBuffer(N * 8);
      structuredClone(null, { transfer: [data] });
      return data;
    },
  ],
  [
    "is shared memory that claims not to be",
    () =>
      Object.setPrototypeOf(
        new SharedArrayBuffer(N * 8),
        ArrayBuffer.prototype,
      ),
  ],
])("refuses a payload whose buffer %s", (_, make) => {
  const source = cache();
  source.put({ timestamps: slots(N), fields: { v: slots(N) } });
  const snapshot = source.snapshot({ start: 0, end: N - 1 });
  const data = make();
  for (const { fields } of snapshot.segments) {
    for (const field of fields) field.data = data;
  }
  expect(() => cache().hydrate(snapshot)).toThrow(TscacheError);
});

it("shares no buffer between two pages that name the same one", () => {
  const options = { segmentSlotCap: N };
  const source = cache("f64", options);
  source.put({ timestamps: slots(2 * N), fields: { v: slots(2 * N) } });
  const pages = pageRecordsOf(source);
  const [first, second] = pages.map((p) => p.snapshot.segments[0]?.fields[0]);
  if (first === undefined || second === undefined) throw new Error("2 pages");
  second.data = first.data;
  // One clone of both, which keeps the alias, as the memory store makes.
  const records = structuredClone({ cache: cacheRecordOf(source), pages });
  const into = cache("f64", options);
  into.restore({ ...records, owned: true });
  into.put({ timestamps: [3], fields: { v: [99] } });
  const got = into.get(everything).fields.v ?? [];
  expect([got[3], got[N + 3]]).toEqual([99, 3]);
});

describe("a column that changes length while the put reads another", () => {
  it.each([
    ["a short one", 4, "f64", Float64Array],
    ["one of another dtype", 16, "f64", Float32Array],
    ["a long one of its own dtype", 16, "i32", Int32Array],
  ] as const)("rejects %s and keeps what is stored", (_, n, dtype, Values) => {
    const state = new CacheState(
      resolveCacheConfig({
        id: "c",
        interval: 1,
        fields: { first: "f64", later: dtype },
      }),
    );
    const range = { start: 0, end: n - 1 };
    const fields = { first: slots(n), later: slots(n) };
    state.put({ timestamps: slots(n), fields }, { range });
    const size = n * Values.BYTES_PER_ELEMENT;
    const buffer = resizable(size);
    const first = Object.defineProperty(slots(n), 0, {
      get: () => {
        buffer.resize(size / 2);
        return 0;
      },
    });
    const batch = {
      timestamps: slots(n),
      fields: { first, later: new Values(buffer).fill(5) },
    };
    expect(() => state.put(batch, { range })).toThrow(
      expect.objectContaining({ code: "length-mismatch", offenderIndex: -1 }),
    );
    expect(Array.from(state.get(range).fields.later ?? [])).toEqual(slots(n));
    expect(state.coverage(range)).toEqual([range]);
  });
});

it("stops reading timestamps at the first that is no number", () => {
  const read = new Set<number>();
  const timestamps = new Proxy([0, 1, undefined, ...slots(1000)] as number[], {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) read.add(Number(key));
      return Reflect.get(target, key, receiver);
    },
  });
  const v = slots(timestamps.length);
  expect(() => cache().put({ timestamps, fields: { v } })).toThrow(
    expect.objectContaining({ code: "misaligned", offenderIndex: 2 }),
  );
  expect([...read]).toEqual([0, 1, 2]);
  read.clear();
  expect(() => cache().put({ timestamps, fields: { v: [1] } })).toThrow(
    expect.objectContaining({ code: "length-mismatch" }),
  );
  expect(read.size).toBe(0);
});

it("names a range that is not an object", () => {
  const batch = { timestamps: [0], fields: { v: [0] } };
  expect(() => cache().put(batch, { range: 5 as never })).toThrow(
    "range must be an object, got 5",
  );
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

  it("uses the ends of the range as they were first read", () => {
    const { state } = put([15]);
    let reads = 0;
    const shifting = {
      start: 0,
      get end() {
        return reads++ === 0 ? 15 : 40;
      },
    };
    const batch = { timestamps: [0, 40], fields: { v: [7, 7] } };
    expect(() => state.put(batch, { range: shifting })).toThrow(PutError);
    expect(state.coverage(everything)).toEqual([range]);
    expect(state.get(range).fields.v?.[0]).toBe(0);
  });

  it("is not fooled by an end that rewrites the timestamps", () => {
    const { state } = put([15]);
    const timestamps = Float64Array.of(0, 40);
    const rewriting = {
      start: 0,
      get end() {
        timestamps[1] = timestamps[1] === 40 ? 15 : 40;
        return 15;
      },
    };
    const batch = { timestamps, fields: { v: [7, 7] } };
    // The timestamps are those read before the range: 40 is outside it.
    expect(() => state.put(batch, { range: rewriting })).toThrow(
      expect.objectContaining({
        code: "range-mismatch",
        offenderIndex: 1,
        offenderTimestamp: 40,
      }),
    );
    expect(state.coverage(everything)).toEqual([range]);
    expect(state.get(everything).timestamps).toHaveLength(16);
    expect(state.get(range).fields.v?.[0]).toBe(0);
  });

  it("accepts points converted inside it", () => {
    const { state, again } = put([15, 99]);
    again();
    expect(state.get(range).fields.v?.[15]).toBe(7);
  });
});

it.each<[string, () => Uint8Array]>([
  [
    "is longer than it claims",
    () =>
      Object.defineProperty(new Uint8Array(N / 4).fill(0xff), "length", {
        value: N / 8,
      }),
  ],
  [
    "is shorter than it claims",
    () =>
      Object.defineProperty(new Uint8Array(N / 16).fill(0xff), "length", {
        value: N / 8,
      }),
  ],
  ["is only made to look like one", () => Object.create(Uint8Array.prototype)],
])("refuses a payload whose mask %s", (_, make) => {
  const source = cache();
  source.put({ timestamps: slots(N), fields: { v: slots(N) } });
  const snapshot = source.snapshot({ start: 0, end: N - 1 });
  for (const segment of snapshot.segments) segment.mask = make();
  const into = cache();
  expect(() => into.hydrate(snapshot)).toThrow(TscacheError);
  expect(into.coverage(everything)).toEqual([]);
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
