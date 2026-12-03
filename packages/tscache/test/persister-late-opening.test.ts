import { describe, expect, it, vi } from "vitest";
import { durably } from "../src/persist/persister";
import {
  clearAll,
  fakeTime,
  finish,
  harness,
  tick,
  writes,
} from "./persist-harness";
import { deferred, type MemoryStore } from "./persist-memory-store";
import {
  allPages,
  batch,
  config,
  fixture,
  tracked,
} from "./persist-test-helpers";

fakeTime();

const seeded = fixture({}, [0, 4]);
const empty = { cache: undefined, pages: [] };
const stopped = { cacheId: "persist", reason: "unavailable" };
const cleanup = {
  cacheId: "persist",
  plan: { deletePages: allPages, putPages: [], putCache: null, strict: true },
};

function invalidate(h: ReturnType<typeof harness>, id = "persist") {
  return tracked(
    Promise.resolve(
      durably(h.persister, id, () =>
        h.engine.invalidate(id, { start: 0, end: 0 }),
      ),
    ).then(() => undefined),
  );
}

async function hung(ids = ["persist"]) {
  const h = harness();
  const opening = deferred<MemoryStore | undefined>();
  h.openStore.mockReturnValueOnce(opening.promise);
  for (const id of ids) {
    h.engine.cache(config({ id }));
    h.store.seed(id, fixture({ id }, [0, 4]));
    void h.persister.open(id);
  }
  await tick();
  return { h, opening };
}

async function expiredCleanup() {
  const { h, opening } = await hung();
  const removal = invalidate(h);
  await tick(5000);
  expect(h.stopped).toEqual([stopped]);
  expect(removal.done).toBe(false);
  await tick(5000);
  expect(removal.done).toBe(true);
  expect(writes(h.store)).toEqual([]);
  expect(h.store.records("persist")).toEqual(seeded);
  expect(h.openStore).toHaveBeenCalledTimes(1);
  return { h, opening };
}

async function expiredClear() {
  const { h, opening } = await hung();
  const clearing = tracked(clearAll(h));
  await tick(5000);
  expect(clearing.done).toBe(true);
  expect(h.stopped).toEqual([stopped]);
  expect(h.store.log).toEqual([]);
  return { h, opening };
}

async function expiredIfExistsCleanup() {
  const { h, opening } = await hung();
  opening.reject(new DOMException("open failed", "UnknownError"));
  await tick();
  expect(h.stopped).toEqual([
    { ...stopped, error: { name: "UnknownError", message: "open failed" } },
  ]);

  const second = deferred<MemoryStore | undefined>();
  h.openStore.mockReturnValueOnce(second.promise);
  const removal = invalidate(h);
  await tick();
  expect(h.openStore).toHaveBeenCalledTimes(2);
  expect(h.openStore.mock.calls.at(-1)).toEqual([{ ifExists: true }]);
  expect(removal.done).toBe(false);
  await tick(5000);
  expect(removal.done).toBe(true);
  return { h, second };
}

