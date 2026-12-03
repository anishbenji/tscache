import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshTokens } from "../src/tokens";

/**
 * Stubs `AbortSignal.timeout` with a signal that `abort` fires, so no real
 * timer runs, and `fetch` with `answer`.
 */
function stubbed(
  answer: (path: string, init?: RequestInit) => Promise<unknown>,
) {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  const fetch = vi.fn(answer);
  vi.stubGlobal("fetch", fetch);
  const abort = () => {
    const reason = new DOMException("the refresh timed out", "TimeoutError");
    controller.abort(reason);
    return reason;
  };
  return { fetch, timeout, signal: controller.signal, abort };
}

describe("refreshTokens (React example)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts the refresh token with a 90 s timeout signal and returns the new tokens", async () => {
    const { fetch, timeout, signal } = stubbed(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access: "at-1", refresh: "rt-1" }),
    }));

    await expect(refreshTokens("rt-0")).resolves.toEqual({
      access: "at-1",
      refresh: "rt-1",
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(90_000);
    expect(fetch).toHaveBeenCalledOnce();
    const [path, init] = fetch.mock.calls[0] ?? [];
    expect(path).toBe("/api/auth/refresh");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ refresh: "rt-0" }));
    expect(init?.signal).toBe(signal);
  });

  it("throws when the backend refuses the refresh", async () => {
    stubbed(async () => ({ ok: false, status: 401, json: async () => ({}) }));

    await expect(refreshTokens("rt-0")).rejects.toThrow(
      "/api/auth/refresh answered 401",
    );
  });

  it("rejects when the timeout signal aborts a stalled refresh", async () => {
    // A logout waits for a refresh in progress, so a stalled one must fail.
    const { fetch, signal, abort } = stubbed(
      (_path, init) =>
        new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    const refreshed = refreshTokens("rt-0");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(signal);
    const reason = abort();
    await expect(refreshed).rejects.toBe(reason);
  });
});
