import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Anchor,
  anchorReader,
  BLOB,
  checkAnchors,
  declarations,
  NOT_LINKED,
  repoReader,
  resolves,
  run,
} from "./check-doc-anchors";

const SOURCE = "packages/tscache/src/fixture.ts";
const SPAN = `\`${SOURCE}#slotOf\``;
const WRONG = "https://example.com/wrong";
const MISMATCH = `the link points to ${WRONG}, not ${BLOB}${SOURCE}`;
const PART =
  "an anchor in a link must be the link's whole text, so its target can be checked";
const SLOT_OF = { [SOURCE]: "export function slotOf() {}" };
const UNLINKED = `an anchor must be the whole text of a Markdown link to ${BLOB}${SOURCE}`;

const find = await anchorReader();
const findAnchors = (markdown: string, file = "site/page.md"): Anchor[] =>
  find(file, markdown);

/** A page holding one anchor, as the "How it works" pages write them. */
const page = (symbol: string, path = SOURCE, target = BLOB + path) =>
  `Drawn from:\n\n- [\`${path}#${symbol}\`](${target})\n`;

const problems = (markdown: string, files: Record<string, string>) =>
  checkAnchors(findAnchors(markdown), (path) => files[path]).map(
    (p) => p.message,
  );

const declares = (source: string, symbol: string, path?: string) =>
  resolves(declarations(source, path), symbol);

/** A template literal's interpolation opener, for fixtures that hold one. */
const I = "$" + "{";

