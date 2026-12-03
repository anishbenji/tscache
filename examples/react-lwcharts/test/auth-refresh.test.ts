import type { TscacheClient } from "@anishbenji/tscache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshOnAuthInvalid, type StoredTokens } from "../src/auth-refresh";

type Handler = (payload: unknown) => void;

/** A client whose authInvalid the test emits; `updateAuth` is the test's. */
function stubClient(updateAuth: (context: unknown) => Promise<void>) {
  const handlers = new Set<Handler>();
  const client = {
    on(event: string, fn: Handler) {
      if (event === "authInvalid") handlers.add(fn);
      return () => handlers.delete(fn);
    },
    updateAuth,
  };
  const refuse = (context: unknown) => {
    for (const fn of handlers) {
      fn({ error: { name: "AuthInvalidError", message: "401" }, context });
    }
  };
  return { client: client as unknown as TscacheClient, refuse };
}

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

/** The refresh's options over one stored pair of tokens. */
function options(onSessionLost: (error: unknown) => void) {
  let stored: StoredTokens = { access: "at-0", refresh: "rt-0" };
  return {
    load: () => stored,
    save: (tokens: StoredTokens) => {
      stored = tokens;
    },
    refresh: async (_refreshToken: string) => ({
      access: "at-1",
      refresh: "rt-1",
    }),
    toContext: (access: string) => ({ token: access }),
    accessOf: (context: unknown) => (context as { token: string }).token,
    onSessionLost,
  };
}

describe("refreshOnAuthInvalid (the snippet the React example and the auth guide use)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ends the session, and reports nothing, when the browser refuses the lock request", async () => {
    const refused = new Error("the document is not fully active");
    const request = vi.fn(() => Promise.reject(refused));
    const reportError = vi.fn();
    vi.stubGlobal("navigator", { locks: { request } });
    vi.stubGlobal("reportError", reportError);
    const updateAuth = vi.fn(async () => {});
    const { client, refuse } = stubClient(updateAuth);
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, options(onSessionLost));

    refuse({ token: "at-0" });

    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(onSessionLost).toHaveBeenCalledWith(refused);
    expect(request).toHaveBeenCalledOnce();
    expect(reportError).not.toHaveBeenCalled();
    expect(updateAuth).not.toHaveBeenCalled();
  });

  it("reports a rejected updateAuth and keeps the session", async () => {
    // As a granted Web Lock does: the callback runs, and the request settles
    // as the callback's promise does.
    const request = vi.fn(
      (name: string, callback: (lock: { name: string }) => Promise<void>) =>
        Promise.resolve().then(() => callback({ name })),
    );
    const reportError = vi.fn();
    vi.stubGlobal("navigator", { locks: { request } });
    vi.stubGlobal("reportError", reportError);
    const rejected = new Error("the fetcher's updateAuth hook failed");
    const updateAuth = vi.fn(() => Promise.reject(rejected));
    const { client, refuse } = stubClient(updateAuth);
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, options(onSessionLost));

    refuse({ token: "at-0" });

    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(reportError).toHaveBeenCalledWith(rejected);
    expect(updateAuth).toHaveBeenCalledWith({ token: "at-1" });
    expect(onSessionLost).not.toHaveBeenCalled();
  });

  it("ends the session without Web Locks (an insecure context), and reports nothing", () => {
    vi.stubGlobal("navigator", {});
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const updateAuth = vi.fn(async () => {});
    const { client, refuse } = stubClient(updateAuth);
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, options(onSessionLost));

    refuse({ token: "at-0" });

    expect(onSessionLost).toHaveBeenCalledOnce();
    expect(onSessionLost.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect(reportError).not.toHaveBeenCalled();
    expect(updateAuth).not.toHaveBeenCalled();
  });

  it("holds the refresh lock until updateAuth settles, so a logout under it waits", async () => {
    const locks = exclusiveLocks();
    vi.stubGlobal("navigator", { locks });
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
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
    const { client, refuse } = stubClient(updateAuth);
    const onSessionLost = vi.fn();
    refreshOnAuthInvalid(client, options(onSessionLost));

    refuse({ token: "at-0" });
    await vi.waitFor(() => expect(updateAuth).toHaveBeenCalledOnce(), {
      timeout: 4000,
      interval: 1,
    });
    expect(updateAuth).toHaveBeenCalledWith({ token: "at-1" });

    // A second request for the lock, as a logout under it makes, waits
    // while updateAuth is held open.
    let competedAfterUpdate: boolean | undefined;
    const competing = locks.request("tscache-auth-refresh", () => {
      competedAfterUpdate = updated;
    });
    await drained();
    expect(competedAfterUpdate).toBeUndefined();

    releaseUpdate();
    await competing;
    expect(competedAfterUpdate).toBe(true);
    expect(onSessionLost).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });
});
