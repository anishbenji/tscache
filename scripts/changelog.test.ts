import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CliffResult,
  cliff,
  cliffCommand,
  release,
  run,
  versionOf,
  writeAtomic,
} from "./changelog";

const HEADER = `# Changelog

All notable changes.
`;

const OLDER = `## [0.2.0] - 2026-11-17

Change events.

### 🚀 Features

- _(engine)_ Report each mutating call's reader change

## [0.1.0] - 2026-11-13

The first release.
`;

const UNRELEASED = `## [Unreleased]

### Added

- A new option.

### Fixed

- A fix.
`;

const HEADING = "## [0.3.0] - 2026-12-05";

/**
 * A top-level paragraph, which ends the list that `UNRELEASED` ends with: CommonMark reads a line
 * indented as far as a list item's text, after a blank line, as part of that item.
 */
const TOP = "Text at the top level.\n\n";

describe("versionOf", () => {
  it("reads a plain vX.Y.Z tag in either form", () => {
    expect(versionOf(["--tag", "v0.3.0"])).toBe("0.3.0");
    expect(versionOf(["--tag=v10.20.30"])).toBe("10.20.30");
  });

  it("reads a version with zero components", () => {
    expect(versionOf(["--tag", "v0.0.0"])).toBe("0.0.0");
    expect(versionOf(["--tag", "v1.0.10"])).toBe("1.0.10");
  });

  it("refuses a missing, unprefixed, zero-padded or prerelease tag, and extra arguments", () => {
    for (const args of [
      [],
      ["--tag"],
      ["--tag", "0.3.0"],
      ["--tag", "v0.3.0-rc.1"],
      ["--tag", "v0.3"],
      ["--tag", "v0.03.0"],
      ["--tag", "v00.3.0"],
      ["--tag", "v0.3.00"],
      ["v0.3.0"],
      ["--tag", "v0.3.0", "--prepend"],
      ["--other", "v0.3.0"],
    ]) {
      expect(() => versionOf(args)).toThrow(/usage: bun run changelog/);
    }
  });
});

