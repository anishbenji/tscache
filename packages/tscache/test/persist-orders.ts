/**
 * Every short order of events around the deferred cleanup, for the persister
 * and for the SharedWorker hosting's persistence (step 132, Codex gate round
 * 3). A run replays a list of choices: which event comes next, and the
 * outcome of every call the code under test makes to the store opener, the
 * store and the chunk import. `explore` enumerates every list up to a bound
 * on the number of events, depth first, so each order runs exactly once and
 * the same way every time, under fake timers.
 *
 * The store holds records of caches A and B. The events: `openA`, `openB`
 * (the cache is created and opened); `clearA`, an op that clears A and, the
 * first time, throws; `invB`, an op that awaits, invalidates B and, the
 * first time, rejects; `clearAll`; `ok` and `fail`, which settle one held
 * call, the run choosing which; `next`, which advances time to the next
 * timer. Step 150 also explores an opt-in `supersede` event, at most once
 * per order. A user call runs either in the same turn as the one before
 * or after that turn's work. The outcomes: the store opener resolves, rejects,
 * throws, finds no database (the store is then empty) or is held; a store
 * read, write or clearAll succeeds, fails or is held; the chunk loader
 * throws an error or a value without a string form, or its import is held
 * until `ok`, `fail` or its deadline (step 132, Codex gate rounds 4 and 5,
 * R4-2, R4-3 and R5-3). After the last event time runs out: held calls never
 * settle, and every later call succeeds.
 *
 * After every event the run checks the properties below, each named after
 * the rule it comes from (docs/architecture.md §4.10.5 rule 3, the step 152
 * logout fence, §4.10.6 and §4.10.8, N58, N59 with user decisions 113 A,
 * 123 A, 131 A and 156 A1, N61, checklist §12). They are stated on what the
 * store, the opener and the calls' answers show, never on the code's own
 * state. A hosted order in which the chunk fails is also replayed with the
 * same calls made after the failure, and must leave the same store log
 * (`arrivalOrder`, round 4, R4-1).
 */

