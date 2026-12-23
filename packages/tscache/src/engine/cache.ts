/**
 * One cache's state (docs/architecture.md §4.5): its resolved config, the
 * segments, the coverage index, the finalized watermark and the dataset
 * version. Speaks milliseconds to its callers and slots to the modules
 * beneath; every conversion goes through grid.ts.
 */

import { CoverageIndex } from "../coverage";
import {
  ConfigError,
  InvalidRangeError,
  PutError,
  show,
  TscacheError,
} from "../errors";
import {
  type Grid,
  type SlotRange,
  slotAtOrAfter,
  snapOut,
  toMs,
  withGrid,
} from "../grid";
import { getOwn, setOwn } from "../segment/own";
import type { Columns } from "../segment/types";
import type {
  FieldArray,
  GetResult,
  HydrateResult,
  MergeWarning,
  PutBatch,
  PutOptions,
  Range,
  ResolvedCacheConfig,
  Snapshot,
} from "../types";
import { assertIntact, validateBatch } from "./batch";
import { pageRange, SegmentStore } from "./merge";
import type { SlotWarning } from "./overlap";
import { collect, read } from "./read";
import { takeSnapshot, type ValidSnapshot, validateSnapshot } from "./snapshot";

export interface CachePutResult {
  /** In ms, outside the volatile region only. */
  warnings: MergeWarning[];
  /** True when a version mismatch cleared the cache before this put. */
  cleared: boolean;
}

/** What a watermark move did: whether its value changed, and the coverage it withdrew. */
interface Moved {
  changed: boolean;
  removed: SlotRange | undefined;
}

/** Validated `PutBatch.meta`: the watermark comes with its slot. */
interface Meta {
  version?: string;
  finalizedUntil?: { t: number; slot: number };
}

/** Structural rejects of a batch have no offending timestamp. */
function reject(message: string): never {
  throw new PutError(message, { code: "field-mismatch", offenderIndex: -1 });
}

function validVersion(version: unknown): string {
  if (typeof version !== "string" || version.length === 0) {
    reject(`meta.version must be a non-empty string, got ${show(version)}`);
  }
  return version;
}

/** The tight slot range of validated points, or undefined when empty. */
function spanOf(points: Columns): SlotRange | undefined {
  const n = points.slots.length;
  if (n === 0) return undefined;
  return {
    start: points.slots[0] as number,
    end: points.slots[n - 1] as number,
  };
}

/** The part of a range below `limit`, or undefined when there is none. */
export function below(range: SlotRange, limit: number): SlotRange | undefined {
  if (range.start >= limit) return undefined;
  return { start: range.start, end: Math.min(range.end, limit - 1) };
}

/** Points `[from, to)` as views; mergeFrom copies what it keeps. */
function slice(points: Columns, from: number, to: number): Columns {
  const fields: Record<string, FieldArray> = {};
  for (const name of Object.keys(points.fields)) {
    const values = getOwn(points.fields, name) as FieldArray;
    setOwn(fields, name, values.subarray(from, to));
  }
  return { slots: points.slots.subarray(from, to), fields };
}

/**
 * This many slots in a row without a point, between two points of a batch,
 * are a vast hole (N3): 16 years of 1-minute bars. A timestamp in the wrong
 * unit is likelier than such a gap in the data.
 */
const VAST_HOLE = 2 ** 23;

/** Splits points into those below `limit` and the rest. */
function splitAt(points: Columns, limit: number): [Columns, Columns] {
  let i = 0;
  while (i < points.slots.length && (points.slots[i] as number) < limit) i++;
  return [slice(points, 0, i), slice(points, i, points.slots.length)];
}

/** What a change touched, in slot terms (§4.10.4): what persistence must learn. */
export type CacheChange =
  /** Points or coverage below the watermark may have changed in these slots. */
  | { kind: "write"; slots: SlotRange }
  /** Coverage was subtracted over these slots. */
  | { kind: "remove"; slots: SlotRange }
  /** Every point and all coverage went. */
  | { kind: "clear" }
  | { kind: "version" }
  | { kind: "watermark" };

/**
 * What one mutating call changed for a reader of the cache (M7, §4.5), in
 * slots. Each list is ascending, disjoint and has no two adjacent ranges.
 */
