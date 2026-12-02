import type { TscacheClient } from "@anishbenji/tscache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshAccess, refreshOnAuthInvalid } from "../src/auth";

const KEY = "tscache-reference:tokens";
const LOCK = "tscache-reference:auth-refresh";

/**
 * A stand-in for `navigator.locks`: exclusive locks, granted in request
 * order, each released as its callback settles. It settles on microtasks
 * only.
 */
function exclusiveLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, callback: () => T | Promise<T>): Promise<T> {
      const result = (tails.get(name) ?? Promise.resolve()).then(() =>
        callback(),
      );
      tails.set(
        name,
        result.then(
          () => undefined,
          () => undefined,
        ),
      );
      return result;
    },
  };
}

// Node's, which Vitest runs under; this package's types are the browser's.
declare function setImmediate(callback: () => void): unknown;

/** Lets every microtask run: the stand-ins here settle on nothing else. */
const drained = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Stubs localStorage with tokens at-0/rt-0 and fetch with a refresh that
 * rotates them to at-1/rt-1. Returns the storage map.
 */
function signedIn() {
  const stored = new Map<string, string>([
    [KEY, JSON.stringify({ access: "at-0", refresh: "rt-0" })],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  const refresh = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ access: "at-1", refresh: "rt-1" }),
  }));
  vi.stubGlobal("fetch", refresh);
  return { stored, refresh };
}

/**
 * Replaces the refresh with one that never answers until its signal aborts,
 * and `AbortSignal.timeout` with a signal that `abort` fires, so no real
 * timer runs. Call after `signedIn`, whose fetch it replaces.
 */
