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
import MarkdownIt, { type Token } from "markdown-it";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = `${ROOT}CHANGELOG.md`;

/** The exact heading git-cliff prints for a release (cliff.toml). */
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/;
/**
 * A release's heading text in the file, however it is spaced: Markdown renders `## [0.2.0] - date  `
 * and `##  [0.2.0]` as the same heading as the one git-cliff prints, and `## 0.2.0` names the
 * version too.
 */
const RELEASED = /^(?:\[(\d+\.\d+\.\d+)\]|(\d+\.\d+\.\d+))(?:\s|$)/;
/**
 * A line of heading text that starts like a release heading (`[Unreleased]` or `[X.Y.Z]`), not a
 * link reference definition (`[0.2.0]: url`).
 */
const RELEASE_TEXT = /^\[(?:unreleased|\d+\.\d+\.\d+)\](?!:)/i;
/** A letter or a digit, in any script. */
const WORDY = /[\p{L}\p{N}]/u;
/** `vX.Y.Z`, each number 0 or digits with no leading zero, as semantic versioning requires. */
const TAG = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

/**
 * The CommonMark parser the documentation site renders the file with (VitePress uses markdown-it
 * with raw HTML enabled), so the script reads the file's blocks as the site shows them.
 */
const md = new MarkdownIt({ html: true });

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

/** A level-2 heading at the top level of the file, outside every list and block quote. */
interface Section {
  /** The index of its `heading_open` token. */
  open: number;
  /** Its first line, 0-based. */
  line: number;
  /** Its text as written, without the `##` markers or the setext underline. */
  text: string;
  /** Whether it is a setext heading, underlined with hyphens, rather than a `##` heading. */
  setext: boolean;
}

/** The top-level level-2 headings among `tokens`, in order. */
function sections(tokens: readonly Token[]): Section[] {
  const found: Section[] = [];
  tokens.forEach((token, open) => {
    if (
      token.type === "heading_open" &&
      token.tag === "h2" &&
      token.level === 0
    ) {
      found.push({
        open,
        line: token.map?.[0] ?? 0,
        text: (tokens[open + 1]?.content ?? "").trim(),
        setext: token.markup === "-",
      });
    }
  });
  return found;
}

/** Whether an inline child shows a letter or a digit: text, a code span, or an image. */
const visible = (child: Token) =>
  child.type === "image" ||
  ((child.type === "text" ||
    child.type === "text_special" ||
    child.type === "code_inline") &&
    WORDY.test(child.content));

/** An HTML comment, closed or running to the end of its block. */
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** An HTML tag. */
const HTML_TAG = /<[^>]*>/g;

/**
 * Whether a token outside every heading shows a letter or a digit: fenced or indented code, an HTML
 * block once its comments and tags are removed, or a line of text (`visible`).
 */
function shows(token: Token): boolean {
  switch (token.type) {
    case "fence":
    case "code_block":
      return WORDY.test(token.content);
    case "html_block":
      return WORDY.test(
        token.content.replace(COMMENT, "").replace(HTML_TAG, ""),
      );
    case "inline":
      return (token.children ?? []).some(visible);
    default:
      return false;
  }
}

/**
 * Whether `tokens`, the body of the `## [Unreleased]` section, hold an entry: a token outside every
 * heading that `shows` a letter or a digit. Thematic breaks, empty list items and empty block
 * quotes emit no text, and markdown-it takes link reference definitions out of the tokens, so none
 * of them is an entry.
 */
function hasEntry(tokens: readonly Token[]): boolean {
  let headingDepth = 0;
  return tokens.some((token) => {
    if (token.type === "heading_open") headingDepth += 1;
    if (token.type === "heading_close") headingDepth -= 1;
    return headingDepth === 0 && shows(token);
  });
}

/**
 * The file's lines, each `raw` with its own ending, so they join back byte for byte, and in `lines`
 * without it. Throws on a carriage return that ends no line: CommonMark reads it as a line ending,
 * so markdown-it's line numbers would no longer index these lines.
 */