export interface ReaderChange {
  /**
   * The slots the call touched: a put's authority or batch span, a
   * hydrate's parts, provisional slots included, whether or not values
   * differed, and also when the write failed part-way.
   */
  written: SlotRange[];
  /** The coverage the call actually withdrew; empty when `cleared`. */
  removed: SlotRange[];
  /** Every point and all coverage the cache held before the call went. */
  cleared: boolean;
  /**
   * The coverage the call's memory enforcement evicted (§2.7, N99): the data
   * did not change, and nothing needs re-reading. Absent when none was.
   */
  evicted?: SlotRange[];
}

/** A reader change that changed nothing yet. */
function unchanged(): ReaderChange {
  return { written: [], removed: [], cleared: false };
}

/** Whether a reader change changed what a read returns. */
function changed(change: ReaderChange): boolean {
  return (
    change.cleared ||
    change.written.length > 0 ||
    change.removed.length > 0 ||
    (change.evicted?.length ?? 0) > 0
  );
}

/**
 * Adds `range` to an ascending, disjoint list with no two adjacent ranges,
 * merging the ranges it overlaps or touches. The first such range is found
 * by binary search, as `CoverageIndex.add` does, so a call that collects
 * its ranges in ascending order, as every mutating call does, costs
 * O(log n) per range: the splice is at the end (security lane S1.1, step
 * 114; a scan from the front made a 100,000-range hydrate quadratic).
 * Exported for its tests only.
 */
export function includeRange(list: SlotRange[], range: SlotRange): void {
  let lo = 0;
  let hi = list.length;
  // The first range whose end reaches range.start - 1: it may touch.
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((list[mid] as SlotRange).end < range.start - 1) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  let { start, end } = range;
  let next = first;
  for (; next < list.length; next++) {
    const existing = list[next] as SlotRange;
    if (existing.start > end + 1) break;
    start = Math.min(start, existing.start);
    end = Math.max(end, existing.end);
  }
  list.splice(first, next - first, { start, end });
}

/**
 * The engine's memory budget, as a cache sees it (§2.9): only an
 * engine with a budget passes one, so without it no page is tracked.
 */
export interface CacheMemory {
  /** The store's running total of bytes changed by `delta`. */
  counted(delta: number): void;
  /** A read used the pages that overlap `slots` and hold points (N92). */
  read(state: CacheState, slots: SlotRange): void;
  /**
   * A write stored or replaced points in these pages, as the store reported
   * them (N92): each is used if it still holds points and otherwise leaves
   * the use order. Nothing else a write spans is used.
   */
  wrote(state: CacheState, pages: readonly number[]): void;
  /** The cache dropped every point. */
  cleared(state: CacheState): void;
  /** The end of a call that may have written points or released a pin. */
  settle(): void;
}

/** Hooks the owner may pass; each is optional. */
export interface CacheStateHooks {
  /**
   * Called once when a put's version mismatch has cleared the cache: after
   * the put was applied, or, if its write then failed, before the error
   * propagates (the cache is empty either way). The engine emits
   * `cacheCleared 'version-mismatch'` from it.
   */
  onVersionClear?: () => void;
  /**
   * Called synchronously after each change to what persistence stores
   * (§4.10.4). It reports; it never alters the operation.
   */
  onChange?: (change: CacheChange) => void;
  /**
   * Called once at the end of every mutating call (put, hydrate, invalidate,
   * clear, setFinalizedUntil) that passed validation, after that call's
   * onChange calls and before it returns or rethrows; never by get,
   * snapshot, coverage or restore. The load's abandon signal (§4.10.5),
   * independent of whether the call changed anything the disk holds.
   */
  onMutate?: () => void;
  /**
   * Asked once at the start of every mutating call: whether a reader
   * listens to this cache (M7, §3.6). Only then is the call's
   * `ReaderChange` collected, the withdrawn coverage computed and
   * `onReaderChange` called; otherwise a change costs this one call.
   */
  hasReaders?: () => boolean;
  /**
   * Called once at the end of a mutating call that `hasReaders` gated in
   * and that changed what a read returns, returned or thrown: after
   * `onMutate` and after the call's `cacheCleared` (§3.3). Never by
   * `restore`.
   */
  onReaderChange?: (change: ReaderChange) => void;
  /**
   * The engine's memory budget (M3); absent without one. With it the store
   * counts its bytes, every read and write is a use, every call ends in
   * enforcement, and the cache keeps the coverage it evicted.
   */
  memory?: CacheMemory;
  /**
   * Called once per evicted page with the coverage the eviction withdrew,
   * in slots (§4.5, N96); never `onChange` or `onMutate`.
   */
  onEvict?: (covered: SlotRange[]) => void;
  /**
   * The cache's grid (§4.1). The engine passes it, so that its calendar
   * caches share one context; default: the grid of the config.
   */
  grid?: Grid;
}

