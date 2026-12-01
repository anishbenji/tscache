// Standalone Bun worker for exhaustive persistence event-order checks at bound 5.
// Uses the exact `explore()` and `byRule()` invariants from `persist-orders.ts`,
// replacing `@sinonjs/fake-timers` per-order global patching with a deterministic
// fake-timer driver covering setTimeout, clearTimeout, and performance.now().
//
// Usage: bun packages/tscache/test/run-orders-fast.ts <persister|hosted> <openA|openB|clearAll> [bound]

import { installRestore } from "../src/engine/cache";
import { restore } from "../src/engine/restore";
import {
  byRule,
  type EventName,
  explore,
  type OrderTimerDriver,
  setOrderTimerDriver,
} from "./persist-orders";

installRestore(restore);
Reflect.deleteProperty(globalThis, "BroadcastChannel");

interface RuntimeGlobals {
  setImmediate?: (fn: () => void) => unknown;
  process?: {
    argv: string[];
    env: Record<string, string | undefined>;
    exit(code: number): never;
  };
}

const runtime = globalThis as unknown as RuntimeGlobals;
const rawProc = runtime.process;
const rawImmediate = runtime.setImmediate;

if (rawProc === undefined || rawImmediate === undefined) {
  throw new Error(
    "run-orders-fast.ts requires Bun/Node process and setImmediate",
  );
}
const proc = rawProc;
const scheduleImmediate = rawImmediate;

interface ScheduledTimer {
  id: number;
  at: number;
  fn: (...args: unknown[]) => void;
  args: unknown[];
}

let fakeNow = 0;
let nextId = 1;
const timers = new Map<number, ScheduledTimer>();

function drainMicrotasks(): Promise<void> {
  return new Promise<void>((resolve) => {
    scheduleImmediate(resolve);
  });
}

function nextDue(maxAt: number): ScheduledTimer | undefined {
  let best: ScheduledTimer | undefined;
  for (const t of timers.values()) {
    if (t.at > maxAt) continue;
    if (
      best === undefined ||
      t.at < best.at ||
      (t.at === best.at && t.id < best.id)
    ) {
      best = t;
    }
  }
  return best;
}

// clock-ok: lightweight fake-timer driver replacing @sinonjs/fake-timers for bound-5 enumeration
(globalThis as Record<string, unknown>).setTimeout = (
  fn: (...args: unknown[]) => void,
  ms = 0,
  ...args: unknown[]
): number => {
  const id = nextId++;
  const delay = Math.max(0, Number(ms) || 0);
  timers.set(id, { id, at: fakeNow + delay, fn, args });
  return id;
};

(globalThis as Record<string, unknown>).clearTimeout = (id: unknown): void => {
  if (typeof id === "number") timers.delete(id);
};

// clock-ok: deterministic fake clock for Persister / HostedPersistence deadlines
Object.defineProperty(performance, "now", {
  configurable: true,
  writable: true,
  value: (): number => fakeNow,
});

const fastDriver: OrderTimerDriver = {
  useFakeTimers(options?: { now?: number }): void {
    fakeNow = options?.now ?? 0;
    timers.clear();
  },
  useRealTimers(): void {
    timers.clear();
  },
  clearAllTimers(): void {
    timers.clear();
  },
  getMockedSystemTime(): Date {
    // clock-ok: returns deterministic fake clock value, never wall clock
    return new Date(fakeNow);
  },
  getTimerCount(): number {
    return timers.size;
  },
  async advanceTimersByTimeAsync(ms: number): Promise<void> {
    const target = fakeNow + ms;
    await drainMicrotasks();
    for (;;) {
      const due = nextDue(target);
      if (due === undefined) break;
      timers.delete(due.id);
      fakeNow = due.at;
      due.fn(...due.args);
      await drainMicrotasks();
    }
    fakeNow = target;
  },
  async advanceTimersToNextTimerAsync(): Promise<void> {
    const due = nextDue(Number.POSITIVE_INFINITY);
    if (due === undefined) {
      await drainMicrotasks();
      return;
    }
    timers.delete(due.id);
    fakeNow = due.at;
    due.fn(...due.args);
    await drainMicrotasks();
  },
};

setOrderTimerDriver(fastDriver);

const mode = proc.argv[2];
const rawFirst = proc.argv[3];
const bound = Number(proc.argv[4] ?? proc.env.TSCACHE_EVENT_ORDERS ?? 5);

function isStartEvent(value: string | undefined): value is EventName {
  return value === "openA" || value === "openB" || value === "clearAll";
}

if (
  (mode !== "persister" && mode !== "hosted") ||
  !isStartEvent(rawFirst) ||
  !Number.isInteger(bound) ||
  bound < 1
) {
  console.error(
    "usage: bun packages/tscache/test/run-orders-fast.ts <persister|hosted> <openA|openB|clearAll> [bound]",
  );
  proc.exit(2);
  throw new Error("unreachable");
}

const first: EventName = rawFirst;
const hosted = mode === "hosted";
const result = await explore(hosted, bound, first, false);
const grouped = byRule(result.failures);
const failedRules = Object.keys(grouped);
const missing131 = !hosted && first !== "clearAll" && result.reached131 <= 0;

const summary = {
  mode,
  first,
  bound,
  orders: result.orders,
  reached131: result.reached131,
  failedRules,
  missing131,
};

console.log(JSON.stringify(summary));

if (failedRules.length > 0) {
  console.error(JSON.stringify(grouped, null, 2));
  proc.exit(1);
}
if (missing131) {
  console.error(`expected reached131 > 0 for ${mode}/${first}`);
  proc.exit(1);
}
if (result.orders <= 0) {
  console.error(`expected orders > 0 for ${mode}/${first}`);
  proc.exit(1);
}
