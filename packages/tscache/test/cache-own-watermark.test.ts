import { describe, expect, it } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { ConfigError } from "../src/errors";
import type { PutBatch } from "../src/types";
import { batch, cache, expectPutError, observe } from "./cache-test-helpers";

// Implementer tests (not contract tests): N19 and two rejection paths the
// round 2 review found untested.

describe("CacheState rejects whole-metadata and config watermark problems", () => {
  it.each([null, 42, "v2", true])(
    "meta %j is rejected as field-mismatch without changing state",
    (meta) => {
      const c = cache({ version: "v1", finalizedUntil: 33 });
      c.put(batch([3, 13]));
      const before = observe(c);
      expectPutError(
        () => c.put({ ...batch([23]), meta } as unknown as PutBatch),
        "field-mismatch",
        -1,
      );
      expect(observe(c)).toEqual(before);
    },
  );

  it("a config watermark whose next grid point is unsafe is a ConfigError", () => {
    const config = resolveCacheConfig({
      id: "edge",
      interval: 2,
      fields: { x: "f64" },
      finalizedUntil: Number.MAX_SAFE_INTEGER,
    });
    expect(() => new CacheState(config)).toThrow(ConfigError);
    expect(() => new CacheState(config)).toThrow(/finalizedUntil/);
  });
});
