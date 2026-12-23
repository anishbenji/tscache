import { describe, expect, it } from "vitest";
import { CoverageIndex } from "../src/coverage";
import { read } from "../src/engine/read";
import type { Grid } from "../src/grid";
import { points, schema, store } from "./merge-test-helpers";

const grid: Grid = { interval: 10, alignmentOffset: 3 };

describe("read results — architecture §2.3, §4.1, §4.4, N1, N9, N16", () => {
  it("returns one fully covered segment as present-only columns with no misses", () => {
    const s = store();
    s.put(points([1, 3, 4], [11, Number.NaN, 44], [1, 3, 4]));
    const index = new CoverageIndex();
    index.add({ start: 1, end: 4 });

    expect(read({ start: 1, end: 4 }, s.segments, index, grid, schema)).toEqual(
      {
        timestamps: new Float64Array([13, 33, 43]),
        fields: {
          price: new Float64Array([11, Number.NaN, 44]),
          volume: new Int16Array([1, 3, 4]),
        },
        coverage: [{ start: 13, end: 43 }],
        misses: [],
      },
    );
  });
});
