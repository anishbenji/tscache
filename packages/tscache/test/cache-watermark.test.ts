import { describe, expect, it } from "vitest";
import { InvalidRangeError } from "../src/errors";
import { batch, cache, observe } from "./cache-test-helpers";

describe("CacheState watermark — architecture §2.4, §4.5, N16, N17, starter §3.3", () => {
  it.each([
    Number.NaN,
    Infinity,
    -Infinity,
    2 ** 53,
    -(2 ** 53),
    Number.MAX_SAFE_INTEGER,
    "23",
    null,
  ])(
    "invalid direct watermark %j throws without changing anything",
    (watermark) => {
      const c = cache({ version: "v1", finalizedUntil: 33 });
      c.put(batch([-7, 3, 13, 23, 33]));
      const before = observe(c);
      expect(() => c.setFinalizedUntil(watermark as number)).toThrow(
        InvalidRangeError,
      );
      expect(observe(c)).toEqual(before);
    },
  );
});
