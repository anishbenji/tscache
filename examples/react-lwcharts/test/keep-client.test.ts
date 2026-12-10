import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepClient } from "../src/keep-client";
import { log } from "../src/log";

// The page's log, recorded so a test can check what a failure reported.
vi.mock("../src/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/log")>()),
  log: vi.fn(),
}));

type Handler = (payload: unknown) => void;

/** A client whose events the test delivers. */
function stubClient() {
  const handlers = new Map<string, Set<Handler>>();
  const client = {
    mode: "shared",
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

/** A connect the test resolves or rejects. */
function heldConnect() {
  let resolve: (client: TscacheClient) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<TscacheClient>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("keepClient", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(log).mockClear();
  });

  it("attaches before the client is set, so a listener hears the startup authInvalid with no render", async () => {
    vi.useFakeTimers();
    const startup: ClientEvents["authInvalid"] = {
      error: { name: "AuthInvalidError", message: "refused" },
      context: { token: "at-0" },
    };
    const { client, emit } = stubClient();
    // As createClient does for a tab that connects while credentials are
    // invalid: the replay comes on a zero timer after it resolves.
    const connect = async () => {
      // clock-ok: a fake timer, standing in for createClient's own.
      setTimeout(() => emit("authInvalid", startup), 0);
      return client;
    };
    const steps: string[] = [];
    const heard: unknown[] = [];
    const stop = keepClient(
      connect,
      (c) => {
        steps.push("attach");
        return c.on("authInvalid", (event) => heard.push(event));
      },
      // Records only: React would render with the client later, and an
      // effect would run later still.
      (c) => steps.push(c === client ? "set client" : "set undefined"),
    );
    await vi.runAllTimersAsync();
    expect(steps).toEqual(["attach", "set client"]);
    expect(heard).toEqual([startup]);
    stop();
  });

  it("detaches the lost client before clearing it, while the replacement is still connecting", async () => {
    // Codex round 5, R5-3: until the detach, the auth hook would still
    // hold the lost client and could call its updateAuth.
    const first = stubClient();
    const second = stubClient();
    let connected: (client: TscacheClient) => void = () => {};
    const replacement = new Promise<TscacheClient>((resolve) => {
      connected = resolve;
    });
    const connect = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValueOnce(first.client)
      .mockReturnValueOnce(replacement);
    const name = (c: TscacheClient) => (c === first.client ? "1" : "2");
    const steps: string[] = [];
    const stop = keepClient(
      connect,
      (c) => {
        steps.push(`attach ${name(c)}`);
        return () => steps.push(`detach ${name(c)}`);
      },
      (c) =>
        steps.push(c === undefined ? "set undefined" : `set client ${name(c)}`),
    );
    await vi.waitFor(
      () => expect(steps).toEqual(["attach 1", "set client 1"]),
      { timeout: 4000, interval: 1 },
    );

    first.emit("workerLost", { reason: "crashed" });
    expect(steps).toEqual([
      "attach 1",
      "set client 1",
      "detach 1",
      "set undefined",
    ]);
    expect(connect).toHaveBeenCalledTimes(2);

    connected(second.client);
    await vi.waitFor(() => expect(steps).toHaveLength(6), {
      timeout: 4000,
      interval: 1,
    });
    expect(steps.slice(4)).toEqual(["attach 2", "set client 2"]);

    stop();
    expect(steps.slice(6)).toEqual(["detach 2"]);
  });

  it("disposes a client that connects after stop, without attaching or setting it", async () => {
    // Under StrictMode the first effect is stopped while its connect is
    // still pending.
    const { client, dispose } = stubClient();
    const held = heldConnect();
    const steps: string[] = [];
    const stop = keepClient(
      () => held.promise,
      () => {
        steps.push("attach");
        return () => steps.push("detach");
      },
      (c) => steps.push(c === undefined ? "set undefined" : "set client"),
    );
    stop();

    held.resolve(client);
    // keepClient's handler was registered first, so it has run by now.
    await held.promise;
    expect(dispose).toHaveBeenCalledOnce();
    expect(steps).toEqual([]);
  });

  it("detaches the lost client once when stopped while the replacement connects, and disposes the late one", async () => {
    const first = stubClient();
    const second = stubClient();
    const held = heldConnect();
    const connect = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValueOnce(first.client)
      .mockReturnValueOnce(held.promise);
    const name = (c: TscacheClient) => (c === first.client ? "1" : "2");
    const steps: string[] = [];
    const stop = keepClient(
      connect,
      (c) => {
        steps.push(`attach ${name(c)}`);
        return () => steps.push(`detach ${name(c)}`);
      },
      (c) =>
        steps.push(c === undefined ? "set undefined" : `set client ${name(c)}`),
    );
    await connect.mock.results[0]?.value;
    expect(steps).toEqual(["attach 1", "set client 1"]);

    first.emit("workerLost", { reason: "crashed" });
    expect(connect).toHaveBeenCalledTimes(2);
    stop();
    expect(steps).toEqual([
      "attach 1",
      "set client 1",
      "detach 1",
      "set undefined",
    ]);

    held.resolve(second.client);
    await held.promise;
    expect(second.dispose).toHaveBeenCalledOnce();
    expect(steps).toHaveLength(4);
  });

  it("logs each connected client and, with its reason, each lost worker", async () => {
    const first = stubClient();
    const held = heldConnect();
    const connect = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValueOnce(first.client)
      .mockReturnValueOnce(held.promise);
    const stop = keepClient(
      connect,
      () => () => {},
      () => {},
    );
    await connect.mock.results[0]?.value;

    first.emit("workerLost", { reason: "crashed" });
    expect(vi.mocked(log).mock.calls).toEqual([
      ["client connected (shared)"],
      ["worker lost (crashed); connecting a new client"],
    ]);
    stop();
  });

  it("reports a connect that rejects, without attaching or setting a client", async () => {
    const held = heldConnect();
    const steps: string[] = [];
    keepClient(
      () => held.promise,
      () => {
        steps.push("attach");
        return () => steps.push("detach");
      },
      (c) => steps.push(c === undefined ? "set undefined" : "set client"),
    );

    held.reject(new Error("refused"));
    // A rejection the handler did not take would fail the run as an
    // unhandled rejection.
    await held.promise.catch(() => {});
    expect(vi.mocked(log)).toHaveBeenCalledExactlyOnceWith(
      "could not connect: refused",
    );
    expect(steps).toEqual([]);
  });

  it("does not report a connect that rejects after stop, once a later attempt has connected", async () => {
    // Codex step 183 round 1: under StrictMode the first attempt is stopped
    // and a second starts; the first may reject after the second connects.
    const held = heldConnect();
    const stopFirst = keepClient(
      () => held.promise,
      () => () => {},
      () => {},
    );
    stopFirst();

    const second = stubClient();
    const connected = Promise.resolve(second.client);
    const stopSecond = keepClient(
      () => connected,
      () => () => {},
      () => {},
    );
    await connected;

    held.reject(new Error("refused"));
    await held.promise.catch(() => {});
    expect(vi.mocked(log).mock.calls).toEqual([["client connected (shared)"]]);
    stopSecond();
  });
});
