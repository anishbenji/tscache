import { expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { pageOf } from "../src/engine/merge";
import { durably, Persister } from "../src/persist/persister";
import type { PageRange, StoredCache } from "../src/persist/store";
import { PAGE_BYTES, span } from "./m3-memory-helpers";
import {
  clearAll,
  fakeTime,
  finish,
  harness,
  tick,
  writes,
} from "./persist-harness";
import { deferred, MemoryStore } from "./persist-memory-store";
import {
  all,
  allPages,
  batch,
  config,
  deletionLayout,
  fixture,
  requireCache,
  tracked,
} from "./persist-test-helpers";

fakeTime();

const id = "persist";
const debounceMs = 10;
const timeoutMs = 25;
const options = { debounceMs, timeoutMs };
const page1 = [span(1)];
const stopped = [{ cacheId: id, reason: "superseded" }];

function seeded(records = fixture({}, [0, 4, 5, 7, 8]), settings = config()) {
  const h = harness(options);
  h.store.seed(id, records);
  h.engine.cache(settings);
  return h;
}

function removing(h: ReturnType<typeof harness>, op: () => void) {
  return tracked(
    Promise.resolve(durably(h.persister, id, op)).then(() => undefined),
  );
}

function deletion(deletePages: PageRange[], settled: boolean) {
  return {
    kind: "write",
    cacheId: id,
    settled,
    plan: {
      deletePages,
      putPages: [],
      putCache: undefined,
      strict: true,
      // Step 150 S1.1: every superseded deletion names its page layout.
      deleteAllOnConfigMismatch: deletionLayout(),
    },
  };
}

async function checkDeletion(
  h: ReturnType<typeof harness>,
  op: () => void,
  deletePages: PageRange[],
  remaining: StoredCache,
) {
  const gate = h.store.gate("write");
  const answer = removing(h, op);
  await tick();
  expect(answer.done).toBe(false);
  expect(writes(h.store)).toStrictEqual([deletion(deletePages, false)]);
  gate.release();
  await tick();
  expect(answer.done).toBe(true);
  expect(writes(h.store)).toStrictEqual([deletion(deletePages, true)]);
  expect(h.store.records(id)).toEqual(remaining);
}

async function checkReloads(
  current: ReturnType<typeof harness>,
  store: MemoryStore,
  settings: ReturnType<typeof config>,
  expected: number[],
) {
  const later = harness(options, store);
  for (const { engine, persister } of [current, later]) {
    engine.cache(settings);
    await persister.open(id);
    expect(engine.get(id, span(4, 7)).timestamps).toHaveLength(0);
    expect(engine.coverage(id, span(4, 7))).toEqual([]);
    expect(engine.get(id, all).timestamps).toEqual(new Float64Array(expected));
    // Step 150 correction (reviews/step-150/test-claims-check.md, claim 1): the seeded put covers
    // slots 0-8, so the untouched stored page 0 covers {0,3}, as the record checkDeletion keeps.
    expect(engine.coverage(id, all)).toEqual(
      expected.map((t) => (t === 0 ? span(0, 3) : span(t))),
    );
  }
}

it("C1: deleting part of page 1 withdraws that stored page from both later loads", async () => {
  const records = fixture({}, [0, 4, 5, 7, 8]);
  const h = seeded(records);
  const current = harness(options, h.store);
  await h.persister.open(id);
  h.persister.supersede();
  await checkDeletion(h, () => h.engine.invalidate(id, span(5)), page1, {
    cache: records.cache,
    pages: records.pages.filter(({ page }) => page !== 1),
  });
  await checkReloads(current, h.store, config(), [0, 8]);
});

it("C2: clear withdraws all stored pages from both later loads", async () => {
  const records = fixture({}, [0, 4, 5, 7, 8]);
  const h = seeded(records);
  const current = harness(options, h.store);
  await h.persister.open(id);
  h.persister.supersede();
  await checkDeletion(h, () => h.engine.clear(id), allPages, {
    cache: records.cache,
    pages: [],
  });
  await checkReloads(current, h.store, config(), []);
});

it.each([
  { label: "moves back", settings: config({ finalizedUntil: 12 }) },
  { label: "is set first", settings: config() },
])(
  "C3: a watermark that $label deletes from page 1 onward",
  async ({ settings }) => {
    const records = fixture(settings, [0, 4, 5, 7, 8]);
    const h = seeded(records, settings);
    const current = harness(options, h.store);
    await h.persister.open(id);
    h.persister.supersede();
    await checkDeletion(
      h,
      () => h.engine.setFinalizedUntil(id, 5),
      [span(1, pageOf(Number.MAX_SAFE_INTEGER, settings.segmentSlotCap ?? 4))],
      {
        cache: records.cache,
        pages: records.pages.filter(({ page }) => page === 0),
      },
    );
    await checkReloads(current, h.store, settings, [0]);
  },
);

it("C4: a newer version clears stored pages without persisting the new version or batch", async () => {
  const settings = config({ version: "v1" });
  const records = fixture(settings, [0, 4, 8]);
  const h = seeded(records, settings);
  await h.persister.open(id);
  h.persister.supersede();
  await checkDeletion(
    h,
    () => {
      h.engine.put(id, { ...batch([12]), meta: { version: "v2" } });
    },
    allPages,
    { cache: records.cache, pages: [] },
  );
});

async function changedAfterSupersede() {
  const settings = config({ finalizedUntil: 4 });
  const store = new MemoryStore();
  store.seed(id, fixture(settings, [0]));
  const engine = new Engine({ memoryBudget: 2 * PAGE_BYTES });
  const persister = new Persister(engine, async () => store, options);
  engine.cache(settings);
  await persister.open(id);
  persister.supersede();

  engine.setFinalizedUntil(id, 40);
  engine.put(id, batch([4]));
  engine.put(id, batch([8]));
  const donor = new Engine();
  donor.cache(settings);
  donor.setFinalizedUntil(id, 40);
  donor.put(id, batch([12]));
  expect(engine.hydrate(id, donor.snapshot(id, all)).applied).toEqual([
    span(12),
  ]);
  expect(engine.memoryStats().evictedPages).toBeGreaterThan(0);

  await finish(persister.flush());
  await tick(timeoutMs);
  expect(writes(store)).toEqual([]);
  return { engine, store };
}

it("C5 guard: puts, hydrate, a forward watermark and evictions write nothing", async () => {
  await changedAfterSupersede();
});

it("C5: the only write after data changes and evictions is the invalidation's deletion", async () => {
  const { engine, store } = await changedAfterSupersede();
  engine.invalidate(id, span(8));
  await tick();
  expect(writes(store)).toStrictEqual([deletion([span(2)], true)]);
});

it("C6a: a held deletion answers at its deadline and the next one carries its pages", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const gate = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(timeoutMs - 1);
  expect(answer.done).toBe(false);
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);
  await tick(1);
  expect(answer.done).toBe(true);
  expect(h.stopped).toEqual(stopped);

  gate.reject(new Error("late write rejection"));
  const next = removing(h, () => h.engine.invalidate(id, span(8)));
  await tick();
  expect(next.done).toBe(true);
  expect(writes(h.store)).toStrictEqual([
    deletion(page1, true),
    deletion([span(1, 2)], true),
  ]);
  expect(h.stopped).toEqual(stopped);
});

