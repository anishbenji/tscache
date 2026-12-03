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
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt, { type Token } from "markdown-it";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = `${ROOT}CHANGELOG.md`;

/** The exact heading git-cliff prints for a release (cliff.toml). */
const RELEASE = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/;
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
 * The site's parser, markdown-it with raw HTML enabled, as VitePress configures it, but without
 * VitePress's extensions: the script reads the file as CommonMark. Site-only syntax (raw HTML, Vue
 * interpolation, footnotes, emoji shortcodes, attribute braces, custom containers, `[[toc]]`) is
 * kept out of entries by the entry rule in docs/releasing.md, not read as the site renders it, so
 * the entry check is a CommonMark floor against an empty section, not a reading of what the site
 * shows. Two extensions are read: a footnote definition under `## [Unreleased]` is refused
 * (`refuseFootnotes`), and a task-list item's marker (`[x] `) is no entry (`TASK`).
 */
const md = new MarkdownIt({ html: true });
/**
 * A footnote definition's start (`[^note]:`), which markdown-it without its plugin reads as text.
 * The site's footnote plugin refuses only an ordinary space in the label, not a tab or a no-break
 * space.
 */
const FOOTNOTE = /^\[\^[^ \]]+\]:/;
/**
 * The marker VitePress's task-list plugin takes off the text of a list item's first paragraph and
 * shows as a checkbox: `[`, `x`, `X`, a space or a no-break space, `]`, then a space or a no-break
 * space.
 */
const TASK = /^\[[xX \u00a0]\][ \u00a0]/;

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
  /**
   * Its text as the site shows it: link, emphasis and escape markup dropped, code spans' text and
   * images' alt text kept, a line break read as one, and raw inline HTML kept as written.
   */
  rendered: string;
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
      const inline = tokens[open + 1];
      found.push({
        open,
        line: token.map?.[0] ?? 0,
        text: (inline?.content ?? "").trim(),
        rendered: (inline?.children ?? []).map(renderedText).join(""),
        setext: token.markup === "-",
      });
    }
  });
  return found;
}

/**
 * The text an inline child shows, with a line break as `\n` so it never joins two numbers. No token
 * type is skipped: one with children, such as an image, shows theirs (an image's alt text), and any
 * other its `content`, so raw inline HTML is read as its source, on doubt.
 */
function renderedText(child: Token): string {
  switch (child.type) {
    case "softbreak":
    case "hardbreak":
      return "\n";
    default:
      return child.children
        ? child.children.map(renderedText).join("")
        : child.content;
  }
}

/**
 * Whether an inline child shows a letter or a digit in `content`, its text by default: text, a code
 * span, or an image.
 */
const visible = (child: Token, content = child.content) =>
  child.type === "image" ||
  ((child.type === "text" ||
    child.type === "text_special" ||
    child.type === "code_inline") &&
    WORDY.test(content));

/**
 * `text` without each span from `open` to the next `close`. An unclosed span runs to the end of
 * `text` with `toEnd`, as an HTML comment does, and is kept without it, as a `<` with no `>` after
 * it is no tag. A scan rather than a regular expression replace, which CodeQL's
 * js/incomplete-multi-character-sanitization flags; the result only feeds `WORDY`, never HTML.
 */
function strip(
  text: string,
  open: string,
  close: string,
  toEnd: boolean,
): string {
  let out = "";
  let at = 0;
  for (
    let start = text.indexOf(open);
    start !== -1;
    start = text.indexOf(open, at)
  ) {
    const end = text.indexOf(close, start + open.length);
    if (end === -1) {
      if (toEnd) {
        out += text.slice(at, start);
        at = text.length;
      }
      break;
    }
    out += text.slice(at, start);
    at = end + close.length;
  }
  return out + text.slice(at);
}

/**
 * Whether a token outside every heading shows a letter or a digit: fenced or indented code, an HTML
 * block once its comments and tags are removed, or a line of text (`visible`). With `task`, the
 * text opens a task-list item, and the first child's first three characters, the marker the site
 * shows as a checkbox, are not read.
 */
function shows(token: Token, task: boolean): boolean {
  switch (token.type) {
    case "fence":
    case "code_block":
      return WORDY.test(token.content);
    case "html_block":
      return WORDY.test(
        strip(strip(token.content, "<!--", "-->", true), "<", ">", false),
      );
    case "inline":
      return (token.children ?? []).some((child, i) =>
        visible(child, task && i === 0 ? child.content.slice(3) : undefined),
      );
    default:
      return false;
  }
}

