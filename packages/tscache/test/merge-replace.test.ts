import { describe, expect, it } from "vitest";
import { points, snapshot, store } from "./merge-test-helpers";

describe("SegmentStore upsert and replace — architecture §2.4, §4.2, §4.3, N11", () => {
  it("copies incoming arrays and returns independent lookup/slice results", () => {
    const s = store();
    const input = points([0, 3, 8], [10, 30, 80], [1, 3, 8]);
    s.put(input);
    const before = snapshot(s);
    input.slots.fill(100);
    for (const field of Object.values(input.fields)) field.fill(999);
    for (const segment of s.segments) {
      const extent = segment.extent;
      if (extent === undefined) throw new Error("Empty segment");
      const row = segment.lookup(extent.start);
      if (row !== undefined) row.price = 999;
      const slice = segment.slice(extent);
      slice.slots.fill(999);
      for (const field of Object.values(slice.fields)) field.fill(999);
    }
    expect(snapshot(s)).toEqual(before);
  });
});