it("a held clear answers at its deadline and the next deletion still covers every page", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const gate = h.store.gate("write");
  const clearing = removing(h, () => h.engine.clear(id));
  await tick(timeoutMs - 1);
  expect(clearing.done).toBe(false);
  expect(writes(h.store)).toStrictEqual([deletion(allPages, false)]);
  await tick(1);
  expect(clearing.done).toBe(true);

  gate.reject(new Error("late clear rejection"));
  const next = removing(h, () => h.engine.invalidate(id, span(8)));
  await finish(next.promise);
  expect(writes(h.store)).toStrictEqual([
    deletion(allPages, true),
    deletion(allPages, true),
  ]);
  expect(h.store.records(id).pages).toEqual([]);
});

it.each([
  { label: "C6b", name: "UnknownError" },
  { label: "C6c", name: "QuotaExceededError" },
])(
  "$label: a deletion rejected with $name retries after debounceMs",
  async ({ name }) => {
    const h = seeded();
    await h.persister.open(id);
    h.persister.supersede();
    h.store.fail("write", 1, name);
    const answer = removing(h, () => h.engine.invalidate(id, span(5)));
    // Step 150 correction (reviews/step-150/test-claims-check.md, claim 2): a gate holds the next
    // write, so it is created after the first attempt has started and been rejected.
    await tick();
    const retry = h.store.gate("write");
    await tick(debounceMs - 1);
    expect(answer.done).toBe(false);
    expect(writes(h.store)).toStrictEqual([deletion(page1, true)]);
    await tick(1);
    expect(answer.done).toBe(false);
    expect(writes(h.store)).toStrictEqual([
      deletion(page1, true),
      deletion(page1, false),
    ]);
    retry.release();
    await tick();
    expect(answer.done).toBe(true);
    expect(h.stopped).toEqual(stopped);
  },
);

