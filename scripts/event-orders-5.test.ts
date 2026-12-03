import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "event-orders-5.ts");

describe("scripts/event-orders-5.ts", () => {
  it("runs all six cases in parallel at bound 2 and checks every order", () => {
    const res = spawnSync("bun", [SCRIPT, "2"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("6/6 cases passed");
    for (const mode of ["persister", "hosted"]) {
      for (const first of ["openA", "openB", "clearAll"]) {
        expect(res.stdout).toContain(`PASS ${mode} starting with ${first}:`);
      }
    }
  });

  it("rejects an invalid bound with exit 2", () => {
    const res = spawnSync("bun", [SCRIPT, "0"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("invalid bound");
  });
});
