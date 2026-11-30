import { describe, expect, it, vi } from "vitest";
import { failureOf } from "../src/persist/failure";
import { durably } from "../src/persist/persister";
import {
  clearAll,
  fakeTime,
  finish,
  harness,
  opened,
  tick,
  writes,
} from "./persist-harness";
import { deferred, type MemoryStore } from "./persist-memory-store";
import {
  allPages,
  batch,
  config,
  expectRecords,
  fixture,
  tracked,
  unreadable,
} from "./persist-test-helpers";

// Contract tests for slice (c), the quota stop (architecture §4.10.6
// "Failures", N47, N59): a `write` rejected with name 'QuotaExceededError'
// stops the cache at once with 'quota-exceeded', without a retry, and the
// Stopping rule's one cleanup write follows. Every other rejection is
// retried as before, and the clearAll barrier's final attempt is unchanged.

fakeTime();

const cleanupPlan = {
  deletePages: allPages,
  putPages: [],
  putCache: null,
  strict: true,
};

const quotaWithUnreadableMessage = {
  name: "QuotaExceededError",
  get message(): string {
    throw new Error("getter");
  },
};

const callableQuotaWithUnreadableMessage = () => undefined;
Object.defineProperty(callableQuotaWithUnreadableMessage, "name", {
  value: "QuotaExceededError",
});
Object.defineProperty(callableQuotaWithUnreadableMessage, "message", {
  get(): string {
    throw new Error("getter");
  },
});

function supersedingRejection({ persister }: ReturnType<typeof harness>) {
  const readMessage = vi.fn(() => {
    persister.supersede();
    return "store call failed";
  });
  const rejection = Object.defineProperty({}, "message", { get: readMessage });
  return { rejection, readMessage };
}

