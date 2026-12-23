import { expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { SegmentStore } from "../src/engine/merge";
import { Persister } from "../src/persist/persister";
import { fakeTime, finish, opened, tick, writes } from "./persist-harness";
import { batch, config } from "./persist-test-helpers";

// Implementer tests (review round 1 of step 188, R1-1; architecture §4.5, "A
// vast hole", and §4.10.6): what a put with a vast hole leaves on disk when
// its write fails.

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
  expect(writes(h.store).at(-1)?.plan.strict).toBe(true);
  const reopened = new Engine();
  reopened.cache(config());
  await new Persister(reopened, async () => h.store).open("persist");
  expect(reopened.coverage("persist", everything)).toEqual([
    { start: inside, end: inside },
  ]);
  expect(h.stopped).toEqual([]);
});
