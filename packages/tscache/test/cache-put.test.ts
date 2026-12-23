import { describe, expect, it } from "vitest";
import { CacheState } from "../src/engine/cache";
import { resolveCacheConfig } from "../src/engine/validate";
import { cache } from "./cache-test-helpers";

describe("CacheState put and config — architecture §2.2–§2.4, §4.5, N3, N11, N13", () => {
  it("exposes resolved config and readonly dataset fields with their initial values", () => {
    const config = resolveCacheConfig({
      id: "configured",
      interval: 10,
      alignmentOffset: 13,
      fields: { price: "f64", volume: "i16" },
      version: "initial",
      finalizedUntil: 23,
    });
    const c = new CacheState(config);
    expect(c.config).toEqual({
      id: "configured",
      interval: 10,
      alignmentOffset: 3,
      fields: { price: "f64", volume: "i16" },
      gapSplitK: 4,
      segmentSlotCap: 32_768,
      warnOnOverlapDiff: false,
      persist: false,
      version: "initial",
      finalizedUntil: 23,
    });
    expect(c.version).toBe("initial");
    expect(c.finalizedUntil).toBe(23);
    const unconfigured = cache();
    expect(unconfigured.version).toBeUndefined();
    expect(unconfigured.finalizedUntil).toBeUndefined();
  });
});