it.each(["running", "queued"] as const)(
  "C7: a removal waiting on a %s flush at supersede waits for a deletion of both dirty pages",
  async (state) => {
    const h = seeded();
    await h.persister.open(id);
    const abandoned = state === "running" ? h.store.gate("write") : undefined;
    const gate = h.store.gate("write");
    h.engine.put(id, batch([0, 4]));
    const answer = removing(h, () => h.engine.invalidate(id, span(0)));
    if (abandoned !== undefined) {
      await tick();
      expect(writes(h.store)).toHaveLength(1);
      expect(writes(h.store)[0]?.plan.deletePages).toEqual([span(0, 1)]);
      expect(writes(h.store)[0]?.settled).toBe(false);
    } else {
      expect(writes(h.store)).toEqual([]);
    }
    expect(answer.done).toBe(false);
    h.persister.supersede();
    await tick();
    expect(answer.done).toBe(false);
    abandoned?.release();
    await tick();
    expect(answer.done).toBe(false);
    if (abandoned !== undefined) expect(writes(h.store)[0]?.settled).toBe(true);
    expect(writes(h.store).slice(state === "running" ? 1 : 0)).toStrictEqual([
      deletion([span(0, 1)], false),
    ]);
    gate.release();
    // Only the current fake-clock turn runs, inside the removal's deadline.
    await tick();
    expect(answer.done).toBe(true);
    expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([2]);
  },
);

it("supersede carries every page from an abandoned clear flush", async () => {
  const h = seeded();
  await h.persister.open(id);
  const abandoned = h.store.gate("write");
  const answer = removing(h, () => h.engine.clear(id));
  await tick();
  expect(writes(h.store)).toMatchObject([
    { settled: false, plan: { deletePages: allPages, strict: true } },
  ]);

  const carried = h.store.gate("write");
  h.persister.supersede();
  abandoned.reject(new Error("abandoned clear failed"));
  await tick();
  expect(answer.done).toBe(false);
  expect(writes(h.store).slice(1)).toStrictEqual([deletion(allPages, false)]);

  carried.release();
  await finish(answer.promise);
  expect(h.store.records(id).pages).toEqual([]);
});

it.each(["succeeds", "fails at its deadline"] as const)(
  "C8: a removal joins the superseded worker's clearAll that %s",
  async (outcome) => {
    const h = seeded();
    await h.persister.open(id);
    h.persister.supersede();
    const gate = h.store.gate("clearAll");
    const clearing = tracked(clearAll(h));
    await tick();
    expect(h.store.log.slice(1)).toEqual([
      { kind: "clearAll", settled: false },
    ]);

    const answer = removing(h, () => h.engine.invalidate(id, span(5)));
    await tick();
    expect(clearing.done).toBe(false);
    expect(answer.done).toBe(false);
    if (outcome === "succeeds") {
      gate.release();
      await tick();
    } else {
      // Reject this attempt and every retry, so the clear exhausts its deadline.
      h.store.fail("clearAll", Infinity);
      gate.reject(new Error("disk clear failed"));
      await tick(timeoutMs - 1);
      expect(clearing.done).toBe(false);
      expect(answer.done).toBe(false);
      await tick(1);
    }
    expect(clearing.done).toBe(true);
    expect(answer.done).toBe(true);
    expect(writes(h.store)).toEqual([]);
  },
);

it("C10: a cache first opened after supersede does not read and can delete", async () => {
  const records = fixture({}, [0, 4, 5, 7, 8]);
  const h = seeded(records);
  h.persister.supersede();
  await h.persister.open(id);
  expect(h.store.log).toEqual([]);
  h.engine.put(id, batch([5]));
  await checkDeletion(h, () => h.engine.invalidate(id, span(5)), page1, {
    cache: records.cache,
    pages: records.pages.filter(({ page }) => page !== 1),
  });
});

it("C11: durable waits for the deletion after supersede", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const gate = h.store.gate("write");
  h.engine.invalidate(id, span(5));
  const durable = tracked(h.persister.durable(id));
  await tick();
  const flushed = tracked(h.persister.flush(id));
  await tick();
  expect(flushed.done).toBe(true);
  expect(durable.done).toBe(false);
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);
  gate.release();
  await tick();
  expect(durable.done).toBe(true);
});

it("C12: close drains a pending deletion after supersede", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const gate = h.store.gate("write");
  h.engine.invalidate(id, span(5));
  const closing = tracked(h.persister.close());
  await tick();
  expect(closing.done).toBe(false);
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);
  gate.release();
  await tick();
  expect(closing.done).toBe(true);
  expect(writes(h.store)).toStrictEqual([deletion(page1, true)]);
});

