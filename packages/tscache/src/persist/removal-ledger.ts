/**
 * The persister's removal ledger (N58; step 150, revised B): each cache's
 * removals, how many of them are durable, each removal's own deadline and
 * the durable() calls waiting for them, and, during a clearAll, the
 * removals the clear holds, answered at their own deadline if it has not
 * settled by then. Internal to `persist/`; the writer (persister.ts) owns
 * the timer that observes those deadlines (`nextDeadline`).
 */

/** A tracked cache's removals and what waits for them (N58). */
export interface Removals {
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
}

export class RemovalLedger {
  readonly #timeoutMs: number;
  /**
   * During a clearAll: superseded removals whose deletion the clear took
   * over, answered at their own deadline if the clear has not settled by
   * then (N58).
   */
  #absorbed: { cache: Removals; removals: number; deadline: number }[] = [];
  /** The highest removal of each cache the pending clear holds already. */
  readonly #heldUpTo = new Map<Removals, number>();

  constructor(timeoutMs: number) {
    this.#timeoutMs = timeoutMs;
  }

  /** Counts a removal of a running or superseded cache, with its own deadline. */
  count(cache: Removals, now: number): void {
    cache.removals++;
    cache.deadlines.push({ n: cache.removals, at: now + this.#timeoutMs });
  }

  /** The first removal not yet durable whose own deadline is after `now`. */
  waiting(cache: Removals, now: number): { n: number; at: number } | undefined {
    return cache.deadlines.find((d) => d.n > cache.durable && d.at > now);
  }

  /**
   * The pending clear, due by `clearBy`, answers the cache's removals up to
   * `removals`, or each one's own deadline does (revised B).
   */
  holdBy(cache: Removals, removals: number, clearBy: number): void {
    // Each removal is held once per clear (step 150, round 1); one whose
    // deadline is not before the clear's is answered by the clear itself.
    const from = Math.max(cache.durable, this.#heldUpTo.get(cache) ?? 0);
    if (removals <= from) return;
    this.#heldUpTo.set(cache, removals);
    for (const { n, at } of cache.deadlines) {
      if (n > from && n <= removals && at < clearBy) {
        this.#absorbed.push({ cache, removals: n, deadline: at });
      }
    }
  }

  /** Answers the absorbed removals whose deadline has passed. */
  overdue(now: number): void {
    this.#absorbed = this.#absorbed.filter(({ cache, removals, deadline }) => {
      if (deadline > now) return true;
      cache.durable = Math.max(cache.durable, removals);
      this.release(cache);
      return false;
    });
  }

  /** The earliest deadline of an absorbed removal; the writer's timer observes it. */
  nextDeadline(): number {
    let next = Infinity;
    for (const { deadline } of this.#absorbed) next = Math.min(next, deadline);
    return next;
  }

  /** The clear settled or failed: it holds no removal any more. */
  endClear(): void {
    this.#absorbed = [];
    this.#heldUpTo.clear();
  }

  /** Resolves the cache's durable() calls its durable count now covers. */
  release(cache: Removals): void {
    cache.deadlines = cache.deadlines.filter((d) => d.n > cache.durable);
    cache.waiters = cache.waiters.filter((waiter) => {
      if (waiter.count > cache.durable) return true;
      waiter.resolve();
      return false;
    });
  }
}
