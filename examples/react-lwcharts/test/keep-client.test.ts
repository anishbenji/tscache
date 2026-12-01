import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepClient } from "../src/keep-client";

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
    dispose: async () => {},
  };
  const emit = (event: keyof ClientEvents, payload: unknown) => {
    for (const fn of handlers.get(event) ?? []) fn(payload);
  };
  return { client: client as unknown as TscacheClient, emit };
}

describe("keepClient", () => {
  afterEach(() => {
    vi.useRealTimers();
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
    await vi.waitFor(() => expect(steps).toEqual(["attach 1", "set client 1"]));

    first.emit("workerLost", { reason: "crashed" });
    expect(steps).toEqual([
      "attach 1",
      "set client 1",
      "detach 1",
      "set undefined",
    ]);
    expect(connect).toHaveBeenCalledTimes(2);

    connected(second.client);
    await vi.waitFor(() => expect(steps).toHaveLength(6));
    expect(steps.slice(4)).toEqual(["attach 2", "set client 2"]);

    stop();
    expect(steps.slice(6)).toEqual(["detach 2"]);
  });
});
