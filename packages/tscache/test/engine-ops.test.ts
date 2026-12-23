import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine/engine";
import { batch, engineConfig, result } from "./engine-test-helpers";

describe("Engine operation delegation — architecture §2.3–§2.4, §4.5–§4.6", () => {
  it("setFinalizedUntil withdraws coverage backwards and never promotes old provisional points forwards", () => {
    const engine = new Engine();
    const { id } = engine.cache(engineConfig({ finalizedUntil: 43 }));
    engine.put(id, batch([3, 13, 23, 33, 43]));
    engine.setFinalizedUntil(id, 13.25);
    expect(engine.get(id, { start: 3, end: 43 })).toEqual(
      result(
        [3, 13, 23, 33, 43],
        [{ start: 3, end: 13 }],
        [{ start: 23, end: 43 }],
      ),
    );
    engine.setFinalizedUntil(id, 43);
    expect(engine.get(id, { start: 3, end: 43 })).toEqual(
      result(
        [3, 13, 23, 33, 43],
        [{ start: 3, end: 13 }],
        [{ start: 23, end: 43 }],
      ),
    );
    engine.put(id, batch([23, 33], [230, 330]));
    expect(engine.get(id, { start: 3, end: 43 })).toEqual(
      result(
        [3, 13, 23, 33, 43],
        [{ start: 3, end: 33 }],
        [{ start: 43, end: 43 }],
        [3, 13, 230, 330, 43],
      ),
    );
  });
});
