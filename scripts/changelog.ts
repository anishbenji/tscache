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
import { randomBytes } from "node:crypto";
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = `${ROOT}CHANGELOG.md`;

/** A level-2 ATX heading line, which starts a section. */
const SECTION = /^ {0,3}##(?:[ \t]|$)/;
/** The `## [Unreleased]` heading, with or without a closing sequence (`## [Unreleased] ##`). */
const UNRELEASED = /^ {0,3}##[ \t]+\[unreleased\](?:[ \t]+#+)?[ \t]*$/i;
/** The exact heading git-cliff prints for a release (cliff.toml). */
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/;
/**
 * A release's heading in the file, however it is spaced: Markdown renders `## [0.2.0] - date  `
 * and `##  [0.2.0]` as the same heading as the one git-cliff prints.
 */
const RELEASED = /^ {0,3}##[ \t]+\[(\d+\.\d+\.\d+)\](?:[ \t]|$)/;
// CommonMark fences: a backtick fence's info string holds no backtick (so ```code``` is a code
// span, not a fence), and a closing fence carries nothing but spaces after its marker.
const OPEN_FENCE = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/** An ATX heading line, such as a `### Fixed` group heading; `#123` is text, not a heading. */
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/**
 * A line's leading list and block-quote markers, nested ones too: `- `, `1. `, `> - `. A
 * block-quote marker needs no space after it (`>### Fixed`), as in CommonMark.
 */
const CONTAINER_MARKERS = /^(?:\s*(?:>|(?:[-*+]|\d+[.)])(?=\s|$)))*\s*/;
/** A letter or a digit, in any script. */
const WORDY = /[\p{L}\p{N}]/u;
/**
 * A line that starts like the text of a release heading (`[Unreleased]` or `[X.Y.Z]`), not a link
 * reference definition (`[0.2.0]: url`). In a run of lines that a line of hyphens closes, it may be
 * a setext heading's text.
 */
const SETEXT_TEXT = /^ {0,3}\[(?:unreleased|\d+\.\d+\.\d+)\](?!:)/i;
/** A setext level-2 underline. */
const SETEXT_UNDERLINE = /^ {0,3}-+[ \t]*$/;
/** A setext underline of either level. */
const UNDERLINE = /^ {0,3}(?:-+|=+)[ \t]*$/;
/** A thematic break: three or more `-`, `*` or `_`, spaces between them allowed. */
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A link reference definition's first line (`[0.2.0]: url`): neither heading text nor an entry. */
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;
/** A line that starts with a list or block-quote marker; `>` needs no space after it. */
const MARKED = /^\s*(?:>|(?:[-*+]|\d+[.)])(?=\s|$))/;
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

/** Whether `line` closes the fenced code block `fence` opened. */
function closes(fence: string, line: string): boolean {
  const marker = CLOSE_FENCE.exec(line)?.[1];
  return (
    marker !== undefined &&
    marker[0] === fence[0] &&
    marker.length >= fence.length
  );
}

/** The fence `line` opens, or undefined when it opens none. */
function opens(line: string): string | undefined {
  const open = OPEN_FENCE.exec(line);
  return open === null ? undefined : (open[1] ?? open[2]);
}

/**
 * Calls `prose` with each line outside fenced code and its index, a fence's opening line as an
 * empty line (it closes a paragraph), and `code` with each line inside a fence.
 */
function walk(
  lines: readonly string[],
  prose: (line: string, i: number) => void,
  code: (line: string) => void = () => {},
): void {
  let fence: string | undefined;
  lines.forEach((line, i) => {
    if (fence === undefined) {
      fence = opens(line);
      prose(fence === undefined ? line : "", i);
    } else if (closes(fence, line)) {
      fence = undefined;
    } else {
      code(line);
    }
  });
}

/** A blank line, a thematic break or an ATX heading: a line that closes a paragraph. */
const breaks = (line: string) =>
  line.trim() === "" || RULE.test(line) || ATX_HEADING.test(line);

