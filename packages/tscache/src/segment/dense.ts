/**
 * DenseSegment: a run of consecutive slots with implicit timestamps, one
 * typed array per field and a presence bitmask of one bit per slot
 * (starter §3.2). Contract: docs/architecture.md §4.2.
 *
 * The buffers hold `#capacity` slots starting at slot `#base` and may be
 * larger than the extent, so appends and scroll-back prepends do not
 * reallocate every time. Slots outside the extent, and absent slots inside
 * it, always hold zero with their mask bit clear: the buffers are canonical,
 * which lets a payload be a plain copy of the extent.
 */

import { type Grid, msOf, type SlotRange } from "../grid";
import type { Dtype, FieldArray } from "../types";
import { assertPoints, assertSlot, assertSlotRange, isRun } from "./assert";
import { copyBits, countBits, fillBits } from "./bits";
import { FIELD_ARRAYS, type FieldArrayConstructor } from "./dtype";
import { getOwn, setOwn } from "./own";
import {
  type Columns,
  type DenseSegmentPayload,
  MAX_SLOT_CAP,
  type Segment,
  type SegmentOptions,
} from "./types";

/** Smallest allocation, so a segment built point by point grows in few steps. */
export const MIN_CAPACITY = 64;

interface Column {
  name: string;
  dtype: Dtype;
  ctor: FieldArrayConstructor;
  data: FieldArray;
}

/** Smallest range holding both; either may be undefined (no points). */
function union(
  a: SlotRange | undefined,
  b: SlotRange | undefined,
): SlotRange | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
}

export class DenseSegment implements Segment {
  readonly #grid: Grid;
  readonly #slotCap: number;
  readonly #columns: Column[];
  readonly #names: string[];
  /** Bytes of one slot across every field array (N90). */
  readonly #rowBytes: number;
  #mask: Uint8Array = new Uint8Array(0);
  /** Slot stored at buffer index 0. */
  #base = 0;
  /** Slots the buffers can hold. */
  #capacity = 0;
  #extent: SlotRange | undefined;
  #size = 0;