describe("deletions at a late store opening (user decision 164 A)", () => {
  it("a cleanup whose deadline passed during the opening deletes when it resolves", async () => {
    const { h, opening } = await expiredCleanup();
    const durable = tracked(h.persister.durable("persist"));
    await tick();
    expect(durable.done).toBe(true);

    opening.resolve(h.store);
    await tick();
    expect(writes(h.store)).toMatchObject([cleanup]);
    expect(h.store.records("persist")).toEqual(empty);
    expect(h.openStore).toHaveBeenCalledTimes(1);
    expect(h.stopped).toEqual([stopped]);
  });

  it("every cache whose cleanup expired, the queued ones included, in cleanup order", async () => {
    const { h, opening } = await hung(["persist", "B"]);
    const first = invalidate(h);
    const second = invalidate(h, "B");
    await tick(10_000);
    expect(h.stopped).toEqual([stopped, { ...stopped, cacheId: "B" }]);
    expect(first.done).toBe(true);
    expect(second.done).toBe(true);
    expect(writes(h.store)).toEqual([]);

    opening.resolve(h.store);
    await tick();
    expect(writes(h.store).map(({ cacheId }) => cacheId)).toEqual([
      "persist",
      "B",
    ]);
    expect(h.store.records("persist")).toEqual(empty);
    expect(h.store.records("B")).toEqual(empty);
  });

  it("one deletion when the opening resolves in the deadline's millisecond", async () => {
    const { h, opening } = await hung();
    invalidate(h);
    await tick(9999);
    // Register second so the persister's deadline runs first at 10000 ms.
    // clock-ok: a timer of Vitest's fake clock, run by advanceTimersByTimeAsync; no real time passes.
    setTimeout(() => opening.resolve(h.store), 1);
    await tick(1);
    await tick();
    expect(writes(h.store)).toMatchObject([cleanup]);
  });

  it("no deletion after supersede()", async () => {
    const { h, opening } = await expiredCleanup();
    h.persister.supersede();
    opening.resolve(h.store);
    await tick();
    expect(h.store.log).toEqual([]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("no deletion after close() settled, and the late store is closed", async () => {
    const { h, opening } = await expiredCleanup();
    await finish(h.persister.close());
    opening.resolve(h.store);
    await tick();
    expect(h.store.log).toEqual([]);
    await expect(h.store.read("persist")).rejects.toMatchObject({
      name: "InvalidStateError",
    });
  });

  it("no late clear after close() settled, and the late store is closed", async () => {
    const { h, opening } = await expiredClear();
    await finish(h.persister.close());
    opening.resolve(h.store);
    await tick();
    expect(h.store.log).toEqual([]);
    await expect(h.store.read("persist")).rejects.toMatchObject({
      name: "InvalidStateError",
    });
  });

  it("a clearAll pending at the opening: the owed write first, then the clear", async () => {
    const { h, opening } = await expiredCleanup();
    const clearing = tracked(clearAll(h));
    await tick(100);
    opening.resolve(h.store);
    await tick();
    expect(
      h.store.log.map((call) =>
        call.kind === "write" ? `write:${call.cacheId}` : call.kind,
      ),
    ).toEqual(["write:persist", "clearAll"]);
    expect(clearing.done).toBe(true);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a clearAll that failed waiting for the opening clears when it resolves", async () => {
    const { h, opening } = await expiredClear();
    opening.resolve(h.store);
    await tick();
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("with a cleanup and a failed clear owed at one opening, the clear alone runs", async () => {
    const { h, opening } = await hung();
    const removal = invalidate(h);
    await tick(6000);
    const clearing = tracked(clearAll(h));
    await tick(5100);
    expect(removal.done).toBe(true);
    expect(clearing.done).toBe(true);
    expect(h.store.log).toEqual([]);

    opening.resolve(h.store);
    await tick();
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
  });

  it("a later clearAll pending at the opening clears in place of the failed one", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    opening.resolve(h.store);
    await finish(later.promise);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a later clearAll already past its deadline at the opening does not take the failed clear's place", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    // The persister's clock is past the later clear's deadline while the
    // writer's timer is pending: the opening's continuation sees the clear
    // queued but overdue, and the writer expires it on its next step.
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 5001);
    opening.resolve(h.store);
    await Promise.resolve();
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a later clearAll still inside its deadline at the opening but expired before it starts clears in the failed one's place", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    // The opening's continuation runs half a millisecond inside the later
    // clear's deadline, so the owed clear waits on it; a stalled event loop
    // then runs the writer's step past that deadline, before the job starts.
    const now = performance.now.bind(performance);
    let skew = 4999.5;
    vi.spyOn(performance, "now").mockImplementation(() => now() + skew);
    opening.resolve(h.store);
    // The opener's thenable takes a few microtasks to reach #late; no timer
    // runs while they drain.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    skew = 5001;
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a later clearAll that took the failed clear's place and expires in its own clear issues no second clear", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    h.store.gate("clearAll");
    opening.resolve(h.store);
    await tick();
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    await tick(5000);
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
  });

  it("a later clearAll running at the opening clears alone, also past its deadline", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    await tick();
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 5001);
    opening.resolve(h.store);
    await Promise.resolve();
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  // Round 4, R4-1: the clock crosses the later clear's deadline between the
  // opening's expiry of overdue jobs (the first read, half a millisecond
  // inside) and #late (every later read, just past), so #late's own
  // condition decides, not the expiry. The opener's thenable takes a few
  // microtasks to reach #late; no timer runs while they drain.
  async function resolveAcrossDeadline(
    h: ReturnType<typeof harness>,
    opening: ReturnType<typeof deferred<MemoryStore | undefined>>,
  ) {
    const now = performance.now.bind(performance);
    let reads = 0;
    vi.spyOn(performance, "now").mockImplementation(
      () => now() + (reads++ === 0 ? 4999.5 : 5001),
    );
    opening.resolve(h.store);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  it("a later clearAll running at the opening clears alone when its deadline passes between the expiry and the late clear", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    await tick();
    await resolveAcrossDeadline(h, opening);
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a queued later clearAll whose deadline passes between the expiry and the late clear leaves the failed clear to run at once", async () => {
    const { h, opening } = await expiredClear();
    const later = tracked(clearAll(h));
    await resolveAcrossDeadline(h, opening);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  // Round 3, R3-1 and its queued-cleanup sibling: the opening's continuation
  // runs while the writer's timer for a passed deadline is still pending.
  // The deletions it expires then are owed, as when the timer runs first.
  async function resolveOverdue(
    h: ReturnType<typeof harness>,
    opening: ReturnType<typeof deferred<MemoryStore | undefined>>,
  ) {
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 5001);
    opening.resolve(h.store);
    // The opener's thenable takes a few microtasks to settle; no timer runs
    // while they drain.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await tick();
  }

  it("a clearAll past its deadline when the opening resolves clears then", async () => {
    const { h, opening } = await hung();
    const clearing = tracked(clearAll(h));
    await resolveOverdue(h, opening);
    expect(clearing.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a clearAll past its deadline behind an expired cleanup clears alone when the opening resolves", async () => {
    const { h, opening } = await hung();
    invalidate(h);
    await tick(6000);
    const clearing = tracked(clearAll(h));
    await resolveOverdue(h, opening);
    expect(clearing.done).toBe(true);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a queued cleanup past its deadline when the opening resolves deletes then", async () => {
    const { h, opening } = await hung(["persist", "B"]);
    invalidate(h);
    invalidate(h, "B");
    await tick(5000);
    await resolveOverdue(h, opening);
    expect(writes(h.store).map(({ cacheId }) => cacheId)).toEqual([
      "persist",
      "B",
    ]);
    expect(h.store.records("persist")).toEqual(empty);
    expect(h.store.records("B")).toEqual(empty);
  });

  it("a failed clear still clears at the late opening after supersede()", async () => {
    const { h, opening } = await expiredClear();
    h.persister.supersede();
    opening.resolve(h.store);
    await tick();
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("with a cleanup and a failed clear owed, a later pending clearAll clears in their place", async () => {
    const { h, opening } = await hung();
    const removal = invalidate(h);
    await tick(6000);
    const clearing = tracked(clearAll(h));
    await tick(5100);
    expect(removal.done).toBe(true);
    expect(clearing.done).toBe(true);
    expect(h.store.log).toEqual([]);

    const later = tracked(clearAll(h));
    opening.resolve(h.store);
    await finish(later.promise);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
    expect(writes(h.store)).toEqual([]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a later clearAll queued behind a deletion at the opening does not take the failed clear's place", async () => {
    const { h, opening } = await expiredClear();
    // After supersede() a removal is a deletion of its pages, which waits on
    // the opening as the writer's current job; the later clear queues behind.
    h.persister.supersede();
    h.engine.put("persist", batch([0]));
    invalidate(h);
    await tick();
    tracked(clearAll(h));
    h.store.gate("write");
    opening.resolve(h.store);
    await tick(5000);
    expect(h.store.log.map(({ kind }) => kind)).toContain("clearAll");
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a late clear's rejection is ignored unread", async () => {
    const { h, opening } = await expiredClear();
    const name = vi.fn(() => "UnknownError");
    const message = vi.fn(() => "late clear failed");
    const rejection = {
      get name() {
        return name();
      },
      get message() {
        return message();
      },
    };
    const clear = vi
      .spyOn(h.store, "clearAll")
      .mockImplementationOnce(() => Promise.reject(rejection));
    opening.resolve(h.store);
    await tick(5000);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(name).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
    expect(h.stopped).toEqual([stopped]);
  });

  it("a late clear that throws still hands the store to the calls waiting on the opening", async () => {
    const { h, opening } = await expiredClear();
    // After supersede() a removal is a deletion of its pages, which joins
    // the opening under way and fails if that opening rejects.
    h.persister.supersede();
    h.engine.put("persist", batch([0]));
    const removal = invalidate(h);
    await tick();
    expect(removal.done).toBe(false);
    const clear = vi.spyOn(h.store, "clearAll").mockImplementationOnce(() => {
      throw new DOMException("late clear failed", "UnknownError");
    });
    opening.resolve(h.store);
    await tick();
    expect(removal.done).toBe(true);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(h.openStore).toHaveBeenCalledTimes(1);
    expect(writes(h.store)).toHaveLength(1);
    expect(h.stopped).toEqual([stopped]);
  });

  it("an opening that rejects late deletes nothing, and a later removal waits for nothing", async () => {
    const { h, opening } = await expiredCleanup();
    opening.reject(new DOMException("open failed", "UnknownError"));
    await tick();
    const later = invalidate(h);
    await tick();
    expect(later.done).toBe(true);
    expect(h.store.log).toEqual([]);
    expect(h.openStore).toHaveBeenCalledTimes(1);
  });

  it("an opening that rejects late leaves nothing owed to the next opening", async () => {
    const { h, opening } = await hung(["persist", "B"]);
    const removal = invalidate(h);
    await tick(10_000);
    expect(removal.done).toBe(true);
    opening.reject(new DOMException("open failed", "UnknownError"));
    await tick();

    // B's load stopped with its cleanup deferred: its first removal opens
    // an existing store, the next opening.
    const later = invalidate(h, "B");
    await finish(later.promise);
    expect(h.openStore).toHaveBeenCalledTimes(2);
    expect(writes(h.store).map(({ cacheId }) => cacheId)).toEqual(["B"]);
    expect(h.store.records("persist")).toEqual(seeded);
  });

  it("an ifExists opening that finds no database drops what it owed", async () => {
    const { h, second } = await expiredIfExistsCleanup();
    second.resolve(undefined);
    await tick();
    expect(h.store.log).toEqual([]);

    const clearing = tracked(clearAll(h));
    await finish(clearing.promise);
    expect(h.openStore).toHaveBeenCalledTimes(3);
    expect(h.openStore.mock.calls.at(-1)).toEqual([{ ifExists: true }]);
    expect(h.store.log.map(({ kind }) => kind)).toEqual(["clearAll"]);
  });

  it("a deferred cleanup's own ifExists opening that resolves late deletes", async () => {
    const { h, second } = await expiredIfExistsCleanup();
    second.resolve(h.store);
    await tick();
    expect(writes(h.store)).toMatchObject([cleanup]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("#157 B then #164 A", async () => {
    const { h, opening } = await hung();
    h.engine.put("persist", batch([8], [1]));
    await tick(6000);
    expect(h.stopped).toEqual([stopped]);
    expect(writes(h.store)).toEqual([]);

    const removal = invalidate(h);
    await tick(5000);
    expect(removal.done).toBe(true);
    opening.resolve(h.store);
    await tick();
    expect(writes(h.store)).toMatchObject([cleanup]);
    expect(h.store.records("persist")).toEqual(empty);
  });

  it("a late write's rejection is ignored unread", async () => {
    const { h, opening } = await expiredCleanup();
    const name = vi.fn(() => "UnknownError");
    const message = vi.fn(() => "late write failed");
    const rejection = {
      get name() {
        return name();
      },
      get message() {
        return message();
      },
    };
    const write = vi
      .spyOn(h.store, "write")
      .mockImplementationOnce(() => Promise.reject(rejection));
    opening.resolve(h.store);
    await tick(5000);
    expect(write).toHaveBeenCalledTimes(1);
    expect(name).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
    expect(h.stopped).toEqual([stopped]);
  });

  // Round 4, R4-2: D4-A ignores a synchronous throw too; one that escaped
  // would end the loop over the owed caches and drop the next deletion.
  it("a late write that throws leaves the next owed cache's deletion to run", async () => {
    const { h, opening } = await hung(["persist", "B"]);
    invalidate(h);
    invalidate(h, "B");
    await tick(10_000);
    const stoppedBefore = [...h.stopped];
    const write = vi.spyOn(h.store, "write").mockImplementationOnce(() => {
      throw new DOMException("late write failed", "UnknownError");
    });
    opening.resolve(h.store);
    await tick();
    expect(write).toHaveBeenCalledTimes(2);
    expect(h.store.records("B")).toEqual(empty);
    expect(h.store.records("persist")).toEqual(seeded);
    expect(h.stopped).toEqual(stoppedBefore);
  });
});

// Implementer's guard (step 153, C5): what is owed belongs to an opening
// still under way, not to any moment with no store kept. L9's pending clear
// would hide a stale entry, so no clearAll follows here.
describe("nothing is owed once the opening has settled (user decision 164 A)", () => {
  it("a clear that expires after its opening rejected issues no clear at the next opening", async () => {
    const h = harness();
    const opening = deferred<MemoryStore | undefined>();
    h.openStore.mockReturnValueOnce(opening.promise);
    const clearing = tracked(clearAll(h));
    h.engine.cache(config());
    await h.persister.open("persist");
    await tick();
    // The persister's clock is past the clear's deadline while its timer is
    // pending; the getter, read after the opening has settled, steps the
    // writer through supersede(), which expires the clear then.
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 5001);
    const rejection = {
      get message() {
        h.persister.supersede();
        return "open failed";
      },
    };
    opening.reject(rejection);
    await tick();
    expect(clearing.done).toBe(true);
    expect(h.stopped).toEqual([{ cacheId: "persist", reason: "superseded" }]);

    // After supersede() a removal is a deletion of its pages, which opens
    // an existing store: the next opening.
    h.engine.put("persist", batch([0]));
    const removal = invalidate(h);
    await finish(removal.promise);
    expect(h.openStore).toHaveBeenCalledTimes(2);
    expect(writes(h.store)).toHaveLength(1);
    expect(h.store.log.map((call) => call.kind)).not.toContain("clearAll");
  });
});
