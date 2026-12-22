// A long column that already has its field's dtype is stored straight from the
// caller's array (architecture §4.3, Values): what must hold for that to be
// invisible. And the runs a put's timestamps are converted in.
import { describe, expect, it } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { gridOf, slotOf, slotsOf } from "../src/grid";

const N = 64;
const all = { start: 0, end: N - 1 };
const stamps = Float64Array.from({ length: N }, (_, i) => i);
const cache = (options: object = {}) =>
  new CacheState(
    resolveCacheConfig({
      id: "c",
      interval: 1,
      fields: { v: "f64" },
      ...options,
    }),
  );
const stored = (state: CacheState) => Array.from(state.get(all).fields.v ?? []);
type Resizable = ArrayBuffer & { resize(byteLength: number): void };
const ResizableBuffer = ArrayBuffer as unknown as new (
  byteLength: number,
  options: { maxByteLength: number },
) => Resizable;
const filled = (value: number) => new Array<number>(N).fill(value);

describe("a column stored from the caller's array", () => {
  it.each(["an empty cache", "the bars it already holds"])(
    "shares nothing with it after a put into %s",
    (into) => {
      const state = cache();
      const v = new Float64Array(N).fill(7);
      const batch = { timestamps: stamps, fields: { v } };
      if (into !== "an empty cache") {
        state.put({ ...batch, fields: { v: filled(1) } }, { range: all });
      }
      state.put(batch, { range: all });
      v.fill(9);
      expect(stored(state)).toEqual(filled(7));
      state.put({ timestamps: [0], fields: { v: [5] } });
      expect(v[0]).toBe(9);
    },
  );

  it("is read from where it starts in its buffer", () => {
    const state = cache();
    const whole = Float64Array.from({ length: 3 * N }, (_, i) => i);
    const v = whole.subarray(N, 2 * N);
    state.put({ timestamps: stamps, fields: { v } }, { range: all });
    expect(stored(state)).toEqual(Array.from(v));
  });

  it("is not fooled by a subclass that redefines what it is", () => {
    class Odd extends Float64Array {
      override get buffer(): ArrayBuffer {
        return new ArrayBuffer(8 * N);
      }
      override get byteOffset(): number {
        return 8;
      }
      static get [Symbol.species](): Float64ArrayConstructor {
        throw new Error("species was used");
      }
    }
    const state = cache();
    const v = new Odd(N).fill(7);
    state.put({ timestamps: stamps, fields: { v } }, { range: all });
    expect(stored(state)).toEqual(filled(7));
  });

  it.each([false, true])(
    "is copied first from shared memory (prototype changed: %s)",
    (disguised) => {
      const shared = new SharedArrayBuffer(8 * N);
      const v = new Float64Array(shared).fill(7);
      if (disguised) Object.setPrototypeOf(shared, ArrayBuffer.prototype);
      const meta = {
        // Stands in for another agent, after the columns were taken.
        get version() {
          v.fill(9);
          return "1";
        },
      };
      const state = cache();
      state.put({ timestamps: stamps, fields: { v }, meta }, { range: all });
      expect(stored(state)).toEqual(filled(7));
    },
  );

  it("rejects the put when reading `meta` takes its buffer away", () => {
    const state = cache();
    state.put({ timestamps: stamps, fields: { v: filled(1) } }, { range: all });
    const v = new Float64Array(N).fill(7);
    const meta = {
      get version() {
        if (v.length > 0) structuredClone(null, { transfer: [v.buffer] });
        return "2";
      },
    };
    expect(() =>
      state.put({ timestamps: stamps, fields: { v }, meta }, { range: all }),
    ).toThrow(
      expect.objectContaining({ code: "length-mismatch", offenderIndex: -1 }),
    );
    expect(stored(state)).toEqual(filled(1));
  });

  // Codex round 6, R6-1: as a column that was copied, it keeps what was checked.
  it("stores the values it was checked with when reading `meta` makes it longer", () => {
    const state = cache();
    const buffer = new ResizableBuffer(N * 8, { maxByteLength: N * 16 });
    const v = new Float64Array(buffer).fill(7);
    const meta = {
      get version() {
        buffer.resize(N * 16);
        v.fill(9, N);
        return "2";
      },
    };
    state.put({ timestamps: stamps, fields: { v }, meta }, { range: all });
    expect(v).toHaveLength(2 * N);
    expect(stored(state)).toEqual(filled(7));
  });
});