function linesOf(changelog: string): { raw: string[]; lines: string[] } {
  const raw = changelog.split(/(?<=\n)/);
  const lines = raw.map((line) => line.replace(/\r?\n$/, ""));
  const cr = lines.findIndex((line) => line.includes("\r"));
  if (cr !== -1) {
    throw new Error(
      `CHANGELOG.md line ${cr + 1} holds a carriage return that ends no line: use \\n or \\r\\n line endings`,
    );
  }
  return { raw, lines };
}

/**
 * Throws on a setext level-2 heading any line of whose text starts like a release heading
 * (`RELEASE_TEXT`), naming that line of the file.
 */
function refuseSetextReleases(
  found: readonly Section[],
  lines: readonly string[],
): void {
  for (const section of found.filter((s) => s.setext)) {
    const at = section.text
      .split("\n")
      .findIndex((text) => RELEASE_TEXT.test(text.trimStart()));
    if (at !== -1) {
      const line = section.line + at;
      throw new Error(
        `CHANGELOG.md line ${line + 1} underlines ${JSON.stringify(lines[line])} as a heading: write it as a "## " heading`,
      );
    }
  }
}

/**
 * The `## [Unreleased]` section among `found`; throws unless it is the first section and the only
 * one, or when a section already names `version`.
 */
function unreleasedOf(found: readonly Section[], version: string): Section {
  const unreleased = found.filter(
    (s) => s.text.toLowerCase() === "[unreleased]",
  );
  const first = unreleased[0];
  if (first === undefined) {
    throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  }
  if (unreleased.length > 1 || found[0] !== first) {
    throw new Error(
      "CHANGELOG.md must have one ## [Unreleased] section, above every release",
    );
  }
  const names = (s: Section) => {
    const named = RELEASED.exec(s.text);
    return (named?.[1] ?? named?.[2]) === version;
  };
  if (found.some(names)) {
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  }
  return first;
}

/**
 * Moves the entries under `## [Unreleased]` below `heading`, the release's `## [X.Y.Z] - date`
 * line, and puts an empty `## [Unreleased]` above it. Throws, changing nothing, unless the file's
 * first section is its only `## [Unreleased]` and holds an entry, and `heading` names `version`,
 * which no section of the file names yet, however its heading is spaced. The heading is spliced in
 * after the `## [Unreleased]` line, with that line's ending: every other byte of the file, line
 * endings and whitespace included, is returned as it was.
 *
 * It reads the file with markdown-it, the CommonMark parser of the documentation site:
 *
 * - A section starts at a level-2 heading at the top level of the file. A heading inside fenced or
 *   indented code, a list item or a block quote starts none, and a fence opened inside a list item
 *   or a block quote ends where CommonMark ends it.
 * - A setext level-2 heading (text underlined with hyphens) any line of whose text starts with
 *   `[Unreleased]` or `[X.Y.Z]` is refused: write release headings as `## ` headings. Any other
 *   setext level-2 heading starts a section, as it does on the site.
 * - An entry is a letter or a digit that the section shows outside its headings (`hasEntry`): not
 *   `- ...`, `---`, an empty list item, an HTML comment, or a link reference definition, however
 *   it is wrapped (`[ref]:` above an indented URL).
 * - A carriage return that is not followed by a line feed is refused (`linesOf`).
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
  const { raw, lines } = linesOf(changelog);
  // With CRLF turned into LF, markdown-it's line numbers (`token.map`) index `lines`.
  const tokens = md.parse(changelog.replaceAll("\r\n", "\n"), {});
  const found = sections(tokens);
  refuseSetextReleases(found, lines);
  const unreleased = unreleasedOf(found, version);
  // The section's tokens: after its heading's open, inline and close tokens, up to the next section.
  if (!hasEntry(tokens.slice(unreleased.open + 3, found[1]?.open))) {
    throw new Error(
      "CHANGELOG.md has nothing under ## [Unreleased] to release",
    );
  }
  const at = unreleased.line;
  const eol = /\r?\n$/.exec(raw[at] ?? "")?.[0] ?? "\n";
  const gap = (lines[at + 1] ?? "").trim() === "" ? "" : eol;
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