describe("check-doc-anchors: pages", () => {
  it("requires every anchor to be a Markdown link, so no HTML around it decides its target", () => {
    for (const html of [
      `See <a href="${WRONG}">${SPAN}</a>.\n`,
      `<a href="${WRONG}">\n\n${SPAN}\n\n</a>\n`,
      `<a href="${WRONG}" title="</a>">${SPAN}</a>\n`,
      `<a href="${WRONG}"><span title="</a>">${SPAN}</span></a>\n`,
      `<a href="${WRONG}">\n<textarea></a></textarea>\n\n${SPAN}\n\n</a>\n`,
      `<a href="${WRONG}"><!-- </a> -->${SPAN}</a>\n`,
      `See <component is="a" href="${WRONG}">${SPAN}</component>.\n`,
      `See <span is="vue:a" href="${WRONG}">${SPAN}</span>.\n`,
      `See <b>${SPAN}</b>.\n`,
    ]) {
      expect(problems(html, SLOT_OF), html).toEqual([UNLINKED]);
    }
  });

  it("accepts a Markdown link to the anchor's file whatever HTML surrounds it", () => {
    const linked = `[${SPAN}](${BLOB}${SOURCE})`;
    for (const html of [
      `<a href="${WRONG}">\n\n${linked}\n\n</a>\n`,
      `<script setup>\nconst s = "<a href='x'>";\n</script>\n\nText ${linked}\n`,
      `See <span is="vue:a" href="${WRONG}">${linked}</span>.\n`,
    ]) {
      expect(problems(html, SLOT_OF), html).toEqual([]);
    }
  });

  it("reports a token shaped like an anchor whose symbol it cannot check", () => {
    const odd = `- [\`${SOURCE}#Engine.cache()\`](${WRONG})\n- \`${SOURCE}#A.B.c\`\n`;
    const message =
      "not a checkable anchor: name a symbol as `name` or `Top.member`";
    expect(problems(odd, SLOT_OF)).toEqual([message, message]);
  });

  it("checks an anchor in a container's title, on the title's line", () => {
    const tip = `Intro.\n\n::: tip [\`${SOURCE}#gone\`](${BLOB}${SOURCE})\nBody.\n:::\n`;
    expect(findAnchors(tip).map((a) => [a.symbol, a.line])).toEqual([
      ["gone", 3],
    ]);
    expect(problems(tip, SLOT_OF)).toEqual([`${SOURCE} declares no gone`]);
  });

  it("accepts an anchor whose file declares the symbol and whose link points at it", () => {
    expect(problems(page("slotOf"), SLOT_OF)).toEqual([]);
  });

  it("reports a missing file", () => {
    expect(problems(page("slotOf"), {})).toEqual([
      `${SOURCE} is not a file in the repository`,
    ]);
  });

  it("reports a missing symbol", () => {
    expect(
      problems(page("slotOf"), { [SOURCE]: "export function msOf() {}" }),
    ).toEqual([`${SOURCE} declares no slotOf`]);
  });

  it("reports a link that points at another file", () => {
    const other = `${BLOB}packages/tscache/src/grid.ts`;
    expect(problems(page("slotOf", SOURCE, other), SLOT_OF)).toEqual([
      `the link points to ${other}, not ${BLOB}${SOURCE}`,
    ]);
  });

  it("compares the target of a link that carries a title", () => {
    const titled = (target: string, title: string) =>
      `- [${SPAN}](${target} ${title})\n`;
    for (const title of ['"title"', "'title'", "(title)"]) {
      expect(problems(titled(BLOB + SOURCE, title), SLOT_OF)).toEqual([]);
      expect(problems(titled(WRONG, title), SLOT_OF)).toEqual([MISMATCH]);
    }
  });

  it("compares the target of a reference link in each form", () => {
    const defined = (use: string, label: string, target: string) =>
      `- ${use}\n\n[${label}]: ${target}\n`;
    expect(
      problems(defined(`[${SPAN}][g]`, "g", BLOB + SOURCE), SLOT_OF),
    ).toEqual([]);
    // Full, collapsed and shortcut, labels matched as Markdown matches them.
    expect(problems(defined(`[${SPAN}][G]`, "g", WRONG), SLOT_OF)).toEqual([
      MISMATCH,
    ]);
    expect(problems(defined(`[${SPAN}][]`, SPAN, WRONG), SLOT_OF)).toEqual([
      MISMATCH,
    ]);
    expect(problems(defined(`[${SPAN}]`, SPAN, WRONG), SLOT_OF)).toEqual([
      MISMATCH,
    ]);
    // The first definition of a label wins.
    const twice = `- [${SPAN}][g]\n\n[g]: ${WRONG}\n[g]: ${BLOB}${SOURCE}\n`;
    expect(problems(twice, SLOT_OF)).toEqual([MISMATCH]);
  });

  it("reads a definition right after a heading, as the site renders it", () => {
    const after = (target: string) =>
      `# Title\n[g]: ${target}\n\n- [${SPAN}][g]\n`;
    expect(problems(after(WRONG), SLOT_OF)).toEqual([MISMATCH]);
    expect(problems(after(BLOB + SOURCE), SLOT_OF)).toEqual([]);
  });

  it("reads a definition-shaped line inside a paragraph as text", () => {
    const continued = `Some prose\n[\`${SOURCE}#gone\`]: is rendered as text\n`;
    expect(problems(continued, SLOT_OF)).toEqual([
      UNLINKED,
      `${SOURCE} declares no gone`,
    ]);
  });

  it("reads the link forms the old check could not, and their targets", () => {
    const angled = (target: string) => `- [${SPAN}](<${target}>)\n`;
    expect(problems(angled(BLOB + SOURCE), SLOT_OF)).toEqual([]);
    expect(problems(angled(WRONG), SLOT_OF)).toEqual([MISMATCH]);
    const split = `- [${SPAN}](\n  ${WRONG}\n  "title"\n)\n`;
    expect(problems(split, SLOT_OF)).toEqual([MISMATCH]);
  });

  it("reads a reference to an undefined label as text, as the site renders it", () => {
    // Neither renders a link, so the anchor is not linked; its file and symbol are still checked.
    for (const text of [`[${SPAN}][nowhere]`, `[${SPAN}]`]) {
      expect(findAnchors(`- ${text}\n`)).toEqual([
        {
          file: "site/page.md",
          line: 1,
          path: SOURCE,
          symbol: "slotOf",
          target: NOT_LINKED,
        },
      ]);
      expect(problems(`- ${text}\n`, {})).toEqual([
        UNLINKED,
        `${SOURCE} is not a file in the repository`,
      ]);
    }
  });

  it("reports an anchor that is only part of a link's text", () => {
    const definition = `\n\n[g]: ${BLOB}${SOURCE}\n`;
    const shortcut = `\n\n[the ${SPAN} helper]: ${BLOB}${SOURCE}\n`;
    for (const text of [
      `[the ${SPAN} helper](${WRONG})`,
      `[${SPAN} helper](${BLOB}${SOURCE})`,
      `[**${SPAN}**][g]${definition}`,
      `[the ${SPAN} helper][g]${definition}`,
      `[the ${SPAN} helper]${shortcut}`,
    ]) {
      expect(problems(`- ${text}\n`, SLOT_OF)).toEqual([PART]);
    }
    expect(problems(`- see [the docs](x) and ${SPAN}\n`, SLOT_OF)).toEqual([
      UNLINKED,
    ]);
  });

  it("names the page, line and anchor of each problem", () => {
    expect(
      checkAnchors(findAnchors(page("gone")), () => "const here = 1;"),
    ).toEqual([
      {
        file: "site/page.md",
        line: 3,
        anchor: `${SOURCE}#gone`,
        message: `${SOURCE} declares no gone`,
      },
    ]);
  });

  it("reports the line each anchor is on", () => {
    const at = (symbol: string) => `\`${SOURCE}#${symbol}\``;
    const markdown = [
      "---", // 1
      "title: Lines",
      "---",
      "",
      `# The ${at("heading")}`, // 5
      "",
      `A paragraph with ${at("first")}`, // 7
      `and, on its next line, [${at("second")}](${BLOB}${SOURCE})`, // 8
      `after [a link](`, // 9
      `  ${WRONG}`, // 10
      `  "split") ${at("third")}`, // 11
      "",
      `- an item`, // 13
      `  continued ${at("item")}`, // 14
      "",
      `> quoted`, // 16
      `> ${at("quote")}`, // 17
      "",
      "| a | b |", // 19
      "| - | - |",
      `| ${at("cell")} | x |`, // 21
      "",
      "```ts", // 23
      at("fenced"),
      "```",
      "",
      `Last ${at("last")}`, // 27
    ].join("\n");
    expect(
      findAnchors(markdown).map(({ symbol, line }) => [symbol, line]),
    ).toEqual([
      ["heading", 5],
      ["first", 7],
      ["second", 8],
      ["third", 11],
      ["item", 14],
      ["quote", 17],
      ["cell", 21],
      ["last", 27],
    ]);
  });

  it("reports an anchor outside a link, and still checks its file and symbol", () => {
    expect(findAnchors(`See \`${SOURCE}#a\`.`, "p.md")).toEqual([
      { file: "p.md", line: 1, path: SOURCE, symbol: "a", target: NOT_LINKED },
    ]);
    expect(problems(`See \`${SOURCE}#a\`.`, { [SOURCE]: "let b;" })).toEqual([
      UNLINKED,
      `${SOURCE} declares no a`,
    ]);
  });

  it("ignores fenced code, includes, raw HTML, placeholders and other inline code", () => {
    const markdown = [
      "Anchors take the form `path#symbol`.",
      "```ts",
      `const link = "\`${SOURCE}#gone\`";`,
      "```",
      "",
      "<<< @/snippets/cache.ts#get{ts}",
      "",
      "<!--@include: ./overview.svg-->",
      "",
      `<div>\`${SOURCE}#gone\`</div>`,
      "",
      "`site/guide/page.md#heading`",
    ].join("\n");
    expect(findAnchors(markdown)).toEqual([]);
  });
});

