import { describe, expect, it } from "vitest";
import { type CacheState, cacheInternals } from "../src/engine/cache";
import { PutError } from "../src/errors";
import type { FieldArray, Range } from "../src/types";
import { cache } from "./cache-test-helpers";

const ms = (slot: number) => slot * 10 + 3;
const run = (start: number, length: number) =>
  Array.from({ length }, (_, i) => start + i);
const slotRange = (start: number, end: number): Range => ({ start, end });

function series(cap = 128): CacheState {
  return cache({
    fields: { value: "f64" },
    gapSplitK: 2,
    segmentSlotCap: cap,
    warnOnOverlapDiff: false,
  });
}

function storeSeries(
  target: CacheState,
  model: Map<number, number>,
  slots: number[],
  values: number[] | Float64Array,
  authority?: Range,
): void {
  target.put(
    { timestamps: slots.map(ms), fields: { value: values } },
    authority && {
      range: { start: ms(authority.start) - 1, end: ms(authority.end) + 1 },
    },
  );
  if (authority) {
    for (const slot of model.keys()) {
      if (authority.start <= slot && slot <= authority.end) model.delete(slot);
    }
  }
  for (const [index, slot] of slots.entries())
    model.set(slot, values[index] as number);
}

function expectSeries(
  target: CacheState,
  model: ReadonlyMap<number, number>,
  request: Range,
  timestamp = ms,
): void {
  const rows = [...model].sort(([a], [b]) => a - b);
  const read = target.get({
    start: timestamp(request.start),
    end: timestamp(request.end),
  });
  expect(read.timestamps).toEqual(
    Float64Array.from(rows, ([s]) => timestamp(s)),
  );
  expect(read.fields.value).toEqual(Float64Array.from(rows, ([, v]) => v));

  // Group only the present slots. Absent slots in an encoded span must
  // have a clear bit and zero data, including positions cleared by replace.
  const groups: number[][] = [];
  const cap = target.config.segmentSlotCap;
  for (const [slot] of rows) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (
      group === undefined ||
      last === undefined ||
      Math.floor(last / cap) !== Math.floor(slot / cap) ||
      slot - last - 1 > 2
    ) {
      groups.push([slot]);
    } else group.push(slot);
  }
  expect(
    cacheInternals(target).store.segments.map((segment) =>
      segment.transferPayload(),
    ),
  ).toEqual(
    groups.map((group) => {
      const first = group[0] as number;
      const count = (group.at(-1) as number) - first + 1;
      const mask = new Uint8Array(Math.ceil(count / 8));
      const data = new Float64Array(count);
      for (const slot of group) {
        const offset = slot - first;
        const byte = Math.floor(offset / 8);
        mask[byte] = (mask[byte] as number) | (2 ** (offset % 8));
        data[offset] = model.get(slot) as number;
      }
      return {
        format: 1,
        layout: "dense",
        interval: target.config.interval,
        alignmentOffset: target.config.alignmentOffset,
        start: timestamp(first),
        count,
        mask,
        fields: [{ name: "value", dtype: "f64", data: data.buffer }],
      };
    }),
  );
}

