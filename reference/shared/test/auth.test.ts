import type { TscacheClient } from "@anishbenji/tscache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshOnAuthInvalid } from "../src/auth";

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

describe("refreshOnAuthInvalid (reference clients)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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
});