describe("check-doc-anchors: top-level declarations", () => {
  it.each([
    ["a function", "function f() {}", "f"],
    ["an exported async generator", "export async function* g() {}", "g"],
    ["a declared function", "declare function d(): void;", "d"],
    ["a class", "export class C {}", "C"],
    ["an abstract class", "export abstract class A {}", "A"],
    ["a named default class", "export default class D {}", "D"],
    ["a const", "const LIMIT = 4;", "LIMIT"],
    ["a let", "let count = 0;", "count"],
    ["a var", "var legacy = 0;", "legacy"],
    ["a second declarator", "const a = 1, b = 2;", "b"],
    ["an object destructuring", "const { a, b: renamed } = o;", "renamed"],
    ["a nested destructuring", "const { a: [, second] } = o;", "second"],
    ["a rest element", "const [head, ...rest] = list;", "rest"],
    ["a type", "export type Kind = 'a' | 'b';", "Kind"],
    ["an interface", "interface Shape { size: number }", "Shape"],
    ["an enum", "enum Mode { On, Off }", "Mode"],
    ["a const enum", "const enum Flag { A = 1 }", "Flag"],
    ["a namespace", "namespace Space { export const x = 1; }", "Space"],
    ["a declare const", "declare const VERSION: string;", "VERSION"],
    ["an export clause", "const a = 1;\nexport { a as b };", "b"],
    ["a re-export", 'export { createClient } from "./client";', "createClient"],
    ["a type re-export", 'export type { Range } from "./types";', "Range"],
    [
      "a mixed re-export",
      'export { type Grid, slotOf } from "./grid";',
      "Grid",
    ],
    ["a namespace re-export", 'export * as grid from "./grid";', "grid"],
  ])("finds %s", (_, source, name) => {
    expect(declares(source, name)).toBe(true);
  });
});