it.each([4096, 32768])(
  "S1.1: a cap-%i superseded worker withdraws slot 32768 from a cap-4096 store",
  async (segmentSlotCap) => {
    const storedConfig = config({ segmentSlotCap: 4096, version: "v1" });
    const h = harness(options);
    const current = harness(options, h.store);
    const target = span(32768);
    // Seed just two covered slots, in pages 0 and 8 of the current layout.
    current.engine.cache(storedConfig);
    await current.persister.open(id);
    current.engine.put(id, batch([0]));
    current.engine.put(id, batch([target.start]));
    await finish(current.persister.flush());
    const records = h.store.records(id);
    expect(records.pages.map(({ page }) => page)).toEqual([0, 8]);

    h.engine.cache(config({ ...storedConfig, segmentSlotCap }));
    h.persister.supersede();
    await h.persister.open(id);
    h.engine.put(id, batch([target.start]));
    const before = h.store.log.length;
    const answer = removing(h, () => h.engine.invalidate(id, target));
    await tick();

    expect(answer.done).toBe(true);
    expect(h.store.log.slice(before)).toMatchObject([
      {
        kind: "write",
        plan: { putPages: [], putCache: undefined, strict: true },
      },
    ]);
    expect.soft(h.store.records(id)).toEqual({
      cache: requireCache(records),
      pages: segmentSlotCap === 4096 ? records.pages.slice(0, 1) : [],
    });
    const later = harness(options, h.store);
    later.engine.cache(storedConfig);
    await later.persister.open(id);
    expect(later.engine.get(id, target).timestamps).toHaveLength(0);
    expect(later.engine.coverage(id, target)).toEqual([]);
    expect(later.engine.coverage(id, span(0))).toEqual(
      segmentSlotCap === 4096 ? [span(0)] : [],
    );
  },
);

it("R1-1: a later write cannot revive a slot withdrawn by a superseded worker without a cache record", async () => {
  const store = new MemoryStore();
  const currentConfig = config({ segmentSlotCap: 2 });
  const first = harness(options, store);
  const second = harness(options, store);
  for (const worker of [first, second]) {
    worker.engine.cache(currentConfig);
    await worker.persister.open(id);
  }
  first.engine.put(id, batch([0]));
  await finish(first.persister.flush());
  second.engine.put(id, batch([9]));
  await finish(second.persister.flush());
  await finish(
    removing(first, () => first.engine.invalidate(id, span(0))).promise,
  );
  const orphaned = store.records(id);
  expect(orphaned.cache).toBeUndefined();
  expect(orphaned.pages.map(({ page }) => page)).toEqual([4]);

  const old = harness(options, store);
  old.engine.cache(config({ segmentSlotCap: 4 }));
  old.persister.supersede();
  await old.persister.open(id);
  old.engine.put(id, batch([9]));
  await finish(removing(old, () => old.engine.invalidate(id, span(9))).promise);

  second.engine.put(id, batch([20]));
  await finish(second.persister.flush());
  const fresh = harness(options, store);
  fresh.engine.cache(currentConfig);
  await fresh.persister.open(id);
  expect(fresh.engine.get(id, span(20)).timestamps).toEqual(
    new Float64Array([20]),
  );
  expect(fresh.engine.get(id, span(9)).timestamps).toEqual(new Float64Array());
});

it.each(["recovers", "keeps failing"] as const)(
  "Revised B: each coalesced removal keeps its deadline when the store %s",
  async (outcome) => {
    const h = seeded();
    await h.persister.open(id);
    h.persister.supersede();
    h.store.fail("write", Infinity);
    const first = removing(h, () => h.engine.invalidate(id, span(5)));
    await tick(20);
    const second = removing(h, () => h.engine.invalidate(id, span(8)));
    await tick(4);
    expect(first.done).toBe(false);
    expect(second.done).toBe(false);
    const attempts = writes(h.store).length;
    await tick(1);
    expect(first.done).toBe(true);
    expect(second.done).toBe(false);
    expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([
      0, 1, 2,
    ]);

    if (outcome === "recovers") {
      h.store.recover("write");
      const retry = h.store.gate("write");
      await tick(19);
      expect(second.done).toBe(false);
      expect(writes(h.store).at(-1)).toMatchObject({
        settled: false,
        plan: { deletePages: [span(1, 2)], strict: true },
      });
      retry.release();
      await tick();
      expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([0]);
    } else {
      await tick(19);
      expect(second.done).toBe(false);
      await tick(1);
      expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([
        0, 1, 2,
      ]);
    }
    expect(second.done).toBe(true);
    expect(writes(h.store).length).toBeGreaterThan(attempts);
  },
);

it("a carried deletion stays queued until a same-step clearAll can take it", async () => {
  const h = seeded();
  await h.persister.open(id);
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  h.persister.supersede();
  const gate = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick();
  expect(h.store.log.slice(1)).toEqual([{ kind: "clearAll", settled: false }]);
  expect(answer.done).toBe(false);
  gate.release();
  await tick();
  expect(clearing.done).toBe(true);
  expect(answer.done).toBe(true);
  expect(writes(h.store)).toEqual([]);
});