import { describe, expect, inject, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { HostedPersistence, type LazyPersist } from "../src/persist/hosted";
import * as lazy from "../src/persist/lazy";
import { durably, Persister } from "../src/persist/persister";
import type { PersistStore, WritePlan } from "../src/persist/store";
import { deferred, MemoryStore, type StoreKind } from "./persist-memory-store";
import { all, config, fixture, unreadable } from "./persist-test-helpers";

/** Minimal fake-timer surface used by the enumerator (defaults to Vitest `vi`). */
export interface OrderTimerDriver {
  useFakeTimers(options?: { now?: number }): unknown;
  useRealTimers(): unknown;
  clearAllTimers(): unknown;
  getMockedSystemTime(): Date | null;
  getTimerCount(): number;
  advanceTimersByTimeAsync(ms: number): Promise<unknown>;
  advanceTimersToNextTimerAsync(): Promise<unknown>;
}

let timerDriver: OrderTimerDriver = vi;

/** Installs an alternate deterministic fake-timer driver for standalone bound-5 runs. */
export function setOrderTimerDriver(driver: OrderTimerDriver): void {
  timerDriver = driver;
}

/** The persister's deadline and retry delay: two attempts fit in a deadline. */
const TIMEOUT_MS = 1500;
const DEBOUNCE_MS = 1000;

// ── the enumerator ──────────────────────────────────────────────────────

/** A run's choices, replayed from `prefix` and then the first option each. */
class Choices {
  readonly made: { pick: number; of: number }[] = [];
  readonly #prefix: readonly number[];
  /** After the last event: every call takes its first outcome, "ok". */
  settled = false;

  constructor(prefix: readonly number[]) {
    this.#prefix = prefix;
  }

  pick(of: number): number {
    if (of <= 1 || this.settled) return 0;
    const at = this.made.length;
    const pick = this.#prefix[at] ?? 0;
    if (pick >= of) throw new Error(`replay diverged at choice ${at}`);
    this.made.push({ pick, of });
    return pick;
  }
}

/** The next list of choices in depth-first order; undefined when done. */
function nextPrefix(
  made: readonly { pick: number; of: number }[],
): number[] | undefined {
  for (let at = made.length - 1; at >= 0; at--) {
    const choice = made[at] as { pick: number; of: number };
    if (choice.pick + 1 < choice.of) {
      return [...made.slice(0, at).map((c) => c.pick), choice.pick + 1];
    }
  }
  return undefined;
}

// ── what a run observes ─────────────────────────────────────────────────

interface Point {
  /** Order of observation. */
  seq: number;
  /** The event during which it was observed (0: before the first). */
  step: number;
  /** Fake time, ms. */
  time: number;
  /** Distinguishes calls made in one synchronous turn from equal clock times. */
  turn: number;
}

type Outcome = "ok" | "fail" | "throw" | "hold" | "absent" | "odd";

interface Op {
  kind: "opener" | "import" | StoreKind;
  cacheId: string | undefined;
  outcome: Outcome;
  start: Point;
  end: (Point & { ok: boolean }) | undefined;
  /** Hosted: started while no persister existed (after the chunk failed). */
  unloaded: boolean;
  /** An opener call: whether it passed `ifExists` (a clear's or a cleanup's). */
  ifExists: boolean;
  plan: WritePlan | undefined;
}

interface Call {
  kind: "open" | "removal" | "clearAll";
  cacheId: string | undefined;
  start: Point;
  end:
    | (Point & {
        error: unknown;
        records: boolean;
        /** How many store and opener calls had settled at the answer. */
        settled: number;
      })
    | undefined;
  /** The error the op throws after its removal, if it throws. */
  planted: Error | undefined;
  /** Hosted: whether the persister existed when the call answered. */
  loadedAtEnd: boolean;
  /** A removal: when the op made it (B's op awaits first). */
  removed: Point | undefined;
  /** A clearAll: when its memory clear took effect. */
  cleared: Point | undefined;
}

export type EventName =
  | "openA"
  | "clearA"
  | "openB"
  | "invB"
  | "clearAll"
  | "supersede"
  | "ok"
  | "fail"
  | "next";

const USER: ReadonlySet<EventName> = new Set([
  "openA",
  "clearA",
  "openB",
  "invB",
  "clearAll",
  "supersede",
]);
const IDS = ["A", "B"] as const;

interface Violation {
  rule: string;
  detail: string;
}

/** One entry of what a run did, in order, for the replay after a failure. */
type Trace =
  | { kind: "user"; name: EventName }
  | { kind: "turn" }
  | { kind: "settle"; ok: boolean; target: Op | undefined }
  | { kind: "next" };

class Run {
  readonly choices: Choices;
  readonly hosted: boolean;
  readonly memory: MemoryStore = new MemoryStore();
  readonly engine: Engine = new Engine();
  readonly ops: Op[] = [];
  readonly calls: Call[] = [];
  readonly stops: Map<string, Point> = new Map();
  readonly held: { op: Op; settle: (ok: boolean) => void }[] = [];
  readonly events: string[] = [];
  readonly persister: Persister | undefined = undefined;
  readonly persistence: HostedPersistence | undefined = undefined;
  /** Whether a stop reached the pending-removal case of #131 A and #156 A1. */
  reached131 = false;
  violation: Violation | undefined;
  /** What the run did; a replay has none. */
  readonly trace: Trace[] = [];
  /**
   * Hosted: how many trace entries had run when the chunk's failure was
   * first seen (undefined: it did not fail).
   */
  failedAt: number | undefined;
  #seq = 0;
  step = 0;
  turn = 0;
  supersededAt: Point | undefined;
  readonly #withSupersede: boolean;
  #removalsOf = new Map<string, number>();
  /** A replay: the outcomes of the opener and store calls, in order. */
  readonly #replay: readonly Outcome[] | undefined;
  #replayAt = 0;

  constructor(
    hosted: boolean,
    prefix: readonly number[],
    withSupersede: boolean,
    replay?: readonly Outcome[],
  ) {
    this.choices = new Choices(prefix);
    this.hosted = hosted;
    this.#withSupersede = withSupersede;
    this.#replay = replay;
    for (const id of IDS) this.memory.seed(id, fixture({ id }, [0, 4]));
    const store = this.#store();
    const opener = (o?: {
      ifExists?: boolean;
    }): Promise<PersistStore | undefined> =>
      this.#open(store, o?.ifExists === true);
    const options = {
      debounceMs: DEBOUNCE_MS,
      timeoutMs: TIMEOUT_MS,
      onStopped: (event: { cacheId: string }) => {
        if (this.stops.has(event.cacheId)) {
          this.fail("§4.10.6 Stopping: onStopped once", event.cacheId);
        } else this.stops.set(event.cacheId, this.point());
      },
    };
    if (hosted) {
      this.persistence = new HostedPersistence(
        this.engine,
        () => this.#import(),
        opener,
        options,
      );
    } else {
      this.persister = new Persister(this.engine, opener, options);
    }
  }

  point(): Point {
    return {
      seq: this.#seq++,
      step: this.step,
      time: timerDriver.getMockedSystemTime()?.getTime() ?? 0,
      turn: this.turn,
    };
  }

  fail(rule: string, detail: string): void {
    this.violation ??= { rule, detail };
  }

  /** Whether the hosting has its persister (always, for the persister harness). */
  loaded(): boolean {
    return !this.hosted || this.persistence?.persister !== undefined;
  }

  #op(kind: Op["kind"], outcome: Outcome, cacheId?: string): Op {
    const op: Op = {
      kind,
      cacheId,
      outcome,
      start: this.point(),
      end: undefined,
      unloaded: !this.loaded(),
      ifExists: false,
      plan: undefined,
    };
    this.ops.push(op);
    this.events.push(
      `[${kind}${cacheId === undefined ? "" : ` ${cacheId}`} ${outcome}]`,
    );
    return op;
  }

  #track(op: Op, promise: Promise<unknown>): void {
    promise.then(
      () => {
        op.end = { ...this.point(), ok: true };
      },
      () => {
        op.end = { ...this.point(), ok: false };
      },
    );
  }

  #hold(op: Op, settle: (ok: boolean) => void): void {
    this.held.push({ op, settle });
  }

  #store(): PersistStore {
    const call = <T>(
      kind: StoreKind,
      cacheId: string | undefined,
      run: () => Promise<T>,
      plan?: WritePlan,
    ): Promise<T> => {
      const outcome =
        this.#replayed() ??
        (["ok", "fail", "hold"] as const)[this.choices.pick(3)];
      const op = this.#op(kind, outcome ?? "ok", cacheId);
      if (plan !== undefined) op.plan = structuredClone(plan);
      if (outcome === "fail") this.memory.fail(kind);
      const gate = outcome === "hold" ? this.memory.gate(kind) : undefined;
      const promise = run();
      if (gate !== undefined) {
        this.#hold(op, (ok) => (ok ? gate.release() : gate.reject(planted())));
      }
      this.#track(op, promise);
      return promise;
    };
    return {
      read: (cacheId, pages) =>
        call("read", cacheId, () => this.memory.read(cacheId, pages)),
      write: (cacheId: string, plan: WritePlan) =>
        call("write", cacheId, () => this.memory.write(cacheId, plan), plan),
      clearAll: () => call("clearAll", undefined, () => this.memory.clearAll()),
      close: () => this.memory.close(),
    };
  }

  #open(
    store: PersistStore,
    ifExists: boolean,
  ): Promise<PersistStore | undefined> {
    const outcome =
      this.#replayed() ??
      (["ok", "fail", "throw", "hold", "absent"] as const)[
        this.choices.pick(5)
      ];
    const op = this.#op("opener", outcome ?? "ok");
    op.ifExists = ifExists;
    if (outcome === "throw") {
      // Seen settled after the turn, as a rejection would be.
      void Promise.resolve().then(() => {
        op.end = { ...this.point(), ok: false };
      });
      throw planted();
    }
    if (outcome === "absent") {
      // No database at the opening (round 4, R4-2): no store is open, and
      // there are no records; a later opening creates the database empty.
      for (const id of IDS)
        this.memory.seed(id, { cache: undefined, pages: [] });
      const promise = Promise.resolve(undefined);
      void promise.then(() => {
        op.end = { ...this.point(), ok: false };
      });
      return promise;
    }
    let promise: Promise<PersistStore>;
    if (outcome === "fail") promise = Promise.reject(planted());
    else if (outcome === "hold") {
      const opening = deferred<PersistStore>();
      this.#hold(op, (ok) =>
        ok ? opening.resolve(store) : opening.reject(planted()),
      );
      promise = opening.promise;
    } else promise = Promise.resolve(store);
    this.#track(op, promise);
    return promise;
  }

  /** A replay's next outcome ("ok" once they run out); undefined otherwise. */
  #replayed(): Outcome | undefined {
    if (this.#replay === undefined) return undefined;
    return this.#replay[this.#replayAt++] ?? "ok";
  }

  #import(): Promise<LazyPersist> {
    if (this.#replay !== undefined) {
      // A replay's chunk fails at once.
      const op = this.#op("import", "fail");
      const chunk = Promise.reject(planted());
      this.#track(op, chunk);
      return chunk;
    }
    // The loader may throw instead of returning a promise (round 4, R4-3),
    // or throw an odd value: one without a string form (round 5, R5-3), or,
    // in the runs that start with clearAll, one whose `message` getter
    // throws (security lane run 4, S4.1). Keyed on the first event, not a
    // choice, so the orders stay the same.
    const outcome = (["hold", "throw", "odd"] as const)[this.choices.pick(3)];
    const op = this.#op("import", outcome ?? "hold");
    if (outcome === "throw" || outcome === "odd") {
      void Promise.resolve().then(() => {
        op.end = { ...this.point(), ok: false };
      });
      if (outcome === "throw") throw planted();
      throw unreadable(
        this.calls[0]?.kind === "clearAll"
          ? "throwing getter"
          : "null prototype",
      );
    }
    const chunk = deferred<LazyPersist>();
    this.#hold(op, (ok) =>
      ok ? chunk.resolve(lazy) : chunk.reject(planted()),
    );
    this.#track(op, chunk.promise);
    return chunk.promise;
  }

  hasRecords(id: string): boolean {
    const records = this.memory.records(id);
    return records.cache !== undefined || records.pages.length > 0;
  }

  #call(kind: Call["kind"], cacheId?: string, planted?: Error): Call {
    const call: Call = {
      kind,
      cacheId,
      start: this.point(),
      end: undefined,
      planted,
      loadedAtEnd: false,
      removed: undefined,
      cleared: undefined,
    };
    this.calls.push(call);
    return call;
  }

  #answer(call: Call, error: unknown): void {
    const records =
      call.cacheId === undefined
        ? IDS.some((id) => this.hasRecords(id))
        : this.hasRecords(call.cacheId);
    const settled = this.ops.filter(
      (o) => o.kind !== "import" && o.end !== undefined,
    ).length;
    call.end = { ...this.point(), error, records, settled };
    call.loadedAtEnd = this.loaded();
    if (error !== call.planted) {
      this.fail(
        "§4.10.6 none rejects; N58: an op answers as it does",
        `${call.kind} ${call.cacheId ?? ""} answered ${String(error)}`,
      );
    }
  }

  #answers(call: Call, run: () => unknown): void {
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      this.#answer(call, error);
      return;
    }
    if (result instanceof Promise) {
      result.then(
        () => this.#answer(call, undefined),
        (error: unknown) => this.#answer(call, error),
      );
    } else this.#answer(call, undefined);
  }

  opened(id: string): boolean {
    return this.calls.some((c) => c.kind === "open" && c.cacheId === id);
  }

  enabled(): EventName[] {
    const names: EventName[] = [];
    if (!this.opened("A")) names.push("openA");
    else names.push("clearA");
    if (!this.opened("B")) names.push("openB");
    else names.push("invB");
    names.push("clearAll");
    if (this.#withSupersede && this.supersededAt === undefined)
      names.push("supersede");
    if (this.held.length > 0) names.push("ok", "fail");
    if (timerDriver.getTimerCount() > 0) names.push("next");
    return names;
  }

  /**
   * Runs one event. A user call runs synchronously, in the current turn,
   * and returns nothing; the others flush and return a promise.
   */
  fire(name: EventName): Promise<void> | undefined {
    this.step++;
    this.events.push(name);
    switch (name) {
      case "openA":
      case "openB": {
        const id = name === "openA" ? "A" : "B";
        this.engine.cache(config({ id }));
        const call = this.#call("open", id);
        this.#answers(call, () =>
          this.hosted ? this.persistence?.open(id) : this.persister?.open(id),
        );
        return;
      }
      case "clearA":
      case "invB": {
        const id = name === "clearA" ? "A" : "B";
        // Each cache's first removal throws after it (sync for A, after an
        // await for B), so both of durably's failure paths run (round 2, R2-3).
        const count = (this.#removalsOf.get(id) ?? 0) + 1;
        this.#removalsOf.set(id, count);
        const error =
          count === 1 ? new Error(`op ${id} ${count} failed`) : undefined;
        const call = this.#call("removal", id, error);
        const op =
          id === "A"
            ? () => {
                call.removed = this.point();
                this.engine.clear("A");
                if (error !== undefined) throw error;
              }
            : async () => {
                await Promise.resolve();
                call.removed = this.point();
                this.engine.invalidate("B", all);
                if (error !== undefined) throw error;
              };
        this.#answers(call, () =>
          this.hosted
            ? this.persistence?.durably(id, op)
            : durably(this.persister as Persister, id, op),
        );
        return;
      }
      case "clearAll": {
        const call = this.#call("clearAll");
        const clearMemory = () => {
          call.cleared = this.point();
          this.engine.clearAll();
        };
        this.#answers(call, () => {
          if (this.hosted) return this.persistence?.clearAll(clearMemory);
          clearMemory();
          return this.persister?.clearAll();
        });
        return;
      }
      case "supersede":
        this.supersededAt = this.point();
        if (this.hosted) this.persistence?.supersede();
        else this.persister?.supersede();
        return;
      case "ok":
      case "fail":
        this.turn++;
        return this.#settle(name === "ok");
      case "next":
        this.turn++;
        return timerDriver.advanceTimersToNextTimerAsync().then(flush);
    }
  }

  /** Settles one held call, which the run chooses. */
  async #settle(ok: boolean): Promise<void> {
    await flush();
    const at = this.choices.pick(this.held.length);
    const [target] = this.held.splice(at, 1);
    this.trace.push({ kind: "settle", ok, target: target?.op });
    this.events.push(`<${target?.op.kind ?? ""} ${target?.op.cacheId ?? ""}>`);
    target?.settle(ok);
    await flush();
  }

  /**
   * A replay: settles the held call made in the same place as the original
   * run's `index`-th opener or store call; false when there is none.
   */
  async settleAt(index: number, ok: boolean): Promise<boolean> {
    await flush();
    const op = this.ops.filter((o) => o.kind !== "import")[index];
    const at = this.held.findIndex((h) => h.op === op);
    const [target] = at < 0 ? [] : this.held.splice(at, 1);
    target?.settle(ok);
    await flush();
    return target !== undefined;
  }

  /** A replay: the chunk's import starts, and fails, before any call. */
  async prime(): Promise<void> {
    void this.persistence?.open("primer");
    await flush();
  }

  /**
   * Hosted: whether the chunk was seen to fail: its import settled, or its
   * deadline passed, and no persister exists.
   */
  importFailed(): boolean {
    const op = this.ops.find((o) => o.kind === "import");
    if (op === undefined || this.loaded()) return false;
    const now = timerDriver.getMockedSystemTime()?.getTime() ?? 0;
    return op.end !== undefined || now >= op.start.time + TIMEOUT_MS;
  }

  /**
   * The store log, every call's answer (its error, or pending, and how many
   * store and opener calls had settled when it came: round 5, R5-2) and each
   * cache's records at the end, as the replay compares them. Whether records
   * were left at an answer is not compared: within one turn it depends on
   * how many promise steps an answer takes, which the spec leaves open.
   */
  log(): string[] {
    const ops = this.ops
      .filter((o) => o.kind !== "import")
      .map(
        (o) =>
          `[${o.kind}${o.cacheId === undefined ? "" : ` ${o.cacheId}`} ${o.outcome} ${
            o.end === undefined ? "pending" : o.end.ok ? "ok" : "failed"
          }]`,
      );
    const calls = this.calls.map(
      (c) =>
        `${c.kind}${c.cacheId === undefined ? "" : ` ${c.cacheId}`} ${
          c.end === undefined
            ? "pending"
            : `${c.end.error === undefined ? "answered" : String(c.end.error)}@${c.end.settled}`
        }`,
    );
    const left = IDS.filter((id) => this.hasRecords(id));
    return [...ops, "|", ...calls, "| records", ...left];
  }
}

