import { describe, expect, it } from "vitest";
import { Engine, type EngineEvents } from "../src/engine/engine";
import { UnknownCacheError } from "../src/errors";
import { batch, engineConfig, result } from "./engine-test-helpers";

describe("Engine unknown ids — architecture §2.6, §4.6", () => {
  const actions: { name: string; call: (engine: Engine) => unknown }[] = [
    { name: "get", call: (e) => e.get("missing", { start: 3, end: 13 }) },
    {
      name: "get with invalid range",
      call: (e) => e.get("missing", { start: Number.NaN, end: 3 }),
    },
    { name: "put", call: (e) => e.put("missing", batch([3])) },
    {
      name: "put with invalid options",
      call: (e) =>
        e.put("missing", batch([3]), { range: { start: 13, end: 3 } }),
    },
    {
      name: "put with invalid metadata",
      call: (e) => e.put("missing", { ...batch([3]), meta: { version: "" } }),
    },
    {
      name: "put with invalid batch and options",
      call: (e) =>
        e.put(
          "missing",
          { timestamps: [4, 3], fields: {} },
          { range: { start: 13, end: 3 } },
        ),
    },
    {
      name: "invalidate",
      call: (e) => e.invalidate("missing", { start: 3, end: 13 }),
    },
    {
      name: "invalidate with invalid range",
      call: (e) => e.invalidate("missing", { start: 13, end: 3 }),
    },
    { name: "clear", call: (e) => e.clear("missing") },
    {
      name: "setFinalizedUntil",
      call: (e) => e.setFinalizedUntil("missing", 23),
    },
    {
      name: "setFinalizedUntil with invalid timestamp",
      call: (e) => e.setFinalizedUntil("missing", Number.NaN),
    },
  ];

  it.each(actions)(
    "$name throws UnknownCacheError before other validation",
    ({ call }) => {
      const engine = new Engine();
      const config = engineConfig();
      engine.cache(config);
      engine.put(config.id, batch([3, 13]));
      const events: EngineEvents["cacheCleared"][] = [];
      engine.on("cacheCleared", (event) => events.push(event));
      expect(() => call(engine)).toThrow(UnknownCacheError);
      expect(engine.get(config.id, { start: 3, end: 13 })).toEqual(
        result([3, 13], [{ start: 3, end: 13 }], []),
      );
      expect(events).toEqual([]);
    },
  );
});