/**
 * A line that ends a run of unmarked lines: a paragraph break (`breaks`), a setext underline of
 * either level, or a line that starts with a list or block-quote marker.
 */
const endsRun = (line: string) =>
  breaks(line) || UNDERLINE.test(line) || MARKED.test(line);

/**
 * The 0-based indexes of the lines that start a `## ` section, outside fenced code. Throws on a
 * line that may be a release or unreleased heading written as a setext heading: a line of
 * hyphens that closes a run of lines (`endsRun`) any of which reads `[X.Y.Z]` or `[Unreleased]`
 * (`SETEXT_TEXT`; a link reference definition such as `[0.2.0]: url` does not). The check is
 * conservative: it does not work out whether the run is one paragraph, so it also refuses text
 * that CommonMark would read as something else, such as `Notes on` / `[0.3.0]` / `---`.
 */
function sectionStarts(lines: readonly string[]): number[] {
  const starts: number[] = [];
  /** The first line of the current run that reads like a release heading's text, if any. */
  let text: number | undefined;
  walk(lines, (line, i) => {
    if (text !== undefined && SETEXT_UNDERLINE.test(line)) {
      throw new Error(
        `CHANGELOG.md line ${text + 1} underlines ${JSON.stringify(lines[text])} as a heading: write it as a "## " heading`,
      );
    }
    if (endsRun(line)) {
      text = undefined;
      if (SECTION.test(line)) starts.push(i);
    } else if (text === undefined && SETEXT_TEXT.test(line)) {
      text = i;
    }
  });
  return starts;
}

/**
 * An entry: a line, neither a heading nor a link reference definition's first line once its
 * leading list and block-quote markers are removed, that still holds a letter or a digit.
 */
const isEntry = (line: string) => {
  const text = line.replace(CONTAINER_MARKERS, "");
  return !ATX_HEADING.test(text) && !DEFINITION.test(text) && WORDY.test(text);
};

/**
 * How a list item or block quote line leaves its paragraph: open, when it has text, which later
 * unmarked lines continue; none, when it is empty or a heading.
 */
const itemParagraph = (line: string): "none" | "marked" => {
  const text = line.replace(CONTAINER_MARKERS, "");
  return text === "" || ATX_HEADING.test(text) ? "none" : "marked";
};

/**
 * Whether the `body` of the `## [Unreleased]` section holds an entry (`isEntry`). A paragraph that
 * starts with no marker and that a setext underline closes is a heading, so none of its lines is
 * an entry; a list item above a line of hyphens is an entry above a rule.
 */
function hasEntry(body: readonly string[]): boolean {
  const lines: string[] = [];
  /** The lines of the open paragraph that started with no marker; held until it closes. */
  let pending: string[] = [];
  /** Whether a paragraph is open, and how it started. */
  let paragraph: "none" | "marked" | "unmarked" = "none";
  const close = () => {
    lines.push(...pending);
    pending = [];
    paragraph = "none";
  };
  const read = (line: string) => {
    if (paragraph === "unmarked" && UNDERLINE.test(line)) {
      pending = [];
      paragraph = "none";
    } else if (breaks(line)) {
      close();
    } else if (MARKED.test(line)) {
      close();
      lines.push(line);
      paragraph = itemParagraph(line);
    } else if (paragraph === "marked") {
      lines.push(line);
    } else {
      pending.push(line);
      paragraph = "unmarked";
    }
  };
  walk(body, read, (line) => lines.push(line));
  close();
  return lines.some(isEntry);
}