/** What `restore` applied (§4.10.5). */
export interface RestoreResult {
  /** The ranges covered by the load, in ms: ascending, disjoint, adjacent ones merged. */
  applied: Range[];
  /**
   * The stored records are not what the cache now holds (a record invalid,
   * skipped, of another version or clipped, or an orphan page): the next
   * flush rewrites the cache.
   */
  rewrite: boolean;
}

/** The records `restore` takes: untrusted, as read from disk (§4.10.5). */
export interface StoredRecords {
  cache: unknown;
  pages: readonly unknown[];
  /**
   * Set by a caller that gives the records up, as the persister does with
   * the clones IndexedDB made for it: the cache may keep their buffers.
   */
  owned?: boolean;
}

/**
 * What the persistence code reaches inside a cache (§4.10.2, §4.10.5):
 * `engine/restore.ts` and `persist/records.ts`, through `cacheInternals`.
 * No package entry exports it.
 */
export interface CacheInternals {
  readonly store: SegmentStore;
  readonly coverage: CoverageIndex;
  /** First provisional slot; undefined when nothing is provisional. */
  readonly volatileFrom: number | undefined;
  /** Sets the version without clearing (N18); the caller checks there is none. */
  adoptVersion(version: string): void;
  /** Advances the watermark forwards only (N17), as a put's meta does. */
  advance(t: number, slot: number): void;
  /** Reports a change to the owner (§4.10.4). */
  report(change: CacheChange): void;
}

/** Set by CacheState's static block. */
let internalsOf: (state: CacheState) => CacheInternals;
let evictedOf: (state: CacheState) => CoverageIndex | undefined;

/** A cache's internals, for the persistence code only (§4.10.5). */
export function cacheInternals(state: CacheState): CacheInternals {
  return internalsOf(state);
}

/**
 * The coverage a cache evicted and no later write, removal or clear has
 * accounted for (N104); undefined without a memory budget. For the
 * engine's memory internals only.
 */
export function evictedCoverage(state: CacheState): CoverageIndex | undefined {
  return evictedOf(state);
}

type Restore = (state: CacheState, stored: StoredRecords) => RestoreResult;

/**
 * `restore`'s implementation, `engine/restore.ts`: installed by the
 * persister, which loads lazily (§4.10.8), so an application that persists
 * nothing never loads it.
 */
let restoreImpl: Restore | undefined;

/** Installs `restore`'s implementation; idempotent. */
export function installRestore(impl: Restore): void {
  restoreImpl = impl;
}

/**
 * The first provisional slot a config's watermark gives, or undefined
 * without one. Throws ConfigError for a watermark the grid rejects.
 */
function initialVolatile(
  config: ResolvedCacheConfig,
  grid: Grid,
): number | undefined {
  if (config.finalizedUntil === undefined) return undefined;
  try {
    return slotAtOrAfter(config.finalizedUntil, grid);
  } catch (error) {
    if (!(error instanceof InvalidRangeError)) throw error;
    throw new ConfigError(`finalizedUntil: ${error.message}`);
  }
}

export class CacheState {
  readonly config: ResolvedCacheConfig;
  /** The config's grid: what every ms↔slot conversion of the cache takes (§4.1). */
  readonly grid: Grid;
  readonly #hooks: CacheStateHooks;
  readonly #store: SegmentStore;
  readonly #coverage = new CoverageIndex();
  #version: string | undefined;
  #finalizedUntil: number | undefined;
  /** First provisional slot; undefined when nothing is provisional. */
  #volatileFrom: number | undefined;
  /** The running mutating call's reader change, while a reader listens. */
  #reader: ReaderChange | undefined;
  /** The engine's memory budget; undefined without one (M3). */
  readonly #memory: CacheMemory | undefined;
  /** The coverage this cache evicted, with a budget only (N104). */
  readonly #evicted: CoverageIndex | undefined;
  /** Evicted coverage outside a reader's call, until the enforcement ends. */
  #pendingEvicted: SlotRange[] = [];
  /** Set during `restore`: a load sends no reader change (§2.7). */
  #restoring = false;
  /** The pages the running write changed, as the store reports them (N92). */
  #written: number[] = [];

