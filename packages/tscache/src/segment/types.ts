/**
 * Segment contract (docs/architecture.md §4.2). Code outside `segment/`
 * depends only on these types, so coverage logic, merge orchestration and
 * RPC stay layout-agnostic when further layouts (columnar, …) arrive.
 */

import type { Grid, SlotRange } from "../grid";
import type { DenseSegmentPayload, Dtype, FieldArray } from "../types";

/**
 * Present points only, in slot terms: every field array has `slots.length`
 * elements, and slots are strictly ascending safe integers.
 */
export interface Columns {
  slots: Float64Array;
  fields: Record<string, FieldArray>;
  /**
   * Set by whoever built or checked `slots` when they are consecutive safe
   * integers, so that no later step walks them again to find out.
   */
  consecutive?: boolean;
}

export type { DenseSegmentPayload } from "../types";

/**
 * Largest supported slot cap (N12). Mask indices use 32-bit integer
 * arithmetic, which is exact only below 2^31 slots; config validation rejects
 * a larger `segmentSlotCap`, and a segment that size could not be allocated
 * anyway.
 */
export const MAX_SLOT_CAP: number = 2 ** 31 - 1;

/** What a segment needs from the cache's resolved config. */
export interface SegmentOptions {
  grid: Grid;
  fields: Readonly<Record<string, Dtype>>;
  /** Maximum slots the extent may span; a positive integer up to MAX_SLOT_CAP. */
  slotCap: number;
}

export interface Segment {
  /** First to last present slot (tight); undefined when no point is present. */
  readonly extent: SlotRange | undefined;
  /** Number of present points. */
  readonly size: number;
  /** Bytes the segment's buffers have allocated, spare capacity included (M3). */
  readonly bytes: number;

  /**
   * The point at `slot` as a fresh object holding exactly the schema's
   * fields, or undefined if no point is present there. A present point
   * whose value is NaN is returned: presence is per point, not per value.
   */
  lookup(slot: number): Record<string, number> | undefined;

  /** The present points inside `range`, as fresh arrays (never views). */
  slice(range: SlotRange): Columns;

  /** How many points `slice(range)` would return, without copying any. */
  countIn(range: SlotRange): number;
  /** Whether more than `k` slots in a row inside the extent hold no point. */
  hasGapOver(k: number): boolean;

  /**
   * Writes the points `slice(range)` would return into `out`, from index
   * `at`, and returns how many: a read across segments copies each point
   * once, into arrays its caller allocated from their counts. Writes nothing
   * outside those indices, and nothing at all when it throws: for a
   * malformed range, an `at` that is not a non-negative safe integer, or an
   * `out` too short to hold the points from `at`. `out` holds the schema's
   * fields, of their dtypes.
   */
  sliceInto(range: SlotRange, out: Columns, at: number): number;

  /**
   * Writes points in; new values win. Without `authority` it only adds or
   * overwrites. With `authority` the present points inside that range end up
   * exactly `points` (N11). Validates before mutating; copies its input.
   */
  mergeFrom(points: Columns, authority?: SlotRange): void;

  /** A self-describing copy in fresh buffers, safe to transfer. */
  transferPayload(): DenseSegmentPayload;
}