describe("release", () => {
  it("moves the unreleased entries under the release and keeps an empty unreleased above", () => {
    const before = `${HEADER}\n${UNRELEASED}\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n### Added\n\n- A new option.\n\n### Fixed\n\n- A fix.\n\n${OLDER}`,
    );
  });

  it("keeps every older line byte for byte", () => {
    const before = `${HEADER}\n${UNRELEASED}\n${OLDER}`;
    const after = release(before, HEADING, "0.3.0");
    expect(after.endsWith(`\n${OLDER}`)).toBe(true);
    expect(after.startsWith(`${HEADER}\n`)).toBe(true);
  });

  it("releases a file whose only section is unreleased", () => {
    expect(release(`${HEADER}\n${UNRELEASED}`, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n### Added\n\n- A new option.\n\n### Fixed\n\n- A fix.\n`,
    );
  });

  it("writes the heading as [Unreleased] whatever its case was", () => {
    const before = `${HEADER}\n## [unreleased]\n\n- An entry.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- An entry.\n\n${OLDER}`,
    );
  });

  it("reads an indented or extra-spaced level-2 heading as a section, as Markdown does", () => {
    const indented = OLDER.replace("## [0.2.0]", "   ## [0.2.0]");
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${TOP}${indented}`,
        "## [0.2.0] - 2026-12-05",
        "0.2.0",
      ),
    ).toThrow("already has a section for 0.2.0");
    const before = `${HEADER}\n ##  [Unreleased]\t\n\n- An entry.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- An entry.\n\n${OLDER}`,
    );
  });

  it("does not take a heading inside fenced code for a section", () => {
    const entries =
      "- Headings in a fence:\n\n  ```md\n  ## [0.3.0] - 2026-12-05\n  ```\n\n~~~~\n## [Unreleased]\n~~~\n~~~~";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
    );
  });

  it("does not end a fence at a shorter line of its fence character", () => {
    // `~~~` does not close the `~~~~` fence, so the unreleased heading below it is still code.
    const entries = "- A fence:\n\n~~~~\n~~~\n## [Unreleased]\n~~~~";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
    );
  });

  it("ends a fence at a longer line of its fence character", () => {
    // ```` closes the ``` fence, so the 0.2.0 section below it is read.
    const before = `${HEADER}\n## [Unreleased]\n\n\`\`\`\n## [0.2.0] - x\n\`\`\`\`\n\n${OLDER}`;
    expect(() => release(before, "## [0.2.0] - 2026-12-05", "0.2.0")).toThrow(
      "already has a section for 0.2.0",
    );
  });

  it("ends a fence only at a line holding nothing but the fence", () => {
    // A backtick line with an info string opens a fence but never closes one.
    const entries =
      "- A fence:\n\n  ```md\n  ```ts\n  ## [0.3.0] - 2026-12-05\n  ```\n\n- After.";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
    );
  });

  it("ends a fence only at a line of its own fence character", () => {
    // A tilde line does not close a backtick fence, so the 0.3.0 heading is still code.
    const entries =
      "- A fence:\n\n  ```md\n  ~~~\n  ## [0.3.0] - 2026-12-05\n  ```\n\n- After.";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
    );
  });

  it("takes fenced code holding text for an entry", () => {
    const entries = "```ts\nconst x = 1;\n```";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
    );
  });

  it("does not take a code span at the start of a line for a fence", () => {
    // ```code``` is an inline code span, so the 0.2.0 heading below it is a section.
    const before = `${HEADER}\n## [Unreleased]\n\n\`\`\`code\`\`\` in an entry.\n\n${OLDER}`;
    expect(() => release(before, "## [0.2.0] - 2026-12-05", "0.2.0")).toThrow(
      "already has a section for 0.2.0",
    );
  });

  it("keeps a CRLF file's line endings", () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const before = crlf(`${HEADER}\n${UNRELEASED}\n${OLDER}`);
    const after = release(before, HEADING, "0.3.0");
    expect(after).toBe(
      crlf(release(before.replaceAll("\r\n", "\n"), HEADING, "0.3.0")),
    );
    expect(after.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("keeps an LF file's older sections when an entry has a CRLF line", () => {
    const before = `${HEADER}\n## [Unreleased]\n\n- A pasted line.\r\n- Another.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- A pasted line.\r\n- Another.\n\n${OLDER}`,
    );
  });

  it("keeps the whitespace at the start and end of the entries", () => {
    // An indented code block first, and a hard line break (two trailing spaces) last.
    const entries = "    const x = 1;\n\n- Ends with a hard break  \n";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n${OLDER}`,
    );
  });

  it("takes a paragraph that ends the file with no blank line after it for an entry", () => {
    const before = `${HEADER}\n## [Unreleased]\n\nFixed a crash.\n`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\nFixed a crash.\n`,
    );
  });

  it("puts a blank line between the release heading and an entry right below unreleased", () => {
    const before = `${HEADER}\n## [Unreleased]\n- An entry.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- An entry.\n\n${OLDER}`,
    );
  });

  it("refuses a version a CRLF file already has", () => {
    const before = `${HEADER}\n${UNRELEASED}\n${OLDER}`.replaceAll(
      "\n",
      "\r\n",
    );
    expect(() => release(before, "## [0.2.0] - 2026-12-05", "0.2.0")).toThrow(
      "already has a section for 0.2.0",
    );
  });

  it("refuses a file with no unreleased section", () => {
    expect(() => release(`${HEADER}\n${OLDER}`, HEADING, "0.3.0")).toThrow(
      "no ## [Unreleased] section",
    );
  });

  it("refuses an unreleased section below a release, or two of them", () => {
    expect(() =>
      release(`${HEADER}\n${OLDER}\n${UNRELEASED}`, HEADING, "0.3.0"),
    ).toThrow("one ## [Unreleased] section, above every release");
    expect(() =>
      release(`${HEADER}\n${UNRELEASED}\n${UNRELEASED}`, HEADING, "0.3.0"),
    ).toThrow("one ## [Unreleased] section, above every release");
  });

  it("refuses a second unreleased section whose heading has a closing sequence", () => {
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n## [Unreleased] ##\n\n- Left.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("one ## [Unreleased] section, above every release");
  });

  it("refuses a second unreleased heading however it is formatted (step 165 R7-2)", () => {
    for (const heading of [
      "## **[Unreleased]**",
      "## [Unreleased](https://example.com)",
      "## \\[Unreleased\\]",
      "## Unreleased",
      "## [Unreleased] - TBD",
      "## unreleased notes",
      "## [Un&#114;eleased]",
      "**[Unreleased]**\n---",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n${UNRELEASED}\n${TOP}${heading}\n\n- Left.\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        heading,
      ).toThrow("one ## [Unreleased] section, above every release");
    }
    // A word that only contains it is not a second Unreleased section.
    const before = `${HEADER}\n${UNRELEASED}\n## Notes on unreleasedness\n\n- Kept.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
    );
  });

  it("takes an unreleased heading with a closing sequence for the unreleased section", () => {
    const before = `${HEADER}\n## [Unreleased] ##\n\n- A fix.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- A fix.\n\n${OLDER}`,
    );
  });

  it("refuses a release or unreleased heading underlined as a setext heading", () => {
    const setext = OLDER.replace(
      "## [0.2.0] - 2026-11-17",
      "[0.2.0] - 2026-11-17\n---",
    );
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${setext}`,
        "## [0.2.0] - 2026-12-05",
        "0.2.0",
      ),
    ).toThrow('underlines "[0.2.0] - 2026-11-17" as a heading');
    for (const heading of [
      "[Unreleased]\n-",
      "  [0.2.0]\n   ---  ",
      "[0.2.0]\r\n---",
    ]) {
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\n${TOP}${heading}\n\n${OLDER}`,
          HEADING,
          "0.3.0",
        ),
      ).toThrow("as a heading");
    }
  });

  it("refuses a lowercase unreleased heading underlined as a setext heading, alone in the file", () => {
    expect(() =>
      release(
        `${HEADER}\n[unreleased]\n---\n\n- A fix.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("as a heading");
  });

  it("refuses a release heading whose setext text runs over several lines", () => {
    for (const heading of [
      "[0.3.0] -\n2026-12-02\n-----",
      "[0.2.0]: https://example.com\n[0.3.0] -\n2026-12-02\n---",
      "[Unreleased]\nmore\n-",
    ]) {
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\n${heading}\n\n${OLDER}`,
          HEADING,
          "0.3.0",
        ),
      ).toThrow("as a heading");
    }
  });

  it("refuses release heading text below other lines of a run that hyphens close", () => {
    // CommonMark reads `Notes on` / `[0.3.0]` / `---` as one "Notes on [0.3.0]" heading, so a
    // line of its text that starts like a release heading is refused (step 165, pre-review r5).
    for (const heading of [
      "Notes on\n[0.3.0]\n---",
      "<!-- note -->\n[0.3.0] - 2026-12-02\n---",
      "Notes\n=====\n[0.3.0] - 2026-12-02\n---",
      "> ### Fixed\n[0.3.0] - 2026-12-02\n---",
      ">### Fixed\n[0.3.0] - 2026-12-02\n---",
      "- ### Fixed\n[0.3.0] - 2026-12-02\n---",
      ">\n[0.3.0] - 2026-12-02\n---",
      "    code\n[0.3.0] - 2026-12-02\n---",
      '[0.2.0]: https://example.com\n"title"\n[0.3.0] - 2026-12-02\n---',
      "Notes\n=====\n[Unreleased]\n---",
      "Notes on\n  [0.3.0] - 2026-12-02\n---",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n${UNRELEASED}\n${TOP}${heading}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        heading,
      ).toThrow("as a heading");
    }
  });

  it("names the line that reads like a release heading when it refuses", () => {
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n<!-- note -->\n[0.3.0] - 2026-12-02\n---\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow('line 16 underlines "[0.3.0] - 2026-12-02" as a heading');
  });

  it("reads a rule below a list item that follows release-like text as no heading", () => {
    for (const text of [
      "[0.2.0] changed the name:\n- a\n---",
      "[0.2.0] changed the name:\n> a\n---",
      "[0.2.0] changed the name:\n>a\n---",
      "[0.2.0] changed the name:\n### More\n---",
      "[0.2.0] changed the name:\n\n---",
      "[0.2.0] changed the name:\n=====\n---",
      "[0.2.0] changed the name:\n- - -",
      // A fence's opening line ends the run, so the hyphens below the fence are a rule.
      "[0.2.0] changed the name:\n```\nx\n```\n---",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n- A fix.\n\n${text}\n\n${OLDER}`;
      expect(release(before, HEADING, "0.3.0"), text).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("reads a setext-shaped line inside fenced code, or a link definition above a rule, as no heading", () => {
    const before = `${HEADER}\n## [Unreleased]\n\n- A fix.\n\n\`\`\`md\n[0.2.0] - 2026-11-17\n---\n\`\`\`\n\n[0.2.0]: https://example.com\n---\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
    );
  });

  it("reads a fence opened in a list item or a block quote as CommonMark does (step 165 R5-1)", () => {
    for (const entries of [
      "- ```ts\n  const x = 1;\n  ```",
      "1. ```ts\n   const x = 1;\n   ```",
      "> ```ts\n> const x = 1;\n> ```",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
      expect(
        () => release(before, "## [0.2.0] - 2026-12-05", "0.2.0"),
        entries,
      ).toThrow("already has a section for 0.2.0");
      expect(release(before, HEADING, "0.3.0"), entries).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("reads a heading indented into a list item as part of the item, not a section", () => {
    const entries = "- A fix.\n\n   ## [0.2.0] - 2026-11-17";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER.replace("## [0.2.0]", "## [0.1.5]")}`;
    expect(release(before, "## [0.2.0] - 2026-12-05", "0.2.0")).toBe(
      before.replace(
        "## [Unreleased]\n",
        "## [Unreleased]\n\n## [0.2.0] - 2026-12-05\n",
      ),
    );
  });

  it("refuses a version the file names without brackets", () => {
    for (const named of ["## 0.2.0", "## 0.2.0 - 2026-11-17"]) {
      expect(
        () =>
          release(
            `${HEADER}\n${UNRELEASED}\n${OLDER.replace("## [0.2.0] - 2026-11-17", named)}`,
            "## [0.2.0] - 2026-12-05",
            "0.2.0",
          ),
        named,
      ).toThrow("already has a section for 0.2.0");
    }
  });

  it("refuses a version the file names anywhere in a heading's text (step 165 R6-1)", () => {
    for (const named of [
      "## [0.2.0]- 2026-11-17",
      "## [0.2.0](https://example.com) - 2026-11-17",
      "## v0.2.0",
      "## **0.2.0**",
      "## \\[0.2.0\\]",
      "## `0.2.0`",
      "## 0&#46;2.0",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n${UNRELEASED}\n${OLDER.replace("## [0.2.0] - 2026-11-17", named)}`,
            "## [0.2.0] - 2026-12-05",
            "0.2.0",
          ),
        named,
      ).toThrow("already has a section for 0.2.0");
    }
    // A setext heading's line break separates `1` from `0.2.0`; it does not make `10.2.0`.
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${TOP}Notes 1\n0.2.0\n---\n\n${OLDER.replace("## [0.2.0]", "## [0.1.5]")}`,
        "## [0.2.0] - 2026-12-05",
        "0.2.0",
      ),
    ).toThrow("already has a section for 0.2.0");
  });

  it("reads an image heading's alt text and inline HTML as its text (step 165 R8-3)", () => {
    for (const named of [
      "## ![0.2.0](release.svg)",
      '## <img alt="0.2.0" src="release.svg">',
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n${UNRELEASED}\n${OLDER.replace("## [0.2.0] - 2026-11-17", named)}`,
            "## [0.2.0] - 2026-12-05",
            "0.2.0",
          ),
        named,
      ).toThrow("already has a section for 0.2.0");
    }
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${TOP}## ![0.3.0](release.svg)\n\n- Left.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("already has a section for 0.3.0");
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${TOP}## ![Unreleased](unreleased.svg)\n\n- Left.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("one ## [Unreleased] section, above every release");
  });

  it("refuses a version followed by a full stop", () => {
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${OLDER.replace("## [0.2.0] - 2026-11-17", "## Release 0.2.0.")}`,
        "## [0.2.0] - 2026-12-05",
        "0.2.0",
      ),
    ).toThrow("already has a section for 0.2.0");
  });

  it("does not read a version inside a longer one (step 165 R6-1)", () => {
    for (const other of [
      "## [10.2.0] - 2026-11-17",
      "## [0.2.01] - 2026-11-17",
      "## [0.2.0.1] - 2026-11-17",
    ]) {
      const before = `${HEADER}\n${UNRELEASED}\n${OLDER.replace("## [0.2.0] - 2026-11-17", other)}`;
      expect(release(before, "## [0.2.0] - 2026-12-05", "0.2.0"), other).toBe(
        before.replace(
          "## [Unreleased]\n",
          "## [Unreleased]\n\n## [0.2.0] - 2026-12-05\n",
        ),
      );
    }
  });

  it("refuses a footnote definition under unreleased (step 165 R6-2)", () => {
    for (const [entries, line] of [
      ["[^background]: Pending issue for next cycle.", 9],
      ["- A fix.\n- [^a]: some text", 10],
      ["> A note\n> [^a]: some text", 10],
    ] as const) {
      const before = `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${entries}\n\n${OLDER}`;
      expect(() => release(before, HEADING, "0.3.0"), entries).toThrow(
        `CHANGELOG.md line ${line} defines a footnote, which the changelog does not use`,
      );
    }
    // A footnote's text in a code span is no definition.
    const before = `${HEADER}\n## [Unreleased]\n\n- Explains \`[^a]: note\` syntax.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
    );
  });

  it("refuses a footnote label with a tab, which the site still reads as a footnote", () => {
    const before = `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n[^a\tb]: Fixed the bug.\n\n${OLDER}`;
    expect(() => release(before, HEADING, "0.3.0")).toThrow(
      "CHANGELOG.md line 9 defines a footnote, which the changelog does not use",
    );
  });

  it("refuses a footnote definition CommonMark reads as a link reference definition", () => {
    for (const [entries, line] of [
      ["[^1]: https://example.com\nFixed a crash.", 9],
      ["- A fix.\n\n[^background]: foo\n\n    Indented paragraph", 11],
      ["- A fix.\n\n> [^1]: https://example.com", 11],
    ] as const) {
      const before = `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${entries}\n\n${OLDER}`;
      expect(() => release(before, HEADING, "0.3.0"), entries).toThrow(
        `CHANGELOG.md line ${line} defines a link label starting with \`^\`, which the site can read as a footnote`,
      );
    }
    // In fenced code it is no definition, and an older section's footnote is not this release's.
    const before = `${HEADER}\n## [Unreleased]\n\n- A fix.\n\n\`\`\`md\n[^1]: https://example.com\n\`\`\`\n\n${OLDER}\n[^old]: https://example.com\n`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
    );
  });

  it("refuses a link label starting with ^ even with a space, which the site reads as a link (step 165 R7-1)", () => {
    // The site reads `[^release notes]` as a link, but markdown-it's key reads a tab as a space,
    // so the label cannot be told from a footnote's: the cut is refused, on the side of safety.
    const before = `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n- Read [the guide][^release notes].\n\n[^release notes]: https://example.com\n\n${OLDER}`;
    expect(() => release(before, HEADING, "0.3.0")).toThrow(
      "CHANGELOG.md line 11 defines a link label starting with `^`, which the site can read as a footnote",
    );
  });

  it("reads a setext heading that names no release as a section, as the site does", () => {
    // `Notes` underlined is a level-2 heading, so `- A fix.` is under it, not under unreleased.
    expect(() =>
      release(
        `${HEADER}\n## [Unreleased]\n\nNotes\n-----\n\n- A fix.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("nothing under ## [Unreleased] to release");
  });

  it("refuses a carriage return that ends no line", () => {
    for (const text of [
      `${HEADER}\n${UNRELEASED}\n- A\rpasted line.\n\n${OLDER}`,
      `${HEADER}\n${UNRELEASED}\n${OLDER}`.replaceAll("\n", "\r"),
    ]) {
      expect(() => release(text, HEADING, "0.3.0")).toThrow(
        "holds a carriage return that ends no line",
      );
    }
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n- A\rpasted line.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("CHANGELOG.md line 15 holds");
  });

  it("refuses an unreleased section holding only a wrapped link reference definition (step 165 R5-2)", () => {
    for (const definition of [
      "[ref]:\n  https://example.com",
      '[ref]:\n  https://example.com\n  "title"',
      "[ref]: https://example.com\n  'title'",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n## [Unreleased]\n\n${definition}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        definition,
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("takes a list item that starts like a link reference definition for an entry (step 165 R5-2)", () => {
    for (const entries of [
      "- [Performance]: Resolved a regression.",
      "[Performance]: Resolved a regression.",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
      expect(release(before, HEADING, "0.3.0"), entries).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("refuses an unreleased section holding only HTML comments or punctuation", () => {
    for (const entries of [
      "<!-- An entry goes here. -->",
      "- <!-- todo -->",
      "<!--\nmulti-line note\n-->",
      "- ...",
      "```\n---\n```",
      "    ...",
      "<p></p>",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        entries,
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("refuses an unreleased section whose HTML block hides its text in nested or split comments and tags", () => {
    for (const entries of [
      "<div><!-- todo",
      "<!-- a > b -->",
      "<div <!-- x -->>",
      "<p><!-- <b>x</b> --></p>",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        entries,
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("takes text beside an HTML comment, an entity, an image, an HTML block or a code span for an entry", () => {
    for (const entries of [
      "- A fix. <!-- note -->",
      "- `memoryStats()`",
      "- &#65;",
      "- ![](diagram.png)",
      "<details><summary>A fix.</summary></details>",
      "| Change |\n| --- |\n| x |",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
      expect(release(before, HEADING, "0.3.0"), entries).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("refuses an unreleased section with no entry", () => {
    expect(() =>
      release(`${HEADER}\n## [Unreleased]\n\n\n${OLDER}`, HEADING, "0.3.0"),
    ).toThrow("nothing under ## [Unreleased] to release");
  });

  it("refuses an unreleased section holding only group headings", () => {
    expect(() =>
      release(
        `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("nothing under ## [Unreleased] to release");
    expect(() =>
      release(
        `${HEADER}\n## [Unreleased]\n\n### Added\n\n  #### More\n#\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("nothing under ## [Unreleased] to release");
    for (const headings of [
      "> ### Fixed",
      ">### Fixed",
      ">>### Fixed",
      "[unreleased]: https://example.com/compare/v0.2.0...HEAD",
      "### Fixed\n\n> [unreleased]: https://example.com",
      "- ### Fixed",
      "Fixed\n-----",
      "Fixed\nmore\n-----",
      "Fixed\n=====",
      "Fixed\n-",
      // A heading-only list item opens no paragraph, so `Added` starts a setext heading.
      "- ### Fixed\nAdded\n---",
      // An empty list item opens no paragraph either.
      "-\nFixed\n---",
      // A fence's info string is not an entry.
      "```md\n```",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n## [Unreleased]\n\n${headings}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        headings,
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("takes a list item above a thematic break, or one starting with #, for an entry", () => {
    for (const entries of [
      "- A fix.\n---",
      "- A fix.\nmore\n---",
      "- #123 is fixed.",
      ">A fix.",
      ">A fix.\n---",
      "- A fix.\n\n[unreleased]: https://example.com/compare/v0.2.0...HEAD",
      "- item\n---",
      "Fixed\n\n---",
      "Fixed\n***\n---",
      // A list item with text opens a paragraph, which `A fix.` continues: an entry above a rule.
      "- ...\nA fix.\n---",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
      expect(release(before, HEADING, "0.3.0"), entries).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("refuses an unreleased section whose only list items are empty", () => {
    for (const marker of [
      "-",
      "*",
      "+",
      "1.",
      "2)",
      "  -  ",
      "- -",
      "* -",
      "- 1.",
      "> -",
      "---",
    ]) {
      expect(() =>
        release(
          `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${marker}\n\n${OLDER}`,
          HEADING,
          "0.3.0",
        ),
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("refuses an unreleased section whose only task-list items show no text (step 165 R7-3)", () => {
    for (const entries of [
      "- [x] ...",
      "- [ ] ...",
      "- [X] ---",
      "- [x]\u00a0...",
      "1. [x] ...",
      "- - [x] ...",
    ]) {
      expect(
        () =>
          release(
            `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${entries}\n\n${OLDER}`,
            HEADING,
            "0.3.0",
          ),
        entries,
      ).toThrow("nothing under ## [Unreleased] to release");
    }
  });

  it("takes a task-list item with text for an entry (step 165 R7-3)", () => {
    // `[x]` with no space after it, or not at the start of a list item, is no task-list marker.
    for (const entries of [
      "- [x] Fixed a crash.",
      "- [x]",
      "[x] ...",
      "> [x] ...",
    ]) {
      const before = `${HEADER}\n## [Unreleased]\n\n### Fixed\n\n${entries}\n\n${OLDER}`;
      expect(release(before, HEADING, "0.3.0"), entries).toBe(
        before.replace("## [Unreleased]\n", `## [Unreleased]\n\n${HEADING}\n`),
      );
    }
  });

  it("takes a list item with text for an entry", () => {
    const before = `${HEADER}\n## [Unreleased]\n\n-\n- A fix.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n-\n- A fix.\n\n${OLDER}`,
    );
  });

  it("takes a line starting with # but no heading for an entry", () => {
    const before = `${HEADER}\n## [Unreleased]\n\n#123 is fixed.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n#123 is fixed.\n\n${OLDER}`,
    );
  });

  it("refuses a version the file already has", () => {
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${OLDER}`,
        "## [0.2.0] - 2026-12-05",
        "0.2.0",
      ),
    ).toThrow("already has a section for 0.2.0");
  });

  it("refuses a version the file already has under a heading with extra spaces", () => {
    for (const older of [
      OLDER.replace("## [0.2.0] - 2026-11-17", "## [0.2.0] - 2026-11-17  "),
      OLDER.replace("## [0.2.0] - 2026-11-17", "##  [0.2.0]  -  2026-11-17"),
      OLDER.replace("## [0.2.0] - 2026-11-17", "## [0.2.0]"),
    ]) {
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\n${older}`,
          "## [0.2.0] - 2026-12-05",
          "0.2.0",
        ),
      ).toThrow("already has a section for 0.2.0");
    }
  });

  it("refuses a heading for another version or of another shape", () => {
    const before = `${HEADER}\n${UNRELEASED}\n${OLDER}`;
    // git-cliff printed an older release's heading as well in a scratch repository whose
    // tags were dated out of order.
    expect(() => release(before, "## [0.2.0] - 2026-11-17", "0.3.0")).toThrow(
      'git-cliff printed "## [0.2.0] - 2026-11-17"',
    );
    expect(() => release(before, "## [Unreleased]", "0.3.0")).toThrow("not a");
    expect(() => release(before, "", "0.3.0")).toThrow("not a");
    expect(() =>
      release(before, `${HEADING}\n\n### Features`, "0.3.0"),
    ).toThrow("not a");
  });
});

describe("cliffCommand", () => {
  it("runs the workspace's own native git-cliff binary, with no runtime and not one on PATH", () => {
    const [command, args] = cliffCommand();
    expect(args).toEqual([]);
    expect(command).toMatch(
      /[\\/]node_modules[\\/]git-cliff-(?:darwin|linux|windows)-[a-z0-9]+[\\/]bin[\\/]git-cliff(?:\.exe)?$/,
    );
    expect(command.startsWith(process.cwd())).toBe(true);
    expect(existsSync(command)).toBe(true);
  });

  it("says how to install git-cliff when the workspace lacks it", () => {
    const message = `git-cliff is not installed in this workspace (no ${join("/nonexistent-tscache-root/", "node_modules/git-cliff/lib/cli/cli.js")}): run bun install --frozen-lockfile`;
    expect(() => cliffCommand("/nonexistent-tscache-root/")).toThrow(
      new Error(message),
    );
  });

  it("says how to install git-cliff when the workspace lacks this platform's binary (step 165 R8-1)", () => {
    const root = mkdtempSync(join(tmpdir(), "changelog-root-"));
    try {
      const cli = join(root, "node_modules", "git-cliff", "lib", "cli");
      mkdirSync(cli, { recursive: true });
      writeFileSync(join(cli, "cli.js"), "");
      expect(() => cliffCommand(root)).toThrow(
        /^git-cliff has no git-cliff-[a-z]+-[a-z0-9]+\/bin\/git-cliff(?:\.exe)? in this workspace \(.*\): run bun install --frozen-lockfile$/s,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("cliff", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /**
   * Runs `body` in a new throwaway git repository holding this repository's cliff.toml, removed
   * afterwards, with the environment its git and any child run with.
   */
  const inRepository = (
    body: (dir: string, env: NodeJS.ProcessEnv) => void,
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "changelog-cliff-"));
    try {
      // The throwaway repository's git runs with none of the GIT_* variables a surrounding hook
      // sets (GIT_DIR would point it at this repository) and no global or system config.
      const env: NodeJS.ProcessEnv = {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !key.startsWith("GIT_"),
          ),
        ),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      };
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: dir, env, encoding: "utf8" });
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Changelog Test");
      git("config", "user.email", "anishbenji@users.noreply.github.com");
      copyFileSync(
        fileURLToPath(new URL("../cliff.toml", import.meta.url)),
        join(dir, "cliff.toml"),
      );
      git("add", "cliff.toml");
      git("commit", "-q", "-m", "chore: add cliff.toml");
      body(dir, env);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("prints the release heading with the repository's cliff.toml, whatever GIT_CLIFF variable is set, in any case", () => {
    inRepository((dir) => {
      // Set for the caller, either would make git-cliff write a file and print nothing:
      // git-cliff matches the GIT_CLIFF prefix of its configuration variables in any case.
      const lower = join(dir, "lower.md");
      vi.stubEnv("GIT_CLIFF_OUTPUT", "CHANGELOG.md");
      vi.stubEnv("git_cliff__changelog__output", lower);
      const out = cliff("v9.9.9", dir);
      expect(out.status).toBe(0);
      const heading = out.stdout.trim();
      expect(heading).toMatch(/^## \[9\.9\.9\] - \d{4}-\d{2}-\d{2}$/);
      expect(() =>
        release(`${HEADER}\n${UNRELEASED}\n${OLDER}`, heading, "9.9.9"),
      ).not.toThrow();
      expect(existsSync(join(dir, "CHANGELOG.md"))).toBe(false);
      expect(existsSync(lower)).toBe(false);
    });
  });

  it("leaves CHANGELOG.md alone when run by Bun beside a .env file naming it (step 165 R8-1)", () => {
    inRepository((dir, env) => {
      // Bun loads `.env` from its working folder: a runtime git-cliff ran under would put the
      // variable `cliff` leaves out back before git-cliff reads it.
      writeFileSync(join(dir, ".env"), "GIT_CLIFF_OUTPUT=CHANGELOG.md\n");
      const changelog = join(dir, "CHANGELOG.md");
      writeFileSync(changelog, `${HEADER}\n${UNRELEASED}`);
      const script = fileURLToPath(new URL("./changelog.ts", import.meta.url));
      const printed = execFileSync(
        "bun",
        [
          "-e",
          `import { cliff } from ${JSON.stringify(script)};
process.stdout.write(JSON.stringify(cliff("v9.9.9", process.cwd())));`,
        ],
        { cwd: dir, env, encoding: "utf8" },
      );
      const out = JSON.parse(printed) as CliffResult;
      expect(out.status).toBe(0);
      expect(out.stdout.trim()).toMatch(/^## \[9\.9\.9\] - \d{4}-\d{2}-\d{2}$/);
      expect(readFileSync(changelog, "utf8")).toBe(`${HEADER}\n${UNRELEASED}`);
    });
  });
});

describe("writeAtomic", () => {
  /** Runs `body` with a new temporary folder, removed afterwards. */
  const inFolder = (body: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "changelog-"));
    try {
      body(dir);
    } finally {
      rmSync(dir, { recursive: true });
    }
  };

  it("replaces the file's text and leaves no other file", () => {
    inFolder((dir) => {
      const file = join(dir, "CHANGELOG.md");
      writeFileSync(file, "old\n");
      writeAtomic(file, "new\n");
      expect(readFileSync(file, "utf8")).toBe("new\n");
      expect(readdirSync(dir)).toEqual(["CHANGELOG.md"]);
    });
  });

  it("leaves the file untouched and removes its temporary file when the write fails", () => {
    inFolder((dir) => {
      const file = join(dir, "CHANGELOG.md");
      writeFileSync(file, "old\n");
      const failing = (path: string, text: string) => {
        writeFileSync(path, text.slice(0, 2));
        throw Object.assign(new Error("no space left on device"), {
          code: "ENOSPC",
        });
      };
      expect(() => writeAtomic(file, "new text\n", failing)).toThrow(
        "no space left on device",
      );
      expect(readFileSync(file, "utf8")).toBe("old\n");
      expect(readdirSync(dir)).toEqual(["CHANGELOG.md"]);
    });
  });
});

describe("run", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function io(cliff: CliffResult, text = `${HEADER}\n${UNRELEASED}\n${OLDER}`) {
    const written: string[] = [];
    const tags: string[] = [];
    return {
      written,
      tags,
      io: {
        cliff: (tag: string) => {
          tags.push(tag);
          return cliff;
        },
        read: () => text,
        write: (t: string) => {
          written.push(t);
        },
      },
    };
  }

  it("asks git-cliff for the tag's heading and writes the release", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const t = io({ status: 0, stdout: `${HEADING}\n`, stderr: "" });
    expect(run(["--tag", "v0.3.0"], t.io)).toBe(0);
    expect(t.tags).toEqual(["v0.3.0"]);
    expect(t.written).toEqual([
      release(`${HEADER}\n${UNRELEASED}\n${OLDER}`, HEADING, "0.3.0"),
    ]);
  });

  it("writes nothing and fails when git-cliff fails", () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const t = io({ status: 1, stdout: "", stderr: "no tag\n" });
    expect(run(["--tag", "v0.3.0"], t.io)).toBe(1);
    expect(t.written).toEqual([]);
    expect(error).toHaveBeenCalledWith("changelog: git-cliff failed: no tag");
  });

  it("writes nothing and fails on a bad tag or a file it cannot release", () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const bad = io({ status: 0, stdout: HEADING, stderr: "" });
    expect(run([], bad.io)).toBe(1);
    expect(bad.tags).toEqual([]);
    const empty = io(
      { status: 0, stdout: HEADING, stderr: "" },
      `${HEADER}\n## [Unreleased]\n\n${OLDER}`,
    );
    expect(run(["--tag", "v0.3.0"], empty.io)).toBe(1);
    expect(bad.written).toEqual([]);
    expect(empty.written).toEqual([]);
    expect(error).toHaveBeenLastCalledWith(
      "changelog: CHANGELOG.md has nothing under ## [Unreleased] to release",
    );
  });

  it("leaves CHANGELOG.md untouched on disk for a zero-padded tag", () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), "changelog-"));
    const file = join(dir, "CHANGELOG.md");
    const text = `${HEADER}\n${UNRELEASED}\n${OLDER}`;
    writeFileSync(file, text);
    const tags: string[] = [];
    try {
      // The pinned git-cliff prints a heading for a zero-padded tag as well.
      const code = run(["--tag", "v0.03.0"], {
        cliff: (tag) => {
          tags.push(tag);
          return {
            status: 0,
            stdout: "## [0.03.0] - 2026-12-05\n",
            stderr: "",
          };
        },
        read: () => readFileSync(file, "utf8"),
        write: (t) => writeFileSync(file, t),
      });
      expect(code).toBe(1);
      expect(readFileSync(file, "utf8")).toBe(text);
    } finally {
      rmSync(dir, { recursive: true });
    }
    expect(tags).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^changelog: usage: bun run changelog --tag vX\.Y\.Z/,
      ),
    );
  });
});