function planted(): Error {
  return Object.assign(new Error("planted failure"), { name: "UnknownError" });
}

async function flush(): Promise<void> {
  await timerDriver.advanceTimersByTimeAsync(0);
}

// ── the properties ──────────────────────────────────────────────────────

/** Whether this write could settle the removal by itself. A covers every page;
 * B invalidates all, which spans pages -250 through 250 with this grid. */
function coversRemoval(write: Op, removal: Call): boolean {
  const plan = write.plan;
  if (write.cacheId !== removal.cacheId || plan?.strict !== true) return false;
  const first = removal.cacheId === "A" ? -Infinity : -250;
  const last = removal.cacheId === "A" ? Infinity : 250;
  return plan.deletePages.some(
    ({ start, end }) => start <= first && end >= last,
  );
}

/** (o1)-(o3) of step 150. The legacy rules still check operations outside
 * this path and all other properties, including the clear barrier itself. */
function checkSupersede(
  run: Run,
  writes: Op[],
  reads: Op[],
  clears: Call[],
  removals: Call[],
  now: Point,
  final: boolean,
): Set<Call> {
  const covered = new Set<Call>();
  const supersede = run.supersededAt;
  if (supersede === undefined) return covered;

  const laterWrites = writes.filter((w) => w.start.seq > supersede.seq);
  for (const { plan, cacheId, start } of laterWrites) {
    if (
      plan === undefined ||
      !Object.hasOwn(plan, "putCache") ||
      plan.putCache !== undefined ||
      plan.putPages.length !== 0 ||
      !plan.strict
    ) {
      run.fail(
        "step 150 (o1): a non-deletion write after supersede",
        `${cacheId} at ${start.step}`,
      );
    }
  }
  for (const { cacheId, start } of reads) {
    if (start.seq > supersede.seq)
      run.fail(
        "step 150 (o1): a read after supersede",
        `${cacheId} at ${start.step}`,
      );
  }

  for (const removal of removals) {
    const { removed: made, end: answer } = removal;
    if (made === undefined || (answer?.seq ?? Infinity) < supersede.seq)
      continue;
    covered.add(removal);
    // D5 Z: if the hosted chunk failed there is no persister to delete.
    if (run.importFailed() && !removal.loadedAtEnd) continue;
    const carried = made.seq < supersede.seq;
    const stop = run.stops.get(removal.cacheId ?? "");
    // D3: a prior stop owned this removal's cleanup, which supersede releases.
    if (carried && (stop?.seq ?? Infinity) < supersede.seq) continue;
    // A transaction that was already durable when supersede was called is
    // sufficient, even if the promise had not reached the caller.
    if (
      carried &&
      writes.some(
        (w) =>
          coversRemoval(w, removal) &&
          w.start.seq > made.seq &&
          w.end?.ok === true &&
          w.end.seq < supersede.seq,
      )
    )
      continue;

    const at = carried ? supersede : made;
    const clear = clears.find((c) => {
      const start = c.cleared;
      if (start === undefined || (c.end?.seq ?? Infinity) <= at.seq)
        return false;
      // A pending barrier absorbs the removal, as does a clear in the same
      // turn before any deletion attempt starts.
      return (
        start.seq < at.seq ||
        (start.turn === at.turn &&
          !laterWrites.some(
            (w) => coversRemoval(w, removal) && w.start.seq < start.seq,
          ))
      );
    });
    const deleted = laterWrites.some(
      (w) =>
        w.start.seq > made.seq &&
        coversRemoval(w, removal) &&
        w.end?.ok === true &&
        w.end.seq < (answer?.seq ?? Infinity),
    );
    // Step 150 correction (decisions-resolved.md, "step 150 pre-review 1",
    // ifExists): an opening with `ifExists` after the removal that found no
    // database leaves nothing on disk to delete, so the removal is durable.
    const nothingStored = run.ops.some(
      (o) =>
        o.kind === "opener" &&
        o.ifExists &&
        o.outcome === "absent" &&
        o.start.seq > made.seq &&
        o.end !== undefined &&
        o.end.seq < (answer?.seq ?? Infinity),
    );
    const durable = deleted || nothingStored;
    const rule = carried ? "step 150 (o3)" : "step 150 (o2)";
    const detail = `removal ${removal.cacheId} at ${made.step}`;
    // decisions-resolved.md, "step 150 pre-review 1, revisiting (o2)/(o3)":
    // revised choice B gives each removal its own deadline, including when
    // a clearAll takes over its deletion.
    const deadline = made.time + TIMEOUT_MS;
    if (clear !== undefined) {
      if (
        answer !== undefined &&
        !durable &&
        answer.time < deadline &&
        answer.step < (clear.end?.step ?? Infinity)
      )
        run.fail(
          `${rule}: removal answered before its clearAll settled`,
          detail,
        );
      const latest = Math.min(deadline, clear.end?.time ?? Infinity);
      if (
        (answer?.time ?? (final ? Infinity : now.time)) > latest ||
        (clear.end !== undefined &&
          answer === undefined &&
          (final || now.step > clear.end.step))
      )
        run.fail(
          `${rule}: removal waited past its clearAll or deadline`,
          detail,
        );
      continue;
    }
    // Step 150 correction (reviews/step-150/test-claims-check.md, claim 3): a
    // clearAll called after the removal also takes its deletion over
    // (§4.10.1, §4.10.6 (j)), when it settled no later than the answer.
    const tookOver =
      answer !== undefined &&
      clears.some(
        (c) =>
          c.cleared !== undefined &&
          c.cleared.seq > at.seq &&
          c.cleared.seq < answer.seq &&
          c.end !== undefined &&
          c.end.step <= answer.step,
      );
    if (answer !== undefined && !durable && !tookOver && answer.time < deadline)
      run.fail(
        `${rule}: removal answered without a successful deletion before its deadline`,
        detail,
      );
    if ((answer?.time ?? (final ? Infinity : now.time)) > deadline)
      run.fail(`${rule}: removal waited past its deadline`, detail);
  }
  return covered;
}

