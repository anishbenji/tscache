import { describe, expect, it, vi } from "vitest";
import { durably } from "../src/persist/persister";
import { span } from "./m3-memory-helpers";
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
  all,
  allPages,
  batch,
  config,
  deletionLayout,
  fixture,
  tracked,
} from "./persist-test-helpers";

// Implementer tests (user decision 113 A, §4.10.6 Failures): a clearAll is
// the first removal of a cache stopped by its load. Its clear job deletes
// every record, so it stands in for the deferred cleanup: no cleanup job
// runs ahead of the clear, and the cache's durable() calls settle with it.

fakeTime();

function invalidate(
  h: ReturnType<typeof harness>,
  id = "persist",
  range = { start: 0, end: 0 },
) {
  return tracked(
    Promise.resolve(
      durably(h.persister, id, () => h.engine.invalidate(id, range)),
    ).then(() => undefined),
  );
}

describe("a clearAll after a load stop (user decision 113 A)", () => {
  it("runs no cleanup of its own and settles durable() with the clear", async () => {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.fail("read");
    await h.persister.open("persist");
    expect(h.stopped[0]?.reason).toBe("error");

    const gate = h.store.gate("clearAll");
    const clearing = clearAll(h);
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    await gate.entered;
    expect(durable.done).toBe(false);
    gate.release();
    await finish(
      Promise.all([clearing, durable.promise]).then(() => undefined),
    );

    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  it("settles durable() when the clear fails, the records staying", async () => {
    const h = harness();
    h.engine.cache(config());
    const seeded = fixture({}, [0, 4]);
    h.store.seed("persist", seeded);
    h.store.fail("read");
    await h.persister.open("persist");

    h.store.fail("clearAll", Infinity);
    const clearing = clearAll(h);
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    expect(durable.done).toBe(false);
    await tick(5000);
    await finish(
      Promise.all([clearing, durable.promise]).then(() => undefined),
    );

    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("takes over its own cache's cleanup, not one another stopped cache queued first", async () => {
    const h = harness();
    h.engine.cache(config());
    h.engine.cache(config({ id: "other" }));
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.seed("other", fixture({ id: "other" }, [0, 4]));
    h.store.fail("read", 2);
    await h.persister.open("persist");
    await h.persister.open("other");
    expect(h.stopped.map(({ reason }) => reason)).toEqual(["error", "error"]);

    // One step: the other cache's own clear queues its cleanup, then the clearAll.
    h.engine.clear("other");
    const other = tracked(h.persister.durable("other"));
    const durable = tracked(h.persister.durable("persist"));
    await finish(clearAll(h));
    await tick();
    expect(other.done).toBe(true);
    expect(durable.done).toBe(true);
    const order = h.store.log
      .filter((call) => call.kind === "write" || call.kind === "clearAll")
      .map((call) => (call.kind === "write" ? call.cacheId : call.kind));
    expect(order).toEqual(["other", "clearAll"]);
  });
  it("runs a deferred cleanup queued before the call ahead of the clear", async () => {
    const h = harness();
    h.engine.cache(config());
    h.engine.cache(config({ id: "running" }));
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.seed("running", fixture({ id: "running" }, [0, 4]));
    h.store.fail("read");
    await h.persister.open("persist");
    await h.persister.open("running");

    const flush = h.store.gate("write");
    h.engine.invalidate("running", { start: 0, end: 0 });
    await tick();
    await flush.entered;
    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    const clearing = clearAll(h);
    flush.release();
    await finish(
      Promise.all([clearing, durable.promise]).then(() => undefined),
    );

    const order = h.store.log
      .filter((call) => call.kind === "write" || call.kind === "clearAll")
      .map((call) => (call.kind === "write" ? call.cacheId : call.kind));
    expect(order).toEqual(["running", "persist", "clearAll"]);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });
});

describe("a cleanup queued earlier in the same turn (Codex gate round 1, R1-1)", () => {
  it("runs ahead of a clearAll that fails, deleting the removed records", async () => {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.fail("read");
    await h.persister.open("persist");

    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    h.store.fail("clearAll", Infinity);
    const clearing = clearAll(h);
    await tick();
    await tick(5000);
    await finish(
      Promise.all([clearing, durable.promise]).then(() => undefined),
    );

    expect(writes(h.store)).toMatchObject([
      { cacheId: "persist", settled: true, plan: { strict: true } },
    ]);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });
});

describe("an op whose removal comes after an await (security lane 2, S2.1)", () => {
  it("answers through durably once the deferred cleanup settled", async () => {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.fail("read");
    await h.persister.open("persist");
    const cleanup = h.store.gate("write");
    const answer = tracked(
      Promise.resolve(
        durably(h.persister, "persist", async () => {
          await Promise.resolve();
          h.engine.invalidate("persist", { start: 0, end: 0 });
        }),
      ).then(() => undefined),
    );
    await tick();
    await cleanup.entered;
    await tick();
    expect(answer.done).toBe(false);
    cleanup.release();
    await finish(answer.promise);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });
});

// Codex gate round 2 (R2-1) and the class map of step 132's review file: a
// failed clearAll was every tracked cache's cleanup, so no deferred cleanup
// may run for any of them afterwards (§4.10.6 clearAll, Failure; property
// (n); checklist §12).
describe("the deferred cleanup after a failed clearAll (Codex gate round 2, R2-1)", () => {
  it("is disarmed for a cache the clear's shared store opening stopped", async () => {
    const h = harness();
    h.engine.cache(config());
    const seeded = fixture({}, [0, 4]);
    h.store.seed("persist", seeded);
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    const loading = h.persister.open("persist");
    await tick();
    const clearing = clearAll(h);
    await tick();
    opening.reject(new DOMException("open failed", "UnknownError"));
    await finish(Promise.all([loading, clearing]).then(() => undefined));
    expect(h.stopped).toMatchObject([
      { cacheId: "persist", reason: "unavailable" },
    ]);

    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick(5000);

    expect(durable.done).toBe(true);
    expect(h.openStore).toHaveBeenCalledTimes(1);
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("is disarmed when store.clearAll() fails until the deadline", async () => {
    const h = harness();
    h.engine.cache(config());
    const seeded = fixture({}, [0, 4]);
    h.store.seed("persist", seeded);
    h.store.fail("read");
    await h.persister.open("persist");
    h.store.fail("clearAll", Infinity);
    const clearing = clearAll(h);
    await tick();
    await tick(5000);
    await clearing;

    const before = h.store.log.length;
    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick(5000);

    expect(durable.done).toBe(true);
    expect(h.store.log.slice(before)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("is disarmed when the clear's own store opening fails after an earlier one did", async () => {
    const h = harness();
    h.engine.cache(config());
    const seeded = fixture({}, [0, 4]);
    h.store.seed("persist", seeded);
    const failed = new DOMException("open failed", "UnknownError");
    h.openStore.mockRejectedValueOnce(failed);
    h.openStore.mockRejectedValueOnce(failed);
    await h.persister.open("persist");
    await finish(clearAll(h));
    expect(h.openStore).toHaveBeenCalledTimes(2);

    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick(5000);

    expect(durable.done).toBe(true);
    expect(h.openStore).toHaveBeenCalledTimes(2);
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("is never armed for a cache opened after the failed clear", async () => {
    const h = await opened();
    h.store.seed("later", fixture({ id: "later" }, [0, 4]));
    h.store.fail("clearAll", Infinity);
    const clearing = clearAll(h);
    await tick();
    await tick(5000);
    await clearing;
    h.engine.cache(config({ id: "later" }));
    await h.persister.open("later");

    const before = h.store.log.length;
    h.engine.invalidate("later", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("later"));
    await tick(5000);

    expect(durable.done).toBe(true);
    expect(h.store.log.slice(before)).toEqual([]);
    expect(h.store.records("later")).toEqual(fixture({ id: "later" }, [0, 4]));
  });
});

// The class map's other cells (§4.10.6 Open and Failures, checklist §12).
describe("the deferred cleanup across the failure paths (step 132 class map)", () => {
  it("is armed for a cache opened after a failed store opening, and its first removal deletes", async () => {
    const h = harness();
    h.engine.cache(config());
    h.openStore.mockRejectedValueOnce(
      new DOMException("open failed", "UnknownError"),
    );
    await h.persister.open("persist");
    h.engine.cache(config({ id: "later" }));
    h.store.seed("later", fixture({ id: "later" }, [0, 4]));
    await h.persister.open("later");
    expect(h.stopped).toMatchObject([
      { cacheId: "persist", reason: "unavailable" },
      { cacheId: "later", reason: "unavailable" },
    ]);
    expect(h.store.log).toEqual([]);

    h.engine.invalidate("later", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("later"));
    await finish(durable.promise);

    expect(h.openStore.mock.calls.at(-1)).toEqual([{ ifExists: true }]);
    expect(writes(h.store)).toMatchObject([
      { cacheId: "later", settled: true, plan: { strict: true } },
    ]);
    expect(h.store.records("later")).toEqual({ cache: undefined, pages: [] });
  });

  it("queues the cleanup at the stop when a removal abandoned the load: a later removal writes nothing", async () => {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    const loading = h.persister.open("persist");
    await tick();
    h.engine.invalidate("persist", { start: 0, end: 0 });
    opening.reject(new DOMException("open failed", "UnknownError"));
    await finish(loading);
    expect(h.stopped).toMatchObject([
      { cacheId: "persist", reason: "unavailable" },
    ]);

    h.engine.invalidate("persist", { start: 1, end: 1 });
    const durable = tracked(h.persister.durable("persist"));
    await finish(durable.promise);

    expect(writes(h.store)).toMatchObject([
      { cacheId: "persist", settled: true, plan: { strict: true } },
    ]);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });
  });

  it("is spent by a clearAll that succeeded: a later removal writes nothing", async () => {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.fail("read");
    await h.persister.open("persist");
    await finish(clearAll(h));
    h.store.seed("persist", fixture({}, [0, 4]));

    const before = h.store.log.length;
    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick(5000);

    expect(durable.done).toBe(true);
    expect(h.store.log.slice(before)).toEqual([]);
  });
});

describe("a removal pending when its cache stops (user decisions 131 A and 156 A1)", () => {
  const seeded = fixture({}, [0, 4]);
  const failed = () => new DOMException("open failed", "UnknownError");
  const stopped = { cacheId: "persist", reason: "unavailable" };
  const empty = { cache: undefined, pages: [] };

  async function pending() {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", seeded);
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    const loading = h.persister.open("persist");
    await tick();
    const removal = invalidate(h);
    return { h, opening, loading, removal };
  }

  it("waits for the cleanup queued when the opening fails, and deletes the records once", async () => {
    const { h, opening, loading, removal } = await pending();
    const cleanup = h.store.gate("write");
    opening.reject(failed());
    await finish(loading);
    await tick();

    expect(h.stopped).toEqual([
      { ...stopped, error: { name: "UnknownError", message: "open failed" } },
    ]);
    expect(writes(h.store)).toHaveLength(1);
    expect(removal.done).toBe(false);
    expect(h.openStore.mock.calls).toHaveLength(2);
    expect(h.openStore.mock.calls.at(-1)).toEqual([{ ifExists: true }]);

    cleanup.release();
    await finish(removal.promise);
    expect(writes(h.store)).toMatchObject([
      {
        cacheId: "persist",
        settled: true,
        plan: {
          strict: true,
          deletePages: allPages,
          putPages: [],
          putCache: null,
        },
      },
    ]);
    expect(h.store.records("persist")).toEqual(empty);

    const later = invalidate(h);
    await tick();
    expect(later.done).toBe(true);
    expect(writes(h.store)).toHaveLength(1);
  });

  it("answers when the cleanup's own opening rejects and keeps the records", async () => {
    const { h, opening, loading, removal } = await pending();
    const retry = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(retry.promise);
    opening.reject(failed());
    await finish(loading);
    await tick();

    expect(removal.done).toBe(false);
    expect(h.openStore).toHaveBeenCalledTimes(2);
    retry.reject(new DOMException("cleanup open failed", "UnknownError"));
    await finish(removal.promise);
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("R9-1: a rejected cleanup opening releases only that cache's removal", async () => {
    const h = harness();
    const shared = deferred<MemoryStore>();
    const cleanupA = deferred<MemoryStore>();
    const cleanupB = deferred<MemoryStore>();
    h.openStore
      .mockReturnValueOnce(shared.promise)
      .mockReturnValueOnce(cleanupA.promise)
      .mockReturnValueOnce(cleanupB.promise);
    for (const id of ["A", "B"]) {
      h.engine.cache(config({ id }));
      h.store.seed(id, fixture({ id }, [0, 4]));
    }
    const opens = Promise.all([h.persister.open("A"), h.persister.open("B")]);
    const removalA = invalidate(h, "A");
    const removalB = invalidate(h, "B");

    shared.reject(failed());
    await opens;
    await tick();
    expect(h.openStore).toHaveBeenCalledTimes(2);
    expect(removalA.done).toBe(false);
    expect(removalB.done).toBe(false);

    cleanupA.reject(failed());
    await finish(removalA.promise);
    expect.soft(h.openStore).toHaveBeenCalledTimes(3);
    expect.soft(removalB.done).toBe(false);

    cleanupB.resolve(h.store);
    await finish(removalB.promise);
    expect(writes(h.store).map((write) => write.cacheId)).toEqual(["B"]);
    expect(h.store.records("B")).toEqual(empty);
  });

  it("answers at the cleanup's deadline when its own opening hangs and keeps the records", async () => {
    const { h, opening, loading, removal } = await pending();
    h.openStore.mockReturnValueOnce(deferred<MemoryStore>().promise);
    opening.reject(failed());
    await finish(loading);
    await tick(4999);
    expect(removal.done).toBe(false);
    await tick(1);
    expect(removal.done).toBe(true);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("R8-4: a supersede while the cleanup's own opening hangs answers at once, and no delete follows", async () => {
    const { h, opening, loading, removal } = await pending();
    const retry = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(retry.promise);
    opening.reject(failed());
    await finish(loading);
    await tick();
    expect(removal.done).toBe(false);

    h.persister.supersede();
    await tick();
    expect(removal.done).toBe(true);

    retry.resolve(h.store);
    await tick(10_000);
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("waits for the cleanup of another cache removed during the failed opening's stop reports", async () => {
    let removal: ReturnType<typeof tracked> | undefined;
    const h = harness({
      onStopped: ({ cacheId }) => {
        if (cacheId === "A") removal = invalidate(h, "B", all);
      },
    });
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    const a = fixture({ id: "A" }, [0, 4]);
    h.store.seed("A", a);
    h.store.seed("B", fixture({ id: "B" }, [0, 4]));
    h.engine.cache(config({ id: "A" }));
    h.engine.cache(config({ id: "B" }));
    const opens = Promise.all([h.persister.open("A"), h.persister.open("B")]);
    await tick();

    const cleanup = h.store.gate("write");
    opening.reject(failed());
    await opens;
    await tick();
    expect(removal?.done).toBe(false);
    expect(writes(h.store)).toMatchObject([{ cacheId: "B", settled: false }]);

    cleanup.release();
    await tick();
    expect(removal?.done).toBe(true);
    expect(h.store.records("B")).toEqual(empty);
    expect(h.store.records("A")).toEqual(a);
  });

  async function stoppedWithQueuedCleanups() {
    const h = harness();
    const opening = deferred<MemoryStore>();
    h.openStore.mockReturnValueOnce(opening.promise);
    for (const id of ["A", "B"]) {
      h.engine.cache(config({ id }));
      h.store.seed(id, fixture({ id }, [0, 4]));
    }
    const opens = Promise.all([h.persister.open("A"), h.persister.open("B")]);
    await tick();
    const removalA = invalidate(h, "A");
    const removalB = invalidate(h, "B");

    const cleanupA = h.store.gate("write");
    opening.reject(failed());
    await opens;
    await tick();
    await cleanupA.entered;
    expect(h.stopped).toMatchObject([
      { cacheId: "A", reason: "unavailable" },
      { cacheId: "B", reason: "unavailable" },
    ]);
    expect(writes(h.store)).toMatchObject([{ cacheId: "A", settled: false }]);
    expect(removalA.done).toBe(false);
    expect(removalB.done).toBe(false);
    return { h, cleanupA, removalB };
  }

  // R7-1: a later clearAll keeps the cleanups that the stop already queued.
  it("settles B's removal before the later clearAll finishes", async () => {
    const { h, cleanupA, removalB } = await stoppedWithQueuedCleanups();
    const clear = h.store.gate("clearAll");
    const clearing = tracked(clearAll(h));
    cleanupA.release();
    await tick();
    await clear.entered;

    expect(
      h.store.log.map((call) =>
        call.kind === "write" ? `write:${call.cacheId}` : call.kind,
      ),
    ).toEqual(["write:A", "write:B", "clearAll"]);
    expect(clearing.done).toBe(false);
    expect(removalB.done).toBe(true);

    clear.release();
    await finish(clearing.promise);
  });

  it("deletes B's records even when the later clearAll fails at its deadline", async () => {
    const { h, cleanupA, removalB } = await stoppedWithQueuedCleanups();
    h.store.fail("clearAll", Infinity);
    const clearing = tracked(clearAll(h));
    cleanupA.release();
    await tick(4999);
    expect(clearing.done).toBe(false);
    await tick(1);
    expect(clearing.done).toBe(true);
    expect(removalB.done).toBe(true);
    expect(h.store.records("B")).toEqual(empty);
  });

  it("cleans up when a hung opening resolves after the flush deadline", async () => {
    const { h, opening, removal } = await pending();
    await tick(5000);
    expect(h.stopped).toEqual([stopped]);
    expect(removal.done).toBe(false);

    await tick(100);
    opening.resolve(h.store);
    await finish(removal.promise);
    expect(writes(h.store)).toMatchObject([
      { cacheId: "persist", settled: true, plan: { strict: true } },
    ]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("answers at the cleanup deadline when the original opening never settles", async () => {
    const { h, removal } = await pending();
    await tick(5000);
    expect(h.stopped).toEqual([stopped]);
    expect(removal.done).toBe(false);

    await tick(4999);
    expect(removal.done).toBe(false);
    await tick(1);
    expect(removal.done).toBe(true);
    expect(h.store.records("persist")).toEqual(seeded);
  });
});

describe("a stop with no store open defers its cleanup (user decision 157 B)", () => {
  const seeded = fixture({}, [0, 4]);
  const empty = { cache: undefined, pages: [] };
  const cleanupPlan = {
    deletePages: allPages,
    putPages: [],
    putCache: null,
    strict: true,
  };

  async function additionStop() {
    const h = harness();
    h.engine.cache(config());
    h.store.seed("persist", seeded);
    const opening = deferred<MemoryStore | undefined>();
    h.openStore.mockReturnValueOnce(opening.promise);
    void h.persister.open("persist");
    await tick();

    // The put abandons the load. Its flush is due at 1000 ms and has until 6000 ms.
    h.engine.put("persist", batch([8], [1]));
    await tick(6000);
    expect(h.stopped).toEqual([{ cacheId: "persist", reason: "unavailable" }]);
    expect(writes(h.store)).toEqual([]);
    return { h, opening };
  }

  it("the first later removal waits for the cleanup, which joins the opening and deletes the records", async () => {
    const { h, opening } = await additionStop();
    const removal = invalidate(h);
    await tick();
    expect(removal.done).toBe(false);
    expect(h.openStore).toHaveBeenCalledTimes(1);

    opening.resolve(h.store);
    await finish(removal.promise);
    expect(writes(h.store)).toMatchObject([
      { cacheId: "persist", plan: cleanupPlan },
    ]);
    expect(h.store.records("persist")).toEqual(empty);

    const later = invalidate(h);
    await tick();
    expect(later.done).toBe(true);
    expect(writes(h.store)).toHaveLength(1);
  });

  it("after the opening failed, the deferred cleanup opens a store that exists", async () => {
    const { h, opening } = await additionStop();
    opening.reject(new DOMException("open failed", "UnknownError"));
    await tick();
    expect(h.stopped).toHaveLength(1);

    const removal = invalidate(h);
    await finish(removal.promise);
    expect(h.openStore).toHaveBeenCalledTimes(2);
    expect(h.openStore.mock.calls.at(-1)).toEqual([{ ifExists: true }]);
    expect(writes(h.store)).toMatchObject([
      { cacheId: "persist", plan: cleanupPlan },
    ]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("the removal answers at the cleanup's deadline when the opening never settles", async () => {
    const { h } = await additionStop();
    const removal = invalidate(h);
    await tick(4999);
    expect(removal.done).toBe(false);
    await tick(1);
    expect(removal.done).toBe(true);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("durable() resolves at once after the stop, before any removal", async () => {
    const { h } = await additionStop();
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    expect(durable.done).toBe(true);
  });

  it("a late opening after the stop deletes nothing until a removal", async () => {
    const { h, opening } = await additionStop();
    opening.resolve(h.store);
    await tick();
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
    await finish(invalidate(h).promise);
    expect(writes(h.store)).toMatchObject([{ plan: cleanupPlan }]);
    expect(h.store.records("persist")).toEqual(empty);
    expect(h.openStore).toHaveBeenCalledTimes(1);
  });

  it("a clearAll in the same step absorbs the cleanup", async () => {
    const { h, opening } = await additionStop();
    const clearing = tracked(clearAll(h));
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    expect(durable.done).toBe(false);

    opening.resolve(h.store);
    await finish(clearing.promise);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(durable.done).toBe(true);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("after supersede() the removal is a deletion of its pages, not the cleanup", async () => {
    const { h, opening } = await additionStop();
    h.persister.supersede();
    opening.resolve(h.store);
    const removal = invalidate(h);
    await finish(removal.promise);

    const deletions = writes(h.store);
    expect(deletions).toMatchObject([
      {
        cacheId: "persist",
        plan: {
          deletePages: [span(0)],
          putPages: [],
          strict: true,
          deleteAllOnConfigMismatch: deletionLayout(),
        },
      },
    ]);
    expect(deletions[0]?.plan.putCache).toBeUndefined();
  });

  it("a failed clearAll leaves no deferred cleanup", async () => {
    const { h, opening } = await additionStop();
    h.store.fail("clearAll", Infinity);
    opening.resolve(h.store);
    const clearing = tracked(clearAll(h));
    await tick(5000);
    expect(clearing.done).toBe(true);

    const removal = invalidate(h);
    await tick();
    expect(removal.done).toBe(true);
    expect(writes(h.store)).toEqual([]);
  });
});

// Codex gate round 4, R4-4: the stop's deferred cleanup is armed before
// `onStopped` is called, so a removal the callback makes at once waits for it.
describe("a removal made by onStopped itself (Codex gate round 4, R4-4)", () => {
  it("waits for the deferred cleanup, and a later removal writes nothing", async () => {
    let removal: ReturnType<typeof tracked> | undefined;
    const h = harness({
      onStopped: () => {
        removal = tracked(
          Promise.resolve(
            durably(h.persister, "persist", () =>
              h.engine.invalidate("persist", { start: 0, end: 0 }),
            ),
          ).then(() => undefined),
        );
      },
    });
    h.engine.cache(config());
    h.store.seed("persist", fixture({}, [0, 4]));
    h.store.fail("read");
    const cleanup = h.store.gate("write");
    await h.persister.open("persist");
    expect(h.stopped[0]?.reason).toBe("error");
    await tick();
    expect(removal?.done).toBe(false);
    expect(writes(h.store)).toHaveLength(1);
    await cleanup.entered;
    await tick();
    expect(removal?.done).toBe(false);
    cleanup.release();
    await finish((removal as NonNullable<typeof removal>).promise);
    expect(h.store.records("persist")).toEqual({ cache: undefined, pages: [] });

    await finish(
      Promise.resolve(
        durably(h.persister, "persist", () =>
          h.engine.invalidate("persist", { start: 0, end: 0 }),
        ),
      ).then(() => undefined),
    );
    expect(writes(h.store)).toHaveLength(1);
  });
});

// Codex gate round 5, R5-1: a cache stopped by a failed store opening while a
// clearAll is pending. The clear is its deletion, so a removal it recorded
// before the stop answers with the clear job, not at the stop (§4.10.6 (l),
// Success; N58). Orders G (the gate's) and S (the check's shorter one), each
// with the clear's own opening held, resolving and rejecting.
describe("a removal pending when a clearAll's cache stops (Codex gate round 5, R5-1)", () => {
  type Opening = {
    ifExists: boolean;
    gate: ReturnType<typeof deferred<MemoryStore | undefined>>;
  };
  function gatedOpenings(h: ReturnType<typeof harness>): Opening[] {
    const openings: Opening[] = [];
    h.openStore.mockImplementation((options?: { ifExists?: boolean }) => {
      const gate = deferred<MemoryStore | undefined>();
      openings.push({ ifExists: options?.ifExists === true, gate });
      return gate.promise;
    });
    return openings;
  }
  /** A call's answer and the fake time it came at. */
  function answered(promise: unknown): { done: boolean; at: number } {
    const result = { done: false, at: Number.NaN };
    void Promise.resolve(promise).then(() => {
      result.done = true;
      result.at = now();
    });
    return result;
  }
  /** The fake clock's time. */
  const now = (): number => vi.getMockedSystemTime()?.getTime() ?? 0;
  const failed = (): DOMException =>
    new DOMException("open failed", "UnknownError");

  /** Settles the clear's own opening as `outcome`, then checks the answers. */
  async function settle(
    h: ReturnType<typeof harness>,
    clearOpening: Opening | undefined,
    outcome: "hold" | "resolve" | "reject",
    clearing: { done: boolean },
    clearAt: number,
    removals: { done: boolean; at: number }[],
  ): Promise<void> {
    expect(clearOpening?.ifExists).toBe(true);
    expect(clearing.done).toBe(false);
    for (const removal of removals) expect(removal.done).toBe(false);
    if (outcome === "hold") {
      await tick(clearAt + 5000 - now() - 1);
      expect(clearing.done).toBe(false);
      for (const removal of removals) expect(removal.done).toBe(false);
      await tick(1);
    } else if (outcome === "resolve") {
      clearOpening?.gate.resolve(h.store);
      await tick();
    } else {
      clearOpening?.gate.reject(failed());
      await tick();
    }
    expect(clearing.done).toBe(true);
    for (const removal of removals) {
      expect(removal.done).toBe(true);
      expect(removal.at).toBeLessThanOrEqual(clearAt + 5000);
    }
    expect(h.store.records("persist").pages).toHaveLength(
      outcome === "resolve" ? 0 : 2,
    );
  }

  for (const outcome of ["hold", "resolve", "reject"] as const) {
    it(`order G: an invalidate during the second clear's barrier, the clear's opening ${outcome}`, async () => {
      const h = harness();
      const openings = gatedOpenings(h);
      h.engine.clearAll();
      const first = answered(h.persister.clearAll());
      h.engine.cache(config());
      const loading = answered(h.persister.open("persist"));
      await tick();
      openings[0]?.gate.resolve(undefined); // no database
      await tick();
      expect(first.done && loading.done).toBe(true);
      h.engine.put("persist", batch([0, 1, 2, 3, 4, 5]));
      // Another writer creates the database meanwhile.
      h.store.seed("persist", fixture({}, [0, 4]));
      await tick(1000); // the flush starts and opens the store
      expect(openings.map((o) => o.ifExists)).toEqual([true, false]);

      const clearAt = now();
      const clearing = answered(clearAll(h));
      await tick(10);
      h.engine.put("persist", batch([0, 1, 2, 3]));
      const removal = answered(
        durably(h.persister, "persist", () =>
          h.engine.invalidate("persist", { start: 0, end: 1 }),
        ),
      );
      await tick(10);
      openings[1]?.gate.reject(failed());
      await tick();
      expect(h.stopped).toMatchObject([
        { cacheId: "persist", reason: "unavailable" },
      ]);

      await settle(h, openings[2], outcome, clearing, clearAt, [removal]);
    });

    it(`order S: removals before and during the barrier, the clear's opening ${outcome}`, async () => {
      const h = harness();
      const openings = gatedOpenings(h);
      h.store.seed("persist", fixture({}, [0, 4]));
      h.engine.cache(config());
      answered(h.persister.open("persist"));
      await tick();
      const before = answered(
        durably(h.persister, "persist", () => h.engine.clear("persist")),
      );
      await tick(10);
      const clearAt = now();
      const clearing = answered(clearAll(h));
      await tick(10);
      h.engine.put("persist", batch([0, 1, 2, 3]));
      const during = answered(
        durably(h.persister, "persist", () =>
          h.engine.invalidate("persist", { start: 0, end: 1 }),
        ),
      );
      await tick(10);
      openings[0]?.gate.reject(failed());
      await tick();
      expect(h.stopped).toMatchObject([
        { cacheId: "persist", reason: "unavailable" },
      ]);

      await settle(h, openings[1], outcome, clearing, clearAt, [
        before,
        during,
      ]);
    });
  }
});
