/**
 * The persister (docs/architecture.md §4.10.6; N46, N49, N50, N54, N58, N59,
 * N61, N129): loads persisted caches into an engine and writes their changes
 * behind, through one writer that runs one job at a time under one deadline
 * per job. Memory is canonical: a load applies only into a cache that knows
 * nothing, and a flush writes what memory holds without reading the disk.
 *
 * Timers and the store live here; the engine only reports its changes
 * (§4.10.4). No method rejects for a persistence failure: a failure stops
 * the cache's persistence and is reported through `onStopped`.
 */

import {
  type CacheChange,
  type CacheState,
  installRestore,
} from "../engine/cache";
import { cacheStateOf, type Engine, observeCaches } from "../engine/engine";
import { pageOf } from "../engine/merge";
import { restore } from "../engine/restore";
import type { SlotRange } from "../grid";
import type { ClientEvents } from "../types";
import { type Failure, failureOf } from "./failure";
import { cacheRecordOf, layoutOf, pageRecordsOf } from "./records";
import type { PageRange, PersistStore, StoredCache, WritePlan } from "./store";

export interface PersisterOptions {
  /** Quiet time before a flush is due, and the delay before a retry. Default 1000 ms. */
  debounceMs?: number;
  /** Longest a change waits before its flush is due. Default 5000 ms. */
  maxDelayMs?: number;
  /**
   * The one deadline (N61): how long a load may take from open(), and how
   * long a job of the writer (a flush, a clearAll, a cleanup) has from the
   * moment it is due, whatever it waits for. Default 5000 ms.
   */
  timeoutMs?: number;
  /** Called once for each cache whose persistence stops. */
  onStopped?: (event: ClientEvents["persistStopped"]) => void;
}

type StopEvent = ClientEvents["persistStopped"];
/**
 * A stop's cleanup: true runs it now when a store is open, and otherwise at
 * the first later removal (user decision 157 B); "deferred" at the first
 * later removal (a stop that ended the load, user decision 113 A); false
 * never. Unless false, a stop of a cache holding a removal not yet durable
 * queues the cleanup at once (user decision 131 A).
 */
type Cleanup = boolean | "deferred";
type Reason = StopEvent["reason"];
type OpenStore = (options?: {
  ifExists?: boolean;
}) => Promise<PersistStore | undefined>;

/** Every page of a cache. */
const EVERY_PAGE: PageRange = { start: -Infinity, end: Infinity };

/** Changes that count a removal and make the flush due at once (N58). */
const REMOVALS: ReadonlySet<CacheChange["kind"]> = new Set(["remove", "clear"]);

/**
 * Changes after which every record is rewritten: each page record names the
 * version, and a cleared cache leaves nothing on disk (§4.10.2).
 */
const REWRITES: ReadonlySet<CacheChange["kind"]> = new Set([
  "clear",
  "version",
]);

/** A cache under persistence, from its first open() on. */
interface Tracked {
  readonly id: string;
  readonly state: CacheState;
  status: "loading" | "running" | "stopped";
  /** Settles open(): after the load, its abandonment or the cache's stop. */
  readonly opened: Promise<void>;
  readonly resolveOpened: () => void;
  loadTimer: ReturnType<typeof setTimeout> | undefined;
  /** Dirty state: page ranges (merged, ascending), a full rewrite, the cache record. */
  pages: PageRange[];
  rewrite: boolean;
  meta: boolean;
  /** The first and the latest quiet-spell change not yet taken by a flush. */
  first: number | undefined;
  last: number | undefined;
  /** `remove` and `clear` changes recorded, and how many of them are durable (N58). */
  removals: number;
  durable: number;
  /**
   * Each removal not yet known durable: its number and its own deadline,
   * `timeoutMs` after it was made. Read only after `supersede()`, where each
   * removal answers by its own deadline (step 150, revised B).
   */
  deadlines: { n: number; at: number }[];
  /** durable() calls, each waiting for the count it saw. */
  waiters: { count: number; resolve: () => void }[];
  /** At most one queued and one running flush job (§4.10.6, Scheduling). */
  queued: Job | undefined;
  running: Job | undefined;
  /** Stopped: whether the cleanup after the stop has settled, or there is none. */
  cleaned: boolean;
  /**
   * Stopped: the stop ended the load (user decision 113 A) or found no
   * store open (user decision 157 B), so its cleanup waits for the first
   * later removal, which clears this. Never set for a
   * cache that held a removal not yet durable at the stop (user decision
   * 131 A), unless a clearAll was pending then: the clear settles that
   * removal (round 5, R5-1).
   */
  deferred: boolean;
  /**
   * Its deferred cleanup was queued by a `clear` change and no removal came
   * since: the one a clearAll()'s engine clear, run just before the call,
   * queues. Such a cleanup is absorbed by that clear (user decision 113 A).
   */
  absorbable: boolean;
}

/** What a flush attempt took from its cache, put back if the attempt fails. */
interface Taken {
  pages: PageRange[];
  rewrite: boolean;
  meta: boolean;
  removals: number;
}

/** A write transaction of the writer (N61). */
interface Job {
  readonly kind: "flush" | "cleanup" | "clear";
  /** The flush's or the cleanup's cache. */
  readonly cache: Tracked | undefined;
  /** Creation order, to break ties between equal due times. */
  readonly seq: number;
  /**
   * Due time and deadline of the explicit requests (a removal, `flush`, a
   * retry). A queued flush is also due after its cache's quiet spell; the
   * effective values are `#dueOf` and `#deadlineOf`, frozen when it starts.
   */
  due: number;
  deadline: number;
  /** Settled with the job: its flush() callers, or its clearAll() callers. */
  readonly waiters: (() => void)[];
  /** The last rejected attempt's error. */
  error: Failure | undefined;
  /** The flush attempt running at a clearAll() call: no retry, no stop (§4.10.6). */
  final: boolean;
  /** What the running flush attempt took from its cache. */
  taken: Taken | undefined;
}

/** Adds `range` to merged, ascending page ranges; adjacent ranges join. */
function addRange(ranges: PageRange[], range: PageRange): PageRange[] {
  const out: PageRange[] = [];
  let { start, end } = range;
  let placed = false;
  for (const r of ranges) {
    if (r.end + 1 < start) out.push(r);
    else if (end + 1 < r.start) {
      if (!placed) out.push({ start, end });
      placed = true;
      out.push(r);
    } else {
      start = Math.min(start, r.start);
      end = Math.max(end, r.end);
    }
  }
  if (!placed) out.push({ start, end });
  return out;
}

export class Persister {
  readonly #engine: Engine;
  readonly #openStore: OpenStore;
  readonly #debounceMs: number;
  readonly #maxDelayMs: number;
  readonly #timeoutMs: number;
  readonly #onStopped: ((event: StopEvent) => void) | undefined;
  readonly #tracked = new Map<string, Tracked>();

  #store: PersistStore | undefined;
  /** The store's opening in progress; `#openingIfExists` when a clear started it. */
  #opening: Promise<PersistStore | undefined> | undefined;
  #openingIfExists = false;
  /**
   * Set when the store failed to open, a clearAll failed or the worker was
   * superseded: nothing persists any more. 'superseded' is kept once set
   * (N131). `cleanup` is the stop of a cache opened later: deferred after
   * a failed opening, since its load stopped (user decision 113 A).
   */
  #failure:
    | { reason: Reason; error: Failure | undefined; cleanup: Cleanup }
    | undefined;

