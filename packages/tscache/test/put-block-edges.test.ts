// Edges of the block paths of a put (architecture §4.2, §4.3), where the
// arithmetic of a run or of a mask byte could go wrong.
import { describe, expect, it } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { PutError } from "../src/errors";
import { copyBits, countBits, fillBits } from "../src/segment/bits";

const MAX = Number.MAX_SAFE_INTEGER;

describe("timestamps next to the largest safe integer", () => {
  it("cuts a run of consecutive slots at the page boundary", () => {
    const state = new CacheState(
      resolveCacheConfig({
        id: "c",
        interval: 1,
        fields: { v: "f64" },
        segmentSlotCap: 64,
      }),
    );
    const n = 196;
    const timestamps = Float64Array.from(
      { length: n },
      (_, i) => MAX - n + 1 + i,
    );
    const v = Float64Array.from({ length: n }, (_, i) => i);
    state.put({ timestamps, fields: { v } });
    const got = state.get({ start: MAX - n + 1, end: MAX });
    expect(got.timestamps).toEqual(timestamps);
    expect(got.fields.v).toEqual(v);
  });

  it("rejects a run whose last timestamp is 2^53", () => {
    const interval = 1140911905600527;
    const alignmentOffset = 1020815915537303;
    const last = 2 ** 53;
    const n = 16;
    const timestamps = [last];
    while (timestamps.length < n) {
      timestamps.unshift((timestamps[0] as number) - interval);
    }
    const state = new CacheState(
      resolveCacheConfig({
        id: "c",
        interval,
        alignmentOffset,
        fields: { v: "f64" },
      }),
    );
    let error: unknown;
    try {
      state.put({ timestamps, fields: { v: timestamps } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(PutError);
    expect(error).toMatchObject({ code: "misaligned", offenderIndex: n - 1 });
  });
});

describe("a replace of a run inside one stored segment", () => {
  const run = (from: number, n: number, value: (i: number) => number) => ({
    timestamps: Float64Array.from({ length: n }, (_, i) => from + i),
    fields: { v: Float64Array.from({ length: n }, (_, i) => value(i)) },
  });
  const stored = (warnOnOverlapDiff: boolean) => {
    const state = new CacheState(
      resolveCacheConfig({
        id: "c",
        interval: 1,
        fields: { v: "f64" },
        warnOnOverlapDiff,
      }),
    );
    state.put(run(0, 100, () => 1));
    return state;
  };

  it("removes the stored points of a range wider than the batch", () => {
    const state = stored(false);
    state.put(
      run(10, 20, () => 2),
      { range: { start: 10, end: 40 } },
    );
    const got = state.get({ start: 5, end: 45 });
    expect(Array.from(got.timestamps)).toEqual(
      Array.from({ length: 41 }, (_, i) => 5 + i).filter(
        (t) => t < 30 || t > 40,
      ),
    );
  });

  it("still warns about the values it changes", () => {
    const { warnings } = stored(true).put(
      run(10, 20, (i) => (i < 5 ? 1 : 2)),
      { range: { start: 10, end: 29 } },
    );
    expect(warnings).toMatchObject([
      { range: { start: 15, end: 29 }, fields: ["v"] },
    ]);
  });
});

describe("mask ranges", () => {
  const BITS = 40;
  const bitsOf = (mask: Uint8Array) =>
    Array.from(
      { length: BITS },
      (_, i) => ((mask[i >> 3] as number) >> (i & 7)) & 1,
    );
  const pattern = () => Uint8Array.of(0b10110010, 0xff, 0, 0b01011101, 0x81);

  it("counts, fills and copies every range as one bit at a time does", () => {
    const source = pattern();
    const bits = bitsOf(source);
    for (let from = 0; from <= BITS; from++) {
      for (let to = from; to <= BITS; to++) {
        const part = bits.slice(from, to);
        expect(countBits(source, from, to)).toBe(
          part.filter((bit) => bit === 1).length,
        );
        for (const present of [true, false]) {
          const mask = pattern();
          fillBits(mask, from, to, present);
          const want = bits.map((bit, i) =>
            i >= from && i < to ? Number(present) : bit,
          );
          expect(bitsOf(mask)).toEqual(want);
        }
        for (let at = 0; at + part.length <= BITS; at += 3) {
          const target = new Uint8Array(5);
          copyBits(source, from, part.length, target, at);
          const want = Array.from(
            { length: BITS },
            (_, i) => part[i - at] ?? 0,
          );
          expect(bitsOf(target)).toEqual(want);
        }
      }
    }
  });
});
