import type { ClientEvents, TscacheClient } from "@anishbenji/tscache";
import { createEffect, createRoot, flush, isPending } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnectedClient } from "../solid/connected-client";

// Node resolves `solid-js` to its server build, whose computations never
// run again; the browser build's reactive core needs no DOM, so this file
// loads it instead (as solid.test.ts does).
vi.mock("solid-js", async () => {
  const browser = new URL(
    "../node_modules/solid-js/dist/solid.js",
    import.meta.url,
  );
  return import(browser.href);
});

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

/**
 * Mounts the memo in a root, recording each client and error it gives and
 * each change of its `isPending`.
 */
function mount(open: () => Promise<TscacheClient>) {
  const log = vi.fn<(text: string) => void>();
  const seen: unknown[] = [];
  const errors: unknown[] = [];
  const pending: boolean[] = [];
  const dispose = createRoot((dispose) => {
    const client = createConnectedClient(open, log);
    createEffect(() => client(), {
      effect: (value) => {
        seen.push(value);
      },
      error: (error) => {
        errors.push(error);
      },
    });
    createEffect(
      () => isPending(() => client()),
      (now) => {
        pending.push(now);
      },
    );
    return dispose;
  });
  flush();
  return { log, seen, errors, pending, dispose };
}

const teardown: (() => void)[] = [];
afterEach(() => {
  for (const step of teardown.splice(0)) step();
});

describe("createConnectedClient", () => {
  it("is pending until the client connects, which has the lost-worker log on it already", async () => {
    const first = stubClient();
    const held = heldConnect();
    const { log, seen, errors, dispose } = mount(() => held.promise);
    teardown.push(dispose);
    expect(seen).toEqual([]);

    held.resolve(first.client);
    await held.promise;
    // In the turn the client resolved, before any flush hands it out.
    first.emit("workerLost", { reason: "crashed" });
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "worker lost (crashed); connecting a new client",
    );
    expect(errors).toEqual([]);
  });

  it("stays on the lost client, pending, while a new one connects, then hands out the new one", async () => {
    const first = stubClient();
    const second = stubClient();
    const held = heldConnect();
    const open = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValueOnce(first.client)
      .mockReturnValueOnce(held.promise);
    const { log, seen, errors, pending, dispose } = mount(open);
    teardown.push(dispose);
    await open.mock.results[0]?.value;
    flush();
    expect(seen).toEqual([first.client]);
    expect(pending.at(-1)).toBe(false);

    first.emit("workerLost", { reason: "crashed" });
    flush();
    expect(open).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "worker lost (crashed); connecting a new client",
    );
    expect(seen).toEqual([first.client]);
    expect(pending.at(-1)).toBe(true);

    held.resolve(second.client);
    await held.promise;
    flush();
    expect(seen).toEqual([first.client, second.client]);
    expect(pending.at(-1)).toBe(false);
    expect(errors).toEqual([]);
  });

  it("throws the error of a connect that fails", async () => {
    const held = heldConnect();
    const { seen, errors, dispose } = mount(() => held.promise);
    teardown.push(dispose);

    const refused = new Error("refused");
    held.reject(refused);
    await held.promise.catch(() => {});
    flush();
    expect(errors).toEqual([refused]);
    expect(seen).toEqual([]);
  });

  it("disposes the client with its owner and stops replacing it", async () => {
    const first = stubClient();
    const open = vi
      .fn<() => Promise<TscacheClient>>()
      .mockResolvedValue(first.client);
    const { seen, dispose } = mount(open);
    await open.mock.results[0]?.value;
    flush();
    expect(seen).toEqual([first.client]);

    dispose();
    expect(first.dispose).toHaveBeenCalledOnce();
    first.emit("workerLost", { reason: "crashed" });
    flush();
    expect(open).toHaveBeenCalledOnce();
    expect(seen).toEqual([first.client]);
  });

  it("disposes a client that connects after its owner is disposed, without handing it out", async () => {
    const { client, dispose: disposeClient } = stubClient();
    const held = heldConnect();
    const { seen, errors, dispose } = mount(() => held.promise);
    dispose();

    held.resolve(client);
    await held.promise;
    flush();
    expect(disposeClient).toHaveBeenCalledOnce();
    expect(seen).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("does not throw a connect that rejects after its owner is disposed", async () => {
    const held = heldConnect();
    const { log, seen, errors, dispose } = mount(() => held.promise);
    dispose();

    held.reject(new Error("refused"));
    // A rejection the connection did not take would fail the run as an
    // unhandled rejection.
    await held.promise.catch(() => {});
    flush();
    expect(errors).toEqual([]);
    expect(seen).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });
});
