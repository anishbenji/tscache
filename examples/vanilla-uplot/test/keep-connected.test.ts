import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepConnected } from "../src/keep-connected";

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

describe("keepConnected", () => {
  // The page reports a failed connect the way an uncaught error is; Node
  // has no reportError, so the test records it.
  const reportError = vi.fn<(error: unknown) => void>();
  beforeEach(() => {
    vi.stubGlobal("reportError", reportError);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    reportError.mockClear();
  });

  it("hands the client to use in the turn it resolves, with its log listeners on it", async () => {
    const first = stubClient();
    const held = heldConnect();
    const log = vi.fn<(line: string) => void>();
    const used: TscacheClient[] = [];
    const stop = keepConnected(
      () => held.promise,
      async (client) => {
        used.push(client);
        first.emit("cacheCleared", { cacheId: "metrics/web", reason: "quota" });
      },
      log,
    );
    expect(used).toEqual([]);

    held.resolve(first.client);
    // keepConnected's handler was registered first, so it has run by now.
    await held.promise;
    expect(used).toEqual([first.client]);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "cache metrics/web cleared (quota)",
    );
    stop();
  });

  it("logs a lost worker and hands a new client to use once it connects", async () => {
    const first = stubClient();
    const second = stubClient();
    const held = heldConnect();
    const open = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValueOnce(first.client)
      .mockReturnValueOnce(held.promise);
    const log = vi.fn<(line: string) => void>();
    const used: TscacheClient[] = [];
    const stop = keepConnected(
      open,
      async (client) => {
        used.push(client);
      },
      log,
    );
    await open.mock.results[0]?.value;
    expect(used).toEqual([first.client]);

    first.emit("workerLost", { reason: "crashed" });
    expect(open).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "worker lost (crashed); connecting a new client",
    );
    expect(used).toEqual([first.client]);

    held.resolve(second.client);
    await held.promise;
    expect(used).toEqual([first.client, second.client]);
    expect(reportError).not.toHaveBeenCalled();
    stop();
    expect(second.dispose).toHaveBeenCalledOnce();
  });

  it("reports a connect that fails, without calling use", async () => {
    const held = heldConnect();
    const use = vi.fn(async () => {});
    keepConnected(
      () => held.promise,
      use,
      () => {},
    );

    const refused = new Error("refused");
    held.reject(refused);
    // A rejection the connection did not take would fail the run as an
    // unhandled rejection.
    await held.promise.catch(() => {});
    expect(reportError).toHaveBeenCalledExactlyOnceWith(refused);
    expect(use).not.toHaveBeenCalled();
  });

  it("disposes the client when stopped, and no longer replaces it", async () => {
    const first = stubClient();
    const open = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValue(first.client);
    const use = vi.fn(async () => {});
    const stop = keepConnected(open, use, () => {});
    await open.mock.results[0]?.value;
    expect(use).toHaveBeenCalledOnce();

    stop();
    expect(first.dispose).toHaveBeenCalledOnce();
    first.emit("workerLost", { reason: "crashed" });
    expect(open).toHaveBeenCalledOnce();
    expect(use).toHaveBeenCalledOnce();
  });

  it("disposes a client that connects after stop, without calling use", async () => {
    const { client, dispose } = stubClient();
    const held = heldConnect();
    const use = vi.fn(async () => {});
    const stop = keepConnected(
      () => held.promise,
      use,
      () => {},
    );
    stop();

    held.resolve(client);
    await held.promise;
    expect(dispose).toHaveBeenCalledOnce();
    expect(use).not.toHaveBeenCalled();
  });

  it("does not report a connect that fails after stop", async () => {
    const held = heldConnect();
    const log = vi.fn<(line: string) => void>();
    const use = vi.fn(async () => {});
    const stop = keepConnected(() => held.promise, use, log);
    stop();

    held.reject(new Error("refused"));
    await held.promise.catch(() => {});
    expect(reportError).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(use).not.toHaveBeenCalled();
  });
});
