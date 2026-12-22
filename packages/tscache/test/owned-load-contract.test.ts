import { describe, expect, it } from "vitest";
import { CacheState, cacheInternals } from "../src/engine/cache";
import { SegmentStore } from "../src/engine/merge";
import { resolveCacheConfig } from "../src/engine/validate";
import { TscacheError } from "../src/errors";
import type { PageRecord } from "../src/persist/records";
import { DenseSegment } from "../src/segment/dense";
import { segmentFromPayload } from "../src/segment/payload";
import type { Columns } from "../src/segment/types";
import type { FixedSegmentPayload, Range } from "../src/types";
import { rng } from "./cache-model";
import { type Change, stateRecords } from "./persist-test-helpers";

type Row = readonly [left: number, right: number];
type Rows = ReadonlyMap<number, Row>;

const grid = { interval: 1, alignmentOffset: 0 };
const fields = { left: "u8", right: "u8" } as const;
const gapSplitK = 2;
const slotCap = 16;
const config = resolveCacheConfig({
  id: "owned-load",
  ...grid,
  fields,
  gapSplitK,
  segmentSlotCap: slotCap,
  warnOnOverlapDiff: true,
});
const options = { grid, fields, slotCap };
const range = (start: number, end: number): Range => ({ start, end });
const slotsOf = ({ start, end }: Range) =>
  Array.from({ length: end - start + 1 }, (_, i) => start + i);
const ordered = (rows: Rows) => [...rows].sort(([a], [b]) => a - b);

function columns(rows: Rows): Columns {
  const entries = ordered(rows);
  return {
    slots: Float64Array.from(entries, ([slot]) => slot),
    fields: {
      left: Uint8Array.from(entries, ([, row]) => row[0]),
      right: Uint8Array.from(entries, ([, row]) => row[1]),
    },
  };
}

function encode(span: Range, rows: Rows): FixedSegmentPayload {
  const count = span.end - span.start + 1;
  const mask = new Uint8Array(Math.ceil(count / 8));
  const left = new Uint8Array(count);
  const right = new Uint8Array(count);
  for (const [slot, [a, b]] of rows) {
    if (slot < span.start || slot > span.end) continue;
    const index = slot - span.start;
    const byte = Math.floor(index / 8);
    mask[byte] = (mask[byte] as number) | (2 ** (index % 8));
    left[index] = a;
    right[index] = b;
  }
  return {
    format: 1,
    layout: "dense",
    ...grid,
    start: span.start,
    count,
    mask,
    fields: [
      { name: "left", dtype: "u8", data: left.buffer },
      { name: "right", dtype: "u8", data: right.buffer },
    ],
  };
}

function segment(slots: number[]): DenseSegment {
  const result = new DenseSegment(options);
  result.mergeFrom(columns(new Map(slots.map((s) => [s, [1, 2]]))));
  return result;
}

function storedPayloads(target: CacheState): unknown {
  return cacheInternals(target).store.segments.map((s) => s.transferPayload());
}

function put(target: CacheState, rows: Rows, authority?: Range) {
  const { slots, fields } = columns(rows);
  return target.put(
    { timestamps: slots, fields },
    authority === undefined ? undefined : { range: authority },
  );
}

function expectRead(
  target: CacheState,
  request: Range,
  rows: Rows,
  coverage: Range[],
  context?: string,
): void {
  const want = columns(rows);
  const read = target.get(request);
  expect(read.timestamps, context).toEqual(want.slots);
  expect(read.fields, context).toEqual(want.fields);
  expect(read.coverage, context).toEqual(coverage);
  expect(target.coverage(request), context).toEqual(coverage);
}

