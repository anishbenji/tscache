import { describe, expect, it, vi } from "vitest";
import { CacheState } from "../src/engine/cache";
import { Engine } from "../src/engine/engine";
import { Persister } from "../src/persist/persister";
import {
  clearAll,
  fakeTime,
  finish,
  harness,
  opened,
  tick,
  writes,
} from "./persist-harness";
import { MemoryStore } from "./persist-memory-store";
import {
  all,
  allPages,
  batch,
  config,
  expectRecords,
  fixture,
  type RestoreCache,
  rng,
  tracked,
} from "./persist-test-helpers";

fakeTime();
describe("clearAll is a writer barrier (§4.10.6 h2/i–n; rounds 5–6)", () => {
  it.each([true, false])(
    "h2: a new cache starts cold during clear; success=%s",
    async (success) => {
      const h = await opened();
      h.store.seed("B", fixture({ id: "B" }, [0]));
      h.store.seed("C", fixture({ id: "C" }, [4]));
      if (!success) h.store.fail("clearAll", Infinity);
      const gate = h.store.gate("clearAll");
      const clearing = clearAll(h);
      await tick();
      await tick();
      await gate.entered;
      const openings = h.openStore.mock.calls.length;
      const reads = h.store.log.filter((c) => c.kind === "read").length;
      h.engine.cache(config({ id: "B" }));
      await h.persister.open("B");
      expect(h.openStore).toHaveBeenCalledTimes(openings);
      expect(h.store.log.filter((c) => c.kind === "read")).toHaveLength(reads);
      expect(h.engine.get("B", all).timestamps).toEqual(new Float64Array());
      h.engine.put("B", batch([1], [42]));
      const flushing = tracked(h.persister.flush("B"));
      await tick(500);
      expect(flushing.done).toBe(false);
      expect(writes(h.store)).toEqual([]);
      gate.release();
      await tick(success ? 0 : 4500);
      await clearing;
      await flushing.promise;
      if (success) {
        expect(writes(h.store)[0]?.plan.deletePages).toEqual(allPages);
        expectRecords(h.store.records("B"), h.engine, "B");
        h.store.seed("C", fixture({ id: "C" }, [7]));
        h.engine.cache(config({ id: "C" }));
        await h.persister.open("C");
        // Decision #151 D, fence 1 (step 152): later opens still start cold.
        expect(h.store.log.filter((c) => c.kind === "read")).toHaveLength(
          reads,
        );
        expect(h.engine.get("C", all).timestamps).toHaveLength(0);
      } else {
        expect(writes(h.store)).toEqual([]);
        expect(h.stopped.map((e) => e.cacheId).sort()).toEqual([
          "B",
          "persist",
        ]);
        const before = h.store.log.length;
        h.engine.cache(config({ id: "C" }));
        await h.persister.open("C");
        expect(h.store.log).toHaveLength(before);
        expect(h.stopped.at(-1)).toEqual({ ...h.stopped[0], cacheId: "C" });
      }
    },
  );
  it.each([1, Infinity])(
    "i/R6-1: no write between rejected clear and retry; failures=%s",
    async (failures) => {
      const h = await opened();
      h.engine.put("persist", batch([0, 1], [10, 10]));
      await finish(h.persister.flush());
      h.store.log.length = 0;
      h.store.fail("clearAll", failures);
      const clearing = tracked(clearAll(h));
      await tick();
      await tick(100);
      h.engine.put("persist", batch([0], [20]));
      h.engine.invalidate("persist", { start: 1, end: 1 });
      const durable = tracked(h.persister.durable("persist"));
      await tick(899);
      expect(writes(h.store)).toEqual([]);
      expect(durable.done).toBe(false);
      expect(clearing.done).toBe(false);
      if (failures === 1) {
        // Hold the post-barrier flush so durability is proved by the clear itself.
        const write = h.store.gate("write");
        await tick(1);
        await clearing.promise;
        await durable.promise;
        expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(
          2,
        );
        const flush = h.persister.flush();
        await tick();
        await write.entered;
        expect(durable.done).toBe(true);
        expect(writes(h.store)[0]?.plan.strict).toBe(false);
        write.release();
        await flush;
        expectRecords(h.store.records("persist"), h.engine);
        const engine = new Engine();
        engine.cache(config());
        const p = new Persister(engine, async () => h.store);
        await p.open("persist");
        expect(engine.get("persist", { start: 0, end: 1 })).toMatchObject({
          timestamps: new Float64Array([0]),
          fields: { value: new Float64Array([20]) },
          coverage: [{ start: 0, end: 0 }],
        });
      } else {
        await tick(4001);
        await clearing.promise;
        await durable.promise;
        expect(writes(h.store)).toEqual([]);
        expect(h.stopped).toHaveLength(1);
        expect(h.stopped[0]?.reason).toBe("error");
      }
    },
  );
  it.each(["UnknownError", "QuotaExceededError", "hung"])(
    "j: an attempt running at the call is final: %s",
    async (outcome) => {
      const h = await opened();
      h.engine.put("persist", batch([0]));
      const gate = h.store.gate("write");
      const flush = h.persister.flush();
      await tick();
      await gate.entered;
      const clearing = tracked(clearAll(h));
      await tick();
      if (outcome === "hung") {
        await tick(5000);
        await flush;
        // The clear may time out too; that failure, unlike the final flush, stops.
        expect(h.stopped.every((e) => e.reason !== "quota-exceeded")).toBe(
          true,
        );
        expect(writes(h.store)).toHaveLength(1);
        gate.release();
        await tick();
        await clearing.promise;
      } else {
        gate.reject(
          Object.assign(new Error("final attempt rejected"), { name: outcome }),
        );
        await flush;
        await tick();
        await clearing.promise;
        expect(h.stopped).toEqual([]);
        expect(writes(h.store)).toHaveLength(1);
        await tick(10000);
        expect(writes(h.store)).toHaveLength(1);
      }
    },
  );
  it("j: final running attempt reaching its deadline does not stop its cache when clear still has time", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    const gate = h.store.gate("write");
    const flush = h.persister.flush();
    await tick();
    await gate.entered;
    await tick(1000);
    const clearing = clearAll(h);
    await tick(4000);
    await flush;
    expect(h.stopped).toEqual([]);
    expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(1);
    gate.release();
    await tick();
    await clearing;
    expect(h.stopped).toEqual([]);
    expect(writes(h.store)).toHaveLength(1);
  });
  it("j: a removal whose final attempt is rejected waits for the clear, not for its own deadline", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    const gate = h.store.gate("write");
    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    await gate.entered;
    await tick(1000);
    const clear = h.store.gate("clearAll");
    const clearing = tracked(clearAll(h));
    gate.reject(new Error("final attempt rejected"));
    // The removal's own deadline (5000 ms) passes; the clear's (6000 ms) has not.
    await tick(4500);
    expect(durable.done).toBe(false);
    expect(clearing.done).toBe(false);
    clear.release();
    await tick();
    expect(clearing.done).toBe(true);
    expect(durable.done).toBe(true);
    expect(h.stopped).toEqual([]);
    expect(writes(h.store)).toHaveLength(1);
  });
  it("j: queued flush and scheduled retry are absorbed; their waiters join clear settlement", async () => {
    const h = await opened();
    h.engine.cache(config({ id: "B" }));
    await h.persister.open("B");
    h.store.fail("write", 1);
    h.engine.put("persist", batch([0]));
    const retry = tracked(h.persister.flush("persist"));
    await tick();
    h.engine.cache(config({ id: "C" }));
    await h.persister.open("C");
    h.engine.put("C", batch([0]));
    const running = h.store.gate("write");
    const current = h.persister.flush("C");
    await tick();
    await running.entered;
    h.engine.put("B", batch([4]));
    const queued = tracked(h.persister.flush("B"));
    const gate = h.store.gate("clearAll");
    const clearing = clearAll(h);
    running.release();
    await current;
    await tick();
    await gate.entered;
    expect(retry.done).toBe(false);
    expect(queued.done).toBe(false);
    const count = writes(h.store).length;
    await tick(1000);
    expect(writes(h.store)).toHaveLength(count);
    gate.release();
    await clearing;
    await Promise.all([retry.promise, queued.promise]);
    await tick(10000);
    expect(writes(h.store)).toHaveLength(count);
    expect(h.stopped).toEqual([]);
  });
  it("j: cleanup queued before the call runs before the first clear attempt", async () => {
    const h = await opened();
    h.engine.cache(config({ id: "B" }));
    await h.persister.open("B");
    // C's read starts before A's write, so A's held write does not delay it.
    h.engine.cache(config({ id: "C" }));
    const read = h.store.gate("read");
    const openingC = h.persister.open("C");
    await tick();
    await read.entered;
    h.engine.put("persist", batch([0]));
    const running = h.store.gate("write");
    const flushing = h.persister.flush();
    await tick();
    await running.entered;
    // C's failed restore queues a cleanup while the writer is occupied by A.
    // A rejected read no longer cleans up (user decision 95); a restore
    // failure still does.
    vi.spyOn(
      CacheState.prototype as RestoreCache,
      "restore",
    ).mockImplementationOnce(() => {
      throw new RangeError("planted restore failure");
    });
    read.release();
    await openingC;
    const clearing = clearAll(h);
    running.release();
    await flushing;
    await tick();
    await clearing;
    expect(
      h.store.log
        .filter((c) => c.kind !== "read")
        .map((c) => (c.kind === "write" ? `${c.kind}:${c.cacheId}` : c.kind)),
    ).toEqual(["write:persist", "write:C", "clearAll"]);
  });
  it("j: a queued removal becomes durable at clear success without a cache write", async () => {
    const h = await opened();
    h.engine.put("persist", batch([0]));
    await finish(h.persister.flush());
    h.store.log.length = 0;
    h.engine.invalidate("persist", { start: 0, end: 0 });
    const durable = tracked(h.persister.durable("persist"));
    const gate = h.store.gate("clearAll");
    const clearing = clearAll(h);
    await tick();
    await tick();
    await gate.entered;
    expect(durable.done).toBe(false);
    gate.release();
    await clearing;
    await durable.promise;
    expect(writes(h.store)).toEqual([]);
  });
  it("k: held requests get a fresh deadline from settlement, after a 4999ms barrier", async () => {
    const h = await opened();
    const clear = h.store.gate("clearAll");
    const clearing = clearAll(h);
    await tick();
    await tick();
    await clear.entered;
    await tick(10);
    h.engine.put("persist", batch([0]));
    await tick(4989);
    const write = h.store.gate("write");
    clear.release();
    await clearing;
    await tick();
    await tick();
    await write.entered;
    await tick(2000);
    expect(h.stopped).toEqual([]);
    write.release();
    await tick();
    await finish(h.persister.flush());
    expectRecords(h.store.records("persist"), h.engine);
  });
  it("k: maxDelayMs cap passing during barrier makes the flush due at settlement", async () => {
    const h = await opened({}, { maxDelayMs: 2000 });
    const clear = h.store.gate("clearAll");
    const clearing = clearAll(h);
    await tick();
    await tick();
    await clear.entered;
    await tick(10);
    for (let i = 0; i < 9; i++) {
      h.engine.put("persist", batch([i]));
      await tick(500);
    }
    await tick(489);
    h.engine.put("persist", batch([9]));
    expect(writes(h.store)).toEqual([]);
    const write = h.store.gate("write");
    clear.release();
    await clearing;
    await tick();
    await tick();
    await write.entered;
    write.release();
    await tick();
    expectRecords(h.store.records("persist"), h.engine);
    expect(h.stopped).toEqual([]);
  });
  it.each(["invalidate", "clear", "watermark-back", "version"])(
    "l: %s during barrier is durable at settlement; next plan is relaxed",
    async (operation) => {
      const h = await opened({ finalizedUntil: 20, version: "v1" });
      const gate = h.store.gate("clearAll");
      const clearing = clearAll(h);
      await tick();
      await tick();
      await gate.entered;
      await tick(100);
      h.engine.put("persist", batch([0, 7]));
      switch (operation) {
        case "invalidate":
          h.engine.invalidate("persist", { start: 7, end: 7 });
          break;
        case "clear":
          h.engine.clear("persist");
          break;
        case "watermark-back":
          h.engine.setFinalizedUntil("persist", 5);
          break;
        case "version":
          h.engine.put("persist", { ...batch([0]), meta: { version: "v2" } });
          break;
      }
      const durable = tracked(h.persister.durable("persist"));
      await tick(100);
      expect(durable.done).toBe(false);
      expect(writes(h.store)).toEqual([]);
      const next = h.store.gate("write");
      gate.release();
      await clearing;
      await durable.promise;
      h.engine.put("persist", batch([1]));
      const flush = h.persister.flush();
      await tick();
      await next.entered;
      expect(writes(h.store)[0]?.plan.strict).toBe(false);
      next.release();
      await flush;
      expectRecords(h.store.records("persist"), h.engine);
    },
  );
  it.each(["queued", "between attempts", "during attempt"])(
    "m: second clear while %s joins the first deadline and attempts",
    async (phase) => {
      const h = await opened();
      let release: (() => void) | undefined;
      if (phase === "queued") {
        h.engine.put("persist", batch([0]));
        const running = h.store.gate("write");
        void h.persister.flush();
        await tick();
        await running.entered;
        release = running.release;
      }
      if (phase === "between attempts") h.store.fail("clearAll", Infinity);
      const gate =
        phase === "during attempt" ? h.store.gate("clearAll") : undefined;
      const first = tracked(clearAll(h));
      await tick();
      if (gate !== undefined) await gate.entered;
      await tick(700);
      const second = tracked(clearAll(h));
      await tick();
      expect(first.done).toBe(false);
      expect(second.done).toBe(false);
      if (phase === "between attempts") {
        await tick(4299);
        expect(second.done).toBe(false);
        await tick(1);
        await Promise.all([first.promise, second.promise]);
        expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(
          5,
        );
        expect(h.stopped).toHaveLength(1);
      } else {
        release?.();
        gate?.release();
        await tick();
        await Promise.all([first.promise, second.promise]);
        expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(
          1,
        );
        expect(h.stopped).toEqual([]);
      }
    },
  );
  it("n: failed clear stops all tracked and later opens once, no reads/cleanup; later clear still runs", async () => {
    const h = await opened();
    h.store.fail("clearAll", Infinity);
    const clearing = clearAll(h);
    await tick();
    h.engine.cache(config({ id: "during" }));
    await h.persister.open("during");
    await tick(5000);
    await clearing;
    expect(h.stopped.map((e) => e.cacheId).sort()).toEqual([
      "during",
      "persist",
    ]);
    expect(writes(h.store)).toEqual([]);
    const count = h.store.log.length;
    h.engine.cache(config({ id: "later" }));
    await h.persister.open("later");
    await h.persister.open("later");
    expect(h.store.log).toHaveLength(count);
    expect(h.stopped.filter((e) => e.cacheId === "later")).toHaveLength(1);
    expect(h.stopped.at(-1)).toEqual({ ...h.stopped[0], cacheId: "later" });
    h.store.recover("clearAll");
    const again = clearAll(h);
    await tick();
    await again;
    expect(h.store.log.at(-1)?.kind).toBe("clearAll");
    expect(h.stopped).toHaveLength(3);
    expect(writes(h.store)).toEqual([]);
  });
  it.each(["before removal", "after removal"])(
    "f: rejected or hung clear %s keeps durable under two deadlines",
    async (order) => {
      for (const held of [false, true]) {
        const h = await opened();
        h.engine.put("persist", batch([0]));
        await finish(h.persister.flush());
        const gate = held ? h.store.gate("clearAll") : undefined;
        if (!held) h.store.fail("clearAll", Infinity);
        let clearing: Promise<void>;
        if (order === "before removal") {
          clearing = clearAll(h);
          await tick();
          h.engine.invalidate("persist", { start: 0, end: 0 });
        } else {
          h.engine.invalidate("persist", { start: 0, end: 0 });
          clearing = clearAll(h);
        }
        const durable = h.persister.durable("persist");
        await tick(10000);
        await durable;
        await clearing;
        expect(h.stopped).toHaveLength(1);
        gate?.release();
        await tick();
      }
    },
  );
  it.each([38, 6101, 0xabcdef])(
    "i: seeded barrier interleavings seed=%i start no read/write until settlement",
    async (seed) => {
      const random = rng(seed);
      const h = await opened();
      for (let round = 0; round < 12; round++) {
        h.store.fail("clearAll", random(3));
        const gate = h.store.gate("clearAll");
        const clearing = clearAll(h);
        const boundary = h.store.log.length;
        await tick();
        await tick();
        await gate.entered;
        const flushes: Promise<void>[] = [];
        for (let i = 0; i < 12; i++) {
          const id = `cold-${round}-${i}`;
          switch (random(5)) {
            case 0:
              h.engine.put("persist", batch([random(8)]));
              break;
            case 1:
              h.engine.invalidate("persist", { start: 0, end: 0 });
              break;
            case 2:
              flushes.push(h.persister.flush());
              break;
            case 3:
              h.engine.cache(config({ id }));
              await h.persister.open(id);
              break;
            case 4:
              h.engine.setFinalizedUntil("persist", 8 + random(8));
              break;
          }
          await tick(random(25));
        }
        expect(
          h.store.log.slice(boundary).every((c) => c.kind === "clearAll"),
        ).toBe(true);
        gate.release();
        await tick(3000);
        await clearing;
        await Promise.all(flushes);
        await finish(h.persister.flush());
        expect(h.stopped).toEqual([]);
        expectRecords(h.store.records("persist"), h.engine);
      }
    },
  );
});

