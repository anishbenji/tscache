import { expect, it } from "vitest";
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
import { MemoryStore } from "./persist-memory-store";
import {
  all,
  allPages,
  batch,
  config,
  fixture,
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
