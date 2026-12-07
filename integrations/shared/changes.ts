// Following a cache's changes, the same in every framework (architecture
// §2.7, N84): a view listens to cacheChanged for its cache and, when an
// event touches the range it shows, reads that range again, at most once
// per animation frame. When any event of the frame wrote nothing and
// cleared or withdrew coverage over the view, it reads with a fetch;
// otherwise from the cache alone. A fetching read after every event would
// loop over a volatile tail: the fetch writes, the write sends an event,
// the event fetches again. One fetch is added to that rule, at most once
// each time the view is shown: for a part the memory budget evicted, once a
// read from the cache alone shows it missing (`ViewReads`, 6). A framework
// adapter calls `follow` with each client's cache handle and turns `reread`
// into its own reactivity.

import type {
  CacheHandle,
  CalendarInterval,
  ClientEvents,
  GetResult,
  Range,
} from "@anishbenji/tscache";
import { nextSlotStart, slotStart, snapRange } from "@anishbenji/tscache/grid";

type Changed = ClientEvents["cacheChanged"];

/** How a view reads its range again: with a fetch, or from the cache alone. */
export type Reread = "fetch" | "cache";

function overlaps(a: Range, b: Range): boolean {
  return a.start <= b.end && b.start <= a.end;
}

/** What of `list` lies in `within`: on the grid where both are. */
function clip(list: readonly Range[], within: Range): Range[] {
  return list
    .filter((part) => overlaps(part, within))
    .map(({ start, end }) => ({
      start: Math.max(start, within.start),
      end: Math.min(end, within.end),
    }));
}

// The three functions below take lists that are ascending and disjoint, as
// an event's ranges and an answer's misses are, and walk them side by side:
// fragmented coverage can put thousands of ranges in one event, and every
// view hears it on the page's main thread (step 173, security lane S1.1).

/** Whether a range of `a` overlaps one of `b`. */
function meet(a: readonly Range[], b: readonly Range[]): boolean {
  let at = 0;
  for (const range of a) {
    while (at < b.length && (b[at] as Range).end < range.start) at++;
    const next = b[at];
    if (next === undefined) return false;
    if (next.start <= range.end) return true;
  }
  return false;
}

/** The ranges of `a` and `b` as one such list, overlapping ones joined. */
function union(a: readonly Range[], b: readonly Range[]): Range[] {
  const joined: Range[] = [];
  const add = ({ start, end }: Range) => {
    const last = joined.at(-1);
    if (last === undefined || last.end < start) joined.push({ start, end });
    else last.end = Math.max(last.end, end);
  };
  let at = 0;
  for (const range of b) {
    const { start } = range;
    for (; at < a.length && (a[at] as Range).start <= start; at++) {
      add(a[at] as Range);
    }
    add(range);
  }
  for (; at < a.length; at++) add(a[at] as Range);
  return joined;
}

/**
 * What `cuts` leaves of `list`. The pieces end on grid points: an end 1 ms
 * beside a cut could leave a piece that holds no bar and still overlaps a
 * miss around it.
 */
function subtract(
  list: readonly Range[],
  cuts: readonly Range[],
  interval: number | CalendarInterval,
): Range[] {
  const left: Range[] = [];
  let at = 0;
  for (const { start, end } of list) {
    while (at < cuts.length && (cuts[at] as Range).end < start) at++;
    let cursor = start;
    // A cut that reaches past this range stays for the next one.
    for (let i = at; i < cuts.length && cursor <= end; i++) {
      const cut = cuts[i] as Range;
      if (cut.start > end) break;
      if (cut.start > cursor) {
        left.push({ start: cursor, end: slotBefore(cut.start, interval) });
      }
      cursor = slotAfter(cut.end, interval);
    }
    if (cursor <= end) left.push({ start: cursor, end });
  }
  return left;
}

/** The grid point before `t`, a grid point itself, whatever the offset is. */
function slotBefore(t: number, interval: number | CalendarInterval): number {
  return typeof interval === "number"
    ? t - interval
    : slotStart(t - 1, interval);
}

/** The grid point after `t`, a grid point itself, whatever the offset is. */
function slotAfter(t: number, interval: number | CalendarInterval): number {
  return typeof interval === "number"
    ? t + interval
    : nextSlotStart(t, interval);
}