describe("segment ownership contracts", () => {
  it("measures the longest internal gap across mask bytes and after clearing", () => {
    const value = segment([]);
    expect(value.hasGapOver(0)).toBe(false);
    value.mergeFrom(columns(new Map([[2, [1, 2]]])));
    expect(value.hasGapOver(0)).toBe(false);
    value.mergeFrom(
      columns(
        new Map([
          [3, [3, 4]],
          [6, [5, 6]],
          [8, [7, 8]],
          [12, [9, 10]],
        ]),
      ),
    );
    expect(value.hasGapOver(3)).toBe(false);
    expect(value.hasGapOver(2)).toBe(true);
    value.mergeFrom(columns(new Map()), range(12, 12));
    expect(value.hasGapOver(2)).toBe(false);
    expect(value.hasGapOver(1)).toBe(true);
    value.mergeFrom(
      columns(
        new Map([
          [4, [9, 10]],
          [5, [11, 12]],
          [7, [13, 14]],
        ]),
      ),
    );
    expect(value.hasGapOver(0)).toBe(false);
  });

  it("adopts an ordered page as-is and makes it writable like any other page", () => {
    const store = new SegmentStore(config);
    store.count(() => {});
    store.put(columns(new Map([[-1, [7, 8]]])));
    const previous = store.segments[0];
    const a = segment([0, 3]);
    const b = segment([7, 8]);
    const expectedBytes = store.bytes + a.bytes + b.bytes;
    expect(store.adopt([a, b])).toBe(true);
    expect(store.segments).toHaveLength(3);
    expect(store.segments[0]).toBe(previous);
    expect(store.segments[1]).toBe(a);
    expect(store.segments[2]).toBe(b);
    expect(store.bytes).toBe(expectedBytes);

    store.put(
      columns(
        new Map([
          [5, [20, 21]],
          [7, [22, 23]],
        ]),
      ),
    );
    const rows = new Map<number, Row>([
      [-1, [7, 8]],
      [0, [1, 2]],
      [3, [1, 2]],
      [5, [20, 21]],
      [7, [22, 23]],
      [8, [1, 2]],
    ]);
    expect(store.segments.map((s) => s.transferPayload())).toEqual([
      encode(range(-1, -1), rows),
      encode(range(0, 8), rows),
    ]);
  });

  it("refuses a whole adoption when the proposed page or existing tail violates layout", () => {
    const cases = [
      { reason: "empty segment", tail: [-1], incoming: [[0], []] },
      { reason: "out of order", tail: [-1], incoming: [[7], [0]] },
      {
        reason: "overlap",
        tail: [-1],
        incoming: [
          [0, 3],
          [3, 4],
        ],
      },
      { reason: "segment crosses page", tail: [-1], incoming: [[15, 16]] },
      { reason: "multiple pages", tail: [-1], incoming: [[0], [16]] },
      { reason: "internal gap over K", tail: [-1], incoming: [[0], [4, 8]] },
      { reason: "two segments should join", tail: [-1], incoming: [[0], [3]] },
      { reason: "tail should join", tail: [0], incoming: [[3]] },
      { reason: "before existing page", tail: [16], incoming: [[0]] },
    ];
    for (const { reason, tail, incoming } of cases) {
      const store = new SegmentStore(config);
      store.count(() => {});
      const existing = new Map<number, Row>(tail.map((s) => [s, [99, 42]]));
      store.put(columns(existing));
      const before = store.segments[0];
      const bytes = store.bytes;
      const proposed = incoming.map(segment);
      expect(store.adopt(proposed), reason).toBe(false);
      expect(store.segments, reason).toHaveLength(1);
      expect(store.segments[0], reason).toBe(before);
      expect(store.bytes, reason).toBe(bytes);
      expect(before?.transferPayload(), reason).toEqual(
        encode(range(tail[0] as number, tail[0] as number), existing),
      );
    }
  });

  it.each(["padding", "shared fields", "shared mask"] as const)(
    "decodes and rewrites payloads with %s in both modes",
    (kind) => {
      let rows: Map<number, Row>;
      let payload: FixedSegmentPayload;
      if (kind === "padding") {
        rows = new Map([
          [2, [10, 20]],
          [5, [30, 40]],
          [9, [50, 60]],
        ]);
        payload = encode(range(0, 13), rows);
        for (const field of payload.fields) {
          const bytes = new Uint8Array(field.data);
          for (const slot of slotsOf(range(0, 13))) {
            if (!rows.has(slot)) bytes[slot] = 255;
          }
        }
      } else if (kind === "shared fields") {
        rows = new Map([
          [0, [10, 10]],
          [3, [30, 30]],
          [9, [90, 90]],
        ]);
        payload = encode(range(0, 9), rows);
        const [left, right] = payload.fields;
        if (!left || !right) throw new Error("fixture needs two fields");
        right.data = left.data;
      } else {
        // The mask spans two non-zero-offset bytes of the left field.
        rows = new Map([
          [0, [10, 20]],
          [4, [2, 24]],
          [5, [15, 25]],
          [9, [19, 29]],
        ]);
        payload = encode(range(0, 9), rows);
        const left = payload.fields[0];
        if (!left) throw new Error("fixture needs the left field");
        const mask = new Uint8Array(left.data, 3, 2);
        mask.set(payload.mask);
        payload.mask = mask;
      }
      payload.fields.reverse();
      const before = structuredClone(payload);
      const ordinary = segmentFromPayload(payload, options);
      const owned = segmentFromPayload(structuredClone(payload), options, true);
      const first = Math.min(...rows.keys());
      const last = Math.max(...rows.keys());
      const span = range(first, last);
      for (const value of [ordinary, owned]) {
        expect(value.extent).toEqual(span);
        expect(value.slice(range(0, 15))).toMatchObject(columns(rows));
        expect(value.transferPayload()).toEqual(encode(span, rows));
      }

      const changes = new Map<number, Row>([
        [first, [200, rows.get(first)?.[1] as number]],
        [3, [201, rows.get(3)?.[1] ?? 23]],
      ]);
      const updated = new Map([...rows, ...changes]);
      for (const value of [ordinary, owned]) {
        value.mergeFrom(columns(changes));
        expect(value.transferPayload()).toEqual(encode(span, updated));
        expect(value.slice(range(0, 15))).toMatchObject(columns(updated));
      }
      expect(payload).toEqual(before);
      payload.mask.fill(0);
      for (const field of payload.fields) new Uint8Array(field.data).fill(0);
      expect(ordinary.transferPayload()).toEqual(encode(span, updated));
    },
  );

  it("rejects trailing mask bits and invalid field lengths in both decode modes", () => {
    const fixtures = [
      {
        name: /mask/,
        change: (p: FixedSegmentPayload) => {
          p.mask = new Uint8Array([255]);
        },
      },
      {
        name: /data/,
        change: (p: FixedSegmentPayload) => {
          const first = p.fields[0];
          if (!first) throw new Error("fixture needs a field");
          first.data = new ArrayBuffer(1);
        },
      },
    ];
    for (const { name, change } of fixtures) {
      for (const owned of [false, true]) {
        const payload = encode(
          range(0, 2),
          new Map([
            [0, [1, 2]],
            [2, [3, 4]],
          ]),
        );
        change(payload);
        const decode = () => segmentFromPayload(payload, options, owned);
        expect(decode).toThrow(TscacheError);
        expect(decode).toThrow(name);
      }
    }
  });
});