/** Checks every property on what the run has observed so far. */
function check(run: Run, final: boolean): void {
  const now = run.point();
  const T = TIMEOUT_MS;
  const writes = run.ops.filter((o) => o.kind === "write");
  const reads = run.ops.filter((o) => o.kind === "read");
  const openers = run.ops.filter((o) => o.kind === "opener");
  const storeClears = run.ops.filter((o) => o.kind === "clearAll");
  const clears = run.calls.filter((c) => c.kind === "clearAll");
  const removals = run.calls.filter((c) => c.kind === "removal");
  const superseded = checkSupersede(
    run,
    writes,
    reads,
    clears,
    removals,
    now,
    final,
  );
  const afterSupersede = (op: Op) =>
    op.start.seq > (run.supersededAt?.seq ?? Infinity);
  const openOf = (id: string) =>
    run.calls.find((c) => c.kind === "open" && c.cacheId === id);
  const stopOf = (id: string) => run.stops.get(id);
  const stoppedAt = (id: string, seq: number) =>
    (stopOf(id)?.seq ?? Infinity) < seq;
  const runningAt = (id: string, seq: number) =>
    (openOf(id)?.end?.seq ?? Infinity) < seq && !stoppedAt(id, seq);
  /** Stopped while its open() was pending: a stop that ended the load. */
  const loadStop = (id: string) => {
    const stop = stopOf(id);
    const open = openOf(id)?.end;
    return stop !== undefined && (open === undefined || stop.seq < open.seq);
  };
  /**
   * Stopped by a failed opening of the store, with none open: an opening
   * that rejected, threw or found no database, settled earlier in the same
   * event. A clear's or cleanup's opening that found no database fails
   * nothing (a load or a flush then opens one).
   */
  const openingStop = (id: string) => {
    const stop = stopOf(id);
    return (
      stop !== undefined &&
      !storeOpenAt(stop.seq) &&
      openers.some(
        (o) =>
          o.end !== undefined &&
          !o.end.ok &&
          !(o.outcome === "absent" && o.ifExists) &&
          o.end.seq < stop.seq &&
          o.end.step === stop.step,
      )
    );
  };
  const removalsOf = (id: string) => removals.filter((r) => r.cacheId === id);
  /** When a removal was made: its op may make it after an await. */
  const made = (r: Call) => (r.removed ?? r.start).seq;
  /** A removal made but neither answered nor made durable by this point. */
  const pendingAt = (r: Call, at: Point): boolean => {
    if (r.removed === undefined) return false;
    const m = r.removed.seq;
    const madeDurable = (o: Op) =>
      o.end?.ok === true && m < o.end.seq && o.end.seq < at.seq;
    return (
      m < at.seq &&
      (r.end?.seq ?? Infinity) > at.seq &&
      !writes.some(
        (w) => w.cacheId === r.cacheId && w.start.seq > m && madeDurable(w),
      ) &&
      !storeClears.some(madeDurable) &&
      !clears.some((c) => {
        const opening = emptied(c);
        const end = opening?.end?.seq ?? Infinity;
        return opening?.outcome === "absent" && m < end && end < at.seq;
      })
    );
  };
  const pendingAtStop = (id: string): boolean => {
    const stop = stopOf(id);
    return stop !== undefined && removalsOf(id).some((r) => pendingAt(r, stop));
  };
  const storeOpenAt = (seq: number) =>
    openers.some((o) => o.end?.ok === true && o.end.seq < seq);
  /**
   * An opening was in flight at `at`: one that settled in the same event
   * counts, since the code sees it settle a few microtasks after the run.
   */
  const openerPendingAt = (at: Point) =>
    openers.some(
      (o) =>
        o.start.seq < at.seq &&
        (o.end === undefined || o.end.seq > at.seq || o.end.step === at.step),
    );
  /** The first call of the barrier `c` joined (calls overlapping it). */
  const barrierStart = (c: Call): Point => {
    let start = c.start;
    for (const other of clears) {
      if (
        other.start.seq < start.seq &&
        (other.end === undefined || other.end.seq > c.start.seq)
      ) {
        start = other.start;
      }
    }
    return start;
  };
  const clearPendingAtStop = (stop: Point): boolean =>
    clears.some(
      (c) =>
        c.start.seq < stop.seq &&
        (c.end === undefined ? run.loaded() : c.loadedAtEnd) &&
        (emptied(c)?.end?.seq ?? c.end?.seq ?? Infinity) > stop.seq,
    );
  const queuedAtStop = (id: string, stop: Point): boolean =>
    pendingAtStop(id) && !clearPendingAtStop(stop);
  /**
   * The cleanup of `id` was queued before the barrier starting at `bs`: its
   * cache stopped before it, and the stop queued it (an ordinary stop or
   * one with a pending removal and no pending clearAll), or a removal
   * between the stop and `bs` did. It runs ahead of the clear, so a removal
   * of the cache waits for it (§4.10.6 (i), (l)).
   */
  const queuedBefore = (id: string, bs: number): boolean => {
    const stop = stopOf(id);
    return (
      stop !== undefined &&
      stop.seq < bs &&
      (!deferredStop(id) ||
        queuedAtStop(id, stop) ||
        removalsOf(id).some((x) => made(x) > stop.seq && made(x) < bs))
    );
  };
  /**
   * The store.clearAll that emptied the disk for `c`, or the opening that
   * found no database, so nothing to clear (§4.10.6 clearAll), if one did.
   * The clear's own opening is the last one with `ifExists` that settled in
   * its barrier; with none, it shared a load's opening.
   */
  const emptied = (c: Call) => {
    if (c.end === undefined) return undefined;
    const end = c.end.seq;
    const within = (k: Op) =>
      k.start.seq > barrierStart(c).seq &&
      k.end !== undefined &&
      k.end.seq < end;
    const cleared = storeClears.find((k) => within(k) && k.end?.ok === true);
    if (cleared !== undefined) return cleared;
    const settled = openers
      .filter(within)
      .sort((a, b) => (a.end?.seq ?? 0) - (b.end?.seq ?? 0));
    const own = settled.filter((o) => o.ifExists);
    const opening = own.length > 0 ? own.at(-1) : settled.at(-1);
    return opening?.outcome === "absent" ? opening : undefined;
  };
  const cleared = (c: Call) => emptied(c) !== undefined;
  const failedClear = (c: Call) => c.end !== undefined && !cleared(c);
  const name = (op: Op) => `${op.kind} ${op.cacheId ?? ""} at ${op.start.step}`;
  /**
   * §4.10.6 Stopping (113 A and 157 B): a load stop, a failed opening,
   * or another stop with no store open and no removal pending defers
   * cleanup. A failed clear or supersede does not create a deferral.
   */
  const deferredStop = (id: string): boolean => {
    if (loadStop(id) || openingStop(id)) return true;
    const stop = stopOf(id);
    return (
      stop !== undefined &&
      !storeOpenAt(stop.seq) &&
      !pendingAtStop(id) &&
      stop.seq < (run.supersededAt?.seq ?? Infinity) &&
      !clears.some((c) => failedClear(c) && barrierStart(c).seq < stop.seq)
    );
  };
  /**
   * The cleanup of `id` was still deferred at the barrier starting at `bs`:
   * a stop that deferred it came before it, and no removal and no other
   * clearAll since (that clearAll's engine clear took the deferral, and the
   * clear, failed or not, was the cache's deletion), nor a clearAll pending
   * at the stop or failed before it (the stop then had no cleanup).
   */
  const deferredAt = (id: string, bs: number): boolean => {
    const stop = stopOf(id);
    return (
      stop !== undefined &&
      stop.seq < bs &&
      deferredStop(id) &&
      !queuedAtStop(id, stop) &&
      !removalsOf(id).some((x) => made(x) > stop.seq && made(x) < bs) &&
      !clears.some(
        (k) =>
          k.start.seq < bs &&
          (k.start.seq > stop.seq ||
            (k.end?.seq ?? Infinity) > stop.seq ||
            failedClear(k)),
      )
    );
  };
  /**
   * The clearAll whose barrier starts at `bs` owns the removal `r` (§4.10.6
   * (l), Success): it was made during the barrier on a running cache, even
   * one that stops meanwhile (round 5, R5-1), on a cache that stopped during
   * the barrier, or on one whose cleanup was still deferred at its start
   * (pre-review 3). The clear is then the cache's deletion and settles it.
   * Not a cache stopped after a failed clearAll: that stop has no cleanup,
   * and its removals wait for nothing (§4.10.6 clearAll, Failure).
   */
  const ownedBy = (r: Call, bs: number): boolean => {
    const id = r.cacheId as string;
    const stop = stopOf(id);
    const afterFailedClear =
      stop !== undefined &&
      clears.some((k) => failedClear(k) && (k.end?.seq ?? Infinity) < stop.seq);
    return (
      made(r) > bs &&
      (runningAt(id, made(r)) ||
        ((stop?.seq ?? -1) > bs && !afterFailedClear) ||
        deferredAt(id, bs))
    );
  };

  for (const c of clears) {
    for (const r of reads) {
      const open = openOf(r.cacheId as string);
      if (open !== undefined && open.start.seq > c.start.seq) {
        run.fail(
          "§4.10.5 rule 3 (step 152): a load for an open after a clearAll",
          name(r),
        );
      }
    }
    const bs = barrierStart(c);
    // The barrier ends when the disk was emptied, or when the call answered.
    const end = emptied(c)?.end?.seq ?? c.end?.seq ?? Infinity;
    // (i) and (l) are the persister's barrier; a clearAll after the hosting's
    // chunk failed has none (§4.10.8), and is checked below.
    const barrier = c.end === undefined ? run.loaded() : c.loadedAtEnd;
    // (i): no write between a clearAll() call and its settling, except the
    // attempt running at the call and the cleanups queued before it.
    for (const w of writes) {
      if (!barrier || w.start.seq <= c.start.seq || w.start.seq >= end)
        continue;
      const id = w.cacheId as string;
      const runningAttempt =
        (runningAt(id, bs.seq) ||
          (afterSupersede(w) &&
            removals.some(
              (r) =>
                superseded.has(r) && made(r) < bs.seq && coversRemoval(w, r),
            ))) &&
        openerPendingAt(bs) &&
        writes.find((x) => x.cacheId === id && x.start.seq > bs.seq) === w;
      if (!queuedBefore(id, bs.seq) && !runningAttempt) {
        run.fail(
          "§4.10.6 (i): a write during a clearAll barrier",
          `${name(w)}, clearAll at ${c.start.step}`,
        );
      }
    }
    for (const r of reads) {
      if (barrier && r.start.seq > c.start.seq && r.start.seq < end) {
        run.fail(
          "§4.10.6 (i), (h2): a read during a clearAll barrier",
          name(r),
        );
      }
    }
    // (l): a removal during the barrier is durable when the job settles,
    // within timeoutMs of the call.
    for (const r of removals) {
      if (!barrier || made(r) <= c.start.seq || made(r) >= end) continue;
      const id = r.cacheId as string;
      // On success with no write of its own; a cleanup queued before the
      // call is not its own.
      const before = queuedBefore(id, bs.seq);
      // Step 150 correction (reviews/step-150/test-claims-check.md, claim 4):
      // a deletion owed to a removal made after this barrier ended is not
      // this removal's own.
      const own = stoppedAt(id, made(r))
        ? writes.find(
            (w) =>
              w.cacheId === id &&
              w.start.seq > made(r) &&
              !(
                afterSupersede(w) &&
                removals.some(
                  (x) =>
                    x.cacheId === id &&
                    made(x) >= end &&
                    made(x) < w.start.seq &&
                    coversRemoval(w, x),
                )
              ),
          )
        : undefined;
      if (cleared(c) && own !== undefined && !before) {
        run.fail(
          "§4.10.6 (l): a removal during the barrier wrote a cleanup of its own",
          `${name(own)}, removal ${id} at ${r.start.step}`,
        );
      }
      // A removal the clearAll owns answers no earlier than it (ownedBy).
      if (
        r.end !== undefined &&
        ownedBy(r, bs.seq) &&
        (c.end === undefined || r.end.step < c.end.step)
      ) {
        run.fail(
          "§4.10.6 (l): a removal during the barrier answered before it settled",
          `removal ${id} at ${r.start.step}`,
        );
      }
      const at = r.end?.time ?? now.time;
      if (!run.hosted && at > bs.time + T) {
        run.fail(
          "§4.10.6 (l): a removal during the barrier answered after timeoutMs",
          `removal ${id} at ${r.start.step}`,
        );
      }
    }
    // (n): after a failed clearAll nothing is written or read again.
    if (failedClear(c) && c.loadedAtEnd) {
      for (const o of [...writes, ...reads]) {
        if (o.start.seq > end && !(o.kind === "write" && afterSupersede(o))) {
          run.fail(
            "§4.10.6 (n): a store call after a failed clearAll",
            `${name(o)}, clearAll at ${c.start.step}`,
          );
        }
      }
    }
    // N59 amendment for user decision 123 A, §4.10.6 Failures: the clear is
    // the cleanup of every cache whose cleanup was deferred at the call.
    for (const w of writes) {
      if (w.start.seq <= c.start.seq || afterSupersede(w)) continue;
      const id = w.cacheId as string;
      const open = openOf(id);
      if (
        open !== undefined &&
        open.start.seq < c.start.seq &&
        stoppedAt(id, w.start.seq) &&
        loadStop(id) &&
        // In arrival order: the hosting holds a removal for the chunk and
        // runs it, and its cleanup, before a later clearAll (§4.10.8).
        !removalsOf(id).some(
          (r) => r.start.seq > open.start.seq && r.start.seq < c.start.seq,
        )
      ) {
        run.fail(
          "N59 (123 A), §4.10.6 Failures: a cleanup of a cache the clearAll's clear removed",
          `${name(w)}, clearAll at ${c.start.step}`,
        );
      }
    }
    // §4.10.6 clearAll: it resolves once the disk is empty, or its job failed.
    if (c.end?.records && !failedClear(c)) {
      run.fail(
        "§4.10.6 clearAll: answered with records left after its clear",
        `clearAll at ${c.start.step}`,
      );
    }
    // §4.10.6 clearAll (the job opens the store), §4.10.8: a clear that
    // failed tried to open the store when none was open or opening (R3-3).
    if (
      failedClear(c) &&
      !storeOpenAt(bs.seq) &&
      !openerPendingAt(bs) &&
      !openers.some((o) => o.start.seq > bs.seq && o.start.seq < end)
    ) {
      run.fail(
        "§4.10.6 clearAll: failed without opening the store",
        `clearAll at ${c.start.step}`,
      );
    }
  }

  // §4.10.6 Failures, N59: one cleanup at most; a whole-store clear started
  // after the stop was its cleanup.
  for (const w of writes) {
    if (afterSupersede(w)) continue;
    const id = w.cacheId as string;
    const stop = stopOf(id);
    if (stop === undefined || stop.seq > w.start.seq) continue;
    const again = writes.find(
      (x) =>
        x.cacheId === id && x.start.seq > stop.seq && x.start.seq < w.start.seq,
    );
    const open = openOf(id)?.start.seq ?? Infinity;
    // A store clear of a clearAll called after the cache opened; one an
    // older clearAll, still pending, may own does not count.
    const cleared = storeClears.find(
      (k) =>
        k.start.seq > stop.seq &&
        k.start.seq < w.start.seq &&
        clears.some((c) => c.start.seq > open && c.start.seq < k.start.seq) &&
        !clears.some(
          (c) => c.start.seq < open && (c.end?.seq ?? Infinity) > k.start.seq,
        ),
    );
    if (again !== undefined || cleared !== undefined) {
      run.fail(
        "§4.10.6 Failures, N59: a cache's records deleted twice",
        `${name(w)} after ${name((again ?? cleared) as Op)}`,
      );
    }
  }

  // R9-1: a fresh opening's failure belongs to the first eligible cleanup
  // in writer order. A second cache cannot use the same failure to answer.
  const cleanupOpenFailures = new Map<string, number>();
  for (const o of openers) {
    if (o.unloaded || o.end?.ok !== false) continue;
    const failedAt = o.end.seq;
    let owner: { id: string; due: Point } | undefined;
    for (const id of IDS) {
      const stop = stopOf(id);
      if (
        stop === undefined ||
        stop.seq >= failedAt ||
        cleanupOpenFailures.has(id)
      )
        continue;
      const ownRemovals = removalsOf(id);
      const first = ownRemovals.find(
        (r) => made(r) < failedAt && deferredAt(id, made(r)),
      );
      const due = queuedAtStop(id, stop)
        ? stop
        : (first?.removed ?? first?.start);
      if (
        due === undefined ||
        o.start.time >= due.time + T ||
        ownRemovals.some(
          (r) =>
            (pendingAt(r, stop) || made(r) >= due.seq) &&
            (r.end?.seq ?? Infinity) < failedAt,
        )
      )
        continue;
      if (owner === undefined || due.seq < owner.due.seq) owner = { id, due };
    }
    if (owner !== undefined) cleanupOpenFailures.set(owner.id, failedAt);
  }
  const cleanupOpeningFailed = (id: string, before: number): boolean => {
    if ((cleanupOpenFailures.get(id) ?? Infinity) < before) return true;
    // Without a persister, concurrent cleanups share a store opening
    // (§4.10.8). An op held for the chunk can start its cleanup before
    // the hosting delivers the stop report.
    const first = removalsOf(id).find((r) => r.removed !== undefined);
    const stop = stopOf(id);
    return (
      first !== undefined &&
      stop !== undefined &&
      openers.some(
        (o) =>
          o.unloaded &&
          o.end?.ok === false &&
          o.start.seq < (first.end?.seq ?? Infinity) &&
          (Math.max(made(first), stop.seq) < o.end.seq ||
            o.end.step === (first.removed ?? first.start).step) &&
          o.end.seq < before,
      )
    );
  };

  // N58, §4.10.6 Durability: a removal answers once its records are gone,
  // or once a failure the spec names released it. Under #157 B, Stopping,
  // a stop with no store open still defers cleanup to the first removal.
  const accepted: Call[] = [];
  for (const r of removals) {
    const a = r.end;
    if (a === undefined || !a.records || superseded.has(r)) continue;
    const id = r.cacheId as string;
    const stop = stopOf(id);
    const stopped = stoppedAt(id, a.seq);
    const last = writes
      .filter((w) => w.cacheId === id && w.start.seq < a.seq)
      .at(-1);
    const abandoned = (op: Op) =>
      (op.end === undefined || op.end.seq > a.seq) &&
      a.time - op.start.time >= T;
    // §4.10.6 Failures: its cleanup failed, or the job's write did.
    const writeFailed =
      stopped &&
      last !== undefined &&
      ((last.end !== undefined && !last.end.ok && last.end.seq < a.seq) ||
        abandoned(last));
    // §4.10.6 Open, Stopping: the cleanup's own opening failed after
    // the stop, or an opening hung past the deadline.
    // Not while a persister's clearAll that owns the removal (ownedBy), or
    // one its cache stopped during, is pending at the answer: the clear is
    // the cache's deletion and settles the removal (§4.10.6 (l), Success;
    // round 5, R5-1; pre-review 3). A cleanup queued before the call runs
    // ahead of the clear, and a removal of the stopped cache waits for it
    // instead.
    const clearPending = clears.some((c) => {
      const bs = barrierStart(c).seq;
      return (
        c.start.seq < a.seq &&
        (c.end === undefined ? run.loaded() : c.loadedAtEnd) &&
        (c.end?.step ?? Infinity) > a.step &&
        (ownedBy(r, bs) || (stop?.seq ?? -1) > bs)
      );
    });
    const openFailed =
      !clearPending &&
      stopped &&
      stop !== undefined &&
      !storeOpenAt(Math.min(a.seq, stop.seq)) &&
      (cleanupOpeningFailed(id, a.seq) ||
        openers.some((o) => o.start.seq < a.seq && abandoned(o)));
    // N61, §4.10.6 The writer: its cleanup's deadline passed while a store
    // call or an opening still held the writer or the store.
    const due = [
      stop?.time ?? Infinity,
      ...removalsOf(id)
        .filter((x) => stop !== undefined && made(x) > stop.seq)
        .map((x) => (x.removed ?? x.start).time),
    ];
    const blocked =
      stopped &&
      due.some((t) => a.time - t >= T) &&
      run.ops.some(
        (o) =>
          o.kind !== "read" &&
          o.kind !== "import" &&
          o.start.seq < a.seq &&
          (o.end === undefined || o.end.seq > a.seq),
      );
    // §4.10.6 clearAll, Failure; §4.10.8: a failed clear was its deletion.
    const open = openOf(id);
    const clearFailed = clears.some((c) => {
      // By the event of the answer: the code sees the clear fail a few
      // microtasks before the run sees the call answer.
      if (!failedClear(c) || (c.end?.step ?? Infinity) > a.step) return false;
      const bs = barrierStart(c);
      const cEnd = c.end?.seq ?? Infinity;
      if (cEnd < made(r)) {
        return (open !== undefined && open.start.seq < cEnd) || c.loadedAtEnd;
      }
      return made(r) >= bs.seq || !stoppedAt(id, made(r));
    });
    // §4.10.6 Failures, one cleanup at most: an earlier removal waited
    // for the cleanup and it left the records. Under #156 A1, a removal
    // already pending at the stop waits for that same cleanup.
    const spent = accepted.some(
      (x) =>
        x.cacheId === id &&
        (stoppedAt(id, made(x)) ||
          (stop !== undefined && pendingAt(x, stop))) &&
        (x.end?.seq ?? Infinity) < made(r),
    );
    if (writeFailed || openFailed || clearFailed || blocked) {
      accepted.push(r);
    }
    if (!writeFailed && !openFailed && !clearFailed && !blocked && !spent) {
      run.fail(
        "N58, §4.10.6 Durability: a removal answered with its records left",
        `removal ${id} at ${r.start.step}`,
      );
    }

    // #164 A, §4.10.6 Stopping: a cleanup still queued or running when
    // its deadline passes during an opening must delete at that opening.
    if (!final || !stopped || stop === undefined || !(blocked || openFailed))
      continue;
    const cleanupDue =
      pendingAt(r, stop) && queuedAtStop(id, stop)
        ? stop
        : deferredAt(id, made(r))
          ? (r.removed ?? r.start)
          : undefined;
    if (cleanupDue === undefined || a.time < cleanupDue.time + T) continue;
    for (const o of openers) {
      const end = o.end;
      if (
        o.unloaded ||
        end?.ok !== true ||
        o.start.seq >= a.seq ||
        o.start.time >= cleanupDue.time + T ||
        end.seq <= a.seq ||
        end.seq >= (run.supersededAt?.seq ?? Infinity) ||
        (!blocked && !abandoned(o))
      )
        continue;
      const startedAtOpening = (op: Op) =>
        op.start.seq > end.seq && op.start.step === end.step;
      if (
        !storeClears.some(startedAtOpening) &&
        !writes.some(
          (w) =>
            startedAtOpening(w) &&
            w.cacheId === id &&
            w.plan?.strict === true &&
            w.plan.deletePages.some(
              ({ start, end }) => start === -Infinity && end === Infinity,
            ),
        )
      ) {
        run.fail(
          "#164 A: an opening that resolved after a deletion's deadline ran no cleanup",
          `removal ${id} at ${r.start.step}, opening resolved at ${end.step}`,
        );
      }
    }
  }

  // #131 A and #156 A1: a removal pending at the stop waits for the cleanup.
  // One answered at or after supersede() is checked by checkSupersede:
  // supersede drops that cleanup and answers it (step 150 D3; R8-4).
  for (const r of removals) {
    const id = r.cacheId as string;
    const stop = stopOf(id);
    if (
      stop === undefined ||
      !pendingAt(r, stop) ||
      clearPendingAtStop(stop) ||
      superseded.has(r)
    )
      continue;
    run.reached131 = true;

    const a = r.end;
    if (a === undefined) continue;
    const settledAfterStop = (o: Op) =>
      o.start.seq > stop.seq && (o.end?.seq ?? Infinity) < a.seq;
    if (
      !clears.some(
        (c) =>
          failedClear(c) &&
          barrierStart(c).seq < stop.seq &&
          (c.end?.seq ?? Infinity) < a.seq,
      ) &&
      !writes.some((w) => w.cacheId === id && settledAfterStop(w)) &&
      // R7-1: only the hosting's clear after a chunk failure can stand in
      // for this cleanup. A later persister clear leaves it queued.
      !storeClears.some((k) => k.unloaded && settledAfterStop(k)) &&
      !cleanupOpeningFailed(id, a.seq) &&
      a.time - stop.time < T
    ) {
      run.fail(
        "131 A: a removal pending at its cache's stop waits for the cleanup",
        `removal ${id} at ${r.start.step}`,
      );
    }
  }

  // §4.10.6 Failures, §4.10.8 (user decision 113 A): a deferred cleanup
  // opens a store that exists when none is open or opening (round 3, R3-3).
  for (const r of removals) {
    const id = r.cacheId as string;
    const stop = stopOf(id);
    const open = openOf(id);
    if (
      r.end === undefined ||
      stop === undefined ||
      open === undefined ||
      superseded.has(r)
    )
      continue;
    const m = made(r);
    // A clearAll since the load's open, or since a running cache's stop.
    const since = loadStop(id) ? open.start.seq : stop.seq;
    const deferredAt =
      deferredStop(id) &&
      !queuedAtStop(id, stop) &&
      stop.seq < m &&
      !removalsOf(id).some((x) => made(x) > stop.seq && made(x) < m) &&
      !clears.some(
        (c) =>
          c.start.seq < m &&
          (c.start.seq > since ||
            failedClear(c) ||
            // The persister's clear that succeeded after the cache stopped
            // during its barrier was its cleanup (§4.10.6 Success, R3-2).
            (c.loadedAtEnd &&
              cleared(c) &&
              barrierStart(c).seq < stop.seq &&
              (emptied(c)?.end?.seq ?? -1) > stop.seq)),
      );
    const end = r.end.seq;
    if (
      deferredAt &&
      !storeOpenAt(m) &&
      !openerPendingAt(r.removed ?? r.start) &&
      !openers.some((o) => o.start.seq > m && o.start.seq < end)
    ) {
      run.fail(
        "§4.10.6 Failures (113 A): a deferred cleanup opened no store",
        `removal ${id} at ${r.start.step}`,
      );
    }
  }

  // N61, §4.10.6 Durability, §4.10.8: every call answers by its deadline.
  for (const c of run.calls) {
    const limit =
      c.kind === "open"
        ? T
        : c.kind === "removal"
          ? (run.hosted ? 3 : 2) * T
          : (run.hosted ? 2 : 1) * T;
    const at = c.end?.time ?? (final ? Infinity : now.time);
    if (at > c.start.time + limit) {
      run.fail(
        "N61, §4.10.6 Durability, §4.10.8: a call answered after its deadline",
        `${c.kind} ${c.cacheId ?? ""} at ${c.start.step}`,
      );
    }
  }

  // §4.10.8 (security lane 3, S3.2): an opening that resolves late still
  // runs its deletion.
  if (final) {
    for (const o of openers) {
      if (!o.unloaded || o.end?.ok !== true) continue;
      const end = o.end.seq;
      // A dropped cleanup may leave only the opener. A whole-store clear
      // pending at that opening still owes its deletion, even if it times out.
      if (
        run.supersededAt !== undefined &&
        run.supersededAt.seq < end &&
        !clears.some(
          (c) =>
            c.start.seq < o.start.seq &&
            (c.end?.seq ?? Infinity) > o.start.seq &&
            // Step 150 correction (reviews/step-150/test-claims-check.md,
            // claim 5): the clear owes its deletion only while its own
            // opening has not settled; its one attempt is over once an
            // opening it could have used has settled.
            !openers.some(
              (p) =>
                p !== o &&
                p.unloaded &&
                p.end !== undefined &&
                p.end.seq > c.start.seq &&
                p.end.seq < o.start.seq,
            ),
        )
      )
        continue;
      if (
        !run.ops.some(
          (x) =>
            (x.kind === "write" || x.kind === "clearAll") && x.start.seq > end,
        )
      ) {
        run.fail(
          "§4.10.8 (S3.2): an opening that resolved ran no deletion",
          name(o),
        );
      }
    }

    // #164 A, §4.10.6 clearAll, Failure: a clear that expires during an
    // opening clears when the store opens, unless a pending clear takes over.
    for (const c of clears) {
      const answer = c.end;
      const deadline = barrierStart(c).time + T;
      if (
        answer === undefined ||
        !c.loadedAtEnd ||
        !failedClear(c) ||
        answer.time < deadline
      )
        continue;
      for (const o of openers) {
        const end = o.end;
        if (
          o.unloaded ||
          end?.ok !== true ||
          o.start.seq >= answer.seq ||
          o.start.time >= deadline ||
          end.seq <= answer.seq ||
          clears.some(
            (later) =>
              later.start.seq < end.seq &&
              (later.end?.seq ?? Infinity) > end.seq,
          )
        )
          continue;
        if (
          !storeClears.some(
            (k) => k.start.seq > end.seq && k.start.step === end.step,
          )
        ) {
          run.fail(
            "#164 A: an opening that resolved after a deletion's deadline ran no clear",
            `clearAll at ${c.start.step}, opening resolved at ${end.step}`,
          );
        }
      }
    }
  }
}

