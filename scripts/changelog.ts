// Turns the hand-written `## [Unreleased]` section of CHANGELOG.md into a release.
//
// Every user-visible pull request adds a plain-language entry under `## [Unreleased]`
// (docs/releasing.md). At a release this script moves those entries, unchanged, under a new
// `## [X.Y.Z] - YYYY-MM-DD` heading and leaves an empty `## [Unreleased]` above it. git-cliff
// prints that heading (cliff.toml): the version from `--tag`, the date of the run in UTC. Every
// other byte of the file, line endings included, stays as it is.
//
// `git-cliff --prepend` alone cannot do this: it inserts the new release directly below the
// file's header, above `## [Unreleased]`, so the hand-written entries would stay under
// `## [Unreleased]`, below the release they belong to.
//
//   bun run changelog --tag vX.Y.Z

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = `${ROOT}CHANGELOG.md`;

const UNRELEASED = /^## \[unreleased\]\s*$/i;
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/;
// CommonMark fences: a backtick fence's info string holds no backtick (so ```code``` is a code
// span, not a fence), and a closing fence carries nothing but spaces after its marker.
const OPEN_FENCE = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/** An ATX heading line, such as a `### Fixed` group heading; `#123` is text, not a heading. */
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/** `vX.Y.Z`, each number 0 or digits with no leading zero, as semantic versioning requires. */
const TAG = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

/**
 * The version a `--tag vX.Y.Z` argument names, as `X.Y.Z`; throws on anything else, a number with
 * a leading zero (`v0.03.0`) included.
 */
export function versionOf(args: readonly string[]): string {
  const tag =
    args.length === 2 && args[0] === "--tag"
      ? args[1]
      : args.length === 1
        ? /^--tag=(.*)$/.exec(args[0] ?? "")?.[1]
        : undefined;
  const version = TAG.exec(tag ?? "")?.[1];
  if (version === undefined) {
    throw new Error(
      "usage: bun run changelog --tag vX.Y.Z (a plain X.Y.Z version, as docs/releasing.md requires)",
    );
  }
  return version;
}

/** The 0-based indexes of the lines that start a `## ` section, outside fenced code. */
function sectionStarts(lines: readonly string[]): number[] {
  const starts: number[] = [];
  let fence: string | undefined;
  lines.forEach((line, i) => {
    if (fence !== undefined) {
      const marker = CLOSE_FENCE.exec(line)?.[1];
      if (
        marker !== undefined &&
        marker[0] === fence[0] &&
        marker.length >= fence.length
      ) {
        fence = undefined;
      }
      return;
    }
    const open = OPEN_FENCE.exec(line);
    if (open !== null) {
      fence = open[1] ?? open[2];
    } else if (line.startsWith("## ")) {
      starts.push(i);
    }
  });
  return starts;
}

/**
 * Moves the entries under `## [Unreleased]` below `heading`, the release's `## [X.Y.Z] - date`
 * line, and puts an empty `## [Unreleased]` above it. Throws, changing nothing, unless the file's
 * first section is its only `## [Unreleased]` and holds an entry (a line that is neither blank
 * nor a heading), and `heading` names `version`, which the file does not name yet. The heading is
 * spliced in after the `## [Unreleased]` line, with that line's ending: every other byte of the
 * file, line endings and whitespace included, is returned as it was.
 */
export function release(
  changelog: string,
  heading: string,
  version: string,
): string {
  const match = RELEASE.exec(heading);
  if (match?.[1] !== version) {
    throw new Error(
      `git-cliff printed ${JSON.stringify(heading)}, not a "## [${version}] - YYYY-MM-DD" heading`,
    );
  }
  // Each line with its own ending, so the text joins back byte for byte.
  const raw = changelog.split(/(?<=\n)/);
  const lines = raw.map((line) => line.replace(/\r?\n$/, ""));
  const starts = sectionStarts(lines);
  const unreleased = starts.filter((i) => UNRELEASED.test(lines[i] ?? ""));
  const at = unreleased[0];
  if (at === undefined) {
    throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  }
  if (unreleased.length > 1 || starts[0] !== at) {
    throw new Error(
      "CHANGELOG.md must have one ## [Unreleased] section, above every release",
    );
  }
  if (starts.some((i) => RELEASE.exec(lines[i] ?? "")?.[1] === version)) {
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  }
  const body = lines.slice(at + 1, starts[1] ?? lines.length);
  if (!body.some((line) => line.trim() !== "" && !ATX_HEADING.test(line))) {
    throw new Error(
      "CHANGELOG.md has nothing under ## [Unreleased] to release",
    );
  }
  const eol = /\r?\n$/.exec(raw[at] ?? "")?.[0] ?? "\n";
  const gap = (body[0] ?? "").trim() === "" ? "" : eol;
  return [
    ...raw.slice(0, at),
    `## [Unreleased]${eol}${eol}${heading}${eol}${gap}`,
    ...raw.slice(at + 1),
  ].join("");
}

/** What a run of git-cliff printed, and its exit status. */
export interface CliffResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The files and the git-cliff run `run` uses; tests replace them. */
export interface ReleaseIo {
  cliff: (tag: string) => CliffResult;
  read: () => string;
  write: (text: string) => void;
}

/**
 * The command that runs the workspace's own git-cliff, the version `bun.lock` pins: the
 * package's launcher script, run by this runtime. Neither a git-cliff on `PATH` nor the
 * launcher's `#!/usr/bin/env node` line is used, so a direct `bun scripts/changelog.ts` works
 * as `bun run changelog` does. Throws when the workspace has no git-cliff installed.
 */
export function cliffCommand(root: string = ROOT): [string, string[]] {
  const launcher = join(
    root,
    "node_modules",
    "git-cliff",
    "lib",
    "cli",
    "cli.js",
  );
  if (!existsSync(launcher)) {
    throw new Error(
      `git-cliff is not installed in this workspace (no ${launcher}): run bun install --frozen-lockfile`,
    );
  }
  return [process.execPath, [launcher]];
}

function cliff(tag: string): CliffResult {
  const [command, args] = cliffCommand();
  const out = spawnSync(command, [...args, "--unreleased", "--tag", tag], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return {
    status: out.status,
    stdout: out.stdout ?? "",
    stderr: out.stderr ?? String(out.error ?? ""),
  };
}

const files: ReleaseIo = {
  cliff,
  read: () => readFileSync(FILE, "utf8"),
  write: (text) => writeFileSync(FILE, text),
};

/** Releases the `## [Unreleased]` entries under the version `args` names; returns the exit code. */
export function run(args: readonly string[], io: ReleaseIo = files): number {
  try {
    const version = versionOf(args);
    const out = io.cliff(`v${version}`);
    if (out.status !== 0) {
      throw new Error(`git-cliff failed: ${out.stderr.trim()}`);
    }
    const heading = out.stdout.trim();
    io.write(release(io.read(), heading, version));
    console.log(`changelog: the ## [Unreleased] entries are now ${heading}`);
    return 0;
  } catch (error) {
    console.error(
      `changelog: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

if (import.meta.main) process.exit(run(process.argv.slice(2)));
