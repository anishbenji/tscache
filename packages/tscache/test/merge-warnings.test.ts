import { describe, expect, it } from "vitest";
import { SegmentStore } from "../src/engine/merge";
import { resolveCacheConfig } from "../src/engine/validate";

describe("SlotWarning — architecture §2.2, §4.3, starter §3.1", () => {
  it("unions fields over a run in schema order, independently of input field order", () => {
    const config = resolveCacheConfig({
      id: "order",
      interval: 1,
      fields: { z: "f64", a: "f64", m: "f64" },
      warnOnOverlapDiff: true,
    });
    const s = new SegmentStore(config);
    s.put({
      slots: new Float64Array([0, 5]),
      fields: {
        m: new Float64Array([1, 1]),
        a: new Float64Array([1, 1]),
        z: new Float64Array([1, 1]),
      },
    });
    expect(
      s.put({
        slots: new Float64Array([0, 5]),
        fields: {
          m: new Float64Array([2, 2]),
          a: new Float64Array([2, 1]),
          z: new Float64Array([1, 2]),
        },
      }),
    ).toEqual([{ range: { start: 0, end: 5 }, fields: ["z", "a", "m"] }]);
  });
});