// ── running the orders ──────────────────────────────────────────────────

interface Failure {
  rule: string;
  detail: string;
  events: string;
  prefix: string;
}

export interface Explored {
  orders: number;
  failures: {
    rule: string;
    detail: string;
    events: string;
    prefix: string;
  }[];
  /** Orders that reached the pending-removal case with no clear pending. */
  reached131: number;
}

/** Runs one order: its events up to `bound`, then time runs out. */
async function runOrder(
  hosted: boolean,
  prefix: readonly number[],
  bound: number,
  first: EventName,
  withSupersede: boolean,
): Promise<Run> {
  timerDriver.useFakeTimers({ now: 0 });
  const run = new Run(hosted, prefix, withSupersede);
  /** Notes the trace position at which the chunk's failure was first seen. */
  const seen = () => {
    if (run.hosted && run.failedAt === undefined && run.importFailed()) {
      run.failedAt = run.trace.length;
    }
  };
  try {
    let user = false;
    for (
      let events = 0;
      events < bound && run.violation === undefined;
      events++
    ) {
      let names = run.enabled();
      if (events === 0) names = names.filter((n) => n === first);
      else if (user) {
        // After a user call: the next one in the same turn, or not.
        const same = names.filter((n) => USER.has(n));
        const pick = run.choices.pick(1 + same.length);
        if (pick === 0) {
          run.turn++;
          await flush();
          run.trace.push({ kind: "turn" });
          seen();
          check(run, false);
          if (run.violation !== undefined) break;
          names = run.enabled();
        } else names = [same[pick - 1] as EventName];
      }
      const name = names[run.choices.pick(names.length)];
      if (name === undefined) break;
      if (USER.has(name)) run.trace.push({ kind: "user", name });
      else if (name === "next") run.trace.push({ kind: "next" });
      const settled = run.fire(name);
      if (settled !== undefined) await settled;
      seen();
      user = USER.has(name);
      check(run, false);
    }
    if (run.violation === undefined) {
      run.turn++;
      await flush();
      seen();
      check(run, false);
    }
    await timeRunsOut(run);
    seen();
    check(run, true);
  } finally {
    timerDriver.clearAllTimers();
    timerDriver.useRealTimers();
  }
  if (
    run.violation === undefined &&
    run.failedAt !== undefined &&
    // Eagerly failing the replay's chunk would start the cleanup of ops
    // that had been held until after supersede (D5 Z).
    !run.trace
      .slice(0, run.failedAt)
      .some((entry) => entry.kind === "user" && entry.name === "supersede")
  ) {
    await arrivalOrder(run, run.failedAt);
  }
  return run;
}

