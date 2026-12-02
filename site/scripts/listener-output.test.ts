import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listenerOutput } from "./listener-output";

const SECRET = "sentinel-secret-token-r9";
const payload = { context: { token: SECRET } };
type Payload = typeof payload;

describe("listenerOutput", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sees what a listener writes at once, and nothing written before it", async () => {
    const logs: unknown[][] = [[SECRET]];
    const said = listenerOutput(
      (p: Payload) => {
        logs.push(["credentials refused", [[{ deep: p.context }]]]);
      },
      payload,
      logs,
    );
    await vi.runAllTimersAsync();
    const output = await said;
    expect(output).toContain("credentials refused");
    expect(output.split(SECRET)).toHaveLength(2);
  });

  it("sees what an async listener writes after an await (R9-4)", async () => {
    // The listener's await settles only on a timer, so only awaiting what
    // it returns, not the one macrotask, reaches its second write.
    const later = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms)); // clock-ok: fake timers
    const logs: unknown[][] = [];
    const said = listenerOutput(
      async (p: Payload) => {
        logs.push(["credentials refused"]);
        await later(10);
        logs.push([p.context]);
      },
      payload,
      logs,
    );
    await vi.runAllTimersAsync();
    expect(await said).toContain(SECRET);
  });

  it("sees what a listener schedules for the next macrotask without returning it", async () => {
    const logs: unknown[][] = [];
    const said = listenerOutput(
      (p: Payload) => {
        logs.push(["credentials refused"]);
        setTimeout(() => logs.push([p.context]), 0); // clock-ok: fake timers
      },
      payload,
      logs,
    );
    await vi.runAllTimersAsync();
    expect(await said).toContain(SECRET);
  });
});