/** A cache's grid, as its config names it: a fixed or a calendar interval. */
export interface Grid {
  interval: number | CalendarInterval;
  /** Fixed intervals only. Default 0. */
  alignmentOffset?: number;
}

/**
 * What one event asks of a view showing `shown` (N84): a cache-only read
 * when it wrote something and touched the view, a fetching read when it
 * wrote nothing and cleared or withdrew coverage over the view, else
 * nothing. The view is the range as read, snapped outward to `grid`: an
 * unaligned view shows the grid points at both its edges too, and a change
 * there is a change on screen (round 2, R2-1). `grid` is required, so no
 * caller can judge a change against the raw range.
 */
export function reaction(
  event: Changed,
  range: Range,
  grid: Grid,
): Reread | undefined {
  // The range as a read returns it (§2.3, N1): snapped outward by the
  // package's own grid module, so a calendar view's edges are right too.
  const shown = snapRange(range, grid.interval, grid.alignmentOffset);
  if (event.written.length > 0) {
    const touched =
      event.cleared ||
      event.written.some((r) => overlaps(r, shown)) ||
      event.removed.some((r) => overlaps(r, shown));
    return touched ? "cache" : undefined;
  }
  if (event.cleared || event.removed.some((r) => overlaps(r, shown))) {
    return "fetch";
  }
  return undefined;
}

/** Schedules `callback` for the next frame; returns its cancel. */
export type Frame = (callback: () => void) => () => void;

/** The browser's next animation frame; a zero timer where there is none. */
export const nextFrame: Frame = (callback) => {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 0);
  return () => clearTimeout(id);
};

export interface ChangeWatchOptions {
  /** The range the view shows now; undefined while it shows none. */
  shown(): Range | undefined;
  /**
   * The cache's grid: an event is judged against the shown range snapped
   * outward to it, the range a read returns. Required (round 3).
   */
  grid: Grid;
  /** Reads the shown range again; called at most once per frame. */
  reread(how: Reread): void;
  /** Hears every event, before any read it asks for is scheduled. */
  heard?(event: Changed): void;
  /**
   * Read the cache alone once after each new subscription, for an adapter
   * that subscribes only after its first read went out: a change between
   * that read and the subscription is then shown too.
   */
  catchUp?: boolean;
  /**
   * The frame scheduler, for tests and for a view that reads only while it
   * is on screen (React). Default: the next animation frame.
   */
  frame?: Frame;
}

/**
 * One view's listening to its cache. `follow` subscribes to a client's
 * handle, replacing the previous client's; `dispose` stops. A hidden tab
 * runs no animation frame, so it reads once when it shows again.
 */
export class ChangeWatch {
  readonly #options: ChangeWatchOptions;
  readonly #frame: Frame;
  #cache: CacheHandle | undefined;
  #unsubscribe: () => void = () => {};
  /** The frame's read so far, while one is scheduled. */
  #pending: Reread | undefined;
  /**
   * Whether that read is to fetch evicted parts too. Apart from `#pending`,
   * so withdrawing it leaves a fetch that a removal asked for.
   */
  #refill = false;
  #cancel: () => void = () => {};

  constructor(options: ChangeWatchOptions) {
    this.#options = options;
    this.#frame = options.frame ?? nextFrame;
  }