/**
 * Time runs out: every deadline passes; held calls never settle, and every
 * call made from now on succeeds.
 */
async function timeRunsOut(run: Run): Promise<void> {
  run.step++;
  run.events.push("(end)");
  run.choices.settled = true;
  for (let i = 0; i < 40 && timerDriver.getTimerCount() > 0; i++) {
    if (run.violation !== undefined) break;
    run.turn++;
    await timerDriver.advanceTimersToNextTimerAsync();
    check(run, false);
  }
  await flush();
}

/**
 * §4.10.8, arrival order (step 132, Codex gate round 4, R4-1): the calls
 * made while the chunk loaded take effect in the order they arrived, so an
 * order in which the import fails leaves what the same calls leave when
 * they come after the failure. The replay fails the chunk first, makes the
 * calls that waited for it in one turn, then repeats the rest of the run,
 * every opener and store call taking the outcome it had. The store log and
 * every call's answer (its error, and whether records were left) must be
 * the run's.
 */
async function arrivalOrder(run: Run, failedAt: number): Promise<void> {
  const outcomes = run.ops
    .filter((o) => o.kind !== "import")
    .map((o) => o.outcome);
  const original = run.ops.filter((o) => o.kind !== "import");
  timerDriver.useFakeTimers({ now: 0 });
  const replay = new Run(true, [], run.supersededAt !== undefined, outcomes);
  let lost: string | undefined;
  try {
    await replay.prime();
    for (const entry of run.trace.slice(0, failedAt)) {
      // A user call returns nothing: it runs in this turn.
      if (entry.kind === "user") void replay.fire(entry.name);
    }
    // The turn in which the failure ran the waiting calls.
    await flush();
    for (const entry of run.trace.slice(failedAt)) {
      // A user call returns nothing: it runs in this turn.
      if (entry.kind === "user") void replay.fire(entry.name);
      else if (entry.kind === "turn") await flush();
      else if (entry.kind === "next") {
        await timerDriver.advanceTimersToNextTimerAsync();
        await flush();
      } else if (entry.target?.kind === "import") {
        // The chunk settling after its deadline: it changes nothing.
        await flush();
        await flush();
      } else {
        const index = original.indexOf(entry.target as Op);
        if (!(await replay.settleAt(index, entry.ok))) {
          lost ??= `no held call to settle in the replay at ${index}`;
        }
      }
    }
    await flush();
    await timeRunsOut(replay);
  } finally {
    timerDriver.clearAllTimers();
    timerDriver.useRealTimers();
  }
  const got = run.log().join(" ");
  const want = replay.log().join(" ");
  if (lost !== undefined || got !== want) {
    run.fail(
      "§4.10.8 arrival order: an order with the chunk failing differs from its calls after the failure",
      `${got} ≠ replay ${want}${lost === undefined ? "" : ` (${lost})`} [${replay.events.join(" ")}]`,
    );
  }
}