function stalledRefresh() {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  const fetch = vi.fn(
    (_path: string, init?: RequestInit) =>
      new Promise<never>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const abort = () => {
    const reason = new DOMException("the refresh timed out", "TimeoutError");
    controller.abort(reason);
    return reason;
  };
  return { fetch, abort, timeout };
}

/** A client whose authInvalid `refuse` emits, with the given updateAuth. */
function stubClient(updateAuth: () => Promise<void>) {
  let refusal: (payload: unknown) => void = () => {};
  const client = {
    on(event: string, fn: (payload: unknown) => void) {
      if (event === "authInvalid") refusal = fn;
      return () => {};
    },
    updateAuth,
  } as unknown as TscacheClient;
  const refuse = (token: string) =>
    refusal({
      error: { name: "AuthInvalidError", message: "401" },
      context: { token },
    });
  return { client, refuse };
}

describe("refreshOnAuthInvalid (reference clients)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("holds the refresh lock until updateAuth settles, so a logout under it waits", async () => {
    const stored = new Map<string, string>([
      [KEY, JSON.stringify({ access: "at-0", refresh: "rt-0" })],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        expect(path).toBe("/api/auth/refresh");
        return {
          ok: true,
          status: 200,
          json: async () => ({ access: "at-1", refresh: "rt-1" }),
        };
      }),
    );
    const locks = exclusiveLocks();
    vi.stubGlobal("navigator", { locks });
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);

    // A client whose authInvalid the test emits and whose updateAuth the
    // test holds open.
    let refusal: (payload: unknown) => void = () => {};
    let releaseUpdate = () => {};
    let updated = false;
    const updateAuth = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseUpdate = () => {
            updated = true;
            resolve();
          };
        }),
    );
    const client = {
      on(event: string, fn: (payload: unknown) => void) {
        if (event === "authInvalid") refusal = fn;
        return () => {};
      },
      updateAuth,
    } as unknown as TscacheClient;
    const onRefreshed = vi.fn(() => {
      expect(updated).toBe(true);
    });
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, { onRefreshed, onSessionLost });

    refusal({
      error: { name: "AuthInvalidError", message: "401" },
      context: { token: "at-0" },
    });
    await vi.waitFor(() => expect(updateAuth).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(updateAuth.mock.calls[0]).toEqual([
      expect.objectContaining({ token: "at-1" }),
    ]);

    // A second request for the lock, as a logout under it makes, waits
    // while updateAuth is held open.
    let competed = false;
    const competing = locks.request(LOCK, () => {
      competed = true;
    });
    await drained();
    expect(competed).toBe(false);
    expect(onRefreshed).not.toHaveBeenCalled();

    releaseUpdate();
    await competing;
    expect(competed).toBe(true);
    await vi.waitFor(() => expect(onRefreshed).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(onSessionLost).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    expect(JSON.parse(stored.get(KEY) ?? "null")).toEqual({
      access: "at-1",
      refresh: "rt-1",
    });
  });

  it("loses the session, and reports nothing, when the browser refuses the lock request", async () => {
    // Codex round 5, R5-2: the callback never ran, so nothing was refreshed.
    const { stored, refresh } = signedIn();
    const refused = new Error("the document is not fully active");
    const request = vi.fn(() => Promise.reject(refused));
    vi.stubGlobal("navigator", { locks: { request } });
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const updateAuth = vi.fn(async () => {});
    const { client, refuse } = stubClient(updateAuth);
    const onRefreshed = vi.fn();
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, { onRefreshed, onSessionLost });

    refuse("at-0");

    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(onSessionLost).toHaveBeenCalledWith(refused);
    expect(request).toHaveBeenCalledOnce();
    expect(reportError).not.toHaveBeenCalled();
    expect(updateAuth).not.toHaveBeenCalled();
    expect(onRefreshed).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(JSON.parse(stored.get(KEY) ?? "null")).toEqual({
      access: "at-0",
      refresh: "rt-0",
    });
  });

  it("reports a rejected updateAuth under the lock and keeps the session", async () => {
    // Codex round 5, R5-2: the tokens have already rotated, so sending the
    // user back to sign in would be wrong; the error is reported instead.
    const { stored } = signedIn();
    vi.stubGlobal("navigator", { locks: exclusiveLocks() });
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const rejected = new Error("the fetcher's updateAuth hook failed");
    const updateAuth = vi.fn(() => Promise.reject(rejected));
    const { client, refuse } = stubClient(updateAuth);
    const onRefreshed = vi.fn();
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, { onRefreshed, onSessionLost });

    refuse("at-0");

    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(reportError).toHaveBeenCalledWith(rejected);
    expect(updateAuth).toHaveBeenCalledOnce();
    expect(updateAuth.mock.calls[0]).toEqual([
      expect.objectContaining({ token: "at-1" }),
    ]);
    expect(onSessionLost).not.toHaveBeenCalled();
    expect(onRefreshed).not.toHaveBeenCalled();
    expect(JSON.parse(stored.get(KEY) ?? "null")).toEqual({
      access: "at-1",
      refresh: "rt-1",
    });
  });

  it("bounds the refresh request with AbortSignal.timeout and loses the session when it aborts", async () => {
    // Settle round 1, F2: a logout under the lock waits for a refresh in
    // progress, so a stalled /api/auth/refresh must fail rather than hang.
    const { stored } = signedIn();
    const { fetch, abort, timeout } = stalledRefresh();
    vi.stubGlobal("navigator", { locks: exclusiveLocks() });
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const updateAuth = vi.fn(async () => {});
    const { client, refuse } = stubClient(updateAuth);
    const onRefreshed = vi.fn();
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, { onRefreshed, onSessionLost });

    refuse("at-0");

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(90_000);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/auth/refresh");
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(
      timeout.mock.results[0]?.value,
    );
    expect(onSessionLost).not.toHaveBeenCalled();

    const reason = abort();
    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(onSessionLost).toHaveBeenCalledWith(reason);
    expect(updateAuth).not.toHaveBeenCalled();
    expect(onRefreshed).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    // The refresh token was cleared before it was spent, so no tab retries it.
    expect(JSON.parse(stored.get(KEY) ?? "null")).toEqual({
      access: "at-0",
      refresh: null,
    });
  });

  it("rejects refreshAccess, the live feed's refresh, when the bounded refresh aborts", async () => {
    signedIn();
    const { fetch, abort, timeout } = stalledRefresh();
    vi.stubGlobal("navigator", { locks: exclusiveLocks() });

    const refreshed = refreshAccess("at-0");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(
      timeout.mock.results[0]?.value,
    );

    const reason = abort();
    await expect(refreshed).rejects.toBe(reason);
  });
});