it.each(["before", "after"] as const)(
  "a carried removal keeps its deadline when clearAll runs %s supersede in the same turn",
  async (order) => {
    const h = seeded();
    await h.persister.open(id);
    h.store.fail("write");
    const answer = removing(h, () => h.engine.invalidate(id, span(5)));
    await tick();
    expect(writes(h.store).map(({ settled }) => settled)).toEqual([true]);

    const retry = h.store.gate("write");
    await tick(debounceMs);
    expect(writes(h.store).map(({ settled }) => settled)).toEqual([
      true,
      false,
    ]);
    expect(answer.done).toBe(false);

    if (order === "after") h.persister.supersede();
    const clearing = tracked(clearAll(h));
    if (order === "before") h.persister.supersede();

    // The retry holds the disk clear past the removal's original deadline.
    await tick(timeoutMs - debounceMs - 1);
    expect(answer.done).toBe(false);
    await tick(1);
    expect(clearing.done).toBe(false);
    expect(writes(h.store).map(({ settled }) => settled)).toEqual([
      true,
      false,
    ]);
    expect(answer.done).toBe(true);

    retry.release();
    await finish(clearing.promise);
    expect(h.store.records(id)).toEqual({ cache: undefined, pages: [] });
    expect(writes(h.store)).toHaveLength(2);
  },
);

it("a superseded deletion retries a rejected store opening after debounceMs", async () => {
  const h = seeded();
  h.persister.supersede();
  await h.persister.open(id);
  h.engine.put(id, batch([5]));
  h.openStore.mockRejectedValueOnce(new Error("opening failed"));
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(debounceMs - 1);
  expect(h.openStore).toHaveBeenCalledTimes(1);
  expect(answer.done).toBe(false);
  expect(writes(h.store)).toEqual([]);
  await tick(1);
  expect(h.openStore).toHaveBeenCalledTimes(2);
  expect(answer.done).toBe(true);
  expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([0, 2]);
  expect(h.stopped).toEqual(stopped);
});

it("R10-1 (guard, read, guard): an expired superseded deletion ignores its store opening's late rejection, getters included", async () => {
  const h = seeded();
  h.persister.supersede();
  await h.persister.open(id);
  h.engine.put(id, batch([5]));
  const opening = deferred<MemoryStore>();
  h.openStore.mockReturnValueOnce(opening.promise);
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick();
  expect(h.openStore).toHaveBeenCalledExactlyOnceWith({ ifExists: true });
  await tick(timeoutMs);
  expect(answer.done).toBe(true);

  // §4.10.3: a given-up call's result is ignored, so its getters never run.
  const readMessage = vi.fn(() => {
    h.engine.invalidate(id, span(4));
    return "opening failed";
  });
  opening.reject(Object.defineProperty({}, "message", { get: readMessage }));
  await tick(timeoutMs);

  expect.soft(readMessage).not.toHaveBeenCalled();
  expect.soft(h.openStore).toHaveBeenCalledTimes(1);
  expect(h.store.log).toEqual([]);
  expect(h.stopped).toEqual(stopped);
});

it("a superseded deletion is durable immediately when ifExists finds no store", async () => {
  const h = harness(options);
  h.persister.supersede();
  h.engine.cache(config());
  await h.persister.open(id);
  h.engine.put(id, batch([5]));
  h.openStore.mockResolvedValue(undefined);
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick();

  expect(answer.done).toBe(true);
  expect(h.openStore.mock.calls).toEqual([[{ ifExists: true }]]);
  expect(h.store.log).toEqual([]);
  expect(h.stopped).toEqual(stopped);
});

it.each(["pending", "finished"] as const)(
  "durable after supersede releases an earlier stopped cache's removal with %s cleanup",
  async (state) => {
    const h = seeded();
    await h.persister.open(id);
    const failedWrite = h.store.gate("write");
    const cleanup = h.store.gate("write");
    h.store.fail("write", 1, "QuotaExceededError");
    const answer = removing(h, () => h.engine.invalidate(id, span(5)));
    await tick();
    failedWrite.release();
    await tick();
    expect(h.stopped).toEqual([
      expect.objectContaining({ reason: "quota-exceeded" }),
    ]);
    expect(writes(h.store)[1]).toMatchObject({
      settled: false,
      plan: { deletePages: allPages, putCache: null },
    });
    expect(answer.done).toBe(false);
    if (state === "finished") {
      cleanup.release();
      await tick();
      expect(answer.done).toBe(true);
    }

    h.persister.supersede();
    const later = tracked(h.persister.durable(id));
    await tick();
    expect(answer.done).toBe(true);
    expect(later.done).toBe(true);
    if (state === "pending") {
      cleanup.release();
      await tick();
    }
  },
);

