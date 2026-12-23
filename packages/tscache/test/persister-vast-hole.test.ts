import { expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { SegmentStore } from "../src/engine/merge";
import { Persister } from "../src/persist/persister";
import { pageRecordsOf } from "../src/persist/records";
import type { PageRange } from "../src/persist/store";
import { fakeTime, finish, opened, tick, writes } from "./persist-harness";
import { batch, config, state } from "./persist-test-helpers";

// Implementer tests (review round 1 of step 188; architecture §4.5, "A vast
// hole", and §4.10.6): what a put with a vast hole leaves on disk when its
// write fails (R1-1), and what a flush of many runs costs (R1-2).

const far = 2 ** 23 + 1;
const inside = 100;
const everything = { start: 0, end: far };

fakeTime();
it("a failed put deletes the stored pages of both runs and keeps the page inside the hole", async () => {
  const h = await opened();
  for (const slot of [0, inside, far]) h.engine.put("persist", batch([slot]));
  await finish(h.persister.flush());
  const stored = () => h.store.records("persist").pages.map((p) => p.page);
  expect(stored()).toEqual([0, inside / 4, (far - 1) / 4]);

  const failure = new RangeError("planted allocation failure");
  vi.spyOn(SegmentStore.prototype, "put").mockImplementationOnce(() => {
    throw failure;
  });
  expect(() => h.engine.put("persist", batch([0, far], [7, 8]))).toThrow(
    failure,
  );
  await finish(h.persister.durable("persist"));
  await tick();

  expect(stored()).toEqual([inside / 4]);
  // Exactly the runs' pages: a superseded worker's deletion writes nothing
  // back, so a wider one would lose the page inside the hole.
  expect(writes(h.store).at(-1)?.plan).toMatchObject({
    deletePages: [
      { start: 0, end: 0 },
      { start: (far - 1) / 4, end: (far - 1) / 4 },
    ],
    putPages: [],
    strict: true,
  });
  const reopened = new Engine();
  reopened.cache(config());
  await new Persister(reopened, async () => h.store).open("persist");
  expect(reopened.coverage("persist", everything)).toEqual([
    { start: inside, end: inside },
  ]);
  expect(h.stopped).toEqual([]);
});

it("reads each dirty page range a fixed number of times when it builds the page records", () => {
  const n = 1000;
  const cache = state();
  const within: PageRange[] = [];
  for (let page = 0; page < 3 * n; page += 3) {
    cache.put(batch([4 * page]));
    within.push({ start: page, end: page });
  }
  let reads = 0;
  const counted = new Proxy(within, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  expect(pageRecordsOf(cache, counted).map((p) => p.page)).toEqual(
    within.map((r) => r.start),
  );
  // Once for its own page and once to pass it; a scan from the front reads
  // about n²/2 = 500,000.
  expect(reads).toBeLessThanOrEqual(2 * n);
});
