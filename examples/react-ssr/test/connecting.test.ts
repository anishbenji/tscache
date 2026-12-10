import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { describe, expect, it, vi } from "vitest";
import { keepConnected, type Outcomes, untilPageGone } from "../src/connecting";

/** A promise and the functions that settle it. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Handler = (payload: unknown) => void;

/** A client whose events the test delivers. */
function stubClient(name: string) {
  const handlers = new Map<string, Set<Handler>>();
  const client = {
    name,
    on(event: string, fn: Handler) {
      const set = handlers.get(event) ?? new Set<Handler>();
      handlers.set(event, set);
      set.add(fn);
      return () => set.delete(fn);
    },
    dispose: vi.fn(async () => {}),
  };
  const emit = (event: keyof ClientEvents, payload: unknown) => {
    for (const fn of handlers.get(event) ?? []) fn(payload);
  };
  return {
    client: client as unknown as TscacheClient,
    emit,
    dispose: client.dispose,
  };
}

/** One client being prepared: its `live`, and how to settle the preparation. */
interface Preparing {
  client: TscacheClient;
  live: () => boolean;
  resolve(result: string): void;
  reject(error: unknown): void;
}

/**
 * A connection whose opens and preparations a test settles by hand, and
 * what it reports. Each preparation resolves to the result the test gives.
 */
function harness() {
  const opens: ReturnType<typeof deferred<TscacheClient>>[] = [];
  const preparing: Preparing[] = [];
  const seen: string[] = [];
  const on: Outcomes<string> = {
    connected: (result) => seen.push(`connected ${result}`),
    lost: (reason) => seen.push(`lost ${reason}`),
    failed: (error) => seen.push(`failed ${(error as Error).message}`),
  };
  const stop = keepConnected(
    () => {
      const open = deferred<TscacheClient>();
      opens.push(open);
      return open.promise;
    },
    (client, live) => {
      const { promise, resolve, reject } = deferred<string>();
      preparing.push({ client, live, resolve, reject });
      return promise;
    },
    on,
  );
  return { opens, preparing, seen, stop };
}

/**
 * Lets every settled promise's handlers run. `keepConnected` keeps its
 * promise chain to itself, so a test cannot await it; it cannot flake: the
 * handlers are microtasks of promises already settled, with no timer or I/O
 * between, and Node drains every microtask before it runs a setImmediate
 * callback.
 */
const settle = () => new Promise<void>((done) => setImmediate(done));

describe("keepConnected", () => {
  it("prepares a connected client and reports the result", async () => {
    const { opens, preparing, seen } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    expect(preparing.map((p) => p.client)).toEqual([first.client]);
    expect(preparing[0]?.live()).toBe(true);
    preparing[0]?.resolve("first");
    await settle();
    expect(seen).toEqual(["connected first"]);
  });

  it("hears a worker lost while preparing, drops its late result, and prepares the replacement", async () => {
    const { opens, preparing, seen } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    first.emit("workerLost", { reason: "crashed" });
    expect(preparing[0]?.live()).toBe(false);
    expect(opens).toHaveLength(2);
    const second = stubClient("second");
    opens[1]?.resolve(second.client);
    await settle();
    expect(preparing[1]?.live()).toBe(true);

    // The lost client's seeding failed but no longer fails its preparation,
    // so it resolves after the replacement connected: it must not replace it.
    preparing[1]?.resolve("second");
    await settle();
    preparing[0]?.resolve("first");
    await settle();
    expect(seen).toEqual(["lost crashed", "connected second"]);
  });

  it("says nothing of a lost client's failed preparation", async () => {
    const { opens, preparing, seen } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    // The port client rejects the pending call, then reports the loss.
    preparing[0]?.reject(new Error("port closed"));
    first.emit("workerLost", { reason: "port closed" });
    await settle();
    expect(seen).toEqual(["lost port closed"]);
    expect(first.dispose).not.toHaveBeenCalled();
  });

  it("reports a client that fails to connect, and connects no other", async () => {
    const { opens, preparing, seen } = harness();
    opens[0]?.reject(new Error("no worker"));
    await settle();
    expect(seen).toEqual(["failed no worker"]);
    expect(opens).toHaveLength(1);
    expect(preparing).toEqual([]);
  });

  it("reports a live client's failed preparation and disposes the client", async () => {
    const { opens, preparing, seen } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    preparing[0]?.reject(new Error("refused config"));
    await settle();
    expect(seen).toEqual(["failed refused config"]);
    expect(first.dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes a client that connects after stop, without preparing it", async () => {
    const { opens, preparing, seen, stop } = harness();
    stop();
    const late = stubClient("late");
    opens[0]?.resolve(late.client);
    await settle();
    expect(late.dispose).toHaveBeenCalledTimes(1);
    expect(preparing).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("says nothing of a connect that fails after stop", async () => {
    const { opens, seen, stop } = harness();
    stop();
    opens[0]?.reject(new Error("unmounted"));
    await settle();
    expect(seen).toEqual([]);
  });

  it("disposes the client on stop and drops what its preparation reports later", async () => {
    const { opens, preparing, seen, stop } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    stop();
    stop();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(preparing[0]?.live()).toBe(false);
    preparing[0]?.resolve("first");
    first.emit("workerLost", { reason: "closed" });
    await settle();
    expect(seen).toEqual([]);
    expect(opens).toHaveLength(1);
  });

  it("says nothing of a preparation that fails after stop", async () => {
    const { opens, preparing, seen, stop } = harness();
    const first = stubClient("first");
    opens[0]?.resolve(first.client);
    await settle();
    stop();
    preparing[0]?.reject(new Error("client disposed"));
    await settle();
    expect(seen).toEqual([]);
    expect(first.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("untilPageGone", () => {
  /** A `pagehide` event, `persisted` as given. */
  const pagehide = (persisted: boolean) =>
    Object.assign(new Event("pagehide"), { persisted });

  it("stops the connection when the page is hidden for good", async () => {
    // tscache disposes the client on this event: its pending hydrate rejects
    // with "client disposed" and no workerLost fires, so seedCache counts it
    // as not applied. The page must not report that client as connected.
    const page = new EventTarget();
    const { opens, preparing, seen, stop } = harness();
    untilPageGone(page, stop);
    opens[0]?.resolve(stubClient("first").client);
    await settle();
    page.dispatchEvent(pagehide(false));
    expect(preparing[0]?.live()).toBe(false);
    preparing[0]?.resolve("first");
    await settle();
    expect(seen).toEqual([]);
  });

  it("keeps it going when the page enters the back/forward cache", async () => {
    const page = new EventTarget();
    const { opens, preparing, seen, stop } = harness();
    untilPageGone(page, stop);
    opens[0]?.resolve(stubClient("first").client);
    await settle();
    page.dispatchEvent(pagehide(true));
    preparing[0]?.resolve("first");
    await settle();
    expect(seen).toEqual(["connected first"]);
  });

  it("stops listening when told to", () => {
    const page = new EventTarget();
    let stops = 0;
    const unlisten = untilPageGone(page, () => {
      stops += 1;
    });
    unlisten();
    page.dispatchEvent(pagehide(false));
    expect(stops).toBe(0);
  });
});