const cacheRecord = {
  cacheId: config.id,
  format: 1,
  config: {
    ...grid,
    fields,
    gapSplitK,
    segmentSlotCap: slotCap,
    warnOnOverlapDiff: true,
  },
  version: "v1",
};

function page(
  pageNumber: number,
  span: Range,
  segments: FixedSegmentPayload[],
): PageRecord {
  return {
    cacheId: config.id,
    page: pageNumber,
    snapshot: {
      format: 1,
      ...grid,
      fields,
      version: "v1",
      range: span,
      coverage: [span],
      segments,
    },
  };
}

describe("restore ownership contracts", () => {
  it.each(["unshared", "aliased"] as const)(
    "restores a complete %s page and keeps later writes independent",
    (kind) => {
      const rows = new Map<number, Row>([
        [-4, [11, 11]],
        [-3, [13, 13]],
        [-1, [19, 19]],
      ]);
      const span = range(-4, -1);
      const payload = encode(span, rows);
      const [left, right] = payload.fields;
      if (!left || !right) throw new Error("fixture needs two fields");
      if (kind === "aliased") {
        right.data = left.data;
        payload.mask = new Uint8Array(left.data, 0, 1);
      }
      const records = {
        cache: cacheRecord,
        pages: [page(-1, span, [payload])],
      };
      const original = structuredClone(records);

      for (const owned of [false, true]) {
        const changes: Change[] = [];
        const target = new CacheState(config, {
          onChange: (change) => changes.push(change),
        });
        const input = structuredClone(records);
        expect(
          target.restore(owned ? { ...input, owned: true } : input),
        ).toEqual({
          applied: [span],
          rewrite: false,
        });
        expect(changes).toEqual([]);
        expect(target.version).toBe("v1");
        expectRead(target, span, rows, [span]);
        expect(storedPayloads(target)).toEqual([encode(span, rows)]);
        if (!owned) {
          expect(input).toEqual(original);
          for (const record of input.pages) {
            for (const stored of record.snapshot.segments) {
              stored.mask.fill(0);
              for (const field of stored.fields)
                new Uint8Array(field.data).fill(0);
            }
          }
          expectRead(target, span, rows, [span]);
        }

        const patch = new Map<number, Row>([
          [-4, [200, 11]],
          [-2, [22, 23]],
        ]);
        expect(put(target, patch, range(-4, -2)).warnings).toEqual([
          { range: range(-4, -4), fields: ["left"] },
        ]);
        const updated = new Map([...rows, ...patch]);
        updated.delete(-3);
        expectRead(target, span, updated, [span]);
        expect(storedPayloads(target)).toEqual([encode(span, updated)]);

        put(target, new Map([[-7, [31, 32]]]), range(-7, -5));
        updated.set(-7, [31, 32]);
        const expanded = range(-7, -1);
        expectRead(target, expanded, updated, [expanded]);
        expect(storedPayloads(target)).toEqual([encode(expanded, updated)]);
      }
    },
  );

  it("splits long gaps, clips watermark parts and skips invalid pages in both modes", () => {
    const negative = new Map<number, Row>([[-1, [1, 2]]]);
    const gappy = new Map<number, Row>([
      [1, [3, 4]],
      [4, [5, 6]],
      [9, [7, 8]],
      [13, [9, 10]],
    ]);
    const padded = encode(range(0, 15), gappy);
    for (const field of padded.fields) new Uint8Array(field.data)[2] = 253;

    const rejected = new Map<number, Row>([[17, [100, 200]]]);
    const invalid = page(1, range(16, 31), [encode(range(17, 17), rejected)]);
    // A page is never allowed to move the cache record's watermark.
    invalid.snapshot.finalizedUntil = 46;
    const malformed = encode(range(-20, -20), new Map([[-20, [99, 98]]]));
    malformed.mask[0] = 0x81;
    const badPayload = page(-2, range(-32, -17), [
      encode(range(-31, -31), new Map([[-31, [97, 96]]])),
      malformed,
    ]);
    const clipped = new Map<number, Row>([
      [32, [11, 12]],
      [36, [13, 14]],
      [39, [15, 16]],
      [41, [17, 18]],
      [44, [19, 20]],
    ]);
    const records = {
      cache: cacheRecord,
      pages: [
        badPayload,
        page(-1, range(-1, -1), [encode(range(-1, -1), negative)]),
        page(0, range(0, 15), [padded]),
        invalid,
        page(2, range(32, 47), [encode(range(32, 44), clipped)]),
      ],
    };
    const original = structuredClone(records);
    const expected = new Map([...negative, ...gappy, ...clipped]);
    expected.delete(41);
    expected.delete(44);
    const coverage = [range(-1, 15), range(32, 40)];

    for (const owned of [false, true]) {
      const changes: Change[] = [];
      const target = new CacheState(
        { ...config, finalizedUntil: 41 },
        {
          onChange: (change) => changes.push(change),
          onMutate: () => {
            throw new Error("restore emitted a mutation");
          },
        },
      );
      expect(
        target.restore({
          ...(owned ? structuredClone(records) : records),
          owned,
        }),
      ).toEqual({
        applied: coverage,
        rewrite: true,
      });
      expect(changes).toEqual([{ kind: "watermark" }]);
      expect(target.finalizedUntil).toBe(41);
      expectRead(target, range(-32, 47), expected, coverage);
      expect(storedPayloads(target)).toEqual(
        [
          range(-1, -1),
          range(1, 4),
          range(9, 9),
          range(13, 13),
          range(32, 32),
          range(36, 39),
        ].map((span) => encode(span, expected)),
      );
    }
    expect(records).toEqual(original);
  });
});

