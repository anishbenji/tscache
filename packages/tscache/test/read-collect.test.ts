import { describe, expect, it } from "vitest";
import { collect } from "../src/engine/read";
import { points, schema, store } from "./merge-test-helpers";

// Contract tests: architecture §4.4. Inputs use the store's documented
// segment order; expectations describe rows, not the extraction algorithm.
describe("collect present points — architecture §4.2–§4.4, N1, N14, N15", () => {
  it("allows a request to reach beyond both data flanks without filling holes", () => {
    const s = store();
    s.put(points([1, 3, 8, 10], [101, 103, 108, 110]));

    expect(collect(s.segments, { start: -20, end: 30 }, schema)).toEqual({
      slots: new Float64Array([1, 3, 8, 10]),
      fields: {
        price: new Float64Array([101, 103, 108, 110]),
        volume: new Int16Array([1, 3, 8, 10]),
      },
    });
  });
});