describe("fast put contracts", () => {
  it.each([1, 7, 8, 9, 15, 16, 17, 63, 64, 65])(
    "copies %i dense and gappy points at an unaligned mask offset",
    (length) => {
      for (const gappy of [false, true]) {
        const target = series();
        const model = new Map<number, number>();
        storeSeries(target, model, [0, 3, 5, 119], [-10, -11, -12, -13]);
        const slots = run(5, length).map((slot, index) =>
          gappy && index > 0 ? slot + 2 : slot,
        );
        const values = Float64Array.from(slots, (slot, index) =>
          index % 7 === 0 ? Number.NaN : slot * 0.25,
        );
        storeSeries(target, model, slots, values);
        expectSeries(target, model, slotRange(0, 119));
        expect(target.coverage({ start: ms(0), end: ms(119) })).toEqual([
          { start: ms(0), end: ms(119) },
        ]);
      }
    },
  );

  it("replaces across negative and full pages, splits at K+1 and rejoins by upsert", () => {
    const target = series(64);
    const model = new Map<number, number>();
    const request = slotRange(-5, 130);
    const dense = run(-5, 136);
    storeSeries(target, model, dense, Float64Array.from(dense));
    expectSeries(target, model, request);

    const sparse = [-2, 0, 3, ...run(7, 59)];
    storeSeries(
      target,
      model,
      sparse,
      Float64Array.from(sparse, (slot) => 500 - slot),
      slotRange(-2, 67),
    );
    expectSeries(target, model, request);
    storeSeries(target, model, [5], [123]);
    expectSeries(target, model, request);
    expect(target.coverage({ start: ms(-5), end: ms(130) })).toEqual([
      { start: ms(-5), end: ms(130) },
    ]);
  });

  it("copies consecutive points through the last safe-integer slot", () => {
    const end = Number.MAX_SAFE_INTEGER;
    const start = end - 64;
    const target = cache({
      interval: 1,
      alignmentOffset: 0,
      gapSplitK: 2,
      segmentSlotCap: 64,
      fields: { value: "f64" },
    });
    const slots = run(start, 65);
    const values = Float64Array.from(slots, (_slot, i) => i + 0.5);
    target.put({
      timestamps: Float64Array.from(slots),
      fields: { value: values },
    });
    const model = new Map(slots.map((slot, i) => [slot, values[i] as number]));
    expectSeries(target, model, slotRange(start, end), (slot) => slot);
    expect(target.coverage(slotRange(start, end))).toEqual([
      slotRange(start, end),
    ]);
  });

  it.each([false, true])(
    "uses converted values and NaN equality for warnOnOverlapDiff=%j",
    (warnOnOverlapDiff) => {
      const target = cache({
        fields: { price: "f32", volume: "i16" },
        segmentSlotCap: 64,
        warnOnOverlapDiff,
      });
      const slots = run(-1, 66);
      const prices = new Float32Array(slots.length).fill(1);
      const volumes = new Int16Array(slots.length).fill(2);
      prices[5] = Number.NaN;
      target.put({
        timestamps: slots.map(ms),
        fields: { price: prices, volume: volumes },
      });

      const updatedPrices = Array.from(prices, (price) => price + 2 ** -26);
      updatedPrices[4] = 4;
      updatedPrices[6] = 6;
      updatedPrices[64] = 64;
      const updatedVolumes = volumes.slice();
      updatedVolumes[3] = 3;
      updatedVolumes[65] = 65;
      expect(
        target.put({
          timestamps: slots.map(ms),
          fields: { price: updatedPrices, volume: updatedVolumes },
        }).warnings,
      ).toEqual(
        warnOnOverlapDiff
          ? [
              { range: slotRange(ms(2), ms(3)), fields: ["price", "volume"] },
              { range: slotRange(ms(5), ms(5)), fields: ["price"] },
              { range: slotRange(ms(63), ms(64)), fields: ["price", "volume"] },
            ]
          : [],
      );
      const model = new Map(
        slots.map((slot, i) => [
          slot,
          [Math.fround(updatedPrices[i] as number), updatedVolumes[i]],
        ]),
      );
      const read = target.get(slotRange(ms(-1), ms(64)));
      expect(read.timestamps).toEqual(Float64Array.from(model.keys(), ms));
      expect(read.fields.price).toEqual(
        Float32Array.from(model.values(), (v) => v[0] as number),
      );
      expect(read.fields.volume).toEqual(
        Int16Array.from(model.values(), (v) => v[1] as number),
      );
    },
  );

  it.each([
    ["f64", Float64Array, -1.1, Number.NaN],
    ["f32", Float32Array, -1.1, Number.NaN],
    ["i32", Int32Array, -(2 ** 31), 2 ** 31 - 1],
    ["u32", Uint32Array, 0, 2 ** 32 - 1],
    ["i16", Int16Array, -32768, 32767],
    ["u16", Uint16Array, 0, 65535],
    ["i8", Int8Array, -128, 127],
    ["u8", Uint8Array, 0, 255],
  ] as const)(
    "copies %s views and number[] without changing or keeping them",
    (dtype, ArrayType, low, high) => {
      const target = cache({
        fields: { value: dtype },
        segmentSlotCap: 128,
        warnOnOverlapDiff: false,
      });
      const slots = run(5, 65);
      const timestamps = Float64Array.from(slots, ms);
      const backing = new ArrayType(69).fill(42);
      const view: FieldArray = backing.subarray(2, 67);
      const plain = slots.map((_slot, i) => (i % 2 === 0 ? low : high));
      view.set(plain);
      const before = Array.from(backing);
      const model = new Map(
        slots.map((slot, i) => [
          slot,
          dtype === "f32"
            ? Math.fround(plain[i] as number)
            : (plain[i] as number),
        ]),
      );
      target.put({ timestamps, fields: { value: view } });
      expect(Array.from(backing)).toEqual(before);
      expect(Array.from(timestamps)).toEqual(slots.map(ms));
      view.fill(42);
      timestamps.fill(ms(0));
      const request = slotRange(ms(5), ms(69));
      const assertRead = () => {
        const read = target.get(request);
        expect(read.timestamps).toEqual(Float64Array.from(model.keys(), ms));
        expect(read.fields.value).toBeInstanceOf(ArrayType);
        expect(Array.from(read.fields.value ?? [])).toEqual([
          ...model.values(),
        ]);
      };
      assertRead();
      structuredClone(null, { transfer: [backing.buffer, timestamps.buffer] });
      assertRead();

      const reversed = plain.toReversed();
      target.put(
        { timestamps: slots.map(ms), fields: { value: reversed } },
        { range: request },
      );
      expect(reversed).toEqual(plain.toReversed());
      slots.forEach((slot, i) => {
        const value = reversed[i] as number;
        model.set(slot, dtype === "f32" ? Math.fround(value) : value);
      });
      reversed.fill(0);
      assertRead();
    },
  );

  it.each([
    { code: "misaligned", offender: ms(64) + 1, end: ms(66) },
    { code: "unsorted", offender: ms(62), end: ms(66) },
    { code: "duplicate", offender: ms(63), end: ms(66) },
    { code: "range-mismatch", offender: ms(64), end: ms(63) },
  ] as const)(
    "rejects a long consecutive prefix followed by $code atomically",
    ({ code, offender, end }) => {
      const target = series();
      const model = new Map<number, number>();
      storeSeries(target, model, [-1, 2, 65], [-11, -22, -33]);
      const request = slotRange(ms(-1), ms(66));
      target.invalidate(slotRange(ms(1), ms(4)));
      const coverage = target.coverage(request);
      let error: unknown;
      try {
        target.put(
          {
            timestamps: Float64Array.from([...run(0, 64).map(ms), offender]),
            fields: { value: new Float64Array(65).fill(8) },
          },
          { range: slotRange(ms(0), end) },
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(PutError);
      expect(error).toMatchObject({
        code,
        offenderIndex: 64,
        offenderTimestamp: offender,
      });
      expectSeries(target, model, slotRange(-1, 66));
      expect(target.coverage(request)).toEqual(coverage);
    },
  );

  it("rejects a getter detaching a long field during value validation", () => {
    const target = cache({ fields: { price: "f64", volume: "i16" } });
    const request = slotRange(ms(0), ms(127));
    target.put({ timestamps: [ms(0)], fields: { price: [7], volume: [8] } });
    const before = target.snapshot(request);
    const price = new Float64Array(128).fill(3);
    const volume = new Array<number>(128).fill(1);
    // Value validation of the later field runs after the initial length checks.
    Object.defineProperty(volume, "0", {
      get() {
        structuredClone(null, { transfer: [price.buffer] });
        return 1;
      },
    });
    let error: unknown;
    try {
      target.put(
        { timestamps: run(0, 128).map(ms), fields: { price, volume } },
        { range: request },
      );
    } catch (caught) {
      error = caught;
    }
    expect(price.byteLength).toBe(0);
    expect(error).toBeInstanceOf(PutError);
    expect(error).toMatchObject({ code: "length-mismatch", offenderIndex: -1 });
    expect((error as PutError).offenderTimestamp).toBeUndefined();
    expect(target.snapshot(request)).toEqual(before);
  });
});