  /** Queued jobs, and the one whose attempt is running. */
  readonly #queue: Job[] = [];
  #current: Job | undefined;
  /** The pending clearAll job: the barrier (N54). */
  #barrier: Job | undefined;
  /**
   * A clearAll() was called in this persister's life: no later open loads
   * (§4.10.5 rule 3, the logout fence). Never reset.
   */
  #cleared = false;
  #seq = 0;
  /** The writer is being stepped; a nested #pump only asks for another step. */
  #pumping = false;
  #again = false;
  /**
   * Deletions requested in the current synchronous step: they start after
   * it, as a requested flush does (N58), also when a call in that step
   * steps the writer, so a clearAll() in the same step absorbs them.
   */
  readonly #notYet = new Set<Job>();
  /**
   * During a clearAll: superseded removals whose deletion the clear took
   * over, answered at their own deadline if the clear has not settled by
   * then (N58).
   */
  #absorbed: { cache: Tracked; removals: number; deadline: number }[] = [];
  /** The highest removal of each cache the pending clear holds already. */
  #heldUpTo = new Map<Tracked, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timerAt = Infinity;
  /**
   * Deletions owed when the store's opening under way resolves (user
   * decision 164 A): the caches whose cleanup reached its deadline during
   * it, and undefined for a clearAll job that did.
   */
  #owed: (Tracked | undefined)[] = [];
  /**
   * The later clearAll job a failed clear's late `store.clearAll()` waits
   * on, until that job issues its own: one that expires first issues the
   * late clear then (153-sec-3 S3.1).
   */
  #lateClear: Job | undefined;
  /** close() callers waiting for the writer to drain. */
  readonly #drainWaiters: (() => void)[] = [];
  #closing: Promise<void> | undefined;
  #closed = false;

  /**
   * `openStore` is called lazily, and only while no store is kept. Without
   * options it is called by the first open(), when no clearAll() or
   * supersede() came before it (an open after a clearAll() calls no opener;
   * §4.10.6, Open), and by a flush's attempt before supersede(). With
   * { ifExists: true } it is called by a clearAll()'s job, by a deferred
   * cleanup and, after supersede(), by a flush's attempt, which only
   * deletes (§4.10.6, Superseding). Callers that overlap share one call.
   * A store it returns is kept for the persister's life. An `undefined`
   * result with `ifExists` (no database yet) keeps nothing, so a later
   * caller calls it again; a caller without `ifExists` that waited on that
   * call calls it again at once. An `undefined` result or a rejection
   * without `ifExists` stops every tracked cache and every later open with
   * 'unavailable', unless the persister already persists nothing more, whose
   * reason stays (§4.10.6, Open); from then on only the callers with
   * `ifExists` call it.
   */
  constructor(
    engine: Engine,
    openStore: OpenStore,
    options: PersisterOptions = {},
  ) {
    this.#engine = engine;
    this.#openStore = openStore;
    this.#debounceMs = options.debounceMs ?? 1000;
    this.#maxDelayMs = options.maxDelayMs ?? 5000;
    this.#timeoutMs = options.timeoutMs ?? 5000;
    this.#onStopped = options.onStopped;
    // A load applies records through CacheState.restore (§4.10.5), whose
    // implementation travels with the persister (§4.10.8).
    installRestore(restore);
    observeCaches(engine, {
      onChange: (cacheId, change) => this.#change(cacheId, change),
      onMutate: (cacheId) => this.#mutate(cacheId),
      onEvict: (cacheId, covered) => this.#evicted(cacheId, covered),
    });
  }