it.each(["succeeds", "fails"] as const)(
  "a later clearAll absorbs a queued retry and %s without another deletion",
  async (outcome) => {
    const records = fixture({}, [0, 4, 5, 7, 8]);
    const h = seeded(records);
    await h.persister.open(id);
    h.persister.supersede();
    h.store.fail("write");
    const answer = removing(h, () => h.engine.invalidate(id, span(5)));
    await tick(5);
    expect(writes(h.store)).toHaveLength(1);
    expect(answer.done).toBe(false);

    const gate = h.store.gate("clearAll");
    const clearing = tracked(clearAll(h));
    const duringClear = tracked(h.persister.durable(id));
    await tick(debounceMs - 5);
    expect(answer.done).toBe(false);
    expect(duringClear.done).toBe(false);
    expect(writes(h.store)).toHaveLength(1);
    if (outcome === "succeeds") {
      gate.release();
      await tick();
      expect(h.store.records(id)).toEqual({ cache: undefined, pages: [] });
    } else {
      h.store.fail("clearAll", Infinity);
      gate.reject(new Error("disk clear failed"));
      await tick(timeoutMs - debounceMs - 1);
      expect(answer.done).toBe(false);
      await tick(1);
      expect(answer.done).toBe(true);
      expect(duringClear.done).toBe(false);
      expect(clearing.done).toBe(false);
      await tick(5);
      expect(h.store.records(id)).toEqual(records);
    }
    expect(clearing.done).toBe(true);
    expect(answer.done).toBe(true);
    expect(duringClear.done).toBe(true);
    expect(writes(h.store)).toHaveLength(1);

    if (outcome === "fails") {
      h.engine.put(id, batch([8]));
      const later = removing(h, () => h.engine.invalidate(id, span(8)));
      await tick();
      expect(later.done).toBe(true);
      expect(h.store.records(id)).toEqual({
        cache: records.cache,
        pages: records.pages.slice(0, 2),
      });
      expect(writes(h.store).map(({ plan }) => plan.deletePages)).toEqual([
        page1,
        [span(2)],
      ]);
    }
  },
);

it("a later clearAll that fails to open settles the absorbed retry before its deadline", async () => {
  const records = fixture({}, [0, 4, 5, 7, 8]);
  const h = seeded(records);
  h.persister.supersede();
  await h.persister.open(id);
  h.engine.put(id, batch([5]));
  h.openStore.mockRejectedValue(new Error("opening failed"));
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  expect(h.openStore).toHaveBeenCalledTimes(1);
  expect(answer.done).toBe(false);

  const clearing = tracked(clearAll(h));
  await tick();
  expect(h.openStore).toHaveBeenCalledTimes(2);
  expect(clearing.done).toBe(true);
  expect(answer.done).toBe(true);
  expect(h.store.log).toEqual([]);
  expect(h.store.records(id)).toEqual(records);

  h.openStore.mockResolvedValue(h.store);
  h.engine.put(id, batch([8]));
  const later = removing(h, () => h.engine.invalidate(id, span(8)));
  await tick();
  expect(later.done).toBe(true);
  expect(h.store.records(id)).toEqual({
    cache: records.cache,
    pages: records.pages.slice(0, 2),
  });
});

it("a final rejected deletion keeps its deadline during a later clearAll", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const deletion = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  expect(writes(h.store)).toHaveLength(1);
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  deletion.reject(new Error("deletion failed"));
  await tick(timeoutMs - 6);
  expect(answer.done).toBe(false);
  await tick(1);
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(false);
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
  expect(writes(h.store)).toHaveLength(1);
});

// Step 150 Codex round 3b, R3b-1: property (j), a deletion running at the clearAll call is the
// call's final attempt, and when it commits its removals answer then, not at the clear or the
// deadline.
it("a final deletion that commits answers its removal while a later clearAll is pending", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const deletion = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  expect(writes(h.store)).toHaveLength(1);
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick();
  expect(answer.done).toBe(false);
  deletion.release();
  await tick();
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(false);
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
  expect(writes(h.store)).toHaveLength(1);
});

it("a carried removal keeps the earliest deadline of the flushes supersede replaces", async () => {
  const h = seeded();
  await h.persister.open(id);
  const running = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  expect(writes(h.store)).toHaveLength(1);
  h.engine.put(id, batch([8]));
  const deletion = h.store.gate("write");
  h.persister.supersede();
  running.reject(new Error("abandoned flush failed"));
  await tick(timeoutMs - 6);
  expect(writes(h.store)[1]).toMatchObject({
    settled: false,
    plan: { deletePages: [span(1, 2)], strict: true },
  });
  expect(answer.done).toBe(false);
  await tick(1);
  expect(answer.done).toBe(true);
  deletion.release();
  await tick();
});

