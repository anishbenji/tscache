/**
 * The persister's store gate (§4.10.6, Open; user decision 164 A): opens the
 * store once per persister, shares one opening between overlapping callers,
 * and, when an opening resolves, issues the deletions owed by the cleanups
 * and the failed clears that expired while it was under way. Internal to
 * `persist/`; the writer (persister.ts) answers what the gate asks of it
 * through `GateWriter`.
 */

import type { PersistStore } from "./store";

export type OpenStore = (options?: {
  ifExists?: boolean;
}) => Promise<PersistStore | undefined>;

/** What the gate asks of the writer; `C` is a tracked cache, `J` a writer job. */
export interface GateWriter<C, J> {
  readonly closed: () => boolean;
  readonly superseded: () => boolean;
  /** Fails the jobs whose deadline has passed, as one step of the writer. */
  readonly expireDue: () => void;
  /**
   * The later clear that issues its own `store.clearAll()` in place of a
   * failed clear's late one: the writer's running job, or its next job
   * still inside its deadline; undefined when there is none.
   */
  readonly standIn: () => J | undefined;
  /** A stopped cache's cleanup write; its failure is ignored (§4.10.1). */
  readonly delete: (store: PersistStore, cache: C) => Promise<unknown>;
}

export class StoreGate<C, J> {
  readonly #openStore: OpenStore;
  readonly #writer: GateWriter<C, J>;
  #store: PersistStore | undefined;
  /** The store's opening in progress; `#openingIfExists` when a clear started it. */
  #opening: Promise<PersistStore | undefined> | undefined;
  #openingIfExists = false;
  /**
   * Deletions owed when the store's opening under way resolves (user
   * decision 164 A): the caches whose cleanup reached its deadline during
   * it, and undefined for a clearAll job that did.
   */
  #owed: (C | undefined)[] = [];
  /**
   * The later clearAll job a failed clear's late `store.clearAll()` waits
   * on, until that job issues its own: one that expires first issues the
   * late clear then (153-sec-3 S3.1).
   */
  #lateClear: J | undefined;

  constructor(openStore: OpenStore, writer: GateWriter<C, J>) {
    this.#openStore = openStore;
    this.#writer = writer;
  }

  /** The open store, kept for the persister's life once opened. */
  get store(): PersistStore | undefined {
    return this.#store;
  }

  /**
   * Waits for the store, starting its opening when none is in progress:
   * with `ifExists` for a clear (no database: undefined, and none created).
   */
  async storeFor(ifExists: boolean): Promise<PersistStore | undefined> {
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

  /**
   * A cleanup of `cache`, or a clearAll job (undefined), expired: a
   * deletion that never reached the store runs when it opens (164 A); an
   * opening already over owes nothing (`#opening`, not `#store`).
   */
  owe(cache: C | undefined): void {
    if (this.#opening !== undefined && !this.#owed.includes(cache)) {
      this.#owed.push(cache);
    }
  }

  /** A job expired: when a failed clear's late clear waited on it, it issues that clear now. */
  expired(job: J): void {
    // #late set it after keeping the store, which is never dropped, and
    // close() settles only once this job has ended: no closed check needed.
    if (this.#lateClear === job) {
      this.#lateClear = undefined;
      this.#clearLate(this.#store as PersistStore);
    }
  }

  /** The clear job issues its own clear, which replaces the late clear it was waiting to stand for. */
  clearing(job: J): void {
    if (this.#lateClear === job) this.#lateClear = undefined;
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
        if (this.#writer.closed()) store.close();
        else {
          // The writer's timer may not have run for a deadline already past:
          // expire those jobs first, while the opening is under way and owes
          // their deletions, as when the timer runs first (round 3, R3-1).
          // The persister's `#closed` is set only after close() awaits, so
          // it holds here.
          this.#writer.expireDue();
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
   * place (`GateWriter.standIn`); one behind another job could stall with
   * it (round 1, R1-DC1), and an overdue one expires without a clear (round
   * 2, R2-1). If that later clear expires before it calls
   * `store.clearAll()`, its expiry issues the late clear (`#lateClear`,
   * 153-sec-3 S3.1).
   */
  #late(store: PersistStore): void {
    const owed = this.#owed;
    if (owed.includes(undefined)) {
      const standIn = this.#writer.standIn();
      if (standIn === undefined) this.#clearLate(store);
      else this.#lateClear = standIn;
    } else if (!this.#writer.superseded()) {
      for (const cache of owed) void this.#writer.delete(store, cache as C);
    }
  }

  /** A failed clear's late clear; a throw or rejection is ignored unread (L14). */
  #clearLate(store: PersistStore): void {
    void new Promise((run) => run(store.clearAll())).catch(() => undefined);
  }
}