  /**
   * Listens to `cache`; a no-op for the handle already followed. Call it
   * before reading through the handle, so no change between the read and
   * the subscription is missed (subscribe, then read).
   *
   * `client.cache()` gives a new handle on every call, so the new handle
   * is subscribed before the old one is released: on the same client the
   * client's listener count goes 1, 2, 1 and nothing is posted, so there is
   * no moment without a subscription in which another tab's change could
   * be missed. A new client's handle subscribes on its own port.
   */
  follow(cache: CacheHandle): void {
    if (cache === this.#cache) return;
    const release = this.#unsubscribe;
    this.#cache = cache;
    this.#unsubscribe = cache.on("cacheChanged", (event) => {
      this.#options.heard?.(event);
      const shown = this.#options.shown();
      const how =
        shown === undefined
          ? undefined
          : reaction(event, shown, this.#options.grid);
      if (how !== undefined) this.schedule(how);
    });
    release();
    if (this.#options.catchUp === true) this.schedule("cache");
  }

  /**
   * The view started a read of its own (a new range, a refresh), after the
   * events so far arrived: that read shows them, so a cache-only read the
   * frame would make is dropped, and a fetching one (a refill too) when this
   * read fetches. Port messages arrive in order, so nothing the dropped read
   * would show is missing from this one.
   */
  started(fetching: boolean): void {
    if (this.#pending === undefined) return;
    if ((this.#pending === "fetch" || this.#refill) && !fetching) return;
    this.#cancel();
    this.#cancel = () => {};
    this.#pending = undefined;
    this.#refill = false;
  }

  /** Stops listening; a read scheduled for the frame is dropped. */
  dispose(): void {
    this.#unsubscribe();
    this.#unsubscribe = () => {};
    this.#cache = undefined;
    this.#cancel();
    this.#pending = undefined;
    this.#refill = false;
  }

  /** Whether a refill waits for its frame, so it can still be taken back. */
  get refillWaiting(): boolean {
    return this.#refill;
  }

  /** Has the next frame's read fetch, unless `withdrawRefill` comes first. */
  scheduleRefill(): void {
    this.#refill = true;
    this.schedule("cache");
  }

  /**
   * Takes back a refill whose frame has not run; returns whether there was
   * one. The frame still reads: as its events ask, or the cache alone.
   */
  withdrawRefill(): boolean {
    const queued = this.#refill;
    this.#refill = false;
    return queued;
  }

  /** Schedules a read of `how` for the next frame, as an event would. */
  schedule(how: Reread): void {
    if (this.#pending !== undefined) {
      if (how === "fetch") this.#pending = "fetch";
      return;
    }
    this.#pending = how;
    this.#cancel = this.#frame(() => {
      const read = this.#refill ? "fetch" : this.#pending;
      this.#pending = undefined;
      this.#refill = false;
      this.#cancel = () => {};
      if (read !== undefined) this.#options.reread(read);
    });
  }
}

type Miss = GetResult["misses"][number];

/**
 * A cache-only answer that keeps what the answer before it knew about its
 * misses. Only a fetch can say that a range failed (`fetch-failed`) or
 * waits for credentials (`auth-pending`); a cache-only read labels every
 * miss `uncached`. Where `previous` labelled a slot that is still missing,
 * `next` keeps that label, so a change re-read never hides a failure the
 * view showed. A fetching read replaces the labels: pass its answer as is.
 * `interval` is the cache's: misses lie on its grid, so the slot before a
 * label and the one after it are found on that grid.
 */
export function keepFailures(
  previous: GetResult | undefined,
  next: GetResult,
  interval: number | CalendarInterval,
): GetResult {
  const labelled = (previous?.misses ?? []).filter(
    (miss) => miss.reason !== "uncached",
  );
  if (labelled.length === 0) return next;
  const misses: Miss[] = [];
  for (const miss of next.misses) {
    if (miss.reason !== "uncached") {
      misses.push(miss);
      continue;
    }
    let cursor = miss.range.start;
    for (const label of labelled) {
      const start = Math.max(label.range.start, cursor);
      const end = Math.min(label.range.end, miss.range.end);
      if (start > end) continue;
      if (start > cursor) {
        misses.push({
          ...miss,
          range: { start: cursor, end: slotBefore(start, interval) },
        });
      }
      misses.push({ ...label, range: { start, end } });
      cursor = slotAfter(end, interval);
    }
    if (cursor <= miss.range.end) {
      misses.push({ ...miss, range: { start: cursor, end: miss.range.end } });
    }
  }
  return { ...next, misses };
}

/**
 * A cache-only read that lands after `base`, the view's previous answer:
 * it starts only once `base` has settled, and keeps its failure labels
 * (`keepFailures`). Starting it any earlier could replace an answer that
 * has not landed yet, and lose what only that answer says: that a fetch
 * failed, or waits for credentials.
 */
export function cacheOnlyAfter(
  base: Promise<GetResult> | undefined,
  read: () => Promise<GetResult>,
  interval: number | CalendarInterval,
): Promise<GetResult> {
  if (base === undefined) return read();
  return base.then(
    (previous) => read().then((next) => keepFailures(previous, next, interval)),
    () => read(),
  );
}

/** A read a view started, as {@link ChangeHold} follows it. */
interface StartedRead {
  /** Whether it fetches (a cache-only read holds nothing). */
  fetching: boolean;
  /** Its answer: the read has settled once this settles. */
  answer: Promise<unknown>;
}

/**
 * Whether a view's cache-only change must wait, and when it comes back:
 * the hold of `ViewReads`, which every adapter reads through, so the rule
 * is written once.
 *
 * - Only the latest read the view started counts. An older one that
 *   latest-wins has dropped holds nothing, and its settling releases
 *   nothing.
 * - While that read fetches and has not settled, a cache-only change is
 *   held: reading now would replace the answer that alone says whether
 *   the fetch failed.
 * - When that read settles, a held change is released through `release`
 *   (the frame scheduler), so the framework has applied the answer before
 *   the view reads again.
 * - A cache-only read started meanwhile shows the change: the hold ends.
 */
class ChangeHold {
  readonly #release: () => void;
  #latest: StartedRead | undefined;
  #settled = false;
  #held = false;

  /** `release` asks the view to read again: through the frame. */
  constructor(release: () => void) {
    this.#release = release;
  }

  /**
   * The view started `read`, its latest. Idempotent for the same read, so
   * a render that runs twice reports it once.
   */
  started(read: StartedRead): void {
    if (read === this.#latest) return;
    this.#latest = read;
    this.#settled = false;
    if (!read.fetching) {
      this.#held = false;
      return;
    }
    const settled = () => {
      if (read !== this.#latest) return;
      this.#settled = true;
      if (!this.#held) return;
      this.#held = false;
      this.#release();
    };
    read.answer.then(settled, settled);
  }

  /** Whether a change asking for `how` waits; a held one comes back later. */
  holds(how: Reread): boolean {
    if (how !== "cache") return false;
    if (this.#latest?.fetching !== true || this.#settled) return false;
    this.#held = true;
    return true;
  }
}

/** How a read of the view is to read: decided by the changes, or forced. */
export type ReadMode = "auto" | "fetch" | "cache";

/** A read {@link ViewReads.read} started. */
export interface ViewRead {
  /** Whether it reads the cache alone. */
  cacheOnly: boolean;
  /** The answer to show, failure labels kept; the view applies latest-wins. */
  answer: Promise<GetResult>;
}

export interface ViewReadsOptions {
  /** The range the view shows now; undefined while it shows none. */
  shown(): Range | undefined;
  /** The cache's interval, fixed or calendar: misses lie on its grid. */
  interval: number | CalendarInterval;
  /**
   * The cache's alignment offset (default 0): with `interval`, the grid an
   * event is judged on, so a change at a snapped edge of the view counts.
   */
  alignmentOffset?: number;
  /**
   * A change asks the view to read its range again: run the view's read.
   * `how` is how that read reads while the view has not moved: an adapter
   * whose reads show as loading uses it to keep a read from the cache
   * alone out of that state.
   */
  reread(how: Reread): void;
  /**
   * The frame scheduler, for tests and for a view that reads only while it
   * is on screen (React). Default: the next animation frame.
   */
  frame?: Frame;
}

/**
 * One view's reads, and its following of the cache, in one place, so the
 * order no adapter may change is kept here (architecture §2.7, N84):
 *
 * 1. A read follows the client's handle, then reads (subscribe, then read).
 * 2. It reads the cache alone only when a change asked for that and the
 *    view did not move: the same range by value (a fresh object with the
 *    same endpoints is the same range) and the same owner, the client's
 *    connection state, by identity (a new client is a new view). Otherwise
 *    it fetches.
 * 3. A cache-only change that arrives while the latest read started is a
 *    fetching read still in flight is held: reading now would replace the
 *    answer that alone says whether the fetch failed. An older fetching
 *    read that latest-wins has dropped holds nothing.
 * 4. A held change is released only after that read's answer has
 *    resolved, and through the frame scheduler, so the framework has
 *    applied that answer before the view reads again; a cache-only read
 *    started meanwhile already shows it.
 * 5. A cache-only answer keeps the failure labels of the answer before it.
 * 6. An eviction alone reads nothing (N99): the view's copy is still right.
 *    When a later cache-only answer misses a part that was evicted, the
 *    view fetches its range through the frame, at most once until the
 *    application next asks for a fetching read (a new range, a new client,
 *    the same range shown again). Without that bound, views that do not fit
 *    the memory budget together, or one that does not fit it alone, would
 *    evict and fetch in turn for ever. A miss with another cause, a new
 *    dataset version above all, is not fetched (N84): a clear also takes
 *    back a fetch still waiting for its frame, which then does not count,
 *    and evictions after it are not refilled until the view's next fetching
 *    read, since that fetch would ask for what the clear emptied too.
 *    Nor is a miss fetched in a part written or withdrawn since its
 *    eviction, as the cache itself forgets that eviction (N104): that too
 *    takes back a waiting fetch. So does a cache-only read of another range,
 *    which keeps only the evictions over the new range. After either, the
 *    next cache-only answer says whether an evicted part is still missing,
 *    so evictions are noted while a fetch waits.
 *
 * The adapter's part is only framework glue: calling `read` from its
 * reactivity, applying latest-wins, and calling `dispose` on teardown.
 */
export class ViewReads {
  readonly #options: ViewReadsOptions;
  readonly #watch: ChangeWatch;
  #how: Reread | undefined;
  /** The range `#how` was decided for: it applies to a read of that range only. */
  #howFor: Range | undefined;
  /** What the previous read was of: its range's endpoints and its owner. */
  #last: { start: number; end: number; owner: unknown } | undefined;
  /** Holds a cache-only change while the latest read fetches. */
  readonly #hold: ChangeHold;
  /** The answer of the latest read started, once it resolved. */
  #landed: Promise<GetResult> | undefined;
  /**
   * Evicted parts of the view that no fetching read has asked for and that
   * were not written or withdrawn since: ascending and disjoint, so a hidden tab, which
   * reads nothing, holds no more of them than there are bars. A cache-only
   * move drops those outside the new range, so a sliding view gathers none.
   */
  #evicted: Range[] = [];
  /** Whether the cache was cleared since the last fetching read (6). */
  #afterClear = false;
  /** Whether the fetch for evicted parts is used up (6). */
  #refilled = false;
  #disposed = false;

  constructor(options: ViewReadsOptions) {
    this.#options = options;
    // Through the frame: by then the framework has applied the answer.
    this.#hold = new ChangeHold(() => this.#watch.schedule("cache"));
    this.#watch = new ChangeWatch({
      shown: options.shown,
      grid: {
        interval: options.interval,
        alignmentOffset: options.alignmentOffset ?? 0,
      },
      reread: (how) => this.#ask(how),
      heard: (event) => this.#noteEvicted(event),
      ...(options.frame === undefined ? {} : { frame: options.frame }),
    });
  }

  /**
   * Reads `range` through `cache` (the client's handle, or its promise).
   * `owner` is what the cache belongs to, the client's connection state or
   * the client, compared by identity; the range is compared by value.
   * `mode` forces a fetch or a cache-only read.
   */
  read(
    cache: CacheHandle | Promise<CacheHandle>,
    range: Range,
    owner: unknown,
    mode: ReadMode = "auto",
  ): ViewRead {
    const last = this.#last;
    const same =
      last !== undefined &&
      last.owner === owner &&
      last.start === range.start &&
      last.end === range.end;
    const decided =
      this.#howFor !== undefined &&
      this.#howFor.start === range.start &&
      this.#howFor.end === range.end;
    const asked = mode === "auto" && same && decided ? this.#how : undefined;
    const cacheOnly = mode === "cache" || asked === "cache";
    // Only the application's own fetching read allows another refill. A
    // change's fetch does not, the refill itself included; nor does a
    // cache-only read of a wider range, which a live feed makes on every bar.
    if (!cacheOnly && asked === undefined) this.#refilled = false;
    if (cacheOnly && !same) this.#moved(range);
    this.#how = undefined;
    this.#howFor = undefined;
    this.#last = { start: range.start, end: range.end, owner };
    const get = () =>
      Promise.resolve(cache).then((handle) => {
        if (!this.#disposed) {
          this.#watch.follow(handle);
          this.#watch.started(!cacheOnly);
          // This read fetches whatever was evicted before it.
          if (!cacheOnly) {
            this.#evicted = [];
            this.#afterClear = false;
          }
        }
        return handle.get(range, { cacheOnly });
      });
    const answer = cacheOnly
      ? cacheOnlyAfter(this.#landed, get, this.#options.interval)
      : get();
    this.#landed = answer;
    this.#hold.started({ fetching: !cacheOnly, answer });
    if (cacheOnly) {
      answer.then(
        (result) => {
          // A read started since shows, or fetches, what this one misses.
          if (this.#landed === answer) this.#refill(result);
        },
        // The adapter reports the failure.
        () => {},
      );
    }
    return { cacheOnly, answer };
  }

  /** Stops following the cache; a read scheduled for the frame is dropped. */
  dispose(): void {
    this.#disposed = true;
    this.#afterClear = false;
    this.#watch.dispose();
  }

  /** A cache-only read moves the view to `range`, whose answer decides anew. */
  #moved(range: Range): void {
    const { interval, alignmentOffset } = this.#options;
    let shown: Range;
    try {
      shown = snapRange(range, interval, alignmentOffset);
    } catch {
      // An invalid range: `get` rejects with the same error, which the adapter
      // reports. Thrown here, it would leave `read` before there is a promise.
      // A refill left waiting would read the invalid range again, fail again
      // and use up the one fetch; the noted parts stay for the next valid range.
      if (this.#watch.withdrawRefill()) this.#refilled = false;
      return;
    }
    // Queued for the range before, it would fetch this one whatever it misses.
    if (this.#watch.withdrawRefill()) this.#refilled = false;
    this.#evicted = clip(this.#evicted, shown);
  }

  #noteEvicted({ written, removed, cleared, evicted = [] }: Changed): void {
    const { interval, alignmentOffset } = this.#options;
    // What a clear removed is missing because of the clear, whatever was
    // evicted before it: N84 leaves it to the next ordinary read.
    if (cleared) {
      this.#afterClear = true;
      this.#evicted = [];
      // A refill still waiting would fetch those misses. It has fetched
      // nothing yet, so the view keeps its one fetch.
      if (this.#watch.withdrawRefill()) this.#refilled = false;
    }
    // A refill reads the whole view, so one for a part evicted since the
    // clear, by the clearing write itself even, would fetch those misses too.
    if (this.#afterClear) return;
    // Before this event's own evictions: the budget is enforced after the
    // write (N99), so a part in both lists is gone.
    let cut = false;
    for (const gone of [written, removed]) {
      if (meet(this.#evicted, gone)) {
        this.#evicted = subtract(this.#evicted, gone, interval);
        cut = true;
      }
    }
    // A refill still waiting may have been for that part alone. Its frame
    // stays: a cache-only answer there queues it again if another is missing.
    if (cut && this.#watch.withdrawRefill()) this.#refilled = false;
    const range = this.#options.shown();
    // A waiting refill can still be taken back, and the answer that then
    // decides needs the evictions since it was queued.
    const used = this.#refilled && !this.#watch.refillWaiting;
    if (used || range === undefined) return;
    const shown = snapRange(range, interval, alignmentOffset);
    // Cut to the view, or a write beside it would take back a waiting refill.
    const parts = clip(evicted, shown);
    if (parts.length > 0) this.#evicted = union(this.#evicted, parts);
  }

  /** Fetches the view once if `result` misses a part that was evicted. */
  #refill({ misses }: GetResult): void {
    if (this.#disposed || this.#refilled) return;
    const uncached = misses
      .filter((miss) => miss.reason === "uncached")
      .map((miss) => miss.range);
    if (!meet(uncached, this.#evicted)) return;
    this.#refilled = true;
    this.#watch.scheduleRefill();
  }

  #ask(how: Reread): void {
    // A view that shows nothing records no decision: a change seen before
    // it went idle must not make its next read cache-only, since a removal
    // while idle is not seen (round 3, P1).
    const shown = this.#options.shown();
    if (shown === undefined) return;
    // A fetch already asked for this frame takes the change with it.
    if (this.#how !== "fetch" && this.#hold.holds(how)) return;
    this.#how = how === "fetch" || this.#how === "fetch" ? "fetch" : "cache";
    // A decision made while the view showed one range never makes a read of
    // another cache-only, however long the adapter takes to read (round 4,
    // security lane: Angular reads a moved view only when its resource loads).
    this.#howFor = { start: shown.start, end: shown.end };
    this.#options.reread(this.#how);
  }
}
