import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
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

  it("does not take a heading inside code, a list item or a block quote for a section", () => {
    const entries =
      "- Headings in a fence:\n\n  ```md\n  ## [0.3.0] - 2026-12-05\n  ```\n\n~~~~\n## [Unreleased]\n~~~\n~~~~\n\n    ## [0.3.0] in indented code\n\n- ## [0.3.0] in a list item\n\n> ## [0.3.0] in a block quote";
    const before = `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n\n${OLDER}`,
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

  it("keeps every line ending of a file that mixes them", () => {
    const entries = "- A pasted line.\r\n- Another.\n";
    expect(
      release(
        `${HEADER}\n## [Unreleased]\n\n${entries}\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toBe(`${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n${entries}\n${OLDER}`);
  });

  it("puts a blank line between the release heading and an entry right below unreleased", () => {
    const before = `${HEADER}\n## [Unreleased]\n- An entry.\n\n${OLDER}`;
    expect(release(before, HEADING, "0.3.0")).toBe(
      `${HEADER}\n## [Unreleased]\n\n${HEADING}\n\n- An entry.\n\n${OLDER}`,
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
  });

  // One case for each thing that docs/releasing.md says is no entry.
  it.each([
    "> ### Fixed",
    "[unreleased]:\n  https://example.com/compare/v0.2.0...HEAD",
    // A heading of its own, so the entry is not under unreleased.
    "Notes\n---\n\n- A fix.",
    "<!-- An entry goes here. -->",
    "- [x] ...",
    "-",
    "- -",
    "- ...",
    "---",
  ])("refuses an unreleased section holding only %j", (entries) => {
    expect(() =>
      release(
        `${HEADER}\n## [Unreleased]\n\n${entries}\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("nothing under ## [Unreleased] to release");
  });

  it.each([
    { entry: "[^note]: A fix.", problem: "line 9 defines a footnote" },
    {
      entry: "[^1]: https://example.com",
      problem: "line 9 defines a link label starting with `^`",
    },
    {
      entry: "[^release notes]: https://example.com",
      problem: "line 9 defines a link label starting with `^`",
    },
  ])("refuses the footnote $entry beside an entry", ({ entry, problem }) => {
    expect(() =>
      release(
        `${HEADER}\n## [Unreleased]\n\n- A fix.\n\n${entry}\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow(problem);
  });

  it.each([
    "## **[Unreleased]**",
    "## [Unreleased](https://example.com)",
    "## Unreleased",
    "## ![Unreleased](unreleased.svg)",
    "## Unreleased notes",
  ])("refuses the second unreleased heading %j", (second) => {
    expect(() =>
      release(
        `${HEADER}\n${UNRELEASED}\n${second}\n\n- Another entry.\n\n${OLDER}`,
        HEADING,
        "0.3.0",
      ),
    ).toThrow("one ## [Unreleased] section, above every release");
  });

  it.each(["[0.2.0]", "[Unreleased]"])(
    "refuses %s in a heading underlined with hyphens",
    (named) => {
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\nNotes on\n${named}\n---\n\n${OLDER}`,
          HEADING,
          "0.3.0",
        ),
      ).toThrow(`underlines "${named}" as a heading`);
    },
  );

  it("refuses a carriage return that ends no line", () => {
    const pasted = `${HEADER}\n${UNRELEASED}\n- A\rpasted line.\n\n${OLDER}`;
    expect(() => release(pasted, HEADING, "0.3.0")).toThrow(
      "holds a carriage return that ends no line",
    );
  });

  it("refuses a version the file already has, however its heading shows it", () => {
    for (const named of [
      "## [0.2.0] - 2026-11-17",
      "##  [0.2.0]",
      "## [0.2.0](https://example.com) - 2026-11-17",
      "## v0.2.0",
      "## ![0.2.0](release.svg)",
      '## <img alt="0.2.0" src="release.svg">',
    ]) {
      const older = OLDER.replace("## [0.2.0] - 2026-11-17", named);
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\n${older}`,
          "## [0.2.0] - 2026-12-05",
          "0.2.0",
        ),
      ).toThrow("already has a section for 0.2.0");
    }
  });

  it.each(["10.2.0", "0.2.01"])(
    "does not read 0.2.0 in the longer version %s",
    (longer) => {
      const older = OLDER.replace("0.2.0", longer);
      expect(() =>
        release(
          `${HEADER}\n${UNRELEASED}\n${older}`,
          "## [0.2.0] - 2026-12-05",
          "0.2.0",
        ),
      ).not.toThrow();
    },
  );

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
});