describe("a quota error stops the cache at once (§4.10.6, N47)", () => {
  it("a flush rejected with QuotaExceededError stops with 'quota-exceeded', no retry, one cleanup", async () => {
    const h = await opened();
    h.store.seed("persist", fixture());
    h.engine.put("persist", batch([0, 3]));
    h.store.fail("write", 1, "QuotaExceededError", "quota exceeded");
    const flushing = tracked(h.persister.flush());
    await tick();
    // At once: well before the retry delay (debounceMs) would have elapsed.
    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "quota-exceeded",
        error: { name: "QuotaExceededError", message: "quota exceeded" },
      },
    ]);
    await flushing.promise;
    await h.persister.durable("persist");
    expect(writes(h.store)).toHaveLength(2);
    expect(writes(h.store)[1]?.plan).toEqual(cleanupPlan);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
    // No retry, and the persister never writes for the cache again.
    await tick(10000);
    expect(writes(h.store)).toHaveLength(2);
    h.engine.put("persist", batch([4]));
    await finish(h.persister.flush());
    await tick(10000);
    expect(writes(h.store)).toHaveLength(2);
    expect(h.stopped).toHaveLength(1);
  });

  it("a DOMException named QuotaExceededError, as IndexedDB rejects with, stops the cache too", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    const gate = h.store.gate("write");
    const flushing = h.persister.flush();
    await tick();
    await gate.entered;
    gate.reject(
      new DOMException("The quota has been exceeded.", "QuotaExceededError"),
    );
    await tick();
    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "quota-exceeded",
        error: {
          name: "QuotaExceededError",
          message: "The quota has been exceeded.",
        },
      },
    ]);
    await flushing;
    await h.persister.durable("persist");
    expect(writes(h.store)).toHaveLength(2);
    expect(writes(h.store)[1]?.plan).toEqual(cleanupPlan);
  });

  it("a quota rejection with an unreadable message stops at once and runs strict cleanup", async () => {
    const h = await opened();
    const write = vi
      .spyOn(h.store, "write")
      .mockRejectedValueOnce(quotaWithUnreadableMessage);
    h.engine.invalidate("persist", { start: 0, end: 0 });
    await tick();

    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "quota-exceeded",
        error: { name: "QuotaExceededError", message: "Error" },
      },
    ]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenNthCalledWith(2, "persist", cleanupPlan);
  });

  it("a callable quota rejection with an unreadable message stops without retrying", async () => {
    const h = await opened();
    const write = vi
      .spyOn(h.store, "write")
      .mockRejectedValueOnce(callableQuotaWithUnreadableMessage);
    h.engine.invalidate("persist", { start: 0, end: 0 });
    await tick();

    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "quota-exceeded",
        error: { name: "QuotaExceededError", message: "Error" },
      },
    ]);
    expect(write).toHaveBeenNthCalledWith(2, "persist", cleanupPlan);
    await tick(10000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("a retry rejected with QuotaExceededError stops at once, before the job's deadline", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    h.store.fail("write", 1, "UnknownError", "transient");
    const flushing = tracked(h.persister.flush());
    await tick();
    expect(writes(h.store)).toHaveLength(1);
    expect(h.stopped).toEqual([]);
    h.store.fail("write", 1, "QuotaExceededError", "quota exceeded");
    await tick(1000);
    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "quota-exceeded",
        error: { name: "QuotaExceededError", message: "quota exceeded" },
      },
    ]);
    await flushing.promise;
    await h.persister.durable("persist");
    expect(writes(h.store)).toHaveLength(3);
    expect(writes(h.store)[2]?.plan).toEqual(cleanupPlan);
    await tick(10000);
    expect(writes(h.store)).toHaveLength(3);
  });

  it("a removal waiting on the rejected job is released by the cleanup", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0, 3]));
    await finish(h.persister.flush());
    h.store.log.length = 0;
    const gate = h.store.gate("write");
    h.engine.invalidate("persist", { start: 3, end: 3 });
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    await gate.entered;
    gate.reject(
      Object.assign(new Error("full"), { name: "QuotaExceededError" }),
    );
    await tick();
    expect(h.stopped.map((e) => e.reason)).toEqual(["quota-exceeded"]);
    await durable.promise;
    expect(writes(h.store)).toHaveLength(2);
    expect(writes(h.store)[1]?.plan).toEqual(cleanupPlan);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  // Security lane 2 of step 132 (S2.2), from its reproduction: a removal
  // made while the stop's cleanup runs answers once that cleanup settled.
  it("a removal while the stop's cleanup is pending waits for that cleanup", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0, 3]));
    await finish(h.persister.flush());
    const flush = h.store.gate("write");
    const cleanup = h.store.gate("write");
    h.engine.invalidate("persist", { start: 3, end: 3 });
    await tick();
    await flush.entered;
    flush.reject(
      Object.assign(new Error("full"), { name: "QuotaExceededError" }),
    );
    await tick();
    expect(h.stopped.map((e) => e.reason)).toEqual(["quota-exceeded"]);
    await cleanup.entered;
    const answer = tracked(
      Promise.resolve(
        durably(h.persister, "persist", () =>
          h.engine.invalidate("persist", { start: 0, end: 0 }),
        ),
      ).then(() => undefined),
    );
    await tick();
    expect(answer.done).toBe(false);
    cleanup.release();
    await finish(answer.promise);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  it("only the cache whose write hit the quota stops; another cache's flush still lands", async () => {
    const h = await opened();
    h.engine.cache(config({ id: "other" }));
    await h.persister.open("other");
    h.engine.put("persist", batch([0]));
    h.engine.put("other", batch([0]));
    const gate = h.store.gate("write");
    const first = h.persister.flush("persist");
    const second = h.persister.flush("other");
    await tick();
    await gate.entered;
    gate.reject(
      Object.assign(new Error("full"), { name: "QuotaExceededError" }),
    );
    await tick();
    expect(h.stopped.map((e) => [e.cacheId, e.reason])).toEqual([
      ["persist", "quota-exceeded"],
    ]);
    await first;
    await second;
    await h.persister.durable("persist");
    expectRecords(h.store.records("other"), h.engine, "other");
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  it("a cleanup rejected with QuotaExceededError is ignored: no second stop, no retry", async () => {
    const h = await opened();
    h.store.seed("persist", fixture());
    h.engine.put("persist", batch([0]));
    h.store.fail("write", 2, "QuotaExceededError", "quota exceeded");
    const flushing = h.persister.flush();
    await tick();
    expect(h.stopped.map((e) => e.reason)).toEqual(["quota-exceeded"]);
    await flushing;
    await h.persister.durable("persist");
    expect(writes(h.store)).toHaveLength(2);
    expect(writes(h.store)[1]?.plan).toEqual(cleanupPlan);
    // The cleanup failed: the records stay (§4.10.1), and nothing retries.
    expect(h.store.records("persist")).toEqual(fixture());
    await tick(10000);
    expect(writes(h.store)).toHaveLength(2);
    expect(h.stopped).toHaveLength(1);
  });

  it("a cleanup after another stop that hits the quota is ignored too", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    h.store.fail("write", Infinity, "UnknownError", "disk refused");
    const flushing = h.persister.flush();
    await tick(4999);
    expect(h.stopped).toEqual([]);
    h.store.fail("write", 1, "QuotaExceededError", "quota exceeded");
    await tick(1);
    await flushing;
    await h.persister.durable("persist");
    expect(h.stopped).toEqual([
      {
        cacheId: "persist",
        reason: "error",
        error: { name: "UnknownError", message: "disk refused" },
      },
    ]);
    expect(writes(h.store).at(-1)?.plan).toEqual(cleanupPlan);
    const count = writes(h.store).length;
    await tick(10000);
    expect(writes(h.store)).toHaveLength(count);
  });
});

