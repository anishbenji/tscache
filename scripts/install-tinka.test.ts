import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const PRIVATE = [
  "design/boards/.tinka/workspace.json",
  "tinka/app/cli.mjs",
  "tinka/local/config.json",
  "tinka/.app.backup-1/cli.mjs",
];

let root: string;
let calls: string;
let env: NodeJS.ProcessEnv;

// `curl` and `bun` are stubs that record their arguments: nothing is
// downloaded or installed.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tscache-install-tinka-"));
  calls = join(root, "calls.log");
  const bin = join(root, "bin");
  for (const dir of ["bin", "repo", "repo/scripts", "repo/tinka"]) {
    mkdirSync(join(root, dir));
  }
  for (const name of ["curl", "bun"]) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> "$CALLS"\n`,
    );
    chmodSync(join(bin, name), 0o755);
  }
  copyFileSync(
    join(import.meta.dirname, "install-tinka.sh"),
    join(root, "repo/scripts/install-tinka.sh"),
  );
  writeFileSync(
    join(root, "repo/tinka/pinned.sha256"),
    `${"0".repeat(64)}  tinka-v9.8.7.zip\n`,
  );
  // A git hook runs this suite with GIT_DIR set, which would point every git
  // command here at the real repository.
  env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  env.PATH = `${bin}:${env.PATH}`;
  env.CALLS = calls;
  execFileSync("git", ["init", "-q"], { cwd: join(root, "repo"), env });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const install = () =>
  spawnSync("bash", ["scripts/install-tinka.sh"], {
    cwd: join(root, "repo"),
    env,
  }).status;

const ignored = () =>
  spawnSync("git", ["check-ignore", ...PRIVATE], {
    cwd: join(root, "repo"),
    env,
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(Boolean);

describe("install-tinka.sh", () => {
  it("installs the pinned release against the committed checksum", () => {
    expect(install()).toBe(0);
    const [download, setup] = readFileSync(calls, "utf8").split("\n");
    expect(download).toMatch(
      /^curl .*\/bladnman\/tinka\/releases\/download\/v9\.8\.7\/tinka-v9\.8\.7\.zip$/,
    );
    expect(setup).toMatch(
      /^bun tinka\/setup\.mjs --zip \S+\/tinka-v9\.8\.7\.zip --checksum tinka\/pinned\.sha256$/,
    );
  });

  it("keeps the local files out of git without a .gitignore, adding each rule once", () => {
    expect(ignored()).toEqual([]);
    expect(install()).toBe(0);
    expect(ignored()).toEqual(PRIVATE);
    const exclude = join(root, "repo/.git/info/exclude");
    const once = readFileSync(exclude, "utf8");
    expect(install()).toBe(0);
    expect(readFileSync(exclude, "utf8")).toBe(once);
  });

  it("downloads and installs nothing when git cannot save the rules", () => {
    // A directory in its place: unlike a read-only file, it also stops root.
    const exclude = join(root, "repo/.git/info/exclude");
    rmSync(exclude, { force: true });
    mkdirSync(exclude, { recursive: true });
    expect(install()).not.toBe(0);
    expect(existsSync(calls)).toBe(false);
  });
});