  constructor(options: SegmentOptions) {
    const { slotCap } = options;
    if (!Number.isInteger(slotCap) || slotCap < 1 || slotCap > MAX_SLOT_CAP) {
      throw new RangeError(
        `slotCap must be an integer in [1, ${MAX_SLOT_CAP}], got ${slotCap}`,
      );
    }
    this.#grid = options.grid;
    this.#slotCap = options.slotCap;
    this.#columns = Object.entries(options.fields).map(([name, dtype]) => {
      const ctor = FIELD_ARRAYS[dtype];
      return { name, dtype, ctor, data: new ctor(0) };
    });
    this.#names = this.#columns.map((column) => column.name);
    let rowBytes = 0;
    for (const column of this.#columns) {
      rowBytes += column.ctor.BYTES_PER_ELEMENT;
    }
    this.#rowBytes = rowBytes;
  }

  /**
   * A segment that takes over a payload's buffers instead of copying them:
   * `count` slots from `first`, whose checked `mask` has its first and last
   * bits set. The caller owns the buffers and gives them up. Values stored
   * under absent slots are zeroed, which keeps the buffers canonical.
   */
  static adopt(
    options: SegmentOptions,
    first: number,
    count: number,
    mask: Uint8Array,
    data: ReadonlyMap<string, FieldArray>,
  ): DenseSegment {
    const segment = new DenseSegment(options);
    for (const column of segment.#columns) {
      column.data = data.get(column.name) as FieldArray;
    }
    segment.#mask = mask;
    segment.#base = first;
    segment.#capacity = count;
    segment.#extent = { start: first, end: first + count - 1 };
    segment.#size = countBits(mask, 0, count);
    if (segment.#size !== count) {
      for (let i = 0; i < count; i++) {
        if (segment.#has(first + i)) continue;
        for (const column of segment.#columns) column.data[i] = 0;
      }
    }
    return segment;
  }

  get extent(): SlotRange | undefined {
    return this.#extent && { ...this.#extent };
  }

  get size(): number {
    return this.#size;
  }

  /**
   * Bytes the buffers have allocated (N90): capacity times the bytes
   * of one slot across the fields, plus the presence mask. Spare capacity
   * counts; a merge that empties the segment frees nothing.
   */
  get bytes(): number {
    return this.#capacity * this.#rowBytes + this.#mask.length;
  }

  /** Whether a slot inside the buffers has its presence bit set. */
  #has(slot: number): boolean {
    const i = slot - this.#base;
    return (((this.#mask[i >> 3] as number) >> (i & 7)) & 1) === 1;
  }

  lookup(slot: number): Record<string, number> | undefined {
    assertSlot(slot, "slot");
    const extent = this.#extent;
    if (extent === undefined || slot < extent.start || slot > extent.end) {
      return undefined;
    }
    if (!this.#has(slot)) return undefined;
    const row: Record<string, number> = {};
    for (const column of this.#columns) {
      setOwn(row, column.name, column.data[slot - this.#base] as number);
    }
    return row;
  }

  /** Present slots in `[start, end]`, which lies inside the extent. */
  #countIn(start: number, end: number): number {
    // A tight extent holding as many points as it spans has every slot set.
    const extent = this.#extent as SlotRange;
    if (this.#size === extent.end - extent.start + 1) return end - start + 1;
    return countBits(this.#mask, start - this.#base, end - this.#base + 1);
  }

  slice(range: SlotRange): Columns {
    assertSlotRange(range, "range");
    const extent = this.#extent;
    if (extent === undefined) return this.#copySpan(0, 0);
    const start = Math.max(range.start, extent.start);
    const end = Math.min(range.end, extent.end);
    if (start > end) return this.#copySpan(start, 0);
    const count = this.#countIn(start, end);
    return count === end - start + 1
      ? this.#copySpan(start, count)
      : this.#gather(start, end, count);
  }

  hasGapOver(k: number): boolean {
    const extent = this.#extent;
    // Fewer than k + 1 absent slots in all cannot make a longer gap.
    if (
      extent === undefined ||
      extent.end - extent.start + 1 - this.#size <= k
    ) {
      return false;
    }
    let gap = 0;
    for (let slot = extent.start; slot <= extent.end; slot++) {
      gap = this.#has(slot) ? 0 : gap + 1;
      if (gap > k) return true;
    }
    return false;
  }

  countIn(range: SlotRange): number {
    assertSlotRange(range, "range");
    const extent = this.#extent;
    if (extent === undefined) return 0;
    const start = Math.max(range.start, extent.start);
    const end = Math.min(range.end, extent.end);
    return start > end ? 0 : this.#countIn(start, end);
  }

  sliceInto(range: SlotRange, out: Columns, at: number): number {
    assertSlotRange(range, "range");
    if (!Number.isSafeInteger(at) || at < 0) {
      throw new RangeError(
        `offset must be a non-negative safe integer, got ${at}`,
      );
    }
    const extent = this.#extent;
    if (extent === undefined) return 0;
    const start = Math.max(range.start, extent.start);
    const end = Math.min(range.end, extent.end);
    if (start > end) return 0;
    const count = this.#countIn(start, end);
    // Every field array of `out` has as many elements as its slots.
    if (at + count > out.slots.length) {
      throw new RangeError(
        `${count} points do not fit from index ${at} into ${out.slots.length}`,
      );
    }
    if (count === end - start + 1) this.#copySpanInto(start, count, out, at);
    else this.#gatherInto(start, end, out, at);
    return count;
  }

  /** `count` slots from `start`, all present: one copy per column. */
  #copySpan(start: number, count: number): Columns {
    const slots = new Float64Array(count);
    for (let k = 0; k < count; k++) slots[k] = start + k;
    const from = start - this.#base;
    const fields: Record<string, FieldArray> = {};
    for (const column of this.#columns) {
      setOwn(fields, column.name, column.data.slice(from, from + count));
    }
    return { slots, fields };
  }

  /** As `#copySpan`, into `out` from index `at`. */
  #copySpanInto(start: number, count: number, out: Columns, at: number): void {
    const { slots } = out;
    for (let k = 0; k < count; k++) slots[at + k] = start + k;
    const from = start - this.#base;
    for (const column of this.#columns) {
      (getOwn(out.fields, column.name) as FieldArray).set(
        column.data.subarray(from, from + count),
        at,
      );
    }
  }

  /** The `count` present slots in `[start, end]`, which has gaps. */
  #gather(start: number, end: number, count: number): Columns {
    const out: Columns = { slots: new Float64Array(count), fields: {} };
    for (const column of this.#columns) {
      setOwn(out.fields, column.name, new column.ctor(count));
    }
    this.#gatherInto(start, end, out, 0);
    return out;
  }

  /** As `#gather`, into `out` from index `at`. */
  #gatherInto(start: number, end: number, out: Columns, at: number): void {
    const { slots } = out;
    let k = at;
    for (let slot = start; slot <= end; slot++) {
      if (this.#has(slot)) slots[k++] = slot;
    }
    for (const column of this.#columns) {
      const values = getOwn(out.fields, column.name) as FieldArray;
      for (let i = at; i < k; i++) {
        values[i] = column.data[(slots[i] as number) - this.#base] as number;
      }
    }
  }

  mergeFrom(points: Columns, authority?: SlotRange): void {
    assertPoints(points, this.#names, authority);
    const kept = this.#keptExtent(authority);
    const n = points.slots.length;
    const added =
      n === 0
        ? undefined
        : {
            start: points.slots[0] as number,
            end: points.slots[n - 1] as number,
          };
    const next = union(kept, added);
    if (next !== undefined && next.end - next.start + 1 > this.#slotCap) {
      throw new RangeError(
        `merge would span slots [${next.start}, ${next.end}], more than the slot cap ${this.#slotCap}`,
      );
    }
    // Allocation is the last step that can fail, so it comes before the
    // first mutation: a rejected merge changes nothing.
    if (next !== undefined) this.#reserve(next, kept);
    if (authority !== undefined) this.#clear(authority);
    this.#extent = kept;
    if (next === undefined) return;
    this.#write(points);
    this.#extent = next;
  }

  /** Tight extent of the points that survive clearing `authority`. */
  #keptExtent(authority: SlotRange | undefined): SlotRange | undefined {
    const extent = this.#extent;
    if (extent === undefined) return undefined;
    // An authority that misses the extent removes nothing. Returning here
    // also keeps the scans below inside the extent, where the mask is valid.
    if (
      authority === undefined ||
      authority.start > extent.end ||
      authority.end < extent.start
    ) {
      return { ...extent };
    }
    const left = extent.start < authority.start;
    const right = extent.end > authority.end;
    if (!left && !right) return undefined;
    return {
      start: left ? extent.start : this.#firstPresentFrom(authority.end + 1),
      end: right ? extent.end : this.#lastPresentUpTo(authority.start - 1),
    };
  }

  /** First present slot at or after `slot`; the caller guarantees one exists. */
  #firstPresentFrom(slot: number): number {
    let s = slot;
    while (!this.#has(s)) s++;
    return s;
  }

  /** Last present slot at or before `slot`; the caller guarantees one exists. */
  #lastPresentUpTo(slot: number): number {
    let s = slot;
    while (!this.#has(s)) s--;
    return s;
  }

  /** Removes the points inside `authority`, zeroing their storage. */
  #clear(authority: SlotRange): void {
    const extent = this.#extent;
    if (extent === undefined) return;
    const start = Math.max(extent.start, authority.start);
    const end = Math.min(extent.end, authority.end);
    if (start > end) return;
    const from = start - this.#base;
    const to = end - this.#base + 1;
    this.#size -= countBits(this.#mask, from, to);
    fillBits(this.#mask, from, to, false);
    for (const column of this.#columns) column.data.fill(0, from, to);
  }

  /**
   * Makes the buffers hold `next`. If they must be reallocated, only the
   * points that survive the merge (`kept`) move across, and every new buffer
   * is allocated before the segment is touched. Capacity doubles, capped at
   * the slot cap, with the spare room on the side the segment grows towards.
   */
  #reserve(next: SlotRange, kept: SlotRange | undefined): void {
    const fits =
      next.start >= this.#base && next.end < this.#base + this.#capacity;
    if (fits) return;
    const needed = next.end - next.start + 1;
    const capacity = Math.min(
      this.#slotCap,
      Math.max(needed, this.#capacity * 2, MIN_CAPACITY),
    );
    const base = this.#placeBase(next, kept, capacity - needed, capacity);
    // Build phase: allocate and fill every new buffer. Anything here may
    // throw (allocation, or a view for the copy), and the segment is still
    // untouched.
    const mask = new Uint8Array(Math.ceil(capacity / 8));
    const buffers = this.#columns.map((column) => {
      const data = new column.ctor(capacity);
      if (kept !== undefined) {
        const from = kept.start - this.#base;
        data.set(
          column.data.subarray(from, from + (kept.end - kept.start + 1)),
          kept.start - base,
        );
      }
      return data;
    });
    let size = 0;
    if (kept !== undefined) {
      const from = kept.start - this.#base;
      const count = kept.end - kept.start + 1;
      copyBits(this.#mask, from, count, mask, kept.start - base);
      size = countBits(this.#mask, from, from + count);
    }
    // Commit phase: assignments only.
    for (let c = 0; c < buffers.length; c++) {
      (this.#columns[c] as Column).data = buffers[c] as FieldArray;
    }
    this.#mask = mask;
    this.#base = base;
    this.#capacity = capacity;
    // Points outside `kept` were not copied; the caller clears the rest.
    this.#extent = kept;
    this.#size = size;
  }

  /** Base slot for new buffers; keeps every index a safe integer. */
  #placeBase(
    next: SlotRange,
    kept: SlotRange | undefined,
    spare: number,
    capacity: number,
  ): number {
    const growsLeft = kept !== undefined && next.start < kept.start;
    const growsRight = kept !== undefined && next.end > kept.end;
    let lead = Math.floor(spare / 2);
    if (growsLeft && !growsRight) lead = spare;
    if (growsRight && !growsLeft) lead = 0;
    const base = Math.max(next.start - lead, Number.MIN_SAFE_INTEGER);
    return Math.min(base, Number.MAX_SAFE_INTEGER - capacity + 1);
  }

  /** Stores validated points; the buffers already hold their slots. */
  #write(points: Columns): void {
    const { slots } = points;
    const n = slots.length;
    if (n === 0) return;
    const from = (slots[0] as number) - this.#base;
    // One copy per column, as `#copySpan` reads them. A few points are
    // cheaper to store one by one than to start a copy for.
    if (n >= 8 && isRun(slots)) {
      this.#size += n - countBits(this.#mask, from, from + n);
      fillBits(this.#mask, from, from + n, true);
      for (const column of this.#columns) {
        column.data.set(getOwn(points.fields, column.name) as FieldArray, from);
      }
      return;
    }
    // Indexed: JSC iterates a typed array with for…of several times slower.
    for (let k = 0; k < slots.length; k++) {
      const i = (slots[k] as number) - this.#base;
      const bit = 1 << (i & 7);
      if (((this.#mask[i >> 3] as number) & bit) !== 0) continue;
      (this.#mask[i >> 3] as number) |= bit;
      this.#size++;
    }
    for (const column of this.#columns) {
      const values = getOwn(points.fields, column.name) as FieldArray;
      for (let k = 0; k < slots.length; k++) {
        column.data[(slots[k] as number) - this.#base] = values[k] as number;
      }
    }
  }

  transferPayload(): DenseSegmentPayload {
    const extent = this.#extent;
    if (extent === undefined) {
      throw new RangeError("an empty segment has no payload");
    }
    const count = extent.end - extent.start + 1;
    const mask = new Uint8Array(Math.ceil(count / 8));
    const from = extent.start - this.#base;
    copyBits(this.#mask, from, count, mask, 0);
    const fields = this.#columns.map((column) => {
      const data = new column.ctor(count);
      data.set(column.data.subarray(from, from + count));
      // One form of NaN: a block copy keeps the bits a caller's NaN came with
      // and an element's store may not, and equal data has equal payloads (N15).
      if (column.dtype[0] === "f") {
        for (let i = 0; i < count; i++) {
          if (Number.isNaN(data[i])) data[i] = Number.NaN;
        }
      }
      return {
        name: column.name,
        dtype: column.dtype,
        data: data.buffer as ArrayBuffer,
      };
    });
    const grid = this.#grid;
    const start = msOf(extent.start, grid);
    // The key order is part of the format: a page's snapshot text, and any
    // hash of it, must not change for the same data. A calendar grid writes
    // format 2 (§3.4): its descriptor in place of `interval` and
    // `alignmentOffset`, and the slot index of `start`.
    return grid.calendar === undefined
      ? {
          format: 1,
          layout: "dense",
          start,
          count,
          interval: grid.interval,
          alignmentOffset: grid.alignmentOffset,
          mask,
          fields,
        }
      : {
          format: 2,
          layout: "dense",
          start,
          count,
          grid: { ...grid.interval },
          startSlot: extent.start,
          mask,
          fields,
        };
  }
}