describe("other rejections and the clearAll barrier keep their rules", () => {
  it.each([
    ["UnknownError", "quota exceeded"],
    ["QuotaExceeded", "quota"],
    ["quotaexceedederror", "quota"],
    ["DataError", "QuotaExceededError"],
  ])(
    "a write rejected with name %s (message %s) is retried after debounceMs",
    async (name, message) => {
      const h = await opened();
      h.engine.put("persist", batch([0]));
      h.store.fail("write", 1, name, message);
      const flushing = tracked(h.persister.flush());
      await tick();
      expect(writes(h.store)).toHaveLength(1);
      expect(flushing.done).toBe(false);
      await tick(999);
      expect(writes(h.store)).toHaveLength(1);
      await tick(1);
      await flushing.promise;
      expect(writes(h.store)).toHaveLength(2);
      expect(h.stopped).toEqual([]);
      expectRecords(h.store.records("persist"), h.engine);
    },
  );

  it.each(["object", "function"])(
    "R8-1, N129 (single writer): does not retry when a rejected %s's message getter supersedes the writer",
    async (kind) => {
      const h = await opened();
      const rejection = kind === "object" ? {} : () => undefined;
      Object.defineProperty(rejection, "message", {
        get(): string {
          h.persister.supersede();
          return "write failed";
        },
      });
      const write = vi.spyOn(h.store, "write").mockRejectedValueOnce(rejection);
      h.engine.put("persist", batch([0]));
      await tick(10_000);

      expect(h.stopped).toEqual([{ cacheId: "persist", reason: "superseded" }]);
      expect.soft(write).toHaveBeenCalledTimes(1);
      expect(h.store.records("persist").pages).toHaveLength(0);
    },
  );

  it.each(["object", "function"])(
    "R9-2, §4.10.5 rule 2: a rejected read's %s message getter can abandon the load and keep the rewrite",
    async (kind) => {
      const h = harness();
      h.engine.cache(config());
      const read = h.store.gate("read");
      const opening = h.persister.open("persist");
      await read.entered;
      const rejection = kind === "object" ? {} : () => undefined;
      Object.defineProperty(rejection, "message", {
        get(): string {
          h.engine.put("persist", batch([0]));
          return "read failed";
        },
      });
      read.reject(rejection);
      await opening;
      await finish(h.persister.flush());

      expect.soft(h.stopped).toEqual([]);
      expect.soft(writes(h.store)).toHaveLength(1);
      expectRecords(h.store.records("persist"), h.engine);
    },
  );

  it("R10-1, §4.10.5 rule 2: a late rejection from an abandoned read cannot stop its rewrite", async () => {
    const h = harness();
    h.engine.cache(config());
    const read = h.store.gate("read");
    const opening = h.persister.open("persist");
    await read.entered;
    h.engine.put("persist", batch([0]));
    await opening;

    const { rejection, readMessage } = supersedingRejection(h);
    read.reject(rejection);
    await tick();
    await finish(h.persister.flush());

    expect.soft(readMessage).not.toHaveBeenCalled();
    expect.soft(h.stopped).toEqual([]);
    expect
      .soft(writes(h.store).map((call) => call.plan.deletePages))
      .toEqual([allPages]);
  });

  it("R10-1, §4.10.6: a late rejection from an expired flush cannot stop another cache or retry the write", async () => {
    const timeoutMs = 5000;
    const h = await opened({}, { timeoutMs });
    h.engine.cache(config({ id: "other" }));
    await h.persister.open("other");
    const write = h.store.gate("write");
    h.engine.put("persist", batch([0]));
    const flushing = h.persister.flush();
    await tick();
    await write.entered;
    await tick(timeoutMs);
    await flushing;
    const expired = [{ cacheId: "persist", reason: "unavailable" }];
    expect(h.stopped).toEqual(expired);

    const { rejection, readMessage } = supersedingRejection(h);
    write.reject(rejection);
    await tick(timeoutMs);
    await h.persister.durable("persist");

    expect.soft(readMessage).not.toHaveBeenCalled();
    expect.soft(h.stopped).toEqual(expired);
    expect.soft(writes(h.store)).toHaveLength(2);
    expect(writes(h.store)[1]?.plan).toEqual(cleanupPlan);
  });

  it.each(["store opening", "store clear"])(
    "§4.10.6, N129: superseding in an expired %s rejection leaves the next clear barrier intact",
    async (site) => {
      const timeoutMs = 5000;
      const h = harness({ timeoutMs });
      const opening = deferred<MemoryStore>();
      const firstClear =
        site === "store opening" ? undefined : h.store.gate("clearAll");
      if (firstClear === undefined)
        h.openStore.mockReturnValueOnce(opening.promise);
      const nextClear = h.store.gate("clearAll");
      const clearing = tracked(clearAll(h));
      h.engine.cache(config());
      await h.persister.open("persist");
      await tick();
      await firstClear?.entered;

      // The deadline has passed on the clock the persister reads, while its
      // timer is still pending. The getter steps the writer via supersede().
      const fakeNow = performance.now.bind(performance);
      vi.spyOn(performance, "now").mockImplementation(
        () => fakeNow() + timeoutMs + 1,
      );
      let following: ReturnType<typeof tracked> | undefined;
      const rejection = {
        get message(): string {
          h.persister.supersede();
          following = tracked(clearAll(h));
          return "clear failed";
        },
      };
      (firstClear ?? opening).reject(rejection);
      await tick();
      expect(clearing.done).toBe(true);
      expect(h.stopped).toEqual([{ cacheId: "persist", reason: "superseded" }]);
      expect(following?.done).toBe(false);
      await nextClear.entered;
      const clearCalls = () => h.store.log.filter((c) => c.kind === "clearAll");
      const attempts = firstClear === undefined ? 1 : 2;
      expect(clearCalls()).toHaveLength(attempts);

      // The joining call must share the new barrier. A stale failure of the
      // first clear can erase that barrier and let a second store call start.
      const joining = tracked(clearAll(h));
      nextClear.release();
      await tick();
      expect(following?.done).toBe(true);
      expect(joining.done).toBe(true);
      expect(clearCalls()).toHaveLength(attempts);
      expect(h.stopped).toEqual([{ cacheId: "persist", reason: "superseded" }]);
    },
  );

  it.each(["store opening", "store clear"])(
    "R10-1, §4.10.6: a late %s rejection leaves the expired clear's outcome intact",
    async (site) => {
      const timeoutMs = 5000;
      const h = harness({ timeoutMs });
      const opening = deferred<MemoryStore>();
      const clear =
        site === "store clear" ? h.store.gate("clearAll") : undefined;
      if (clear === undefined) h.openStore.mockReturnValueOnce(opening.promise);
      const clearing = tracked(clearAll(h));
      h.engine.cache(config());
      await h.persister.open("persist");
      await tick();
      await clear?.entered;
      expect(h.openStore).toHaveBeenCalledExactlyOnceWith({ ifExists: true });
      expect(clearing.done).toBe(false);
      await tick(timeoutMs);
      await clearing.promise;
      const expired = [{ cacheId: "persist", reason: "unavailable" }];
      expect(h.stopped).toEqual(expired);

      const { rejection, readMessage } = supersedingRejection(h);
      (clear ?? opening).reject(rejection);
      await tick(timeoutMs);

      expect.soft(readMessage).not.toHaveBeenCalled();
      expect.soft(h.stopped).toEqual(expired);
      expect(h.openStore).toHaveBeenCalledTimes(1);
      expect(h.store.log.map((call) => call.kind)).toEqual(
        clear === undefined ? [] : ["clearAll"],
      );
      h.engine.cache(config({ id: "later" }));
      await h.persister.open("later");
      expect(h.stopped.at(-1)).toEqual({
        cacheId: "later",
        reason: "unavailable",
      });
    },
  );

  it("S8.1, §4.10.6: a late store opening rejection that a load shares leaves the expired clear's outcome intact", async () => {
    const timeoutMs = 5000;
    const h = harness({ timeoutMs });
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    h.engine.cache(config());
    const loading = tracked(h.persister.open("persist"));
    await tick();
    expect(h.openStore).toHaveBeenCalledExactlyOnceWith();
    const clearing = tracked(clearAll(h));
    await tick();
    expect(clearing.done).toBe(false);
    await tick(timeoutMs);
    await clearing.promise;
    const expired = [{ cacheId: "persist", reason: "unavailable" }];
    expect(h.stopped).toEqual(expired);

    const { rejection, readMessage } = supersedingRejection(h);
    opening.reject(rejection);
    await tick(timeoutMs);
    await loading.promise;

    expect.soft(readMessage).not.toHaveBeenCalled();
    expect.soft(h.stopped).toEqual(expired);
    expect(h.openStore).toHaveBeenCalledTimes(1);
    h.engine.cache(config({ id: "later" }));
    await h.persister.open("later");
    expect(h.stopped.at(-1)).toEqual({
      cacheId: "later",
      reason: "unavailable",
    });
  });

  it("a clearAll whose store call is rejected with QuotaExceededError retries; nothing stops", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    await finish(h.persister.flush());
    h.store.fail("clearAll", 1, "QuotaExceededError", "quota exceeded");
    const clearing = tracked(clearAll(h));
    await tick();
    expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(1);
    expect(clearing.done).toBe(false);
    await tick(1000);
    await clearing.promise;
    expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(2);
    expect(h.stopped).toEqual([]);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  it("the flush attempt running at a clearAll call stays final on a quota rejection: no stop, no cleanup", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    const gate = h.store.gate("write");
    const flush = h.persister.flush();
    await tick();
    await gate.entered;
    const clearing = tracked(clearAll(h));
    await tick();
    gate.reject(
      Object.assign(new Error("full"), { name: "QuotaExceededError" }),
    );
    await flush;
    await tick();
    await clearing.promise;
    expect(h.stopped).toEqual([]);
    expect(writes(h.store)).toHaveLength(1);
    await tick(10000);
    expect(writes(h.store)).toHaveLength(1);
    // The cache goes on persisting after the barrier.
    h.engine.put("persist", batch([3]));
    await finish(h.persister.flush());
    expect(writes(h.store)).toHaveLength(2);
    expectRecords(h.store.records("persist"), h.engine);
  });
});

describe("failureOf reads each error field independently", () => {
  it.each([
    {
      field: "message",
      error: quotaWithUnreadableMessage,
      expected: { name: "QuotaExceededError", message: "Error" },
    },
    {
      field: "name",
      error: {
        get name(): string {
          throw new Error("getter");
        },
        message: "readable message",
      },
      expected: { name: "Error", message: "readable message" },
    },
  ])(
    "preserves the readable field when $field throws",
    ({ error, expected }) => {
      expect(failureOf(error)).toEqual(expected);
    },
  );

  it("preserves a callable value's name when its message getter throws", () => {
    expect(failureOf(callableQuotaWithUnreadableMessage)).toEqual({
      name: "QuotaExceededError",
      message: "Error",
    });
  });

  it.each(["null prototype", "revoked proxy", "throwing getter"] as const)(
    "uses Error for both fields of a value with %s",
    (kind) => {
      expect(failureOf(unreadable(kind))).toEqual({
        name: "Error",
        message: "Error",
      });
    },
  );

  it("uses the error's string form for a non-string message", () => {
    const error = Object.assign(new Error(), { message: 42 });
    expect(failureOf(error)).toEqual({ name: "Error", message: String(error) });
  });
});