describe("clear barrier failure edges (§4.10.6 l/n)", () => {
  it.each(["invalidate", "clear", "watermark-back", "version"])(
    "l: %s during a failing barrier resolves through its stop without cleanup",
    async (op) => {
      const h = await opened({ version: "v1", finalizedUntil: 20 });
      h.store.fail("clearAll", Infinity);
      const clearing = tracked(clearAll(h));
      await tick(100);
      h.engine.put("persist", batch([0, 7]));
      if (op === "invalidate")
        h.engine.invalidate("persist", { start: 7, end: 7 });
      if (op === "clear") h.engine.clear("persist");
      if (op === "watermark-back") h.engine.setFinalizedUntil("persist", 5);
      if (op === "version")
        h.engine.put("persist", { ...batch([0]), meta: { version: "v2" } });
      const durable = tracked(h.persister.durable("persist"));
      await tick(4899);
      expect(durable.done).toBe(false);
      expect(clearing.done).toBe(false);
      expect(writes(h.store)).toEqual([]);
      await tick(1);
      await durable.promise;
      await clearing.promise;
      expect(h.stopped).toHaveLength(1);
      expect(writes(h.store)).toEqual([]);
    },
  );
});

describe("barrier before the first store opening (§4.10.5 rule 3, §4.10.6)", () => {
  it("a cold open starts no competing store opening; after an absent database its held flush creates one", async () => {
    const engine = new Engine();
    const { MemoryStore, deferred } = await import("./persist-memory-store");
    const store = new MemoryStore();
    const first = deferred<typeof store | undefined>();
    const options: ({ ifExists?: boolean } | undefined)[] = [];
    const p = new Persister(engine, (o?: { ifExists?: boolean }) => {
      options.push(o);
      return options.length === 1 ? first.promise : Promise.resolve(store);
    });
    const clearing = p.clearAll();
    await tick();
    engine.cache(config({ id: "B" }));
    await p.open("B");
    expect(options).toEqual([{ ifExists: true }]);
    expect(store.log).toEqual([]);
    engine.put("B", batch([0], [42]));
    const flushing = p.flush("B");
    await tick();
    expect(store.log).toEqual([]);
    first.resolve(undefined);
    await clearing;
    await tick();
    await flushing;
    expect(options).toEqual([{ ifExists: true }, undefined]);
    expect(store.log.map((c) => c.kind)).toEqual(["write"]);
    expect(writes(store)[0]?.plan.deletePages).toEqual(allPages);
    expectRecords(store.records("B"), engine, "B");
  });
  it("a store opening failure settles the clear and stops tracked and later caches without cleanup", async () => {
    const engine = new Engine();
    const { deferred } = await import("./persist-memory-store");
    const opening = deferred<never>();
    const stopped: unknown[] = [];
    const p = new Persister(engine, () => opening.promise, {
      onStopped: (e: unknown) => stopped.push(e),
    });
    const clearing = p.clearAll();
    await tick();
    engine.cache(config());
    await p.open("persist");
    opening.reject(new DOMException("blocked", "SecurityError"));
    await clearing;
    expect(stopped).toEqual([
      {
        cacheId: "persist",
        reason: "unavailable",
        error: { name: "SecurityError", message: "blocked" },
      },
    ]);
    engine.cache(config({ id: "later" }));
    await p.open("later");
    expect(stopped).toHaveLength(2);
    expect(stopped[1]).toEqual({ ...(stopped[0] as object), cacheId: "later" });
  });
  it("close requested during a barrier waits for the clear and held flush, then closes", async () => {
    const h = await opened();
    const gate = h.store.gate("clearAll");
    const clearing = clearAll(h);
    await tick();
    await gate.entered;
    h.engine.put("persist", batch([0]));
    const closing = tracked(h.persister.close());
    await tick();
    expect(closing.done).toBe(false);
    const write = h.store.gate("write");
    gate.release();
    await clearing;
    await tick();
    await write.entered;
    expect(closing.done).toBe(false);
    write.release();
    await closing.promise;
    expectRecords(h.store.records("persist"), h.engine);
    await expect(h.store.read("persist")).rejects.toMatchObject({
      name: "InvalidStateError",
    });
  });
});