describe("check-doc-anchors: members", () => {
  it.each([
    ["a method", "class C { run(x: number) { return x; } }", "C.run"],
    ["a private method", "class C { #step() {} }", "C.#step"],
    ["a static property", "class C { static readonly max = 3; }", "C.max"],
    ["a getter", "class C { get size(): number { return 1; } }", "C.size"],
    ["a property", "class C { private ready = false; }", "C.ready"],
    [
      "a constructor parameter property",
      "class C { constructor(private readonly engine: Engine, x: number) {} }",
      "C.engine",
    ],
    [
      "an object literal property",
      "const o = { limit: 4, run() {} };",
      "o.limit",
    ],
    ["an object literal method", "const o = { limit: 4, run() {} };", "o.run"],
    ["a shorthand property", "const a = 1;\nconst o = { a, b: 2 };", "o.b"],
    ["an interface member", "interface I { optional?: string }", "I.optional"],
    ["an object type member", "type T = { readonly id: string };", "T.id"],
    ["an enum member", "enum E { First, Second = 2 }", "E.Second"],
  ])("finds %s", (_, source, name) => {
    expect(declares(source, name)).toBe(true);
  });

  it("never resolves a bare name to a member, so a renamed function cannot pass on an object key", () => {
    const source = [
      "class C { run() {} }",
      "const c = create({ mode: 1 });",
      "function f(o: { renamed: 1 }) { return { deep: 1 }; }",
    ].join("\n");
    for (const name of ["run", "mode", "renamed", "deep"]) {
      expect(declares(source, name), name).toBe(false);
    }
  });

  it("does not take a constructor parameter without a modifier for a member", () => {
    expect(declares("class C { constructor(x: number) {} }", "C.x")).toBe(
      false,
    );
  });

  it("resolves Top.member against the top-level declaration's own body", () => {
    const source = [
      "export class Orchestrator { get() {} #round() {} }",
      "export const HANDLERS = Object.freeze({ put: 1 });",
      "export const TABLE = { read: 1 } as const satisfies object;",
      "interface Options { mode: string }",
      "type Shape = { size: number };",
      "enum Mode { On }",
      "namespace Space { export function inner() {} }",
      "class Merged { a() {} }",
      "interface Merged { b: number }",
      "const Expr = class { run() {} };",
      "function helper() { const local = { mode: 1 }; }",
      "const client = create({ mode: 1 });",
    ].join("\n");
    for (const symbol of [
      "Orchestrator.get",
      "Orchestrator.#round",
      "HANDLERS.put",
      "TABLE.read",
      "Options.mode",
      "Shape.size",
      "Mode.On",
      "Space.inner",
      "Merged.a",
      "Merged.b",
      "Expr.run",
    ]) {
      expect(declares(source, symbol), symbol).toBe(true);
    }
    for (const symbol of [
      "Orchestrator.put",
      "helper.mode",
      "Missing.get",
      "client.mode",
    ]) {
      expect(declares(source, symbol), symbol).toBe(false);
    }
  });
});

describe("check-doc-anchors: what does not declare a name", () => {
  it.each([
    ["a line comment", "// function ghost() {}"],
    ["a block comment", "/* class ghost {} */"],
    ["a string", 'const s = "function ghost() {}";'],
    [
      "a template literal",
      `const s = \`${I}1} class ghost {} ${I}\`nested\`}\`;`,
    ],
    ["a regular expression", "const r = /class ghost {}/g;"],
    ["a function's local", "function f() { const ghost = 1; }"],
    ["a call", "run(ghost);"],
    ["a function body's statements", "function f() { ghost(); }"],
    ["a named function expression", "export const impl = function ghost() {};"],
    ["a named class expression", "export const impl = class ghost {};"],
    ["a declared module's contents", 'declare module "m" { const ghost: 1; }'],
    ["a global augmentation", "declare global { var ghost: 1; }"],
  ])("ignores %s", (_, source) => {
    expect(declares(source, "ghost")).toBe(false);
  });

  it("does not take a global augmentation for a top-level name", () => {
    expect(declares("declare global { var x: 1; }", "global")).toBe(false);
  });

  it("finds a declaration after each construct that misled the old scanner", () => {
    // Regular expressions after a condition, an interpolation and a spread; divisions after a
    // postfix operator and after keywords used as property names; JSX in a .tsx file.
    const source = [
      "if (ready) /[{]/.test(value);",
      "while (f(x)) /[{]/.exec(value);",
      `const t = \`${I}/[{]/.source}\`;`,
      "const a = [.../[{]/.exec(x)];",
      "const b = n! / 2, c = i++ / 2, d = i-- / 2;",
      "const e = s.in / 2;",
      "class K { #in = 1; f() { return this.#in / 2; } }",
      "const half = total / 2;",
      "const re = /[/}]/;",
      "const quote = '}';",
      "class C { actual() {} }",
    ].join("\n");
    expect(declares(source, "C.actual")).toBe(true);
    const jsx = [
      `const view = <div className={\`a ${I}b}\`}>{/* } */}</div>;`,
      "export function after() { return <a href='/x'>/</a>; }",
    ].join("\n");
    expect(declares(jsx, "after", "view.tsx")).toBe(true);
  });

  it("parses a .tsx anchor's file as TSX", () => {
    const files = {
      "app/view.tsx":
        "export const View = () => <p>/</p>;\nexport class After {}",
    };
    const markdown = `See [\`app/view.tsx#After\`](${BLOB}app/view.tsx).`;
    expect(
      checkAnchors(
        findAnchors(markdown),
        (path) => files[path as "app/view.tsx"],
      ),
    ).toEqual([]);
  });
});

