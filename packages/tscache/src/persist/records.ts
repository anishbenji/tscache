/**
 * Persisted records (docs/architecture.md §4.10.2, N51, N53, N55): one cache
 * record per persisted cache and one page record per page that holds
 * coverage, built from memory alone. `recordsOf(S)`, the cache record and
 * the page records together, is what a flush writes and, with a single
 * writer, what the disk holds after it.
 */

import { type CacheState, cacheInternals } from "../engine/cache";
import { pageOf, pageRange } from "../engine/merge";
import { takeSnapshot } from "../engine/snapshot";
import type { SlotRange } from "../grid";
import type { Dtype, ResolvedCalendarInterval, Snapshot } from "../types";
import type { PageRange } from "./store";

/** The structural config fields (N20) both record formats name. */
interface RecordStructure {
  fields: Record<string, Dtype>;
  gapSplitK: number;
  segmentSlotCap: number;
  warnOnOverlapDiff: boolean;
}

/** What both record formats share. */
interface CacheRecordBase {
  cacheId: string;
  /** The dataset version and the watermark when written; each omitted when unset. */
  version?: string;
  finalizedUntil?: number;
}

/** The cache record of a cache on a fixed grid. */
interface FixedCacheRecord extends CacheRecordBase {
  /** Schema version of the persisted records. */
  format: 1;
  /** The structural config (N20) the records were written under. */
  config: RecordStructure & { interval: number; alignmentOffset: number };
}

/**
 * The cache record of a cache on a calendar grid (N114): `grid`, the
 * resolved calendar interval, in place of `interval` and `alignmentOffset`.
 * Its only instant, the watermark, names no slot, so it stores no slot
 * index.
 */
interface CalendarCacheRecord extends CacheRecordBase {
  /** Schema version of the persisted records. */
  format: 2;
  /** The structural config (N20) the records were written under. */
  config: RecordStructure & { grid: ResolvedCalendarInterval };
}

/** Store 'caches': one per persisted cache, in the format of its grid. */
export type CacheRecord = FixedCacheRecord | CalendarCacheRecord;

/** A cache record's format and structural config: what fixes its page layout. */
export type RecordLayout = Pick<CacheRecord, "format" | "config">;

/** A layout whose format and config agree, as `layoutOf` builds it. */
type GridLayout =
  | Pick<FixedCacheRecord, "format" | "config">
  | Pick<CalendarCacheRecord, "format" | "config">;

/** Store 'pages': one per page that holds coverage. */
export interface PageRecord {
  cacheId: string;
  /** floor(slot / segmentSlotCap) of every slot of `snapshot` (N15); may be negative. */
  page: number;
  /** The page's covered slots and the points inside them (§2.8). */
  snapshot: Snapshot;
}

/**
 * The cache record of `recordsOf(S)` (§4.10.2): undefined when the state
 * covers nothing, so a cleared cache leaves nothing on disk.
 */
export function cacheRecordOf(state: CacheState): CacheRecord | undefined {
  if (cacheInternals(state).coverage.ranges().length === 0) return undefined;
  const record: CacheRecord = { cacheId: state.config.id, ...layoutOf(state) };
  if (state.version !== undefined) record.version = state.version;
  if (state.finalizedUntil !== undefined) {
    record.finalizedUntil = state.finalizedUntil;
  }
  return record;
}

/**
 * The record format and structural config (N20) the cache's records are
 * written under, whether or not it covers anything.
 */
export function layoutOf(state: CacheState): GridLayout {
  const c = state.config;
  const structure = {
    fields: { ...c.fields },
    gapSplitK: c.gapSplitK,
    segmentSlotCap: c.segmentSlotCap,
    warnOnOverlapDiff: c.warnOnOverlapDiff,
  };
  return typeof c.interval === "number"
    ? {
        format: 1,
        config: {
          interval: c.interval,
          alignmentOffset: c.alignmentOffset,
          ...structure,
        },
      }
    : { format: 2, config: { grid: { ...c.interval }, ...structure } };
}

/**
 * The page records of `recordsOf(S)` (§4.10.2), ascending: one for every
 * page holding coverage, or for those pages inside `within` (merged,
 * ascending ranges).
 */
export function pageRecordsOf(
  state: CacheState,
  within?: readonly PageRange[],
): PageRecord[] {
  const covered = cacheInternals(state).coverage.ranges();
  const cap = state.config.segmentSlotCap;
  const out: PageRecord[] = [];
  let page: number | undefined;
  let parts: SlotRange[] = [];
  // Pages come in ascending order, so a range of `within` that ends before
  // one of them is never looked at again.
  let at = 0;
  const nextWithin = (from: number): number | undefined => {
    if (within === undefined) return from;
    for (; at < within.length; at++) {
      const r = within[at] as PageRange;
      if (r.end >= from) return Math.max(r.start, from);
    }
    return undefined;
  };
  const emit = (): void => {
    if (page !== undefined && parts.length > 0) {
      out.push(pageRecordOf(state, page, parts));
    }
  };
  for (const range of covered) {
    let start = range.start;
    while (start <= range.end) {
      const here = pageOf(start, cap);
      const wanted = nextWithin(here);
      if (wanted === undefined) break;
      if (wanted !== here) {
        // Skip the pages outside `within`; a covered range may span many.
        start = Math.max(start, pageRange(wanted, cap).start);
        continue;
      }
      const end = Math.min(range.end, pageRange(here, cap).end);
      if (here !== page) {
        emit();
        page = here;
        parts = [];
      }
      parts.push({ start, end });
      start = end + 1;
    }
  }
  emit();
  return out;
}

/**
 * The page snapshot (§4.10.2): the envelope of the hull of the page's
 * coverage, without a watermark, whose segments hold exactly the present
 * points inside that coverage (one payload per segment per part).
 */
function pageRecordOf(
  state: CacheState,
  page: number,
  parts: SlotRange[],
): PageRecord {
  const first = parts[0] as SlotRange;
  const last = parts.at(-1) as SlotRange;
  const hull = { start: first.start, end: last.end };
  const { store, coverage } = cacheInternals(state);
  const snapshot = takeSnapshot(
    {
      config: state.config,
      grid: state.grid,
      segments: store.segments,
      coverage,
      version: state.version,
      finalizedUntil: undefined,
    },
    hull,
    parts,
  );
  return { cacheId: state.config.id, page, snapshot };
}
