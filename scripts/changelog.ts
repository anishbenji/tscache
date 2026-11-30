// Turns the hand-written `## [Unreleased]` section of CHANGELOG.md into a release.
//
// Every user-visible pull request adds a plain-language entry under `## [Unreleased]`
// (docs/releasing.md). At a release this script moves those entries, unchanged, under a new
// `## [X.Y.Z] - YYYY-MM-DD` heading and leaves an empty `## [Unreleased]` above it. git-cliff
// prints that heading (cliff.toml): the version from `--tag`, the date of the run. Every other
// line of the file stays as it is.
//
// `git-cliff --prepend` alone cannot do this: it inserts the new release directly below the
// file's header, above `## [Unreleased]`, so the hand-written entries would stay under
// `## [Unreleased]`, below the release they belong to.
//
//   bun run changelog --tag vX.Y.Z

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = `${ROOT}CHANGELOG.md`;

const UNRELEASED = /^## \[unreleased\]\s*$/i;
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The version a `--tag vX.Y.Z` argument names, as `X.Y.Z`; throws on anything else. */
export function versionOf(args: readonly string[]): string {
  const tag =
    args.length === 2 && args[0] === "--tag"
      ? args[1]
      : args.length === 1
        ? /^--tag=(.*)$/.exec(args[0] ?? "")?.[1]
        : undefined;
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? "")?.[1];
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
    const marker = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (
        marker !== undefined &&
        marker[0] === fence[0] &&
        marker.length >= fence.length
      ) {
        fence = undefined;
      }
    } else if (marker !== undefined) {
      fence = marker;
    } else if (line.startsWith("## ")) {
      starts.push(i);
    }
  });
  return starts;
}

/**
 * Moves the entries under `## [Unreleased]` below `heading`, the release's `## [X.Y.Z] - date`
 * line, and puts an empty `## [Unreleased]` above it. Throws, changing nothing, unless the file's
 * first section is its only `## [Unreleased]` and holds an entry, and `heading` names `version`,
 * which the file does not name yet.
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
  const lines = changelog.split("\n");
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
  const next = starts[1] ?? lines.length;
  const entries = lines
    .slice(at + 1, next)
    .join("\n")
    .trim();
  if (entries === "") {
    throw new Error(
      "CHANGELOG.md has nothing under ## [Unreleased] to release",
    );
  }
  const before = lines.slice(0, at).join("\n");
  const rest = lines.slice(next).join("\n");
  const head = `${before}\n## [Unreleased]\n\n${heading}\n\n${entries}\n`;
  return rest === "" ? head : `${head}\n${rest}`;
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

function cliff(tag: string): CliffResult {
  const out = spawnSync("git-cliff", ["--unreleased", "--tag", tag], {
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