it("supersede during clearAll gives the barrier the removal without queuing a deletion", async () => {
  const h = seeded();
  await h.persister.open(id);
  const gate = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick();
  const answer = tracked(h.persister.durable(id));
  h.engine.put(id, batch([8]));
  h.persister.supersede();
  await tick();
  expect(answer.done).toBe(false);
  expect(writes(h.store)).toEqual([]);
  gate.release();
  await tick();
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(true);
  expect(writes(h.store)).toEqual([]);
});

it("after a load failure, an invalidate at supersede still waits for the pending clearAll", async () => {
  const h = seeded();
  h.store.fail("read");
  await h.persister.open(id);
  expect(h.stopped[0]?.reason).toBe("error");

  const gate = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick();
  expect(h.store.log.slice(1)).toEqual([{ kind: "clearAll", settled: false }]);

  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  h.persister.supersede();
  await tick();
  expect(answer.done).toBe(false);
  gate.release();
  await finish(clearing.promise);
  await answer.promise;
  expect(writes(h.store)).toEqual([]);
  expect(h.store.records(id)).toEqual({ cache: undefined, pages: [] });
});

it("a running deletion's miss does not release a newer removal still waiting on its write", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const original = h.store.gate("write");
  const first = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(20);
  const second = removing(h, () => h.engine.invalidate(id, span(8)));
  const next = h.store.gate("write");
  await tick(5);
  expect(first.done).toBe(true);
  expect(second.done).toBe(false);
  original.reject(new Error("abandoned deletion failed"));
  await tick();
  expect(writes(h.store)).toHaveLength(2);
  expect(writes(h.store)[1]).toMatchObject({
    settled: false,
    plan: { deletePages: [span(1, 2)], strict: true },
  });
  next.release();
  await tick();
  expect(second.done).toBe(true);
  expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([0]);
});

it("a second supersede leaves a pending deletion's durable() calls waiting", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const gate = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick();
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);

  h.persister.supersede();
  const later = tracked(h.persister.durable(id));
  await tick();
  expect(answer.done).toBe(false);
  expect(later.done).toBe(false);
  gate.release();
  await tick();
  expect(answer.done).toBe(true);
  expect(later.done).toBe(true);
  expect(h.stopped).toEqual(stopped);
});

it("a removal the onStopped callback makes during supersede waits for its deletion", async () => {
  let answer: ReturnType<typeof tracked> | undefined;
  const h: ReturnType<typeof harness> = harness({
    ...options,
    // The removal and its durable() call, both inside the stop's report.
    onStopped: () => {
      h.engine.invalidate(id, span(5));
      answer = tracked(h.persister.durable(id));
    },
  });
  h.store.seed(id, fixture({}, [0, 4, 5, 7, 8]));
  h.engine.cache(config());
  await h.persister.open(id);
  const gate = h.store.gate("write");
  h.persister.supersede();
  await tick();
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);
  expect(answer?.done).toBe(false);
  gate.release();
  await tick();
  expect(answer?.done).toBe(true);
  expect(h.store.records(id).pages.map(({ page }) => page)).toEqual([0, 2]);
});

it("a carried removal's deletion runs under the removal's own deadline, not an earlier flush's", async () => {
  const h = seeded();
  await h.persister.open(id);
  const running = h.store.gate("write");
  // A quiet flush, due at debounceMs, starts and holds: its deadline is debounceMs + timeoutMs.
  h.engine.put(id, batch([8]));
  await tick(debounceMs);
  expect(writes(h.store)).toHaveLength(1);
  await tick(debounceMs);
  // The removal comes later, so its own deadline, 2 * debounceMs + timeoutMs, is the later one.
  const carried = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  h.persister.supersede();
  await tick();
  expect(writes(h.store)[1]).toMatchObject({
    settled: false,
    plan: { deletePages: [span(1, 2)], strict: true },
  });
  await tick(timeoutMs - 1);
  // One deletion attempt, not abandoned at the flush's deadline and tried again.
  expect(writes(h.store)).toHaveLength(2);
  expect(answer.done).toBe(false);
  await tick(1);
  expect(answer.done).toBe(true);
  expect(writes(h.store)).toHaveLength(2);
  running.release();
  carried.release();
  await tick();
});

it("supersede leaves a removal a pending clearAll owns waiting while another cache's cleanup runs", async () => {
  const other = "other";
  const h = harness(options);
  h.store.seed(id, fixture({}, [0, 4]));
  h.store.seed(other, fixture({ id: other }, [0, 4]));
  h.engine.cache(config());
  h.engine.cache(config({ id: other }));
  h.store.fail("read", 2);
  await h.persister.open(id);
  await h.persister.open(other);
  expect(h.stopped.map(({ reason }) => reason)).toEqual(["error", "error"]);

  // The other cache's deferred cleanup starts and holds.
  const cleanup = h.store.gate("write");
  h.engine.clear(other);
  await tick();
  expect(writes(h.store)).toMatchObject([{ cacheId: other, settled: false }]);

  // The engine's clear queues this cache's deferred cleanup, which the clear takes over.
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  h.persister.supersede();
  const answer = tracked(h.persister.durable(id));
  await tick();
  expect(answer.done).toBe(false);
  cleanup.release();
  await tick();
  expect(answer.done).toBe(false);
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
  expect(answer.done).toBe(true);
});