function intervals(slots: Iterable<number>): Range[] {
  const out: Range[] = [];
  for (const slot of [...slots].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last !== undefined && slot === last.end + 1) last.end = slot;
    else out.push(range(slot, slot));
  }
  return out;
}

it("agrees with a slot map through seeded put, replace, invalidate, snapshot, hydrate and restore histories", () => {
  const domain = range(-48, 79);
  const operations = [
    "put",
    "replace",
    "invalidate",
    "snapshot",
    "hydrate",
    "restore",
  ] as const;
  for (const seed of [187, 0xc0ffee]) {
    const random = rng(seed);
    const seen = new Set<string>();
    let target = new CacheState(config);
    let rows = new Map<number, Row>();
    let covered = new Set<number>();
    for (let step = 0; step < 90; step++) {
      const operation = random.pick(operations);
      seen.add(operation);
      const start = random.int(domain.start, domain.end);
      const span = range(
        start,
        Math.min(start + random.int(0, 70), domain.end),
      );
      const context = `seed ${seed}, step ${step}, ${operation}, [${span.start}, ${span.end}]`;

      if (operation === "put" || operation === "replace") {
        const skipSome = random.int(0, 1) === 0;
        const batch = new Map<number, Row>();
        for (const slot of slotsOf(span)) {
          if (!skipSome || random.int(0, 3) === 0)
            batch.set(slot, [random.int(0, 255), random.int(0, 255)]);
        }
        const replace = operation === "replace";
        put(target, batch, replace ? span : undefined);
        if (replace) for (const slot of slotsOf(span)) rows.delete(slot);
        for (const [slot, row] of batch) rows.set(slot, row);
        // An upsert claims the whole hull of the input, even between points.
        const written = [...batch.keys()];
        const first = written[0];
        const last = written.at(-1);
        const claim = replace
          ? span
          : first === undefined || last === undefined
            ? undefined
            : range(first, last);
        if (claim !== undefined) {
          for (const slot of slotsOf(claim)) covered.add(slot);
        }
      } else if (operation === "invalidate") {
        target.invalidate(span);
        for (const slot of slotsOf(span)) covered.delete(slot);
      } else if (operation === "snapshot" || operation === "hydrate") {
        const snapshot = target.snapshot(span);
        const contents = new Map(
          [...rows].filter(([slot]) => span.start <= slot && slot <= span.end),
        );
        const claimed = new Set(
          slotsOf(span).filter((slot) => covered.has(slot)),
        );
        expect(snapshot.range, context).toEqual(span);
        expect(snapshot.coverage, context).toEqual(intervals(claimed));
        expect(snapshot.segments, context).toEqual(
          snapshot.segments.map((part) =>
            encode(range(part.start, part.start + part.count - 1), contents),
          ),
        );
        const present = snapshot.segments.flatMap((part) =>
          slotsOf(range(part.start, part.start + part.count - 1)).filter(
            (_slot, i) =>
              ((part.mask[Math.floor(i / 8)] as number) & (1 << (i % 8))) !== 0,
          ),
        );
        expect(present, context).toEqual(
          ordered(contents).map(([slot]) => slot),
        );
        if (operation === "hydrate") {
          target = new CacheState(config);
          expect(target.hydrate(snapshot), context).toEqual({
            applied: intervals(claimed),
          });
          covered = claimed;
          rows = new Map([...contents].filter(([slot]) => covered.has(slot)));
        }
      } else {
        const records = stateRecords(target);
        target = new CacheState(config);
        const owned = random.int(0, 1) === 1;
        seen.add(`restore owned=${owned}`);
        expect(target.restore({ ...records, owned }), context).toEqual({
          applied: intervals(covered),
          rewrite: false,
        });
        rows = new Map([...rows].filter(([slot]) => covered.has(slot)));
      }
      expectRead(target, domain, rows, intervals(covered), context);
    }
    expect(seen).toEqual(
      new Set([...operations, "restore owned=false", "restore owned=true"]),
    );
  }
});