/**
 * Runs every order of at most `bound` events that starts with `first`, with
 * every outcome of every call, once each.
 */
export async function explore(
  hosted: boolean,
  bound: number,
  first: EventName,
  withSupersede: boolean,
): Promise<Explored> {
  const result: Explored = { orders: 0, failures: [], reached131: 0 };
  let prefix: number[] | undefined = [];
  while (prefix !== undefined) {
    const run = await runOrder(hosted, prefix, bound, first, withSupersede);
    result.orders++;
    if (run.reached131) result.reached131++;
    if (run.violation !== undefined) {
      result.failures.push({
        ...run.violation,
        events: run.events.join(" "),
        prefix: run.choices.made.map((c) => c.pick).join(","),
      });
    }
    prefix = nextPrefix(run.choices.made);
  }
  return result;
}

/**
 * One entry per rule broken: how many orders broke it, and the shortest of
 * them with its choices (`runOrder` with them as `prefix` replays it).
 */
function byRule(
  failures: readonly Failure[],
): Record<string, { orders: number; shortest: string; choices: string }> {
  const out: Record<
    string,
    { orders: number; shortest: string; choices: string }
  > = {};
  for (const f of failures) {
    const seen = out[f.rule];
    const shortest = `${f.events} (${f.detail})`;
    if (seen === undefined) {
      out[f.rule] = { orders: 1, shortest, choices: f.prefix };
      continue;
    }
    seen.orders++;
    if (shortest.length < seen.shortest.length) {
      seen.shortest = shortest;
      seen.choices = f.prefix;
    }
  }
  return out;
}