  /**
   * Starts persisting a cache: loads and applies its records, unless the
   * persister persists nothing more (its store failed to open, a clearAll()
   * failed, or supersede() was called) or a `clearAll()` was called in its
   * life; then it reads nothing (§4.10.5 rule 3; what the open does instead
   * is §4.10.6, Open). Idempotent.
   * `startedAt` (performance.now() time, default now) starts the load's
   * deadline earlier: the hosting's lazy loading of this module counts
   * against the same bound (§4.10.8).
   */
  open(cacheId: string, startedAt?: number): Promise<void> {
    const known = this.#tracked.get(cacheId);
    // After close() a known cache resolves at once, a held load included
    // (§4.10.6, Close).
    if (known !== undefined) {
      return this.#closed ? Promise.resolve() : known.opened;
    }
    let state: CacheState;
    try {
      state = cacheStateOf(this.#engine, cacheId);
    } catch (error) {
      return Promise.reject(error);
    }
    if (!state.config.persist || this.#closed) return Promise.resolve();
    const cache = this.#track(cacheId, state);
    if (this.#failure !== undefined) {
      // A failed opening or clearAll, or a superseded worker: nothing loads
      // or persists any more.
      const { reason, error, cleanup } = this.#failure;
      this.#stop(cache, reason, error, cleanup);
    } else if (this.#cleared) {
      // No load after a clearAll call (§4.10.5 rule 3, the logout fence):
      // cold, rewritten after the barrier.
      this.#run(cache);
      cache.rewrite = true;
      this.#quiet(cache);
    } else {
      const elapsed = startedAt === undefined ? 0 : this.#now() - startedAt;
      cache.loadTimer = setTimeout(
        () => {
          // A loading cache has changed nothing: its records can remain
          // for a later session, unless a removal comes first (user
          // decisions 95 and 113 A, N59).
          if (cache.status === "loading") {
            this.#stop(cache, "unavailable", undefined, "deferred");
          }
        },
        Math.max(0, this.#timeoutMs - elapsed),
      );
      void this.#load(cache);
    }
    return cache.opened;
  }

  /**
   * Makes the flush of one cache, or of every running cache, due now when
   * it has dirty state; resolves when those jobs settled, a flush job
   * already running included, even with nothing dirty. Acknowledges
   * nothing: that is durable()'s job.
   */
  flush(cacheId?: string): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const caches =
      cacheId === undefined
        ? [...this.#tracked.values()]
        : [this.#tracked.get(cacheId)];
    const now = this.#now();
    const pending = caches.flatMap((cache) => this.#flushOne(cache, now));
    this.#arm();
    return Promise.all(pending).then(() => undefined);
  }

  /** Makes a running cache's flush due at `now`; the job to wait for, if any. */
  #flushOne(cache: Tracked | undefined, now: number): Promise<void>[] {
    if (cache?.status !== "running") return [];
    if (this.#dirty(cache) || cache.queued !== undefined) {
      this.#request(cache, now);
    }
    const job = cache.queued ?? cache.running;
    return job === undefined ? [] : [this.#settles(job)];
  }

  /** How many removals (`remove` and `clear` changes) have been recorded for the cache; 0 when untracked. */
  removals(cacheId: string): number {
    return this.#tracked.get(cacheId)?.removals ?? 0;
  }

  /**
   * Resolves once every removal recorded for the cache so far is durable, or
   * once its persistence has stopped and its cleanup, if any, or the clear
   * standing in for it, has settled (N58); after `supersede()`, a stopped
   * cache's removals wait for their deletion, each up to its own deadline
   * (§4.10.6, Superseding).
   */
  durable(cacheId: string): Promise<void> {
    const cache = this.#tracked.get(cacheId);
    if (cache === undefined) return Promise.resolve();
    const counted = cache.status !== "stopped" || this.#superseded;
    const count = counted ? cache.removals : Infinity;
    if (counted ? cache.durable >= count : cache.cleaned) {
      return Promise.resolve();
    }
    return new Promise((resolve) => cache.waiters.push({ count, resolve }));
  }

  /**
   * Empties the disk (N54), holding every flush until its job settles; no
   * open loads after the call, for the persister's life (the logout fence,
   * §4.10.5 rule 3); resolves once the disk is empty, or once every
   * tracked cache has stopped. The caller runs `Engine.clearAll()` in the
   * same synchronous step, just before.
   */
  clearAll(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#cleared = true;
    let job = this.#barrier;
    if (job === undefined) {
      const now = this.#now();
      job = this.#job("clear", undefined, now, now + this.#timeoutMs);
      this.#barrier = job;
      this.#queue.push(job);
      // Its plan predates the call: one final attempt (§4.10.6).
      if (this.#current?.kind === "flush") this.#current.final = true;
    }
    // A second call joins the pending job and takes over what changed since.
    for (const cache of this.#tracked.values()) {
      if (cache.status === "stopped" && !this.#superseded) {
        this.#absorbCleanup(cache, job);
        continue;
      }
      // The engine's clear has abandoned a pending load already (rule 2).
      if (cache.status === "loading") this.#abandon(cache);
      if (this.#superseded) this.#absorbDeletion(cache);
      this.#takeOver(cache, job);
    }
    const settled = this.#settles(job);
    this.#arm();
    return settled;
  }

  /**
   * A deferred cleanup the engine's clear queued just before: the clear
   * deletes its records and releases its durable() calls (user decision
   * 113 A). One queued before that clear runs first.
   */
  #absorbCleanup(cache: Tracked, clear: Job): void {
    const cleanup =
      cache.absorbable &&
      this.#queue.find((j) => j.kind === "cleanup" && j.cache === cache);
    cache.absorbable = false;
    if (cleanup) {
      this.#unqueue(cleanup);
      clear.waiters.push(() => this.#cleaned(cache));
    }
  }

  /**
   * The clear takes a superseded cache's deletion over: each removal not yet
   * durable answers when the clear settles or at its own deadline (revised
   * B). One made in this step has a deadline no earlier than the clear's.
   */
  #absorbDeletion(cache: Tracked): void {
    this.#holdBy(cache, cache.removals);
  }

  /**
   * This worker is superseded (N129, §4.10.6): a newer generation's worker
   * owns the stored records now. Every tracked cache stops with
   * 'superseded' and without a cleanup, every persisted cache opened later
   * stops the same way and reads nothing, no data write, no cleanup and no
   * cleanup's deletion at a late opening starts for any cache again, and
   * each later per-cache removal is flushed as a strict deletion of its
   * pages (step 150). The engine is not touched. `clearAll` still empties
   * the disk, and a clear pending now runs to its end. Idempotent.
   */
  supersede(): void {
    if (this.#closed || this.#superseded) return;
    this.#atomically(() => {
      this.#failure = {
        reason: "superseded",
        error: undefined,
        cleanup: false,
      };
      for (const cache of this.#tracked.values()) this.#supersedeOne(cache);
      this.#dropCleanups();
      // A dropped cleanup may have been the running job: what was queued
      // behind it (a clearAll) starts now, and a close() waiting for the
      // writer to drain is answered, not at the cleanup's old deadline.
      this.#pump();
    });
  }

  get #superseded(): boolean {
    return this.#failure?.reason === "superseded";
  }

  /**
   * Stops one cache for `supersede()`. A running cache whose removals are
   * not all durable keeps them waiting (D3): its dirty pages and the pages
   * its abandoned attempt took become one deletion, due now under the
   * earliest deadline of the jobs it replaces, or, during a clearAll, the
   * clear settles them.
   */
  #supersedeOne(cache: Tracked): void {
    const running = cache.status !== "stopped";
    if (!running || cache.removals <= cache.durable) {
      // Nothing of it is left to delete: what waits is answered (step 135),
      // except removals the pending clear owns, which it settles.
      if (cache.cleaned || this.#hasCleanup(cache)) {
        cache.durable = cache.removals;
      }
      this.#stop(cache, "superseded", undefined, false);
      // A cache stopped before keeps no cleanup for a later removal.
      cache.deferred = cache.absorbable = false;
      return;
    }
    this.#keepDeletion(cache);
  }

  /** D3: the removals waiting at the call keep waiting, for one deletion. */
  #keepDeletion(cache: Tracked): void {
    const { pages, rewrite, deadline } = this.#pendingOf(cache);
    const waiters = cache.waiters.splice(0);
    this.#stop(cache, "superseded", undefined, false);
    cache.waiters.unshift(...waiters);
    // The clear pending now deletes them and settles their waiters, or
    // each one's own deadline does (revised B).
    if (this.#barrier !== undefined) {
      this.#holdBy(cache, cache.removals);
      this.#arm();
      return;
    }
    for (const range of pages) cache.pages = addRange(cache.pages, range);
    cache.rewrite ||= rewrite;
    // Its removals count as made now: a clearAll in this step owns them.
    // Each keeps its own deadline (revised B); the jobs' is the fallback.
    const job = this.#requestDeletion(cache);
    const own = cache.deadlines.find((d) => d.n > cache.durable);
    job.deadline = Math.min(job.deadline, own?.at ?? deadline);
  }

  /** The dirty pages with those the running attempt took, and the earliest deadline. */
  #pendingOf(cache: Tracked): Taken & { deadline: number } {
    const taken = cache.running?.taken;
    let pages = cache.pages;
    for (const range of taken?.pages ?? []) pages = addRange(pages, range);
    const deadlines = [cache.queued, cache.running].map((job) =>
      job === undefined ? Infinity : this.#deadlineOf(job),
    );
    return {
      pages,
      rewrite: cache.rewrite || taken?.rewrite === true,
      meta: false,
      removals: cache.removals,
      deadline: Math.min(...deadlines),
    };
  }

  #hasCleanup(cache: Tracked): boolean {
    return [this.#current, ...this.#queue].some(
      (job) => job?.kind === "cleanup" && job.cache === cache,
    );
  }