/**
 * Whether `tokens`, the body of the `## [Unreleased]` section, hold an entry: a token outside every
 * heading that `shows` a letter or a digit. Thematic breaks, empty list items and empty block
 * quotes emit no text, and markdown-it takes link reference definitions out of the tokens, so none
 * of them is an entry. A list item's first paragraph that starts with a task-list marker (`TASK`)
 * is read without it, as VitePress's task-list plugin shows it: `- [x] ...` is no entry.
 */
function hasEntry(tokens: readonly Token[]): boolean {
  let headingDepth = 0;
  return tokens.some((token, i) => {
    if (token.type === "heading_open") headingDepth += 1;
    if (token.type === "heading_close") headingDepth -= 1;
    const task =
      token.type === "inline" &&
      tokens[i - 1]?.type === "paragraph_open" &&
      tokens[i - 2]?.type === "list_item_open" &&
      TASK.test(token.content);
    return headingDepth === 0 && shows(token, task);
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
 * Throws on a line of text in `tokens`, the body of the `## [Unreleased]` section, that starts like
 * a footnote definition (`[^note]: text`), naming that line of the file. The site reads it as a
 * footnote and drops it when nothing refers to it; this script would read it as text and so as an
 * entry.
 */
function refuseFootnotes(tokens: readonly Token[]): void {
  for (const token of tokens.filter((t) => t.type === "inline")) {
    const at = token.content
      .split("\n")
      .findIndex((text) => FOOTNOTE.test(text.trimStart()));
    if (at !== -1) {
      throw new Error(
        `CHANGELOG.md line ${(token.map?.[0] ?? 0) + at + 1} defines a footnote, which the changelog does not use`,
      );
    }
  }
}

/**
 * Throws on a link reference definition among `lines[start..end)`, the body of the
 * `## [Unreleased]` section, whose label starts with `^` (`[^note]: url`), naming the line that
 * completes it. markdown-it takes such a definition out of the tokens, so `refuseFootnotes` never
 * sees it, while the site can read it, and any lazy or indented line that follows, as a footnote it
 * drops when nothing refers to it. One inside fenced or indented code is no definition. A label
 * with an ordinary space (`[^release notes]: url`) is a link on the site, but markdown-it's key
 * reads a tab as a space too, so it cannot be told from a footnote's and is refused as well.
 */
function refuseFootnoteReferences(
  lines: readonly string[],
  start: number,
  end: number,
): void {
  const defines = (to: number) => {
    const env: { references?: Record<string, unknown> } = {};
    md.parse(lines.slice(start, to).join("\n"), env);
    return Object.keys(env.references ?? {}).some((key) => key.startsWith("^"));
  };
  if (!defines(end)) return;
  let to = start + 1;
  while (to < end && !defines(to)) to += 1;
  throw new Error(
    `CHANGELOG.md line ${to} defines a link label starting with \`^\`, which the site can read as a footnote`,
  );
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
 * The `## [Unreleased]` section among `found`, the first whose text is `[Unreleased]` in any case;
 * throws unless it is the first section and no other section's shown text names "unreleased" as a
 * word, in any case (`## **[Unreleased]**`, `## Unreleased`, `## Unreleased notes`), or when a
 * section already names `version` anywhere in its text.
 */
function unreleasedOf(found: readonly Section[], version: string): Section {
  const first = found.find((s) => s.text.toLowerCase() === "[unreleased]");
  if (first === undefined) {
    throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  }
  // The shown text, as for the version below, so no heading shape (`## [Unreleased](url)`,
  // `## \[Unreleased\]`, `## [Unreleased] - TBD`) hides a second Unreleased section.
  if (
    found[0] !== first ||
    found.some((s) => s !== first && /\bunreleased\b/i.test(s.rendered))
  ) {
    throw new Error(
      "CHANGELOG.md must have one ## [Unreleased] section, above every release",
    );
  }
  // Anywhere in the shown text, so no heading shape (`## [X.Y.Z](url)`, `## [X.Y.Z]- date`,
  // `## vX.Y.Z`) escapes it; a version is never read inside a longer one (`1X.Y.Z`, `X.Y.Z1`,
  // `X.Y.Z.1`), but a full stop after it ends no version (`## Release X.Y.Z.`).
  const named = new RegExp(
    `(?<![\\d.])${version.replaceAll(".", "\\.")}(?!\\.?\\d)`,
  );
  if (found.some((s) => named.test(s.rendered))) {
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  }
  return first;
}

/**
 * Moves the entries under `## [Unreleased]` below `heading`, the release's `## [X.Y.Z] - date`
 * line, and puts an empty `## [Unreleased]` above it. Throws, changing nothing, unless the file's
 * first section is its only `## [Unreleased]` and holds an entry, and `heading` names `version`,
 * which no section's heading names anywhere in its text yet (`## [X.Y.Z](url)`, `## vX.Y.Z`; not
 * `1X.Y.Z` or `X.Y.Z1`), and no other section's heading names "unreleased" as a word, in any case
 * and however it is formatted (`## **[Unreleased]**`, `## Unreleased`, `## Unreleased notes`).
 * The heading is spliced in after the `## [Unreleased]` line, with that line's ending: every other
 * byte of the file, line endings and whitespace included, is returned as it was.
 *
 * It reads the file as CommonMark with markdown-it, the site's parser without VitePress's
 * extensions:
 *
 * - A section starts at a level-2 heading at the top level of the file. A heading inside fenced or
 *   indented code, a list item or a block quote starts none, and a fence opened inside a list item
 *   or a block quote ends where CommonMark ends it.
 * - A setext level-2 heading (text underlined with hyphens) any line of whose text starts with
 *   `[Unreleased]` or `[X.Y.Z]` is refused: write release headings as `## ` headings. Any other
 *   setext level-2 heading starts a section, as it does on the site.
 * - An entry is a letter or a digit that the section shows outside its headings (`hasEntry`): not
 *   `- ...`, `---`, `- [x] ...` (a task-list marker), an empty list item, an HTML comment, or a
 *   link reference definition, however it is wrapped (`[ref]:` above an indented URL). The check
 *   is a CommonMark floor against an empty section: other site-only syntax (emoji shortcodes,
 *   attribute braces, custom containers, `[[toc]]`) is kept out by the entry rule, not read.
 * - A line of text under `## [Unreleased]` that starts like a footnote definition (`[^note]:`) is
 *   refused (`refuseFootnotes`): the changelog uses no footnotes. So is a link reference
 *   definition whose label starts with `^` (`refuseFootnoteReferences`), which the site can read as
 *   a footnote, even one with an ordinary space (`[^release notes]: url`) that it reads as a link.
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
  const body = tokens.slice(unreleased.open + 3, found[1]?.open);
  refuseFootnotes(body);
  // A top-level heading closes every block, so the section's lines parse alone as they do in place.
  refuseFootnoteReferences(
    lines,
    tokens[unreleased.open]?.map?.[1] ?? unreleased.line + 1,
    found[1]?.line ?? lines.length,
  );
  if (!hasEntry(body)) {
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
 * The command that runs the workspace's own git-cliff, the version `bun.lock` pins: the native
 * binary of this platform's `git-cliff-<os>-<arch>` package, found from the `git-cliff` package's
 * launcher as the launcher finds it. The binary runs directly, with no JavaScript runtime between
 * it and this script: a Bun child would load the repository's dotenv files and could put back a
 * `GIT_CLIFF` variable `cliff` left out. Neither a git-cliff on `PATH` nor the launcher's
 * `#!/usr/bin/env node` line is used. Throws when the workspace has no git-cliff installed, or
 * none for this platform.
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
  // The launcher's own mapping (lib/cli/cli.js, getExePath): Windows packages are named
  // `windows` and their binary ends in `.exe`. Its real path is resolved from, since Bun's
  // isolated install keeps the platform package beside the real `git-cliff`, not beside its link.
  const os = platform();
  const windows = os === "win32" || os === "cygwin";
  const binary = `git-cliff-${windows ? "windows" : os}-${arch()}/bin/git-cliff${windows ? ".exe" : ""}`;
  try {
    return [createRequire(realpathSync(launcher)).resolve(binary), []];
  } catch (error) {
    throw new Error(
      `git-cliff has no ${binary} in this workspace (${String(error)}): run bun install --frozen-lockfile`,
    );
  }
}

/**
 * Runs the workspace's git-cliff in the repository `cwd` with that repository's `cliff.toml`, and
 * returns what it printed for `tag`: the new release's heading. Every variable of this process's
 * environment whose name starts with `GIT_CLIFF`, in any case, is left out of git-cliff's, so none
 * can change what it does: git-cliff matches that prefix in any case, and with `GIT_CLIFF_OUTPUT`
 * or `git_cliff__changelog__output` set it would write a file instead of printing the heading.
 * Since `cliffCommand` starts the native binary itself, which reads no dotenv file, no runtime
 * started here can read such a variable back from `cwd`'s dotenv files.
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