describe("a short column that a getter resizes before its turn", () => {
  it.each([
    ["shrinks", 1],
    ["grows", 5],
  ])("rejects the put when it %s", (_, to) => {
    const state = cache({ fields: { u: "f64", v: "f64" } });
    const buffer = new ResizableBuffer(24, { maxByteLength: 64 });
    const v = new Float64Array(buffer).fill(7);
    const u = Object.defineProperty([1, 1, 1], 1, {
      get() {
        buffer.resize(to * 8);
        return 1;
      },
    });
    const batch = { timestamps: [0, 1, 2], fields: { u, v } };
    expect(() => state.put(batch)).toThrow(
      expect.objectContaining({ code: "length-mismatch", offenderIndex: -1 }),
    );
    expect(state.coverage(all)).toEqual([]);
    expect(state.get(all).timestamps).toHaveLength(0);
  });
});

describe("a put's timestamps on a fixed grid", () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  const convert = (timestamps: ArrayLike<number>, interval: number, by = 0) => {
    const out = new Float64Array(timestamps.length);
    const grid = gridOf({ interval, alignmentOffset: by });
    return { bad: slotsOf(timestamps, timestamps.length, grid, out), out };
  };

  it.each([
    ["runs with gaps", 60_000, 0, [0, 1, 2, 5, 6, 9, 20, 21, 22, 23]],
    ["runs below zero, offset", 7, 3, [-9, -8, -3, -2, -1, 0, 1, 2]],
  ])("gives each its slot: %s", (_, interval, by, wanted) => {
    const { bad, out } = convert(
      wanted.map((k) => by + k * interval),
      interval,
      by,
    );
    expect(bad).toBeUndefined();
    expect(Array.from(out)).toEqual(wanted);
  });

  it.each([1, 3, 2 ** 40 + 1, 2 ** 52 + 1])(
    "gives each its slot from one end of the safe integers to the other: %d",
    (interval) => {
      const edge = Math.floor(MAX / interval);
      const near = [0, 1, 2, 3].filter((k) => k <= edge);
      const wanted = [
        ...new Set([
          ...near.map((k) => k - edge),
          0,
          ...near.map((k) => edge - k),
        ]),
      ].sort((a, b) => a - b);
      const timestamps = wanted.map((k) => k * interval);
      const { bad, out } = convert(timestamps, interval);
      expect(bad).toBeUndefined();
      const grid = gridOf({ interval, alignmentOffset: 0 });
      expect(Array.from(out)).toEqual(timestamps.map((t) => slotOf(t, grid)));
    },
  );

  it.each([MAX + 1, MAX + 3, -MAX - 1])(
    "refuses a timestamp past the safe integers: %d",
    (t) => {
      const { bad } = convert(t < 0 ? [t] : [MAX - 1, MAX, t], 1);
      expect(bad).toEqual({ index: t < 0 ? 0 : 2, timestamp: t });
    },
  );

  it("reads each once, where a run ends too", () => {
    const reads = new Map<string, number>();
    const timestamps = new Proxy([0, 1, 2, 7, 8, 20, 30, 31], {
      get(target, key, receiver) {
        if (key !== "length") {
          reads.set(String(key), (reads.get(String(key)) ?? 0) + 1);
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const { bad } = convert(timestamps, 1);
    expect(bad).toBeUndefined();
    expect([...reads.values()]).toEqual(new Array(8).fill(1));
  });
});
