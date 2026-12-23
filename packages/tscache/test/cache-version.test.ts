import { describe, expect, it } from "vitest";
import type { PutBatch } from "../src/types";
import { batch, cache, expectPutError, observe } from "./cache-test-helpers";

describe("CacheState version — architecture §2.4, §2.6, §4.5, N17, N18, starter §3.3", () => {
  it.each([
    { version: "", finalizedUntil: 53 },
    ...[42, null, true, {}, Symbol("version")].map((version) => ({
      version,
      finalizedUntil: 53,
    })),
    ...[Number.NaN, Infinity, -Infinity, "53", null, true].map(
      (finalizedUntil) => ({
        version: "v2",
        finalizedUntil,
      }),
    ),
  ])(
    "invalid metadata %j rejects before clearing, merging or advancing",
    (meta) => {
      for (const versioned of [false, true]) {
        for (const empty of [false, true]) {
          const c = cache({
            finalizedUntil: 33,
            ...(versioned ? { version: "v1" } : {}),
          });
          c.put(batch([-7, 3, 13, 23, 33]));
          const before = observe(c);
          const input = {
            ...batch(empty ? [] : [13, 43], empty ? [] : [999, 999]),
            meta,
          } as PutBatch;
          expectPutError(
            () => c.put(input, { range: { start: -7, end: 53 } }),
            "field-mismatch",
            -1,
          );
          expect(observe(c)).toEqual(before);
        }
      }
    },
  );
});
