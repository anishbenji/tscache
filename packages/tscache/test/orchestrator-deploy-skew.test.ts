import { afterEach, describe, expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { ConfigError, type ConfigErrorCode } from "../src/errors";
import { Orchestrator } from "../src/orchestrator/orchestrator";
import { deferred } from "./persist-memory-store";

const fetcherConflict: ConfigErrorCode = "fetcher-conflict";
const dataUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`;
const fetcherSource = "export default { async fetch() {} };";
const otherModule = dataUrl(`${fetcherSource} // other`);

function gatedModule(tag: string) {
  const entered = deferred<void>();
  const release = deferred<void>();
  vi.stubGlobal("__m5Import", {
    entered: entered.resolve,
    wait: release.promise,
  });
  const module = dataUrl(`
    const gate = globalThis.__m5Import;
    gate.entered();
    await gate.wait;
    ${fetcherSource} // ${tag}
  `);
  return { module, entered: entered.promise, release: release.resolve };
}

afterEach(() => vi.unstubAllGlobals());

async function expectConflict(
  orchestrator: Orchestrator,
  currentModule: string,
): Promise<void> {
  const refusal = orchestrator.load({ module: otherModule });
  await expect(refusal).rejects.toBeInstanceOf(ConfigError);
  await expect(refusal).rejects.toHaveProperty("name", "ConfigError");
  await expect(refusal).rejects.toHaveProperty(
    "message",
    `this worker already runs fetcher ${currentModule}; cannot also load ${otherModule}`,
  );
  await expect(refusal).rejects.toHaveProperty("code", fetcherConflict);
}

describe("M5 §6 test 35: Orchestrator.load refusal identity", () => {
  it("35: a different module is refused with fetcher-conflict while the first loads", async () => {
    const orchestrator = new Orchestrator(new Engine(), () => {});
    const gate = gatedModule("conflict");
    const loading = orchestrator.load({ module: gate.module });
    try {
      await gate.entered;
      await expectConflict(orchestrator, gate.module);
    } finally {
      gate.release();
      await loading;
    }
  });
});
