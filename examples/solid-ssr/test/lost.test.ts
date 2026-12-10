import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { connect } from "@tscache/integrations/shared/connection";
import { describe, expect, it, vi } from "vitest";
import { markLost } from "../src/lost";

type Handler = (payload: unknown) => void;

/** A client whose events the test delivers. */
function stubClient() {
  const handlers = new Map<string, Set<Handler>>();
  const client = {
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
  return { client: client as unknown as TscacheClient, emit };
}

/**
 * Lets every settled promise's handlers run: they are microtasks of
 * promises already settled, and Node drains every microtask before it runs
 * a setImmediate callback.
 */
const settle = () => new Promise<void>((done) => setImmediate(done));

describe("markLost", () => {
  it("marks a client lost before the connection opens its replacement", async () => {
    const first = stubClient();
    const second = stubClient();
    const clients = [first, second];
    const { open, lost } = markLost(async () => {
      const next = clients.shift();
      if (next === undefined) throw new Error("no more clients");
      return next.client;
    });
    const lostWhenReopened: boolean[] = [];
    const connection = connect(() => {
      if (clients.length < 2) lostWhenReopened.push(lost(first.client));
      return open();
    });
    await settle();
    expect(connection.state).toEqual({
      status: "connected",
      client: first.client,
    });
    expect(lost(first.client)).toBe(false);

    first.emit("workerLost", { reason: "port closed" });
    expect(lostWhenReopened).toEqual([true]);
    await settle();
    expect(connection.state).toEqual({
      status: "connected",
      client: second.client,
    });
    expect(lost(first.client)).toBe(true);
    expect(lost(second.client)).toBe(false);
    await connection.dispose();
  });

  it("marks a loss delivered as soon as the client is handed out", async () => {
    const { client, emit } = stubClient();
    const { open, lost } = markLost(async () => client);
    const opened = await open();
    emit("workerLost", { reason: "port closed" });
    expect(lost(opened)).toBe(true);
  });

  it("lets a failed open through without marking anything", async () => {
    const failure = new Error("no worker");
    const { open } = markLost(() => Promise.reject(failure));
    await expect(open()).rejects.toBe(failure);
  });
});
