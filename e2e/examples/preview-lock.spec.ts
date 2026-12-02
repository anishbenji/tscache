import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { expect, test } from "@playwright/test";
import { appDir, appUrl, offset } from "./apps";

// Vite 8.4's vite:command-lock refuses a second `vite preview` of the same
// app, whatever its port, while a first one holds the lock. Playwright's
// preview of each app passes --bypass-lock (playwright.config.ts), so it
// neither takes nor checks the lock, and a developer's own stock preview of
// the same app starts beside it. Without the flag the stock preview exits 1
// with "Found another Vite preview process".

const root = fileURLToPath(new URL("../..", import.meta.url));
const app = "vanilla-uplot";
/** Below the docs server's 5300 and above every app's port; offset as they are. */
const port = 5299 + offset;

/** Whether any process of the group led by `pid` is still running. */
function groupRunning(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Gone already.
  }
}

/**
 * Stops the group led by `pid` and waits until every process in it has
 * exited. A group SIGTERM leaves running is killed, and the wait fails.
 */
async function stopGroup(pid: number): Promise<void> {
  signalGroup(pid, "SIGTERM");
  try {
    await expect.poll(() => groupRunning(pid), { timeout: 10_000 }).toBe(false);
  } catch (error) {
    signalGroup(pid, "SIGKILL");
    throw error;
  }
}

test("a stock vite preview starts beside Playwright's preview of the same app", async ({
  request,
}) => {
  test.setTimeout(60_000);
  // Playwright's own preview of the app is up, so its lock (if it took one)
  // is live.
  expect((await request.get(appUrl(app))).status()).toBe(200);

  const child = spawn(
    "bun",
    [
      "run",
      "--cwd",
      appDir(app),
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    // A group of its own, so cleanup stops `bun run` and Vite together.
    { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error("the stock preview did not start");
  let output = "";
  let code: number | null | undefined;
  try {
    // Resolves when Vite prints its URL or the process exits, whichever is
    // first. No deadline of its own: a hang ends at the test's timeout.
    await new Promise<void>((resolve) => {
      const read = (chunk: Buffer) => {
        output += stripVTControlCharacters(String(chunk));
        if (output.includes("Local:")) resolve();
      };
      child.stdout?.on("data", read);
      child.stderr?.on("data", read);
      child.once("exit", (exit) => {
        code = exit;
        resolve();
      });
    });
    // A refused start exits 1 with "Found another Vite preview process".
    expect(code, output).toBeUndefined();
    expect(
      (await request.get(`http://127.0.0.1:${port}/`)).status(),
      output,
    ).toBe(200);
    // Still up after answering.
    expect(code, output).toBeUndefined();
    expect(groupRunning(pid)).toBe(true);
  } finally {
    await stopGroup(pid);
  }
});