describe("check-doc-anchors: reading the repository", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const own = "site/scripts/check-doc-anchors.ts";

  it("reads a file Git lists", () => {
    expect(repoReader(root, new Set([own]))(own)).toContain(
      "export function repoReader",
    );
  });

  it("refuses a file that exists but Git does not list, such as a build output", () => {
    expect(repoReader(root, new Set())(own)).toBeUndefined();
  });

  it("refuses a path that leaves the repository, even when listed", () => {
    const outside = "../outside.ts";
    expect(repoReader(root, new Set([outside]))(outside)).toBeUndefined();
  });
});

describe("check-doc-anchors: the command", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exits 1 when Git cannot list the files", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = () => ({ exitCode: 128, stdout: "", stderr: "not a repo" });
    expect(await run([], failed)).toBe(1);
    expect(error).toHaveBeenCalledWith(
      "doc-anchors: git ls-files failed: not a repo",
    );
  });

  it("exits 1 and names the problem when an anchor does not resolve", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const own = "site/scripts/check-doc-anchors.test.ts";
    const page = join(mkdtempSync(join(tmpdir(), "doc-anchors-")), "broken.md");
    writeFileSync(page, `A broken anchor: \`${own}#gone\`.\n`);
    const listed = () => ({ exitCode: 0, stdout: `${own}\n`, stderr: "" });
    try {
      expect(await run([page], listed)).toBe(1);
    } finally {
      rmSync(dirname(page), { recursive: true });
    }
    expect(error).toHaveBeenCalledWith(
      `${page}:1: ${own}#gone: ${own} declares no gone`,
    );
  });

  /** Writes `files` to a new temporary folder and returns its path. */
  const folder = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "doc-anchors-"));
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };

  it("checks an anchor that a line-range include takes out of a fence, as the page shows it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const own = "site/scripts/check-doc-anchors.test.ts";
    // The middle line is code in part.md, but the page includes only that line, so the site
    // renders it as a paragraph with a link.
    const dir = folder({
      "page.md": "Intro.\n\n<!--@include: ./part.md{2,2}-->\n",
      "part.md": `\`\`\`md\n[\`${own}#gone\`](${BLOB}${own})\n\`\`\`\n`,
    });
    const page = join(dir, "page.md");
    const listed = () => ({ exitCode: 0, stdout: `${own}\n`, stderr: "" });
    try {
      expect(await run([page], listed)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true });
    }
    expect(error).toHaveBeenCalledWith(
      `${page}, line 5 of the page with its includes expanded: ${own}#gone: ${own} declares no gone`,
    );
  });

  it("reports an anchor a page includes whole once, on the included file's own line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const own = "site/scripts/check-doc-anchors.test.ts";
    const dir = folder({
      "page.md": "Intro.\n\n<!--@include: ./part.md-->\n",
      "part.md": `Part.\n\n[\`${own}#gone\`](${BLOB}${own})\n`,
    });
    const page = join(dir, "page.md");
    const part = join(dir, "part.md");
    const listed = () => ({ exitCode: 0, stdout: `${own}\n`, stderr: "" });
    try {
      expect(await run([page, part], listed)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true });
    }
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [`${part}:3: ${own}#gone: ${own} declares no gone`],
    ]);
  });

  /**
   * Runs the command with no page on a new temporary repository holding `files` and a source,
   * `src/a.ts`, that declares `x`; returns the exit code.
   */
  const runRepository = async (
    files: Record<string, string>,
  ): Promise<number> => {
    const root = mkdtempSync(join(tmpdir(), "doc-anchors-"));
    const all = { ...files, "src/a.ts": "export const x = 1;\n" };
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const stdout = `${Object.keys(all).join("\n")}\n`;
    try {
      return await run(
        [],
        () => ({ exitCode: 0, stdout, stderr: "" }),
        `${root}/`,
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  };
  const A = "src/a.ts";

  it("reads an included file's reference link by the definition on the including page", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await runRepository({
      "site/page.md": `Intro.\n\n<!--@include: ../FRAG.md-->\n\n[ref]: ${BLOB}${A}\n`,
      "FRAG.md": `Fragment.\n\n[\`${A}#x\`][ref]\n`,
    });
    expect(error.mock.calls).toEqual([]);
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "doc-anchors: 1 anchors in 2 pages resolve",
    );
  });

  it("reports a reference link the including page points elsewhere, on the included file's line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await runRepository({
      "site/page.md": `Intro.\n\n<!--@include: ../FRAG.md-->\n\n[ref]: ${WRONG}\n`,
      "FRAG.md": `Fragment.\n\n[\`${A}#x\`][ref]\n`,
    });
    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith(
      `FRAG.md:3: ${A}#x: the link points to ${WRONG}, not ${BLOB}${A}`,
    );
  });

  it("ignores an included file's lines outside the include's line range", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../FRAG.md{2,2}-->\n",
      "FRAG.md": `Fragment.\n[\`${A}#x\`](${BLOB}${A})\n\nNot included.\n[\`${A}#gone\`](${BLOB}${A})\n`,
    });
    expect(error.mock.calls).toEqual([]);
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "doc-anchors: 1 anchors in 2 pages resolve",
    );
  });

  it("reports a dead anchor on a line the range includes, on the included file's line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../FRAG.md{2,2}-->\n",
      "FRAG.md": `Fragment.\n[\`${A}#gone\`](${BLOB}${A})\n\nNot included.\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([[`FRAG.md:2: ${A}#gone: ${A} declares no gone`]]);
  });

  it("reports the expanded-page line for an anchor an inline include assembles (step 165 R5-4)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // FRAG.md:2 reads the same as the line the inline include assembles, but the page's range
    // leaves FRAG.md:2 out, and an inline include gets no @include-start/@include-end lines.
    const code = await runRepository({
      "site/page.md": `Intro.\n\n<!--@include: ../FRAG.md{1,1}-->\n\n<!--@include: ../PART.txt-->(${BLOB}${A})\n`,
      "FRAG.md": `Fragment.\n[\`${A}#gone\`](${BLOB}${A})\n`,
      "PART.txt": `[\`${A}#gone\`]`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 9 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports the expanded-page line for an anchor an inline include assembles inside an own-line include (step 165 R6-3)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // The assembled line lies inside the pair VitePress writes around OUTER.md and reads the same
    // as FRAG.md:2, which OUTER.md's range leaves out: no raw line holds it, so it is not placed.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../OUTER.md-->\n",
      "OUTER.md": `Outer.\n\n<!--@include: ./FRAG.md{1,1}-->\n\n<!--@include: ./PART.txt-->(${BLOB}${A})\n`,
      "FRAG.md": `Fragment.\n[\`${A}#gone\`](${BLOB}${A})\n`,
      "PART.txt": `[\`${A}#gone\`]`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 13 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports the expanded-page line for an anchor an include split over two lines assembles inside an own-line include (step 165 R7-4)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // VitePress matches a directive across a line break, so the PART.txt include still assembles
    // the line that reads the same as FRAG.md:2, though neither of its lines holds a directive.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../OUTER.md-->\n",
      "OUTER.md": `Outer.\n\n<!--@include: ./FRAG.md{1,1}-->\n\n<!--@include:\n./PART.txt-->(${BLOB}${A})\n`,
      "FRAG.md": `Fragment.\n[\`${A}#gone\`](${BLOB}${A})\n`,
      "PART.txt": `[\`${A}#gone\`]`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 13 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports the expanded-page line for an anchor an indented or trailing-space own-line include brings in (step 165 R8-2)", async () => {
    // VitePress keeps the whitespace beside an own-line directive, so the line it builds holds
    // PART.txt's text with that whitespace, which no raw line of PART.txt holds; it reads the same
    // as FRAG.md:3, which the page's range leaves out.
    for (const [directive, line] of [
      ["  <!--@include: ./PART.txt-->", `  [\`${A}#gone\`](${BLOB}${A})`],
      ["<!--@include: ./PART.txt-->\t", `[\`${A}#gone\`](${BLOB}${A})\t`],
      ["<!--@include: ./PART.txt--> ", `[\`${A}#gone\`](${BLOB}${A}) `],
    ]) {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const code = await runRepository({
        "site/page.md":
          "Intro.\n\n<!--@include: ../FRAG.md{1,1}-->\n\n<!--@include: ../OUTER.md-->\n",
        "OUTER.md": `Outer.\n\n${directive}\n`,
        "FRAG.md": `Fragment.\n\n${line}\n`,
        "PART.txt": `[\`${A}#gone\`](${BLOB}${A})`,
      });
      expect(code, directive).toBe(1);
      const reported = error.mock.calls.filter(([m]) =>
        String(m).includes("#gone:"),
      );
      expect(reported, directive).toEqual([
        [
          `site/page.md, line 13 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
        ],
      ]);
      error.mockRestore();
    }
  });

  it("reports an anchor on the included file's own line when an own-line include runs over two lines (step 165 R7-4)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // Alone on its lines, the split directive is an own-line include: VitePress writes the pair
    // around INNER.md, and every line inside it is a raw line's copy.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include:\n  ../INNER.md\n-->\n",
      "INNER.md": `Inner.\n\n[\`${A}#gone\`](${BLOB}${A})\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [`INNER.md:3: ${A}#gone: ${A} declares no gone`],
    ]);
  });

  it("reports the expanded-page line for an anchor two adjacent includes assemble inside an own-line include", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // With nothing but the two directives on its line, the line still assembles one no raw line
    // holds whole, as in the inline-include case above.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../OUTER.md-->\n",
      "OUTER.md": `Outer.\n\n<!--@include: ./FRAG.md{1,1}-->\n\n<!--@include: ./PART1.txt--><!--@include: ./PART2.txt-->\n`,
      "FRAG.md": `Fragment.\n[\`${A}#gone\`](${BLOB}${A})\n`,
      "PART1.txt": `[\`${A}#gone\`]`,
      "PART2.txt": `(${BLOB}${A})`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 13 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports an anchor after a nested own-line include closes on the outer file's own line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // INNER.md's @include-end line closes only its own pair: OUTER.md:5 still lies inside the pair
    // VitePress writes around OUTER.md, so the anchor is reported on OUTER.md's own line.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../OUTER.md-->\n",
      "OUTER.md": `Outer.\n\n<!--@include: ./INNER.md-->\n\n[\`${A}#gone\`](${BLOB}${A})\n`,
      "INNER.md": "Inner.\n",
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [`OUTER.md:5: ${A}#gone: ${A} declares no gone`],
    ]);
  });

  it("checks a ranged include by the expanded page when the frontmatter it leaves out does not parse", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // VitePress reads no frontmatter for a range-only include, so the malformed YAML on lines 1-3
    // never reaches the page.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ../FRAG.md{4,4}-->\n",
      "FRAG.md": `---\na: [\n---\n[\`${A}#x\`](${BLOB}${A})\n`,
    });
    expect(error.mock.calls).toEqual([]);
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "doc-anchors: 1 anchors in 2 pages resolve",
    );
  });

  it("reports the expanded-page line when the anchor's text is on more than one included line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const line = `[\`${A}#gone\`](${BLOB}${A})`;
    // A.md:3 holds the dead anchor but the page includes only A.md:1; the page shows it through
    // B.md:2, which is fenced code in B.md read on its own.
    const code = await runRepository({
      "site/page.md":
        "Intro.\n\n<!--@include: ../A.md{1,1}-->\n\n<!--@include: ../B.md{2,2}-->\n",
      "A.md": `A.\n\n${line}\n`,
      "B.md": `\`\`\`md\n${line}\n\`\`\`\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 11 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports the expanded-page line when a CRLF included file repeats the anchor's text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const line = `[\`${A}#gone\`](${BLOB}${A})`;
    // VitePress reads an included file with its line endings made LF, so B.md:2 is the line the
    // page shows, and A.md:3, which the page leaves out, is not the only one that reads the same.
    const code = await runRepository({
      "site/page.md":
        "Intro.\n\n<!--@include: ../A.md{1,1}-->\n\n<!--@include: ../B.md{2,2}-->\n",
      "A.md": `A.\n\n${line}\n`,
      "B.md": `\`\`\`md\r\n${line}\r\n\`\`\`\r\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 11 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports the expanded-page line for a page's own line between two includes that an included file repeats", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const line = `[\`${A}#gone\`](${BLOB}${A})`;
    const code = await runRepository({
      "site/page.md": `<!--@include: ../A.md{1,1}-->\n\n${line}\n\n<!--@include: ../A.md{1,1}-->\n`,
      "A.md": `A.\n\n${line}\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 7 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reports a page's own anchors before and after an include on the page's own lines", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // VitePress expands the include into ten lines, its start and end comments among them, so
    // line 5 of the page is line 14 of the expanded page.
    const code = await runRepository({
      "site/page.md": `[\`${A}#one\`](${BLOB}${A})\n\n<!--@include: ../A.md-->\n\n[\`${A}#two\`](${BLOB}${A})\n`,
      "A.md": "A.\n\nMore.\n\nEnd.\n",
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes(" declares no "),
    );
    expect(reported).toEqual([
      [`site/page.md:1: ${A}#one: ${A} declares no one`],
      [`site/page.md:5: ${A}#two: ${A} declares no two`],
    ]);
  });

  it.each([
    ["CRLF", "\r\n"],
    ["bare CR", "\r"],
  ])("reads a %s page's lines as an LF page's", async (_, eol) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const line = `[\`${A}#gone\`](${BLOB}${A})`;
    const code = await runRepository({
      "site/page.md": `<!--@include: ../A.md{1,1}-->${eol}${eol}${line}${eol}${eol}<!--@include: ../A.md{1,1}-->${eol}`,
      "A.md": `A.\n\n${line}\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [
        `site/page.md, line 7 of the page with its includes expanded: ${A}#gone: ${A} declares no gone`,
      ],
    ]);
  });

  it("reads a fragment the site excludes as no page, only as part of the page that includes it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // site/.vitepress/config.ts excludes snippets/** and README.md from the site's pages: the
    // malformed YAML on the fragment's lines 1-3 never reaches a page, and README.md is not one.
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: ./snippets/frag.md{4,4}-->\n",
      "site/snippets/frag.md": `---\na: [\n---\n[\`${A}#x\`](${BLOB}${A})\n`,
      "site/README.md": `[\`${A}#gone\`](${BLOB}${A})\n`,
    });
    expect(error.mock.calls).toEqual([]);
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "doc-anchors: 1 anchors in 2 pages resolve",
    );
  });

  it("resolves an @ include against the site of the repository it checks", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await runRepository({
      "site/page.md": "Intro.\n\n<!--@include: @/parts/b.md-->\n",
      "site/parts/b.md": `[\`${A}#gone\`](${BLOB}${A})\n`,
    });
    expect(code).toBe(1);
    const reported = error.mock.calls.filter(([m]) =>
      String(m).includes("#gone:"),
    );
    expect(reported).toEqual([
      [`site/parts/b.md:1: ${A}#gone: ${A} declares no gone`],
    ]);
  });

  /** Runs `runRepository` on `files` and returns the number of pages its log line counts. */
  const pagesCounted = async (
    files: Record<string, string>,
  ): Promise<number> => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runRepository(files)).toBe(0);
    expect(error.mock.calls).toEqual([]);
    const [line = ""] = log.mock.calls.map(([m]) => String(m));
    const count = /^doc-anchors: \d+ anchors in (\d+) pages resolve$/.exec(
      line,
    );
    expect(count, line).not.toBeNull();
    return Number(count?.[1]);
  };

  it("counts each Markdown file the pages include once, beside the pages", async () => {
    expect(
      await pagesCounted({
        "site/a.md":
          "<!--@include: ../FRAG.md-->\n\n<!--@include: ../FRAG.md-->\n",
        "site/b.md": "<!--@include: ../FRAG.md{1,1}-->\n",
        "FRAG.md": "Fragment.\n\n<!--@include: ./NESTED.md-->\n",
        "NESTED.md": "Nested.\n",
      }),
    ).toBe(4);
  });

  it("counts an include in fenced code, which VitePress expands as well", async () => {
    expect(
      await pagesCounted({
        "site/a.md": "```md\n<!--@include: ../FRAG.md-->\n```\n",
        "FRAG.md": "Fragment.\n",
      }),
    ).toBe(2);
  });

  it("counts neither a page another page includes nor an included file that is not Markdown", async () => {
    expect(
      await pagesCounted({
        "site/a.md":
          "<!--@include: ./b.md-->\n\n<!--@include: ../src/a.ts-->\n",
        "site/b.md": "B.\n",
      }),
    ).toBe(2);
  });

  it("checks the Markdown files the pages include when given no page", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const listed = () => ({
      exitCode: 0,
      stdout: "site/changelog.md\nCHANGELOG.md\n",
      stderr: "",
    });
    expect(await run([], listed)).toBe(0);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^doc-anchors: \d+ anchors in 2 pages resolve$/),
    );
  });

  it("exits 1 when there is no page to check", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const noPages = () => ({ exitCode: 0, stdout: "README.md\n", stderr: "" });
    expect(await run([], noPages)).toBe(1);
    expect(error).toHaveBeenCalledWith("doc-anchors: no pages to check");
  });
});