it("a deletion that misses its deadline while clearAll holds it leaves its pages to the clear", async () => {
  const records = fixture({}, [0, 4, 5, 7, 8]);
  const h = seeded(records);
  await h.persister.open(id);
  h.persister.supersede();
  const held = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  expect(writes(h.store)).toStrictEqual([deletion(page1, false)]);
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick(timeoutMs - 5);
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(false);

  held.reject(new Error("late deletion failure"));
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
  expect(h.store.records(id)).toEqual({ cache: undefined, pages: [] });
  // The clear deleted page 1: nothing re-requests it, and a later deletion carries only its own page.
  h.engine.put(id, batch([8]));
  const later = removing(h, () => h.engine.invalidate(id, span(8)));
  await tick();
  expect(later.done).toBe(true);
  expect(writes(h.store).map(({ plan }) => plan.deletePages)).toEqual([
    page1,
    [span(2)],
  ]);
});

it("a missed deletion's retry keeps the time it was scheduled for", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  h.store.fail("write", Infinity);
  const first = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(20);
  const second = removing(h, () => h.engine.invalidate(id, span(8)));
  await tick();
  // The attempt at 20 failed: its retry is due at 20 + debounceMs, after the first deadline.
  const attempts = writes(h.store).length;
  await tick(5);
  expect(first.done).toBe(true);
  expect(second.done).toBe(false);
  expect(writes(h.store)).toHaveLength(attempts);
  await tick(debounceMs - 6);
  expect(writes(h.store)).toHaveLength(attempts);
  await tick(1);
  expect(writes(h.store)).toHaveLength(attempts + 1);
  expect(second.done).toBe(false);
});

it("after an absorbed removal answers at its deadline, the writer sleeps until the clear's", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const held = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick(timeoutMs - 5);
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(false);

  // The clear's deadline is 5 ms later: no timer is set before it.
  const timers = vi.spyOn(globalThis, "setTimeout");
  await tick(4);
  expect(timers).not.toHaveBeenCalled();
  held.release();
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
});

it("after supersede, durable() answers a stopped cache whose dropped cleanup waited behind another job", async () => {
  const other = "other";
  const h = harness(options);
  h.store.seed(id, fixture({}, [0, 4]));
  h.store.seed(other, fixture({ id: other }, [0, 4]));
  h.engine.cache(config());
  h.engine.cache(config({ id: other }));
  h.store.fail("read");
  await h.persister.open(id);
  await h.persister.open(other);
  expect(h.stopped).toEqual([expect.objectContaining({ reason: "error" })]);

  const flush = h.store.gate("write");
  h.engine.invalidate(other, span(0));
  await tick();
  expect(writes(h.store)).toMatchObject([{ cacheId: other, settled: false }]);
  // The first removal after the load's stop queues its cleanup, behind the running flush.
  h.engine.clear(id);
  await tick();
  expect(writes(h.store)).toHaveLength(1);

  h.persister.supersede();
  const answer = tracked(h.persister.durable(id));
  await tick();
  expect(answer.done).toBe(true);
  flush.release();
  await tick();
  expect(writes(h.store).filter(({ cacheId }) => cacheId === id)).toEqual([]);
});

it("a removal queued behind a deletion that lands keeps its own deadline under a later clearAll", async () => {
  const h = seeded();
  await h.persister.open(id);
  h.persister.supersede();
  const first = h.store.gate("write");
  removing(h, () => h.engine.invalidate(id, span(5)));
  await tick(5);
  const second = h.store.gate("write");
  const answer = removing(h, () => h.engine.invalidate(id, span(8)));
  await tick(1);
  first.release();
  await tick();
  expect(writes(h.store)).toMatchObject([
    { settled: true, plan: { deletePages: page1 } },
    { settled: false, plan: { deletePages: [span(2)] } },
  ]);

  // The clear's deadline is 1 ms after the second removal's.
  const clear = h.store.gate("clearAll");
  const clearing = tracked(clearAll(h));
  await tick(timeoutMs - 2);
  expect(answer.done).toBe(false);
  await tick(1);
  expect(answer.done).toBe(true);
  expect(clearing.done).toBe(false);
  second.release();
  clear.release();
  await tick();
  expect(clearing.done).toBe(true);
});
