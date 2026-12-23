// A long column may be a view of the caller's array (put-views.test.ts), so a
// getter that takes a column's buffer away while the batch is still being
// validated must reject the put and change nothing (architecture §4.3,
// Values).
import { describe, expect, it } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { PutError } from "../src/errors";

const N = 16;
const all = { start: 0, end: N - 1 };

/** A `number[]` whose first element runs `act` when the field is scanned. */
function trap(act: () => void): number[] {
  const values = Array.from({ length: N }, () => 1);
  Object.defineProperty(values, 0, {
    get() {
      act();
      return 1;
    },
  });
  return values;
}

function rejected(column: Float64Array, act: () => void): void {
  const state = new CacheState(
    resolveCacheConfig({
      id: "c",
      interval: 1,
      fields: { first: "f64", later: "f64" },
    }),
  );
  const batch = {
    timestamps: Array.from({ length: N }, (_, i) => i),
    fields: { first: trap(act), later: column },
  };
  let error: unknown;
  try {
    state.put(batch);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(PutError);
  expect(error).toMatchObject({ code: "length-mismatch", offenderIndex: -1 });
  expect(state.get(all).timestamps).toHaveLength(0);
  expect(state.coverage(all)).toEqual([]);
}

describe("a long column whose buffer goes away during validation", () => {
  it("rejects a resizable buffer shrunk under the column", () => {
    const Resizable = ArrayBuffer as unknown as new (
      length: number,
      options: { maxByteLength: number },
    ) => ArrayBuffer & { resize(length: number): void };
    const buffer = new Resizable(256, { maxByteLength: 256 });
    new Float64Array(buffer).fill(-1);
    rejected(new Float64Array(buffer, 128, N), () => buffer.resize(200));
  });

  it("rejects a buffer transferred away", () => {
    const column = new Float64Array(N).fill(5);
    rejected(column, () => {
      if (column.length > 0) {
        structuredClone(column.buffer, { transfer: [column.buffer] });
      }
    });
  });
});