/**
 * Moves the entries under `## [Unreleased]` below `heading`, the release's `## [X.Y.Z] - date`
 * line, and puts an empty `## [Unreleased]` above it. Throws, changing nothing, unless the file's
 * first section is its only `## [Unreleased]` and holds an entry, and `heading` names `version`,
 * which no heading of the file names yet, however that heading is spaced. The heading is
 * spliced in after the `## [Unreleased]` line, with that line's ending: every other byte of the
 * file, line endings and whitespace included, is returned as it was.
 *
 * This is a maintainer's tool for a Keep a Changelog file, not a CommonMark parser. Its grammar:
 *
 * - Headings it reads, outside fenced code: a level-2 ATX heading (`## `) starts a section,
 *   indented up to three spaces, with any spacing and an optional closing sequence
 *   (`## [Unreleased] ##`, `##  [0.2.0]  -  date`).
 * - Headings it refuses: a line of hyphens below a run of lines any of which starts with
 *   `[Unreleased]` or `[X.Y.Z]` throws, so a setext release heading, on one line or wrapped over
 *   several, is refused. A run ends at a blank line, a fence, an ATX heading, a thematic break, a
 *   setext underline or a line with a list or block-quote marker. The check refuses on doubt: such
 *   text below other words (`Notes on` / `[0.3.0]` / `---`) throws too. A marker line that cannot
 *   interrupt a CommonMark paragraph (`2) note`, a bare `*`, a marker indented four spaces) still
 *   ends the run, so a setext heading wrapped over such a line is not refused.
 * - Headings it does not read: ones inside a block quote or a list item, and HTML headings; the
 *   file uses none. A fence opened inside a list item is held open until its closing fence, not
 *   closed by a line at column 0 that ends the list item, so a `##` heading before that closing
 *   fence is not read.
 * - Entries, checked line by line: an entry is a line, not a heading once its leading list and
 *   block-quote markers are removed (`> ### Fixed` is a heading), that still holds a letter or a
 *   digit: `- -`, `> -`, `- 1.` and `---` are not entries, nor is a link reference definition's
 *   first line (`[unreleased]: url`). A paragraph that starts with no marker and that a line of
 *   hyphens or equals signs closes is a setext heading, so none of its lines is an entry; a list
 *   item above a line of hyphens is an entry above a rule.
 *
 * Deliberate limits of that line-level check, not bugs: it does not parse HTML comments or
 * character entities, so one with a letter in it counts as an entry, nor a link reference
 * definition's title on a line of its own, and it does not read a setext heading inside a block
 * quote or a list item (`> Fixed` above `> ---`) as a heading.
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
  if (starts.some((i) => RELEASED.exec(lines[i] ?? "")?.[1] === version)) {
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  }
  const body = lines.slice(at + 1, starts[1] ?? lines.length);
  if (!hasEntry(body)) {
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

/**
 * Runs the workspace's git-cliff in the repository `cwd` with that repository's `cliff.toml`, and
 * returns what it printed for `tag`: the new release's heading. Every variable of this process's
 * environment whose name starts with `GIT_CLIFF`, in any case, is left out of git-cliff's, so none
 * can change what it does: git-cliff matches that prefix in any case, and with `GIT_CLIFF_OUTPUT`
 * or `git_cliff__changelog__output` set it would write a file instead of printing the heading.
 */
export function cliff(tag: string, cwd: string = ROOT): CliffResult {
  const [command, args] = cliffCommand();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith("GIT_CLIFF"),
    ),
  );
  const config = join(cwd, "cliff.toml");
  const out = spawnSync(
    command,
    [...args, "--config", config, "--unreleased", "--tag", tag],
    { cwd, env, encoding: "utf8" },
  );
  return {
    status: out.status,
    stdout: out.stdout ?? "",
    stderr: out.stderr ?? String(out.error ?? ""),
  };
}

/**
 * Replaces `file`'s text with `text` by writing a temporary file beside it and renaming that over
 * it, so a failed write (a full disk, say) leaves `file` as it was. The temporary file is removed
 * when the write fails. `write` writes a file; tests replace it.
 */
export function writeAtomic(
  file: string,
  text: string,
  write: (path: string, text: string) => void = (path, t) =>
    writeFileSync(path, t, { flag: "wx" }),
): void {
  const temporary = `${file}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  try {
    write(temporary, text);
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

const files: ReleaseIo = {
  cliff,
  read: () => readFileSync(FILE, "utf8"),
  write: (text) => writeAtomic(FILE, text),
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