  constructor(config: ResolvedCacheConfig, hooks: CacheStateHooks = {}) {
    this.config = config;
    this.#hooks = hooks;
    // The watermark's slot is what can still reject the config here. An
    // engine wraps the whole construction in `withGrid`; a cache made
    // without one holds its grid the same way, once the slot is found.
    const begin = (grid: Grid) => ({
      grid,
      from: initialVolatile(config, grid),
    });
    const { grid, from } =
      hooks.grid === undefined
        ? withGrid(config, undefined, begin)
        : begin(hooks.grid);
    this.grid = grid;
    this.#store = new SegmentStore(config, this.grid);
    const memory = hooks.memory;
    this.#memory = memory;
    if (memory !== undefined) {
      this.#store.count(
        (delta) => memory.counted(delta),
        (page) => this.#written.push(page),
      );
      this.#evicted = new CoverageIndex();
    }
    this.#version = config.version;
    this.#volatileFrom = from;
    this.#finalizedUntil = config.finalizedUntil;
  }

  static {
    internalsOf = (state) => ({
      store: state.#store,
      coverage: state.#coverage,
      get volatileFrom() {
        return state.#volatileFrom;
      },
      adoptVersion: (version) => {
        state.#version = version;
      },
      advance: (t, slot) => {
        state.#advance(t, slot);
      },
      report: (change) => state.#hooks.onChange?.(change),
    });
    evictedOf = (state) => state.#evicted;
  }

  /** The dataset version in force: config.version, then whatever puts report. */
  get version(): string | undefined {
    return this.#version;
  }

  /** Points at t >= finalizedUntil are provisional; undefined: nothing is. */
  get finalizedUntil(): number | undefined {
    return this.#finalizedUntil;
  }

  /**
   * Validate → version check and clear → write → advance the watermark →
   * record coverage (§4.5). A rejected batch changes nothing; a write that
   * fails part-way withdraws the coverage it would have recorded.
   */
  put(batch: PutBatch, options?: PutOptions): CachePutResult {
    const { points, authority } = validateBatch(
      batch,
      this.config,
      options?.range,
      this.grid,
    );
    const meta = this.#validateMeta(batch.meta);
    assertIntact(points);
    return this.#mutating(() => this.#putValid(points, authority, meta));
  }

  /**
   * Runs a mutating call that passed validation, then signals `onMutate`
   * once, after its `onChange` calls, also when it throws (§4.10.4); then
   * `after` (the engine's `cacheCleared` of a manual clear); then, while a
   * reader listens, the call's reader change, if it changed anything (M7).
   */
  #mutating<T>(call: () => T, after?: () => void): T {
    const outer = this.#reader;
    this.#reader =
      this.#hooks.hasReaders?.() === true ? unchanged() : undefined;
    try {
      return call();
    } finally {
      // Enforcement at the end of the call (§2.9): never between its write
      // and its coverage, and inside its reader change (§2.7, N99).
      this.#memory?.settle();
      const change = this.#reader;
      // A listener's own mutation of this cache, inside the call, has its own.
      this.#reader = outer;
      try {
        this.#hooks.onMutate?.();
        after?.();
      } finally {
        if (change !== undefined && changed(change)) {
          this.#hooks.onReaderChange?.(change);
        }
      }
    }
  }

  /** Records slots the running call touched, for its reader change. */
  #wrote(slots: SlotRange | undefined): void {
    if (this.#reader !== undefined && slots !== undefined) {
      includeRange(this.#reader.written, slots);
    }
  }

  /**
   * Subtracts coverage. While a reader listens, first records the coverage
   * actually withdrawn: a `covered` lookup, never the requested slots (D12).
   */
  #withdraw(slots: SlotRange): void {
    const reader = this.#reader;
    const evicted = this.#evicted;
    if (reader !== undefined && !reader.cleared) {
      for (const range of this.#coverage.covered(slots)) {
        includeRange(reader.removed, range);
      }
      // With a budget, also the part of the range this cache evicted, so a
      // view still showing it hears the removal (N104).
      if (evicted !== undefined) {
        for (const range of evicted.covered(slots)) {
          includeRange(reader.removed, range);
        }
      }
    }
    evicted?.subtract(slots);
    this.#coverage.subtract(slots);
  }

  #putValid(
    points: Columns,
    authority: SlotRange | undefined,
    meta: Meta,
  ): CachePutResult {
    const cleared = this.#applyVersion(meta.version);
    const wm = meta.finalizedUntil;
    const touched = authority ?? spanOf(points);
    // Unclipped, and before the write: a failed write's prefix may be read.
    this.#wrote(touched);
    // `written` reports these slots: the evicted index forgets them (N104).
    if (touched !== undefined) this.#evicted?.subtract(touched);
    const slotWarnings = this.#writeOrWithdraw(
      points,
      authority,
      wm?.slot,
      touched,
      cleared,
    );
    const moved = wm === undefined ? undefined : this.#advance(wm.t, wm.slot);
    this.#reportWrite(touched);
    this.#reportWatermark(moved);
    this.#claim(points.slots, authority, touched, wm?.slot);
    if (cleared) this.#hooks.onVersionClear?.();
    return { warnings: this.#toWarnings(slotWarnings), cleared };
  }

  /**
   * meta.finalizedUntil only ever moves the watermark forward (N17).
   * Returns what moved, as #setWatermark does; undefined when nothing did.
   */
  #advance(t: number, slot: number): Moved | undefined {
    if (this.#finalizedUntil === undefined || t > this.#finalizedUntil) {
      return this.#setWatermark(t, slot);
    }
    return undefined;
  }

  /** A `write` over `touched`, clipped below the volatile region (§4.10.4). */
  #reportWrite(touched: SlotRange | undefined): void {
    if (touched === undefined) return;
    const slots =
      this.#volatileFrom === undefined
        ? touched
        : below(touched, this.#volatileFrom);
    if (slots !== undefined) this.#hooks.onChange?.({ kind: "write", slots });
  }

  /** `watermark`, then the removal of the region it made provisional. */
  #reportWatermark(moved: Moved | undefined): void {
    if (moved?.changed) this.#hooks.onChange?.({ kind: "watermark" });
    if (moved?.removed !== undefined) {
      this.#hooks.onChange?.({ kind: "remove", slots: moved.removed });
    }
  }

  /**
   * Every present point in the range, with coverage and 'uncached' misses.
   * With `snapshot: true` the result also carries a Snapshot of the same
   * request, taken from the same state (§2.8, N36).
   */
  get(range: Range, options?: { snapshot?: boolean }): GetResult {
    const request = snapOut(range, this.grid);
    const result = read(
      request,
      this.#store.segments,
      this.#coverage,
      this.grid,
      this.config.fields,
    );
    if (options?.snapshot === true) result.snapshot = this.#snapshot(request);
    this.#memory?.read(this, request);
    return result;
  }

  /** What this cache knows about the range, snapped outward (§2.8, N34). */
  snapshot(range: Range): Snapshot {
    const request = snapOut(range, this.grid);
    const snapshot = this.#snapshot(request);
    this.#memory?.read(this, request);
    return snapshot;
  }

  /**
   * Applies a snapshot where nothing is known (§2.8, §4.5, N35): validates
   * it in full first; refuses a differing version; advances the watermark
   * forwards only; then replaces each part of the snapshot's coverage that
   * this cache neither covers nor holds as provisional, and covers it.
   */
  hydrate(snapshot: Snapshot): HydrateResult {
    const valid = validateSnapshot(snapshot, this.config, this.grid);
    return this.#mutating(() => this.#hydrateValid(valid));
  }

  #hydrateValid(valid: ValidSnapshot): HydrateResult {
    const version = valid.version;
    if (version !== undefined && this.#version !== undefined) {
      if (version !== this.#version) {
        return { applied: [], skipped: "version-mismatch" };
      }
    } else if (version !== undefined) {
      this.#version = version;
      this.#hooks.onChange?.({ kind: "version" });
    }
    const wm = valid.watermark;
    if (wm !== undefined) this.#reportWatermark(this.#advance(wm.t, wm.slot));
    const parts = this.#unknownParts(valid.coverage);
    for (const part of parts) {
      this.#wrote(part);
      this.#apply(valid, part);
      this.#hooks.onChange?.({ kind: "write", slots: part });
    }
    return { applied: parts.map((part) => toMs(part, this.grid)) };
  }

  /**
   * Writes a validated snapshot's points inside `part` as its authority and
   * covers it (§4.5, application steps 3–4). A write that fails withdraws
   * the part's coverage, reports it, and rethrows.
   */
  #apply(valid: ValidSnapshot, part: SlotRange): void {
    const points = collect(valid.segments, part, this.config.fields);
    this.#evicted?.subtract(part);
    try {
      this.#store.put(points, part);
    } catch (error) {
      this.#withdraw(part);
      this.#hooks.onChange?.({ kind: "remove", slots: part });
      throw error;
    } finally {
      this.#usedWritten();
    }
    this.#coverage.add(part);
  }

  #snapshot(request: SlotRange): Snapshot {
    return takeSnapshot(
      {
        config: this.config,
        grid: this.grid,
        segments: this.#store.segments,
        coverage: this.#coverage,
        version: this.#version,
        finalizedUntil: this.#finalizedUntil,
      },
      request,
    );
  }

  /**
   * Applies stored (untrusted) records into a cache that knows nothing
   * (§4.10.5): one synchronous call. The implementation is
   * `engine/restore.ts`, installed by the persister (`installRestore`);
   * without it this throws TscacheError.
   */
  restore(stored: StoredRecords): RestoreResult {
    if (restoreImpl === undefined) {
      throw new TscacheError("restore: not installed (engine/restore.ts)");
    }
    const memory = this.#memory;
    if (memory === undefined) return restoreImpl(this, stored);
    this.#restoring = true;
    try {
      return restoreImpl(this, stored);
    } finally {
      // Every page the load wrote is a use, ascending; then enforcement
      // trims the oldest (N92, N102). Its own trimmed pages are not
      // reported: no reader has seen them, and a load sends nothing (§2.7).
      // Other caches' evictions are.
      try {
        this.#usedWritten();
        memory.settle();
      } finally {
        this.#restoring = false;
      }
    }
  }

  /**
   * Evicts page `page` (§2.9, §4.5; N96), in one synchronous step: drops its
   * segments and withdraws its whole slot range from coverage, keeping
   * what was covered in the evicted index (N104), except for a page that
   * `restore` trims from this cache (decision 96). Reports through `onEvict`
   * and the running reader change, never `onChange` or `onMutate`; the
   * version and the watermark stay. Returns the bytes freed.
   */
  evict(page: number): number {
    const slots = pageRange(page, this.config.segmentSlotCap);
    const freed = this.#store.evictPage(page);
    const covered = this.#coverage.covered(slots);
    this.#coverage.subtract(slots);
    const reader = this.#reader;
    if (reader !== undefined && covered.length > 0) reader.evicted ??= [];
    for (const range of covered) {
      // A restore's own trimmed pages: no reader has seen them (decision 96).
      if (!this.#restoring) this.#evicted?.add(range);
      if (reader?.evicted !== undefined) includeRange(reader.evicted, range);
      else if (!this.#restoring) this.#pendingEvicted.push(range);
    }
    this.#hooks.onEvict?.(covered);
    return freed;
  }

  /**
   * Reports the coverage evicted outside this cache's own running reader
   * change, as one reader change of its own, while a reader listens; the
   * engine calls it once its enforcement ended, so each cache hears one
   * report per call (§2.7, N99).
   */
  flushEvicted(): void {
    const pending = this.#pendingEvicted;
    if (pending.length === 0) return;
    this.#pendingEvicted = [];
    if (this.#hooks.hasReaders?.() !== true) return;
    const evicted: SlotRange[] = [];
    for (const range of pending) includeRange(evicted, range);
    this.#hooks.onReaderChange?.({ ...unchanged(), evicted });
  }

  /** The bytes this cache's segments hold (§2.9, N90). */
  get bytes(): number {
    return this.#store.bytes;
  }

  /** The bytes of the segments on `page` (M3). */
  pageBytes(page: number): number {
    return this.#store.pageBytes(page);
  }

  /**
   * Calls `fn` once per page that holds points and overlaps `slots`,
   * ascending; every such page when `slots` is undefined (M3).
   */
  forEachPage(slots: SlotRange | undefined, fn: (page: number) => void): void {
    this.#store.forEachPage(slots, fn);
  }

  /** Whether `page` holds a provisional point (N93: it is pinned). */
  holdsProvisional(page: number): boolean {
    const from = this.#volatileFrom;
    if (from === undefined) return false;
    const last = this.#store.lastSlotOn(page);
    return last !== undefined && last >= from;
  }

  /** The parts of `ranges` this cache neither covers nor holds as provisional. */
  #unknownParts(ranges: SlotRange[]): SlotRange[] {
    const parts: SlotRange[] = [];
    for (const range of ranges) {
      for (const gap of this.#coverage.gaps(range)) {
        const part =
          this.#volatileFrom === undefined
            ? gap
            : below(gap, this.#volatileFrom);
        if (part !== undefined) parts.push(part);
      }
    }
    return parts;
  }

  /** The authoritative sub-ranges of `range` in ms, without reading points. */
  coverage(range: Range): Range[] {
    const request = snapOut(range, this.grid);
    return this.#coverage.covered(request).map((r) => toMs(r, this.grid));
  }

  /** Forgets coverage; the points stay (N16). Snaps outward (N1). */
  invalidate(range: Range): void {
    const slots = snapOut(range, this.grid);
    this.#mutating(() => {
      this.#withdraw(slots);
      this.#hooks.onChange?.({ kind: "remove", slots });
    });
  }

  /**
   * Drops segments and coverage; config, version and watermark stay.
   * `notify` runs after the state call and before its reader change: the
   * engine emits `cacheCleared` from it (§3.3).
   */
  clear(notify?: () => void): void {
    this.#mutating(() => {
      this.#clear();
      this.#hooks.onChange?.({ kind: "clear" });
    }, notify);
  }

  #clear(): void {
    this.#store.clear();
    this.#coverage.clear();
    this.#evicted?.clear();
    this.#memory?.cleared(this);
    const reader = this.#reader;
    if (reader !== undefined) {
      // Nothing written before the clear survives it.
      reader.cleared = true;
      reader.written.length = 0;
      reader.removed.length = 0;
    }
  }

  /** Sets the watermark exactly; moving it back makes points provisional again. */
  setFinalizedUntil(t: number): void {
    const slot = slotAtOrAfter(t, this.grid);
    this.#mutating(() => this.#reportWatermark(this.#setWatermark(t, slot)));
  }

  /**
   * Writes the batch; if the write fails, withdraws coverage for everything
   * it may have changed (not only what it would have claimed: a half-written
   * provisional stretch must be refetched too), tells the owner about a
   * clear that already happened, and rethrows.
   */
  #writeOrWithdraw(
    points: Columns,
    authority: SlotRange | undefined,
    limit: number | undefined,
    touched: SlotRange | undefined,
    cleared: boolean,
  ): SlotWarning[] {
    try {
      return this.#write(points, authority, limit);
    } catch (error) {
      if (touched !== undefined) {
        this.#withdraw(touched);
        this.#hooks.onChange?.({ kind: "remove", slots: touched });
      }
      // The write failure is the error the caller must see; a listener that
      // throws while being told about the clear cannot replace it.
      if (cleared) {
        try {
          this.#hooks.onVersionClear?.();
        } catch {
          // Reported through the write error; the listener's own error is
          // dropped, as a second failure inside a failure path.
        }
      }
      throw error;
    } finally {
      // The pages the write changed are its uses, a failed write's landed
      // prefix included (N92): never a page it only spans.
      this.#usedWritten();
    }
  }

  /** Reports the pages the store changed since the last report as uses. */
  #usedWritten(): void {
    const memory = this.#memory;
    if (memory === undefined || this.#written.length === 0) return;
    const pages = this.#written;
    this.#written = [];
    memory.wrote(this, pages);
  }

  /**
   * Writes the batch. With an own watermark (`limit`), the replace authority
   * stops below it and the points at or beyond it are merely upserted.
   */
  #write(
    points: Columns,
    authority: SlotRange | undefined,
    limit: number | undefined,
  ): SlotWarning[] {
    if (limit === undefined) return this.#store.put(points, authority);
    const [final, provisional] = splitAt(points, limit);
    const warnings = this.#store.put(
      final,
      authority === undefined ? undefined : below(authority, limit),
    );
    if (provisional.slots.length === 0) return warnings;
    const more = this.#store.put(provisional);
    // The two writes split one batch: a run that reaches the split from both
    // sides is one run of consecutive differing points (§4.3), so rejoin it.
    const last = warnings.at(-1);
    const first = more[0];
    if (
      last !== undefined &&
      first !== undefined &&
      last.range.end === final.slots.at(-1) &&
      first.range.start === provisional.slots[0]
    ) {
      last.range.end = first.range.end;
      const names = new Set([...last.fields, ...first.fields]);
      last.fields = Object.keys(this.config.fields).filter((n) => names.has(n));
      more.shift();
    }
    // Not a spread into push: a warning per point can exceed the argument limit.
    return warnings.concat(more);
  }

  /** Sets the watermark; returns whether it changed and what coverage it withdrew. */
  #setWatermark(t: number, slot: number): Moved {
    let removed: SlotRange | undefined;
    // Nothing was provisional before, or the region grew: forget its coverage.
    if (this.#volatileFrom === undefined || slot < this.#volatileFrom) {
      removed = { start: slot, end: Number.MAX_SAFE_INTEGER };
      this.#withdraw(removed);
    }
    const changed = t !== this.#finalizedUntil;
    this.#finalizedUntil = t;
    this.#volatileFrom = slot;
    return { changed, removed };
  }

  /**
   * Covers what a put claims as authoritative: its authority (N13), or
   * without one its batch's span less every vast hole (N3), both below the
   * put's own watermark `limit` (N19).
   */
  #claim(
    slots: Float64Array,
    authority: SlotRange | undefined,
    touched: SlotRange | undefined,
    limit = Number.POSITIVE_INFINITY,
  ): void {
    if (touched === undefined) return;
    let { start } = touched;
    // No hole is wider than the span, so an ordinary put looks for none.
    if (authority === undefined && touched.end - start > VAST_HOLE) {
      for (let i = 1; i < slots.length; i++) {
        const slot = slots[i] as number;
        const before = slots[i - 1] as number;
        if (slot - before <= VAST_HOLE) continue;
        this.#cover(start, Math.min(before, limit - 1));
        start = slot;
      }
    }
    this.#cover(start, Math.min(touched.end, limit - 1));
  }

  /** Covers the slots from `start` to `last`, minus the volatile region. */
  #cover(start: number, last: number): void {
    const end =
      this.#volatileFrom === undefined
        ? last
        : Math.min(last, this.#volatileFrom - 1);
    if (start <= end) this.#coverage.add({ start, end });
  }

  /** A differing version clears the cache; the first one seen is adopted (N18). */
  #applyVersion(version: string | undefined): boolean {
    if (version === undefined || version === this.#version) return false;
    const cleared = this.#version !== undefined;
    if (cleared) {
      this.#clear();
      this.#hooks.onChange?.({ kind: "clear" });
    }
    this.#version = version;
    this.#hooks.onChange?.({ kind: "version" });
    return cleared;
  }

  #validateMeta(meta: PutBatch["meta"]): Meta {
    if (meta === undefined) return {};
    if (typeof meta !== "object" || meta === null) {
      reject(`meta must be an object, got ${show(meta)}`);
    }
    const out: Meta = {};
    if (meta.version !== undefined) out.version = validVersion(meta.version);
    if (meta.finalizedUntil !== undefined) {
      out.finalizedUntil = this.#validWatermark(meta.finalizedUntil);
    }
    return out;
  }

  #validWatermark(t: number): { t: number; slot: number } {
    try {
      return { t, slot: slotAtOrAfter(t, this.grid) };
    } catch (error) {
      if (!(error instanceof InvalidRangeError)) throw error;
      return reject(`meta.finalizedUntil: ${error.message}`);
    }
  }

  /** Slot warnings → ms, dropping the volatile region (§2.4). */
  #toWarnings(warnings: SlotWarning[]): MergeWarning[] {
    const out: MergeWarning[] = [];
    const from = this.#volatileFrom;
    for (const { range, fields } of warnings) {
      if (from !== undefined && range.start >= from) continue;
      const end =
        from === undefined ? range.end : Math.min(range.end, from - 1);
      out.push({
        range: toMs({ start: range.start, end }, this.grid),
        fields,
      });
    }
    return out;
  }
}