describe("the logout fence (§4.10.5 rule 3, step 152)", () => {
  it("a first open after a successful clear reads nothing and rewrites on flush", async () => {
    const h = await opened();
    await finish(clearAll(h));
    h.store.seed("C", fixture({ id: "C" }, [7]));
    const openings = h.openStore.mock.calls.length;
    const reads = h.store.log.filter((c) => c.kind === "read").length;
    h.engine.cache(config({ id: "C" }));
    await h.persister.open("C");

    expect(h.store.log.filter((c) => c.kind === "read")).toHaveLength(reads);
    expect(h.openStore).toHaveBeenCalledTimes(openings);
    expect(h.engine.get("C", all).timestamps).toHaveLength(0);
    expect(h.stopped).toEqual([]);

    h.engine.put("C", batch([1], [42]));
    await finish(h.persister.flush("C"));
    expect(writes(h.store)).toHaveLength(1);
    expect(writes(h.store)[0]?.plan.deletePages).toEqual(allPages);
    expectRecords(h.store.records("C"), h.engine, "C");
  });

  it("an idle first open after a clear deletes the cache's records after the quiet spell", async () => {
    // Codex round 3 of step 152, finding 1: the open itself schedules the
    // rewrite, with no put or flush (§4.10.6, Open).
    const h = await opened();
    await finish(clearAll(h));
    h.store.seed("C", fixture({ id: "C" }, [7]));
    h.engine.cache(config({ id: "C" }));
    await h.persister.open("C");
    // Codex round 4 of step 152, finding 1: nothing is written before the
    // quiet spell ends.
    await tick(999);
    expect(writes(h.store)).toHaveLength(0);
    expect(h.store.records("C").pages).not.toEqual([]);
    await tick(1);

    expect(writes(h.store)).toHaveLength(1);
    expect(writes(h.store)[0]?.plan.deletePages).toEqual(allPages);
    expect(h.store.records("C").pages).toEqual([]);
    expect(h.stopped).toEqual([]);
  });

  it("a later clear takes over the rewrite mark: the next flush writes only the dirty page", async () => {
    // Codex round 2 of step 152, finding 3: the mark of an open after a clear
    // is dirty state, which a later clearAll takes over and drops (§4.10.6, Open).
    const h = await opened();
    await finish(clearAll(h));
    h.engine.cache(config({ id: "C" }));
    await h.persister.open("C");
    await finish(clearAll(h));

    h.engine.put("C", batch([1], [42]));
    await finish(h.persister.flush("C"));
    expect(writes(h.store)).toHaveLength(1);
    expect(writes(h.store)[0]?.plan.deletePages).toEqual([
      { start: 0, end: 0 },
    ]);
    expect(writes(h.store)[0]?.plan.putPages.map((p) => p.page)).toEqual([0]);
    expectRecords(h.store.records("C"), h.engine, "C");
    expect(h.stopped).toEqual([]);
  });

  it("after a clear found no database, the first flush opens the store for a rewrite", async () => {
    const engine = new Engine();
    const store = new MemoryStore();
    const openStore = vi.fn(async (options?: { ifExists?: boolean }) =>
      options?.ifExists ? undefined : store,
    );
    const persister = new Persister(engine, openStore);
    await finish(clearAll({ engine, persister }));
    expect(openStore.mock.calls).toEqual([[{ ifExists: true }]]);

    store.seed("persist", fixture({}, [7]));
    engine.cache(config());
    await persister.open("persist");
    expect(openStore).toHaveBeenCalledTimes(1);
    expect(store.log).toEqual([]);
    expect(engine.get("persist", all).timestamps).toHaveLength(0);

    engine.put("persist", batch([1], [42]));
    await finish(persister.flush("persist"));
    expect(openStore).toHaveBeenCalledTimes(2);
    expect(openStore.mock.calls[1]?.[0]).toBeUndefined();
    expect(writes(store)).toHaveLength(1);
    expect(writes(store)[0]?.plan.deletePages).toEqual(allPages);
    expectRecords(store.records("persist"), engine);
  });

  it("the fence survives a joining clear and further clears", async () => {
    const h = await opened();
    const gate = h.store.gate("clearAll");
    const first = clearAll(h);
    await tick();
    await gate.entered;
    const joined = clearAll(h);
    gate.release();
    await finish(Promise.all([first, joined]).then(() => undefined));
    expect(h.store.log.filter((c) => c.kind === "clearAll")).toHaveLength(1);

    h.store.seed("B", fixture({ id: "B" }, [7]));
    h.engine.cache(config({ id: "B" }));
    await h.persister.open("B");
    await finish(clearAll(h));
    await finish(clearAll(h));
    h.store.seed("C", fixture({ id: "C" }, [8]));
    h.engine.cache(config({ id: "C" }));
    await h.persister.open("C");

    expect(h.store.log.filter((c) => c.kind === "read")).toEqual([
      expect.objectContaining({ cacheId: "persist" }),
    ]);
  });

  it("a cache tracked before the clear keeps its first open promise without another read", async () => {
    const h = harness();
    h.engine.cache(config({ id: "A" }));
    h.store.seed("A", fixture({ id: "A" }, [7]));
    const first = h.persister.open("A");
    await first;

    await finish(clearAll(h));
    const reads = h.store.log.filter((c) => c.kind === "read").length;
    expect(h.persister.open("A")).toBe(first);
    expect(h.store.log.filter((c) => c.kind === "read")).toHaveLength(reads);
    expect(h.engine.get("A", all).timestamps).toHaveLength(0);
  });

  it("a load pending at the clear is abandoned and its records are deleted", async () => {
    const h = await opened();
    h.store.seed("B", fixture({ id: "B" }, [7]));
    h.engine.cache(config({ id: "B" }));
    const gate = h.store.gate("read");
    const opening = h.persister.open("B");
    await gate.entered;

    const clearing = clearAll(h);
    await opening;
    await finish(clearing);
    gate.release();
    await tick();

    expect(h.store.log.slice(-2)).toEqual([
      { kind: "read", cacheId: "B", settled: true },
      { kind: "clearAll", settled: true },
    ]);
    expect(h.engine.get("B", all).timestamps).toHaveLength(0);
    expectRecords(h.store.records("B"), h.engine, "B");
  });
});
