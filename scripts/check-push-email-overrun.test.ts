import { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { check } from "./check-push-email";

// A read of git that overruns its buffer sets `error`, and can still end with
// status 0 when git exits before the runtime stops it (step 189, R1-1, R2-1).
// A real git cannot be made to do that on demand, so this one is a stand-in.

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

const SHA = "a".repeat(40);
const COMMIT = [
  "author A <a@users.noreply.github.com> 0 +0000",
  "committer A <a@users.noreply.github.com> 0 +0000",
  "",
  "a",
].join("\n");
const PUSH = `refs/heads/main ${SHA} refs/heads/main ${"0".repeat(40)}\n`;

/** Has git know the one clean commit, and `overrun` report `ENOBUFS` as well. */
function stubGit(overrun?: "log" | "commits"): void {
  let batches = 0;
  vi.mocked(spawnSync).mockImplementation(((_: string, args: string[]) => {
    const log = args.includes("log");
    // The first batch looks for a pushed tag, the second reads the commits.
    if (!log) batches++;
    const over = overrun === (log ? "log" : batches === 2 && "commits");
    return {
      status: 0,
      stdout: log
        ? `${SHA}\0`
        : Buffer.from(`${SHA} commit ${COMMIT.length}\n${COMMIT}\n`),
      stderr: "",
      ...(over ? { error: new Error("spawnSync git ENOBUFS") } : {}),
    };
  }) as unknown as typeof spawnSync);
}

it("passes the stand-in's clean commit", () => {
  stubGit();
  expect(check(PUSH)).toEqual([]);
});

it.each([
  { read: "log", message: /^git log .* failed: spawnSync git ENOBUFS$/ },
  {
    read: "commits",
    message: /^git cat-file --batch failed: spawnSync git ENOBUFS$/,
  },
] as const)(
  "refuses when the read of the $read overran its buffer, although git exited 0",
  ({ read, message }) => {
    stubGit(read);
    expect(() => check(PUSH)).toThrow(message);
  },
);