  /** Flushes, then closes the store. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      const now = this.#now();
      for (const cache of this.#tracked.values()) {
        if (cache.status === "running" && this.#dirty(cache)) {
          this.#request(cache, now);
        }
      }
      this.#arm();
      await new Promise<void>((resolve) => {
        this.#drainWaiters.push(resolve);
        this.#checkDrained();
      });
      this.#closed = true;
      this.#disarm();
      this.#store?.close();
    })();
    return this.#closing;
  }

  // ── tracking and changes ──────────────────────────────────────────────

  #track(id: string, state: CacheState): Tracked {
    let resolveOpened!: () => void;
    const opened = new Promise<void>((resolve) => {
      resolveOpened = resolve;
    });
    const cache: Tracked = {
      id,
      state,
      status: "loading",
      opened,
      resolveOpened,
      loadTimer: undefined,
      pages: [],
      rewrite: false,
      meta: false,
      first: undefined,
      last: undefined,
      removals: 0,
      deadlines: [],
      durable: 0,
      waiters: [],
      queued: undefined,
      running: undefined,
      cleaned: false,
      deferred: false,
      absorbable: false,
    };
    this.#tracked.set(id, cache);
    return cache;
  }

  #change(cacheId: string, change: CacheChange): void {
    const cache = this.#live(cacheId);
    if (cache === undefined) {
      this.#stoppedRemoval(cacheId, change);
      return;
    }
    if (cache.status === "loading") this.#abandon(cache);
    const { kind } = change;
    if ("slots" in change) this.#mark(cache, change.slots);
    if (REWRITES.has(kind)) cache.rewrite = true;
    if (kind === "watermark") cache.meta = true;
    if (REMOVALS.has(kind)) {
      this.#count(cache);
      this.#request(cache, this.#now());
    } else {
      this.#quiet(cache);
    }
  }

  /**
   * A page was evicted (N95): its covered slots are marked as a write
   * marks them, so the next flush deletes the page's record, relaxed. Not a
   * removal: nothing is counted and no call waits for it (N58). A page
   * without coverage has no record to delete; the change that withdrew its
   * coverage marked it already.
   */
  #evicted(cacheId: string, covered: readonly SlotRange[]): void {
    const cache = this.#live(cacheId);
    if (cache === undefined || covered.length === 0) return;
    for (const slots of covered) this.#mark(cache, slots);
    this.#quiet(cache);
  }

  /**
   * A change of a stopped cache counts only as a removal while a cleanup is
   * due: the first removal after a load's stop queues the cleanup the stop
   * deferred (user decision 113 A), or, during a clearAll, waits for the
   * clear instead, and every removal until the stop's cleanup settles,
   * deferred or not, waits for it (N58). After `supersede()` every removal
   * counts, as a deletion of its own (`#supersededRemoval`).
   */
  #stoppedRemoval(cacheId: string, change: CacheChange): void {
    const cache = this.#tracked.get(cacheId);
    const { kind } = change;
    if (!cache || this.#closed || !REMOVALS.has(kind)) return;
    if (this.#superseded) {
      this.#supersededRemoval(cache, change);
      return;
    }
    if (cache.deferred) {
      cache.deferred = cache.cleaned = false;
      cache.absorbable = kind === "clear" && this.#barrier === undefined;
      // During a clearAll no cleanup job is created: the clear deletes the
      // records and settles the removal (§4.10.6 (i), (l); round 3, R3-2).
      if (this.#barrier === undefined) {
        this.#queueCleanup(cache);
        this.#arm();
      } else this.#barrier.waiters.push(() => this.#cleaned(cache));
    } else {
      // A later removal: the cleanup was queued before it, and runs first.
      cache.absorbable = false;
    }
    if (!cache.cleaned) cache.removals++;
  }

  /**
   * A removal after `supersede()` (user decision #146 B): it marks its
   * pages, every page for a `clear`, and its deletion is due at once (N58,
   * N61). During a clearAll it is only counted: the clear deletes the
   * records and makes it durable.
   */
  #supersededRemoval(cache: Tracked, change: CacheChange): void {
    this.#count(cache);
    if (this.#barrier !== undefined) return;
    if ("slots" in change) this.#mark(cache, change.slots);
    else cache.rewrite = true;
    this.#requestDeletion(cache);
  }

  /** A superseded cache's deletion, due now; it starts after this step. */
  #requestDeletion(cache: Tracked): Job {
    this.#request(cache, this.#now());
    const job = cache.queued as Job;
    if (!this.#notYet.has(job)) {
      this.#notYet.add(job);
      queueMicrotask(() => this.#notYet.delete(job));
    }
    return job;
  }

  /** Counts a removal of a running or superseded cache, with its own deadline. */
  #count(cache: Tracked): void {
    cache.removals++;
    cache.deadlines.push({
      n: cache.removals,
      at: this.#now() + this.#timeoutMs,
    });
  }

  /** The first removal not yet durable whose own deadline is after `now`. */
  #waiting(cache: Tracked, now: number): { n: number; at: number } | undefined {
    return cache.deadlines.find((d) => d.n > cache.durable && d.at > now);
  }

  /**
   * The pending clear answers the cache's removals up to `removals`, or
   * each one's own deadline does (revised B).
   */
  #holdBy(cache: Tracked, removals: number): void {
    // Each removal is held once per clear (step 150, round 1); one whose
    // deadline is not before the clear's is answered by the clear itself.
    const from = Math.max(cache.durable, this.#heldUpTo.get(cache) ?? 0);
    if (removals <= from) return;
    this.#heldUpTo.set(cache, removals);
    const clearBy = this.#barrier?.deadline ?? Infinity;
    for (const { n, at } of cache.deadlines) {
      if (n > from && n <= removals && at < clearBy) {
        this.#absorbed.push({ cache, removals: n, deadline: at });
      }
    }
  }

  /** Answers the absorbed removals whose deadline has passed. */
  #overdue(now: number): void {
    this.#absorbed = this.#absorbed.filter(({ cache, removals, deadline }) => {
      if (deadline > now) return true;
      cache.durable = Math.max(cache.durable, removals);
      this.#release(cache);
      return false;
    });
  }

  #mutate(cacheId: string): void {
    const cache = this.#live(cacheId);
    if (cache?.status === "loading") this.#abandon(cache);
  }

  /** A tracked cache whose changes count: neither stopped nor closed. */
  #live(cacheId: string): Tracked | undefined {
    const cache = this.#tracked.get(cacheId);
    if (cache?.status === "stopped" || this.#closed) return undefined;
    return cache;
  }

  /**
   * A mutation reached a loading cache (§4.10.5 rule 2): nothing stored is
   * applied, and the next flush rewrites the cache from memory.
   */
  #abandon(cache: Tracked): void {
    this.#run(cache);
    cache.rewrite = true;
    this.#quiet(cache);
  }

  /** The cache is running: its load is over, applied or abandoned. */
  #run(cache: Tracked): void {
    cache.status = "running";
    clearTimeout(cache.loadTimer);
    cache.loadTimer = undefined;
    cache.resolveOpened();
  }

  #mark(cache: Tracked, slots: SlotRange): void {
    const cap = cache.state.config.segmentSlotCap;
    cache.pages = addRange(cache.pages, {
      start: pageOf(slots.start, cap),
      end: pageOf(slots.end, cap),
    });
  }

  #dirty(cache: Tracked): boolean {
    return (
      cache.pages.length > 0 ||
      cache.rewrite ||
      cache.meta ||
      cache.removals > cache.durable
    );
  }

  /** A change that waits for the quiet spell, capped by maxDelayMs. */
  #quiet(cache: Tracked): void {
    const now = this.#now();
    cache.first ??= now;
    cache.last = now;
    this.#queuedJob(cache);
    this.#arm();
  }

  /** An explicit request: the cache's flush is due at `due`. */
  #request(cache: Tracked, due: number): void {
    const job = this.#queuedJob(cache);
    job.due = Math.min(job.due, due);
    job.deadline = Math.min(job.deadline, due + this.#timeoutMs);
    this.#arm();
  }

  /** The cache's one queued flush job, created when there is none. */
  #queuedJob(cache: Tracked): Job {
    if (cache.queued === undefined) {
      cache.queued = this.#job("flush", cache, Infinity, Infinity);
      this.#queue.push(cache.queued);
    }
    return cache.queued;
  }

  #job(
    kind: Job["kind"],
    cache: Tracked | undefined,
    due: number,
    deadline: number,
  ): Job {
    return {
      kind,
      cache,
      seq: this.#seq++,
      due,
      deadline,
      waiters: [],
      error: undefined,
      final: false,
      taken: undefined,
    };
  }

  // ── loading ───────────────────────────────────────────────────────────

  async #load(cache: Tracked): Promise<void> {
    const store = await this.#ensureStore();
    if (store === undefined || cache.status !== "loading") return;
    let stored: StoredCache;
    try {
      stored = await store.read(cache.id);
    } catch (error) {
      // Guard, read, guard: an abandoned load's rejection is ignored, its
      // getters included (§4.10.3, R10-1); the getters can abandon it (R9-2).
      if (cache.status !== "loading") return;
      const failure = failureOf(error);
      // As after the load deadline (user decisions 95 and 113 A, N59).
      if (cache.status === "loading") {
        this.#stop(cache, "error", failure, "deferred");
      }
      return;
    }
    // Abandoned, stopped or timed out meanwhile: the result is ignored.
    if (cache.status !== "loading") return;
    // Running first, so the watermark change restore reports is recorded
    // as any change of a running cache.
    this.#run(cache);
    let rewrite: boolean;
    try {
      ({ rewrite } = cache.state.restore(stored));
    } catch (error) {
      this.#stop(cache, "error", failureOf(error));
      return;
    }
    if (rewrite) {
      cache.rewrite = true;
      this.#request(cache, this.#now());
      this.#pump();
    }
  }

  /**
   * The store, opened once per persister. When it cannot be opened, every
   * tracked cache and every later open stop with 'unavailable' (§4.10.6).
   */
  async #ensureStore(): Promise<PersistStore | undefined> {
    try {
      const store = await this.#storeFor(false);
      if (store === undefined) this.#openFailed(undefined);
      return store;
    } catch (error) {
      // Guard, read: once a failure is set every tracked cache has already
      // stopped, so a late rejection is ignored, its getters included (S8.1).
      if (this.#failure === undefined) this.#openFailed(failureOf(error));
      return undefined;
    }
  }

  /**
   * Waits for the store, starting its opening when none is in progress:
   * with `ifExists` for a clear (no database: undefined, and none created).
   */
  async #storeFor(ifExists: boolean): Promise<PersistStore | undefined> {
    for (;;) {
      if (this.#store !== undefined) return this.#store;
      if (this.#opening === undefined) {
        this.#openingIfExists = ifExists;
        this.#opening = this.#startOpening(ifExists);
      }
      const byClear = this.#openingIfExists;
      const store = await this.#opening;
      // A clear's opening that found no database: a load or a flush opens it.
      if (store !== undefined || ifExists || !byClear) return store;
    }
  }

  async #startOpening(ifExists: boolean): Promise<PersistStore | undefined> {
    try {
      // The opener is called now; a throw is this opening's rejection, which
      // the reset below forgets as any other (round 3, R3-3).
      const store = await new Promise<PersistStore | undefined>((open) =>
        open(
          ifExists ? this.#openStore({ ifExists: true }) : this.#openStore(),
        ),
      );
      if (store !== undefined) {
        if (this.#closed) store.close();
        else {
          // The writer's timer may not have run for a deadline already past:
          // expire those jobs first, while the opening is under way and owes
          // their deletions, as when the timer runs first (round 3, R3-1).
          // `#closed` is set only after close() awaits, so it holds here.
          this.#atomically(() => this.#expireDue(this.#now()));
          this.#store = store;
          // Before its awaiters continue: the owed deletions are the first
          // transactions on the store, ahead of a pending clear's (D7-A).
          this.#late(store);
        }
      }
      return store;
    } finally {
      this.#opening = undefined;
      this.#owed = [];
    }
  }

  /**
   * The deletions owed at this opening (user decision 164 A); failures
   * ignored. A failed clear's one `store.clearAll()` covers every cleanup
   * owed, also after `supersede()`, unless a later clear is the writer's
   * running job, or its next job still inside its deadline, and runs in its
   * place; one behind another job could stall with it (round 1, R1-DC1),
   * and an overdue one expires without a clear (round 2, R2-1). If that
   * later clear expires before it calls `store.clearAll()`, its expiry
   * issues the late clear (`#lateClear`, 153-sec-3 S3.1).
   */
  #late(store: PersistStore): void {
    const owed = this.#owed;
    if (owed.includes(undefined)) {
      const now = this.#now();
      const next = this.#current ?? this.#next(now);
      if (
        !next ||
        next !== this.#barrier ||
        (next !== this.#current && this.#deadlineOf(next) <= now)
      ) {
        this.#clearLate(store);
      } else this.#lateClear = next;
    } else if (!this.#superseded) {
      for (const cache of owed) void this.#delete(store, cache as Tracked);
    }
  }

  /** A failed clear's late clear; a throw or rejection is ignored unread (L14). */
  #clearLate(store: PersistStore): void {
    void new Promise((run) => run(store.clearAll())).catch(() => undefined);
  }

  /** A stopped cache's cleanup write; its failure is ignored (§4.10.1). */
  #delete(store: PersistStore, cache: Tracked): Promise<unknown> {
    return new Promise((run) =>
      run(
        store.write(cache.id, {
          deletePages: [{ ...EVERY_PAGE }],
          putPages: [],
          putCache: null,
          strict: true,
        }),
      ),
    ).catch(() => undefined);
  }

  #openFailed(error: Failure | undefined): void {
    this.#atomically(() => {
      this.#failure ??= { reason: "unavailable", error, cleanup: "deferred" };
      for (const cache of this.#tracked.values()) {
        this.#stop(cache, "unavailable", error, "deferred");
      }
    });
  }

  // ── stopping ──────────────────────────────────────────────────────────

  /**
   * Stops a cache's persistence for good (N59): its dirty state and jobs go,
   * `onStopped` is called once, and, when a store is open and `cleanup` is
   * true, one cleanup job deletes its records. "deferred" (a stop that
   * ended the load), and true with no store open, queue that job at the
   * first later removal instead, opening the store if need be (user
   * decisions 113 A and 157 B); false has none.
   * A cache holding a removal not yet durable has its cleanup queued at the
   * stop, store open or not, unless `cleanup` is false or a clearAll is
   * pending (user decision 131 A).
   */
  #stop(
    cache: Tracked,
    reason: Reason,
    error?: Failure,
    cleanup: Cleanup = true,
  ): void {
    if (cache.status === "stopped") return;
    cache.status = "stopped";
    // A stopped cache's removals wait for its cleanup instead, unless the
    // worker is superseded.
    if (!this.#superseded) cache.deadlines = [];
    clearTimeout(cache.loadTimer);
    cache.loadTimer = undefined;
    this.#drop(cache);
    this.#dropJobs(cache);
    cache.resolveOpened();
    // A removal not yet durable waits for the cleanup now, also when no
    // store is open: the cleanup opens one that exists (user decision 131 A).
    const pending =
      cleanup !== false &&
      cache.removals > cache.durable &&
      this.#barrier === undefined;
    // `deferred` and `absorbable` are still false: only a stopped cache sets them.
    if ((cleanup === true && this.#store !== undefined) || pending) {
      this.#queueCleanup(cache);
    } else {
      cache.deferred = cleanup !== false;
      // During a clearAll the clear is this cache's deletion: a removal it
      // recorded before the stop settles with the job, as one after it does
      // (§4.10.6 (l), Success; round 5, R5-1).
      if (this.#barrier !== undefined && cache.deferred) {
        this.#barrier.waiters.push(() => this.#cleaned(cache));
      } else this.#cleaned(cache);
    }
    // After the cleanup is set up: a removal the callback makes at once
    // waits for it (round 4, R4-4).
    this.#report(
      error === undefined
        ? { cacheId: cache.id, reason }
        : { cacheId: cache.id, reason, error },
    );
    this.#pump();
  }

  /** Queues a stopped cache's cleanup job, due now. */
  #queueCleanup(cache: Tracked): void {
    const now = this.#now();
    this.#queue.push(this.#job("cleanup", cache, now, now + this.#timeoutMs));
  }

  /** A stopped cache's queued and running jobs are abandoned; their waiters settle. */
  #dropJobs(cache: Tracked): void {
    for (const job of [cache.queued, cache.running]) {
      if (job === undefined) continue;
      this.#unqueue(job);
      if (this.#current === job) this.#current = undefined;
      this.#settle(job);
    }
    cache.queued = undefined;
    cache.running = undefined;
  }

  /**
   * The cleanups of caches that stopped before the worker was superseded.
   * A queued one never starts: a cleanup deletes every record of its cache,
   * and those may be the current generation's by now. A running one that is
   * still opening the store never issues that delete; any other has already
   * issued it, at once when a store was open or as soon as its store opened,
   * and the transaction may still commit: the persister only stops waiting
   * for it. That costs coverage, the overlap of two writers §4.10.7
   * accepts. The `durable` waiters of both are released, as a settled
   * cleanup releases them. A cleanup that expired before the call while the
   * store's opening was under way runs no deletion at that opening either
   * (`#late`).
   */
  #dropCleanups(): void {
    const current = this.#current;
    const cleanups = this.#queue.filter((job) => job.kind === "cleanup");
    if (current?.kind === "cleanup") {
      this.#current = undefined;
      cleanups.push(current);
    }
    for (const job of cleanups) {
      this.#unqueue(job);
      this.#cleaned(job.cache as Tracked);
      this.#settle(job);
    }
  }

  #report(event: StopEvent): void {
    try {
      this.#onStopped?.(event);
    } catch {
      // A listener's failure must not leave the writer half-updated.
    }
  }

  /** The stop's cleanup settled, or there is none: release durable(). */
  #cleaned(cache: Tracked): void {
    cache.cleaned = true;
    for (const waiter of cache.waiters.splice(0)) waiter.resolve();
  }

  /** Forgets the cache's dirty state. */
  #drop(cache: Tracked): void {
    cache.pages = [];
    cache.rewrite = false;
    cache.meta = false;
    cache.first = undefined;
    cache.last = undefined;
  }

  // ── clearAll ──────────────────────────────────────────────────────────

  /** The clear takes over the cache's dirty state and absorbs its queued flush. */
  #takeOver(cache: Tracked, clear: Job): void {
    this.#drop(cache);
    const queued = cache.queued;
    if (queued === undefined) return;
    this.#unqueue(queued);
    cache.queued = undefined;
    clear.waiters.push(...queued.waiters);
  }

  #clearSucceeded(job: Job): void {
    this.#barrier = undefined;
    this.#absorbed = [];
    this.#heldUpTo.clear();
    this.#current = undefined;
    // The disk is empty, strict, and nothing was written after the clear,
    // which was the cleanup of a cache stopped meanwhile too (R3-2).
    for (const cache of this.#tracked.values()) {
      if (cache.status === "stopped") cache.deferred = false;
      if (cache.status !== "running" && !this.#superseded) continue;
      cache.durable = cache.removals;
      this.#release(cache);
    }
    // Held requests are due at the later of their time and now, with a
    // deadline from then: time behind the barrier never counts.
    const now = this.#now();
    for (const held of this.#queue) {
      if (held.kind !== "flush" || this.#dueOf(held) > now) continue;
      held.due = now;
      held.deadline = now + this.#timeoutMs;
      const cache = held.cache as Tracked;
      cache.first = undefined;
      cache.last = undefined;
    }
    this.#settle(job);
  }

  /**
   * A failed clear stops every tracked cache, without a cleanup: it was
   * their cleanup, a deferred one included, also of a cache stopped before
   * (a failed opening the clear shared). Cleanups already queued stay.
   * Nothing persists any more (D27). After `supersede()` none is left
   * running, so it stops nothing more.
   */
  #clearFailed(job: Job, reason: Reason, error: Failure | undefined): void {
    this.#atomically(() => {
      this.#barrier = undefined;
      this.#absorbed = [];
      this.#heldUpTo.clear();
      this.#unqueue(job);
      if (this.#current === job) this.#current = undefined;
      // A superseded persister keeps that reason for later opens (N131).
      if (this.#failure?.reason !== "superseded") {
        this.#failure = { reason, error, cleanup: false };
      }
      for (const cache of this.#tracked.values()) {
        // A superseded cache's removals it held are answered; their pages
        // stay, as a running cache's do.
        if (this.#superseded) {
          cache.durable = cache.removals;
          this.#release(cache);
        }
        this.#stop(cache, reason, error, false);
        cache.deferred = false;
      }
      this.#settle(job);
    });
  }

  // ── the writer ────────────────────────────────────────────────────────

  #now(): number {
    return performance.now();
  }

  #dueOf(job: Job): number {
    const cache = job.cache;
    if (
      job.kind !== "flush" ||
      cache === undefined ||
      cache.last === undefined
    ) {
      return job.due;
    }
    const quiet = Math.min(
      cache.last + this.#debounceMs,
      (cache.first as number) + this.#maxDelayMs,
    );
    return Math.min(job.due, quiet);
  }

  #deadlineOf(job: Job): number {
    const due = this.#dueOf(job);
    return Math.min(job.deadline, due + this.#timeoutMs);
  }

  /** During a clearAll no flush starts, and a held flush's deadline does not run. */
  #held(job: Job): boolean {
    return this.#barrier !== undefined && job.kind === "flush";
  }

  /** Jobs carrying a removal run before those that carry none (N61). */
  #carriesRemoval(job: Job): boolean {
    const cache = job.cache;
    return (
      job.kind !== "flush" ||
      (cache !== undefined && cache.removals > cache.durable)
    );
  }

  #unqueue(job: Job): void {
    const at = this.#queue.indexOf(job);
    if (at >= 0) this.#queue.splice(at, 1);
  }

  #settles(job: Job): Promise<void> {
    return new Promise((resolve) => job.waiters.push(resolve));
  }

  #settle(job: Job): void {
    for (const resolve of job.waiters.splice(0)) resolve();
  }

  /** Resolves the cache's durable() calls its durable count now covers. */
  #release(cache: Tracked): void {
    cache.deadlines = cache.deadlines.filter((d) => d.n > cache.durable);
    cache.waiters = cache.waiters.filter((waiter) => {
      if (waiter.count > cache.durable) return true;
      waiter.resolve();
      return false;
    });
  }

  /**
   * Steps the writer until nothing changes, then arms the timer for what
   * comes next. Called from the timer and when a job or a load settles;
   * a change (inside the engine's call) and the public methods only arm
   * the timer, so a job made due now starts after the caller's synchronous
   * step completes (N58).
   */
  #pump(): void {
    if (this.#pumping) {
      this.#again = true;
      return;
    }
    this.#pumping = true;
    try {
      do {
        this.#again = false;
        this.#step();
      } while (this.#again);
    } finally {
      this.#pumping = false;
    }
    this.#checkDrained();
    this.#arm();
  }

  /** Runs `fn` as one step: a #pump it causes waits until it is done. */
  #atomically(fn: () => void): void {
    const nested = this.#pumping;
    this.#pumping = true;
    try {
      fn();
    } finally {
      this.#pumping = nested;
    }
    if (!nested && this.#again) this.#pump();
  }

  /**
   * Fails the jobs whose deadline has passed, then starts the next due job
   * when none runs.
   */
  #step(): void {
    const now = this.#now();
    this.#expireDue(now);
    while (this.#current === undefined) {
      const next = this.#next(now);
      if (next === undefined) break;
      this.#start(next);
    }
  }

  /** Fails the running job, the absorbed removals and the queued jobs past their deadline. */
  #expireDue(now: number): void {
    const current = this.#current;
    if (current !== undefined && current.deadline <= now) this.#expire(current);
    this.#overdue(now);
    this.#sweep(now);
  }

  /**
   * Fails the queued jobs whose deadline has passed, and drops a flush job
   * nothing requests any more: the running job took its changes.
   */
  #sweep(now: number): void {
    for (const job of [...this.#queue]) {
      if (!this.#queue.includes(job) || this.#held(job)) continue;
      if (this.#dueOf(job) === Infinity) {
        this.#unqueue(job);
        if (job.cache?.queued === job) job.cache.queued = undefined;
        this.#settle(job);
      } else if (this.#deadlineOf(job) <= now) {
        this.#expire(job);
      }
    }
  }

  /** The due job to run next: removal-carrying first, then by due time. */
  #next(now: number): Job | undefined {
    let best: Job | undefined;
    for (const job of this.#queue) {
      if (this.#held(job) || this.#dueOf(job) > now) continue;
      if (this.#notYet.has(job)) continue;
      if (best === undefined || this.#before(job, best)) best = job;
    }
    return best;
  }

  #before(a: Job, b: Job): boolean {
    const ra = this.#carriesRemoval(a);
    if (ra !== this.#carriesRemoval(b)) return ra;
    const da = this.#dueOf(a);
    const db = this.#dueOf(b);
    return da !== db ? da < db : a.seq < b.seq;
  }

  #start(job: Job): void {
    this.#unqueue(job);
    // Frozen: the quiet spell is consumed when the attempt takes the state.
    job.deadline = this.#deadlineOf(job);
    job.due = this.#dueOf(job);
    const cache = job.cache;
    if (job.kind === "flush" && cache !== undefined) {
      if (cache.queued === job) cache.queued = undefined;
      if (!this.#dirty(cache)) {
        this.#settle(job);
        return;
      }
      cache.running = job;
    }
    this.#current = job;
    switch (job.kind) {
      case "flush":
        void this.#attemptFlush(job, cache as Tracked);
        return;
      case "cleanup":
        void this.#attemptCleanup(job, cache as Tracked);
        return;
      case "clear":
        void this.#attemptClear(job);
        return;
    }
  }

  /** The job's deadline passed, queued or running: it fails for good (N61). */
  #expire(job: Job): void {
    this.#unqueue(job);
    if (this.#current === job) this.#current = undefined;
    // A deletion that never reached the store runs when it opens (164 A);
    // an opening already over owes nothing (`#opening`, not `#store`).
    if (
      job.kind !== "flush" &&
      this.#opening !== undefined &&
      !this.#owed.includes(job.cache)
    ) {
      this.#owed.push(job.cache);
    }
    // #late set it after keeping the store, which is never dropped, and
    // close() settles only once this job has ended: no closed check needed.
    if (this.#lateClear === job) {
      this.#lateClear = undefined;
      this.#clearLate(this.#store as PersistStore);
    }
    const reason = job.error === undefined ? "unavailable" : "error";
    const cache = job.cache;
    if (cache === undefined) {
      this.#clearFailed(job, reason, job.error);
      return;
    }
    this.#expired(job, cache, reason);
  }

  /** A cache's job expired: a cleanup settles, a flush stops its cache or misses (D4). */
  #expired(job: Job, cache: Tracked, reason: Reason): void {
    if (cache.queued === job) cache.queued = undefined;
    const taken = cache.running === job ? job.taken : undefined;
    if (cache.running === job) cache.running = undefined;
    this.#settle(job);
    if (job.kind === "cleanup") this.#cleaned(cache);
    else if (cache.status === "stopped") this.#missed(cache, job, taken);
    // The attempt running at a clearAll() ends without a stop.
    else if (!job.final) this.#stop(cache, reason, job.error);
  }

  /**
   * A superseded cache's deletion missed its deadline (D4, revised B): the
   * removals whose own deadline has passed answer, and the pages it took
   * stay marked. The removals still inside their own deadline are requested
   * again as a deletion, under the earliest of those deadlines; when a
   * clearAll holds the attempt (`final`), the clear settles them instead,
   * or their deadlines do. Nothing stops: the cache has stopped already.
   */
  #missed(cache: Tracked, job: Job, taken: Taken | undefined): void {
    const now = this.#now();
    if (job.final) {
      this.#holdBy(cache, taken?.removals ?? cache.removals);
      this.#overdue(now);
      return;
    }
    for (const range of taken?.pages ?? []) {
      cache.pages = addRange(cache.pages, range);
    }
    cache.rewrite ||= taken?.rewrite === true;
    const next = this.#waiting(cache, now);
    cache.durable = Math.max(
      cache.durable,
      next === undefined ? cache.removals : next.n - 1,
    );
    if (next !== undefined) {
      // The retry the job had scheduled keeps its time.
      this.#request(cache, Math.max(now, job.due));
      const retry = cache.queued as Job;
      retry.deadline = Math.min(retry.deadline, next.at);
    }
    this.#release(cache);
  }

  /** The job ended (success, or a final attempt's failure): the next one may start. */
  #finish(job: Job): void {
    const cache = job.cache;
    if (cache?.running === job) cache.running = undefined;
    if (this.#current === job) this.#current = undefined;
    this.#settle(job);
    this.#pump();
  }

  /**
   * Takes the dirty state and builds the plan in the step that starts the
   * attempt, before its first await (round 9, R9-1): what changes later,
   * while the attempt waits for the store's opening or its write, is dirty
   * for the next flush. So the attempt running at a clearAll() call writes
   * only state that predates the call, and never a change the barrier holds.
   */
  async #attemptFlush(job: Job, cache: Tracked): Promise<void> {
    const taken = this.#take(cache);
    if (taken === undefined) {
      this.#finish(job);
      return;
    }
    job.taken = taken;
    let plan: WritePlan;
    try {
      plan = this.#plan(cache, taken);
    } catch (error) {
      this.#rejected(job, cache, taken, failureOf(error));
      return;
    }
    let store: PersistStore | undefined;
    try {
      // A superseded deletion opens only a database that exists: without
      // one there is nothing to delete (§4.10.6). A failed opening is
      // retried, so it does not hold the writer (N61).
      store = this.#superseded
        ? await this.#storeFor(true)
        : await this.#ensureStore();
    } catch (error) {
      const failure = this.#failureFor(job, error);
      if (failure !== undefined) this.#rejected(job, cache, taken, failure);
      return;
    }
    if (this.#current !== job) return;
    if (store !== undefined) {
      try {
        await store.write(cache.id, plan);
      } catch (error) {
        const failure = this.#failureFor(job, error);
        if (failure !== undefined) this.#rejected(job, cache, taken, failure);
        return;
      }
      // Abandoned at its deadline: the result is ignored.
      if (this.#current !== job) return;
    }
    cache.durable = Math.max(cache.durable, taken.removals);
    this.#release(cache);
    this.#finish(job);
  }

  /**
   * Takes (and resets) the dirty state in one synchronous step, so the plan
   * is built from one state; undefined when nothing is dirty.
   */
  #take(cache: Tracked): Taken | undefined {
    if (!this.#dirty(cache)) return undefined;
    const taken: Taken = {
      pages: cache.pages,
      rewrite: cache.rewrite,
      meta: cache.meta,
      removals: cache.removals,
    };
    this.#drop(cache);
    return taken;
  }

  /**
   * The plan from memory alone: a flush never reads the disk (§4.10.6). A
   * superseded deletion's layout check reads the cache record inside the
   * store's own transaction, and chooses only what it deletes (N57).
   */
  #plan(cache: Tracked, taken: Taken): WritePlan {
    const within = taken.rewrite ? undefined : taken.pages;
    if (this.#superseded) {
      // A deletion only: no data, and the cache record stays (step 150).
      // The store deletes every page when the record names another layout
      // or is absent.
      return {
        deletePages: within ?? [{ ...EVERY_PAGE }],
        putPages: [],
        putCache: undefined,
        strict: true,
        deleteAllOnConfigMismatch: layoutOf(cache.state),
      };
    }
    return {
      deletePages: within ?? [{ ...EVERY_PAGE }],
      putPages: pageRecordsOf(cache.state, within),
      putCache: cacheRecordOf(cache.state) ?? null,
      strict: taken.removals > cache.durable,
    };
  }

  /**
   * A rejected attempt: put the state back and retry after debounceMs, under
   * the same deadline. A quota error stops the cache at once instead (N47).
   * The caller reads the rejection only while the job is current; its
   * getters can supersede the worker, and then the job is gone and no state
   * comes back (N129).
   */
  #rejected(job: Job, cache: Tracked, taken: Taken, failure: Failure): void {
    if (this.#current !== job) return;
    job.error = failure;
    if (job.final) {
      // The clear holds this state now; no retry, no stop. A superseded
      // cache's removals still answer by their deadline.
      if (cache.status === "stopped") this.#holdBy(cache, taken.removals);
      this.#finish(job);
      return;
    }
    job.taken = undefined;
    // A superseded cache has stopped already, and a deletion needs no quota.
    if (job.error.name === "QuotaExceededError" && !this.#superseded) {
      // A retry would meet the same full disk; the cleanup needs no quota.
      this.#stop(cache, "quota-exceeded", job.error);
      return;
    }
    for (const range of taken.pages) cache.pages = addRange(cache.pages, range);
    cache.rewrite ||= taken.rewrite;
    cache.meta ||= taken.meta;
    cache.running = undefined;
    this.#current = undefined;
    const retry = this.#now() + this.#debounceMs;
    const queued = cache.queued;
    if (queued === undefined) {
      job.due = retry;
      cache.queued = job;
      this.#queue.push(job);
    } else {
      // One job per cache: the retry joins the queued one, earliest deadline.
      queued.due = Math.min(queued.due, retry);
      queued.deadline = Math.min(queued.deadline, job.deadline);
      queued.error = job.error;
      queued.waiters.push(...job.waiters.splice(0));
    }
    this.#pump();
  }

  async #attemptCleanup(job: Job, cache: Tracked): Promise<void> {
    // A deferred cleanup, or one queued at the stop for a removal not yet
    // durable, may find no store open: it opens one that exists (user
    // decisions 113 A and 131 A). A failed opening fails the cleanup; one
    // that resolves after the deadline still deletes (`#late`, user
    // decision 164 A).
    const store =
      this.#store ?? (await this.#storeFor(true).catch(() => undefined));
    if (store !== undefined && this.#current === job) {
      await this.#delete(store, cache);
    }
    if (this.#current !== job) return;
    this.#cleaned(cache);
    this.#finish(job);
  }

  /**
   * Guard, read, guard (R10-1): a job no longer current ignores its
   * rejection, getters included (§4.10.3, the result is ignored); reading it
   * can run getters that step the writer (R8-1, N129), so the job is checked
   * again after the read. Undefined when the job is not current.
   */
  #failureFor(job: Job, error: unknown): Failure | undefined {
    if (this.#current !== job) return undefined;
    const failure = failureOf(error);
    return this.#current === job ? failure : undefined;
  }

  async #attemptClear(job: Job): Promise<void> {
    let store: PersistStore | undefined;
    try {
      store = await this.#storeFor(true);
    } catch (error) {
      const failure = this.#failureFor(job, error);
      if (failure !== undefined) {
        this.#clearFailed(job, "unavailable", failure);
        this.#pump();
      }
      return;
    }
    if (this.#current !== job) return;
    if (store !== undefined) {
      // Its own clear replaces the late clear it was waiting to stand for.
      if (this.#lateClear === job) this.#lateClear = undefined;
      try {
        await store.clearAll();
      } catch (error) {
        const failure = this.#failureFor(job, error);
        if (failure === undefined) return;
        job.error = failure;
        job.due = this.#now() + this.#debounceMs;
        this.#current = undefined;
        this.#queue.push(job);
        this.#pump();
        return;
      }
      if (this.#current !== job) return;
    }
    // Without a database there was nothing to clear (§4.10.6).
    this.#clearSucceeded(job);
    this.#pump();
  }

  // ── timer ─────────────────────────────────────────────────────────────

  /** Sets the one timer to the next due time or deadline. */
  #arm(): void {
    if (this.#closed) return;
    const current = this.#current;
    let next = current === undefined ? Infinity : current.deadline;
    for (const { deadline } of this.#absorbed) next = Math.min(next, deadline);
    for (const job of this.#queue) {
      if (this.#held(job)) continue;
      next = Math.min(next, this.#deadlineOf(job));
      if (current === undefined) next = Math.min(next, this.#dueOf(job));
    }
    if (next === this.#timerAt) return;
    this.#disarm();
    if (next === Infinity) return;
    this.#timerAt = next;
    const delay = Math.max(0, Math.ceil(next - this.#now()));
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#timerAt = Infinity;
      this.#pump();
    }, delay);
  }

  #disarm(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#timerAt = Infinity;
  }

  #checkDrained(): void {
    if (
      this.#queue.length > 0 ||
      this.#current !== undefined ||
      this.#barrier !== undefined
    ) {
      return;
    }
    for (const resolve of this.#drainWaiters.splice(0)) resolve();
  }
}

/**
 * Runs an op that names a cache (§4.10.8): when the op, or another
 * meanwhile, recorded a removal, it answers, success or failure, once that
 * removal is durable or, after the cache's persistence has stopped, once
 * the persister releases it (§4.10.1, which says what the answer guarantees
 * after a stop; N58). The hosting calls it for every op of the RPC server that names a
 * cache.
 */
export function durably(
  persister: Persister,
  cacheId: string,
  op: () => unknown,
): unknown {
  const before = persister.removals(cacheId);
  const settle = async (): Promise<void> => {
    if (persister.removals(cacheId) > before) {
      await persister.durable(cacheId);
    }
  };
  let result: unknown;
  try {
    result = op();
  } catch (error) {
    return settle().then(() => Promise.reject(error));
  }
  return Promise.resolve(result).then(
    async (value) => {
      await settle();
      return value;
    },
    async (error: unknown) => {
      await settle();
      throw error;
    },
  );
}