// ── the tests ───────────────────────────────────────────────────────────

const env = (globalThis as { process?: { env: Record<string, string> } })
  .process?.env;
/**
 * Events per order: 3 in the normal suite (`bun run test`, and `bun run
 * ci`'s main Vitest run), 9,331 orders (4,577 persister, 4,754 hosted; step
 * 154), about 4.5 s for the six tests together in one full suite run at load
 * 6. TSCACHE_EVENT_ORDERS=5 runs every order that the round 1-3
 * reproductions fit (R3-2, the longest: openA, clearAll, openB, invB, fail):
 * 1,166,766 orders at round 4 (650,904 and 515,862); the hosted file has
 * more since round 5's third loader outcome. About 486 s for the two files
 * side by side, measured in `bun run ci` on the development machine (step
 * 143, 2026-11-26; 364 s and 512 s in step 132's rounds 5 and 6).
 * Those times are Vitest's. Since PR #197 `bun run ci` runs the six original
 * cases (persister and hosted, each from openA, openB and clearAll) at bound
 * 5 through run-orders-fast.ts, under Bun with its own timer driver instead
 * of Vitest's fake timers (scripts/ci.sh, run_orders; user decisions 135 and
 * 173). The two supersede-order files (step 150) run only in its main Vitest
 * run, at bound 3.
 */
const BOUND = Number(env?.TSCACHE_EVENT_ORDERS ?? 3);
/**
 * The timeout at bound 3 exactly, tscacheTestTimeout: 30 s provided by
 * vitest.config.ts, or the mutation run's own 60 s provided by
 * vitest.mutation.config.ts (`test.provide`; never from the shell). With
 * neither configuration it is undefined, and Vitest's default applies.
 * Below bound 3 the tests pass no timeout, as before step 154, so the
 * configured default applies: the user's exception covers bound 3 only.
 */
/** Shared post-exploration invariant check used by both Vitest and bound-5 Bun runs. */
export function checkExplored(
  hosted: boolean,
  first: EventName,
  supersede: boolean,
  result: Explored,
): {
  grouped: Record<
    string,
    { orders: number; shortest: string; choices: string }
  >;
  missing131: boolean;
} {
  const grouped = byRule(result.failures);
  const missing131 =
    !supersede && !hosted && first !== "clearAll" && result.reached131 <= 0;
  return { grouped, missing131 };
}

/** Declares one harness's order tests, one per first event. */
export function orderTests(
  hosted: boolean,
  { supersede = false }: { supersede?: boolean } = {},
): void {
  const orderTimeout = inject("tscacheTestTimeout");
  const firstEvents = ["openA", "openB", "clearAll"] as const;
  const starts = supersede
    ? [...firstEvents, "supersede" as const]
    : firstEvents;
  describe(`every order of up to ${BOUND} events`, () => {
    it.each(starts)(
      "starting with %s",
      async (first) => {
        const result = await explore(hosted, BOUND, first, supersede);
        const { grouped, missing131 } = checkExplored(
          hosted,
          first,
          supersede,
          result,
        );
        expect(grouped).toEqual({});
        // Decisions #131 A and #156 A1 reverse the old open131 pin, which
        // accepted an answer at the stop with the records left on disk.
        // The removal now waits for cleanup; the exploration must reach it.
        expect(missing131).toBe(false);
      },
      // Each test enumerates its orders on the CPU and waits on nothing else,
      // so its time grows with the machine's load and Vitest's default 5 s
      // was crossed under load. Measured in a full Vitest run (step 154,
      // docs/reviews/step-154.md), the slowest of the six, hosted
      // "starting with clearAll" (2,560 orders): 1.1 s in one full run at
      // load 6, 11.4 s and 15.0 s with a second full run beside it (load 34
      // and 68). 30 s is twice that worst case; it still catches a hang.
      // The 30 s comes from vitest.config.ts (orderTimeout); the mutation
      // run's configuration replaces it with its own 60 s. Only bound 3
      // gets it; a lower bound keeps the configured default. The two
      // supersede files (step 150, docs/reviews/step-150.md, Timeouts): slowest
      // 1.5 s alone and 3.6 s in a full suite at load 4 at bound 3, and 334 s
      // at bound 5 (hosted "starting with clearAll", four order files side by
      // side under the heavy-job lock), under the 900 s above.
      BOUND > 3 ? 900_000 : BOUND === 3 ? orderTimeout : undefined,
    );
  });
}
