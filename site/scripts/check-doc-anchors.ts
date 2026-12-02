// Fails when a `path#symbol` anchor in the docs site no longer resolves.
//
// The "How it works" pages name the code they describe as an inline-code
// anchor, `packages/tscache/src/<path>.ts#<symbol>`, as the whole text of
// a link to the file on GitHub. An anchor resolves when the file exists and
// declares the symbol. `A.b` names a member `b` of the top-level `A`.
//
// Both readers are real parsers, already dependencies of the site:
//   - Pages are parsed by VitePress's own Markdown renderer, so a link reads
//     exactly as the site renders it: references, titles and every link form
//     resolve to the `href` the page shows. An anchor in a link must be the
//     link's whole text, and the link must point at the anchor's file on
//     GitHub. Every anchor must be such a link: the innermost link decides
//     where a click goes, so no HTML around it can redirect it, and the check
//     reads no HTML. A token shaped like an anchor whose symbol is not a name
//     or `Top.member` is reported. Container titles (`::: tip <title>`) are read as the
//     inline Markdown VitePress renders them as. Fenced code and HTML
//     blocks hold no inline code token, so they hold no anchor. Each page
//     is read with its includes (`<!--@include: …-->`) expanded by
//     VitePress, as the site shows it: a Markdown file a page includes,
//     such as the repository's CHANGELOG.md on the changelog page, is
//     checked as part of that page, so a reference it uses resolves by the
//     page's definition, and a line an include's range or region leaves out
//     is not checked (a range can also take a line out of a fence, so it
//     renders as prose). A problem with an anchor that came in with an
//     own-line Markdown include (between the `<!-- @include-start: … -->`
//     and `<!-- @include-end -->` lines VitePress writes around one) names
//     the included file's own line when exactly one raw line of the page
//     and the files it includes reads the same, and that line, its file
//     read on its own, holds the anchor, and neither the page nor a file it
//     includes holds an inline include (an include directive with any other
//     character before its start or after its end on those lines, a space
//     or a tab included, matched over the whole file as VitePress matches
//     it, so also across a line break), which can assemble a line that
//     reads the same as one a range leaves out: VitePress keeps the text
//     beside a directive, its indentation too, on the line the included
//     text starts or ends. Otherwise it names its line on the expanded
//     page.
//   - Sources are parsed by TypeScript 6's compiler API (the site's TypeDoc
//     pins it; TypeScript 7 has no JS API). A symbol resolves when the file
//     declares it at top level (a function, class, variable, type,
//     interface, enum or namespace, or a name in an `export { … }` clause).
//     A member is named `Top.member` and resolves against `Top`'s own body
//     only; a bare name never resolves to a member.
//
//   bun site/scripts/check-doc-anchors.ts           checks every page under site/ (not the
//                                                   files config.ts's srcExclude leaves out),
//                                                   with the Markdown files they include
//   bun site/scripts/check-doc-anchors.ts <files>   checks those pages

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  createMarkdownRenderer,
  disposeMdItInstance,
  type MarkdownRenderer,
} from "vitepress";
import { SRC_EXCLUDE } from "../.vitepress/src-exclude";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Where a link to an anchor's file must point: the file on GitHub's main. */
export const BLOB = "https://github.com/anishbenji/tscache/blob/main/";

const ANCHOR =
  /^([\w@.-]+(?:\/[\w@.-]+)*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs))#([A-Za-z_$][\w$]*(?:\.#?[A-Za-z_$][\w$]*)?)$/;

/** What a link target reads as when the anchor is only part of a link's text. */
export const PART_OF_TEXT = "a link whose text holds more than the anchor";

/** What a link target reads as when the anchor is not the text of a Markdown link at all. */
export const NOT_LINKED = "no Markdown link";

/** An inline code token shaped like an anchor's start, a code file and `#`, whatever follows. */
const ANCHOR_LIKE =
  /^([\w@.-]+(?:\/[\w@.-]+)*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs))#(.*)$/;

export interface Anchor {
  file: string;
  /**
   * The 1-based line the anchor is on: a line of `file`, or, when `expanded`, a line of the page
   * with its includes expanded.
   */
  line: number;
  /** Set when the anchor came in with an include and is shown only on the expanded page. */
  expanded?: true;
  path: string;
  symbol: string;
  /**
   * The `href` of the Markdown link whose whole text is the anchor, or `PART_OF_TEXT` or
   * `NOT_LINKED`. Every anchor must be such a link to its file on GitHub: the innermost link decides
   * where a click goes, so no HTML around it (an `<a>`, a component Vue renders as one) can redirect
   * it, and the check need not read HTML at all.
   */
  target: string;
  /** Set when the token looks like an anchor but its symbol is not a name or `Top.member`. */
  malformed?: true;
}

export interface Problem {
  file: string;
  line: number;
  expanded?: true;
  anchor: string;
  message: string;
}

/** Finds the anchors on one Markdown page. */
export type FindAnchors = (file: string, markdown: string) => Anchor[];

type Token = ReturnType<MarkdownRenderer["parse"]>[number];

const newlines = (text: string) => text.split("\n").length - 1;

/**
 * VitePress's Markdown renderer for the site under `root`, with its default options: the site's
 * config adds a rule that fails the build on a link to a missing repository file and Mermaid's
 * fences, neither of which changes how a page parses. VitePress keeps one renderer per process and
 * resolves an `@` include against the site it was created for, so the one it holds is disposed
 * first. Code is not highlighted (`highlight` returns nothing), so VitePress creates no Shiki
 * highlighter: disposing the renderer would dispose that highlighter too and break a reader made
 * earlier, which still renders with its own renderer.
 */
async function renderer(root: string): Promise<MarkdownRenderer> {
  disposeMdItInstance();
  return createMarkdownRenderer(join(root, "site"), { highlight: () => "" });
}

/**
 * A reader of pages built on `md`, VitePress's Markdown renderer, by default the one for this
 * repository's site.
 */
export async function anchorReader(
  md?: MarkdownRenderer,
): Promise<FindAnchors> {
  md ??= await renderer(ROOT);
  const lines = noteCodeLines(md);
  return (file, markdown) => {
    const env: { content?: string } = {};
    const tokens = md.parse(markdown, env);
    const first = firstLine(markdown, env.content);
    return tokens.flatMap((block, i) => {
      const line = first + lineOf(tokens, i);
      if (block.type === "inline") {
        return anchorsIn(file, block, line, lines);
      }
      // A container's title (`::: tip <title>`) is rendered as inline Markdown from its `info`.
      const title = containerTitle(block);
      if (title === undefined) return [];
      return md
        .parseInline(title, env)
        .flatMap((inline) => anchorsIn(file, inline, line, lines));
    });
  };
}

/** The title of a custom container's opening token (`::: tip <title>`), if it has one. */
function containerTitle(block: Token): string | undefined {
  if (!/^container_.+_open$/.test(block.type)) return undefined;
  const title = block.info.trim().replace(/^\S+\s*/, "");
  return title === "" ? undefined : title;
}

/**
 * Notes, for each inline code token the renderer creates, how many lines into its block's text it
 * starts. Markdown-it puts lines on blocks only; the inline parser's offset into the block's text
 * when it pushes the token is where the opening backtick is.
 */
function noteCodeLines(md: MarkdownRenderer): WeakMap<Token, number> {
  const lines = new WeakMap<Token, number>();
  const Base = md.inline.State;
  md.inline.State = class extends Base {
    override push(...args: Parameters<InstanceType<typeof Base>["push"]>) {
      const token = super.push(...args);
      if (token.type === "code_inline") {
        lines.set(token, newlines(this.src.slice(0, this.pos)));
      }
      return token;
    }
  };
  return lines;
}

/**
 * The 1-based line of the page where the parsed text starts. VitePress strips the frontmatter
 * before parsing and leaves the rest of the page as `content`.
 */
function firstLine(markdown: string, content = markdown): number {
  if (!markdown.endsWith(content)) {
    throw new Error("doc-anchors: the frontmatter is not a prefix of the page");
  }
  return 1 + newlines(markdown.slice(0, markdown.length - content.length));
}

/** The 0-based line of the block an inline token at `index` belongs to. */
function lineOf(tokens: Token[], index: number): number {
  for (let i = index; i >= 0; i--) {
    const map = tokens[i]?.map;
    if (map) return map[0];
  }
  return 0;
}

/** The anchors in one block's inline tokens, the first of whose lines is `line`. */
function anchorsIn(
  file: string,
  block: Token,
  line: number,
  lines: WeakMap<Token, number>,
): Anchor[] {
  const children = block.children ?? [];
  const links: number[] = [];
  const anchors: Anchor[] = [];
  children.forEach((token, i) => {
    if (token.type === "link_open") links.push(i);
    else if (token.type === "link_close") links.pop();
    const like =
      token.type === "code_inline" ? ANCHOR_LIKE.exec(token.content) : null;
    if (like === null) return;
    const target = targetOf(children, links.at(-1), i);
    anchors.push({
      file,
      line: line + (lines.get(token) ?? 0),
      path: like[1] as string,
      symbol: like[2] as string,
      target,
      ...(ANCHOR.test(token.content) ? {} : { malformed: true }),
    });
  });
  return anchors;
}

/**
 * The target of the Markdown link that opens at `open` around the code token at `at`: its `href`
 * when the token is the link's whole text, `PART_OF_TEXT` when the text holds more, and `NOT_LINKED`
 * when no Markdown link encloses it.
 */
function targetOf(
  children: Token[],
  open: number | undefined,
  at: number,
): string {
  if (open === undefined) return NOT_LINKED;
  const whole = open === at - 1 && children[at + 1]?.type === "link_close";
  return whole ? (children[open]?.attrGet("href") ?? "") : PART_OF_TEXT;
}

/** The names a source file declares. */
export interface Declarations {
  /** Top-level declarations and the names of top-level export clauses. */
  top: Set<string>;
  /** The members of each top-level declaration that has a body. */
  membersOf: Map<string, Set<string>>;
}

/** A member's name, when it is written as a name, a `#private` name or a literal. */
function nameOf(node: ts.Declaration): string | undefined {
  const name = ts.getNameOfDeclaration(node);
  if (name === undefined) return undefined;
  const plain =
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name);
  return plain ? name.text : undefined;
}

const namesOf = (nodes: readonly ts.Declaration[]) =>
  nodes.flatMap((node) => nameOf(node) ?? []);

/** A class body's members, constructor parameter properties included. */
function classMembers(node: ts.ClassLikeDeclaration): string[] {
  return node.members.flatMap((member) =>
    ts.isConstructorDeclaration(member)
      ? namesOf(
          member.parameters.filter((p) =>
            ts.isParameterPropertyDeclaration(p, member),
          ),
        )
      : namesOf([member]),
  );
}

/** The members of a node with a body of members, or undefined when it has none. */
function membersOfNode(node: ts.Node): string[] | undefined {
  if (ts.isClassLike(node)) return classMembers(node);
  if (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) {
    return namesOf(node.members);
  }
  if (ts.isEnumDeclaration(node)) return namesOf(node.members);
  if (ts.isObjectLiteralExpression(node)) return namesOf(node.properties);
  return undefined;
}

/** An expression seen through parentheses, `as`, `satisfies`, `<T>` and `!`. */
function unwrap(node: ts.Expression): ts.Expression {
  const outer =
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node);
  return outer ? unwrap(node.expression) : node;
}

/** Whether `node` is `Object.freeze(…)`, which returns the object it is given. */
function isFreeze(node: ts.Expression): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    callee.name.text === "freeze"
  );
}

/**
 * The members of what initialises a variable: an object literal or class expression, or one
 * passed to `Object.freeze`.
 */
function initializerMembers(init: ts.Expression | undefined): string[] {
  if (init === undefined) return [];
  let node = unwrap(init);
  const frozen = isFreeze(node) ? node.arguments[0] : undefined;
  if (frozen !== undefined) node = unwrap(frozen);
  return ts.isObjectLiteralExpression(node) || ts.isClassExpression(node)
    ? (membersOfNode(node) ?? [])
    : [];
}

/** The names a binding declares: a name, or every name a destructuring pattern binds. */
function bound(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bound(element.name),
  );
}

type Declare = (name: string, members?: readonly string[]) => void;

/** Declares the names one top-level statement declares, with their bodies' members. */
function declareStatement(statement: ts.Statement, declare: Declare): void {
  if (ts.isVariableStatement(statement)) {
    for (const d of statement.declarationList.declarations) {
      const members = ts.isIdentifier(d.name)
        ? initializerMembers(d.initializer)
        : [];
      for (const name of bound(d.name)) declare(name, members);
    }
  } else if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    if (clause !== undefined && ts.isNamedExports(clause)) {
      for (const element of clause.elements) declare(element.name.text);
    } else if (clause !== undefined) declare(clause.name.text);
  } else if (ts.isModuleDeclaration(statement)) {
    const global = statement.flags & ts.NodeFlags.GlobalAugmentation;
    if (ts.isIdentifier(statement.name) && !global) {
      declare(statement.name.text, namespaceNames(statement.body));
    }
  } else if (isNamedDeclaration(statement)) {
    // `type T = { … }` owns the object type's members.
    const body = ts.isTypeAliasDeclaration(statement)
      ? statement.type
      : statement;
    declare(statement.name.text, membersOfNode(body));
  }
}

function isNamedDeclaration(
  node: ts.Statement,
): node is ts.DeclarationStatement & { name: ts.Identifier } {
  const kind =
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node);
  return kind && node.name !== undefined && ts.isIdentifier(node.name);
}

/** The names a namespace's body declares: `namespace A.B {}` gives `A` the member `B`. */
function namespaceNames(body: ts.ModuleBody | undefined): string[] {
  if (body === undefined) return [];
  if (ts.isModuleDeclaration(body)) return [body.name.text];
  if (!ts.isModuleBlock(body)) return [];
  const names: string[] = [];
  for (const statement of body.statements) {
    declareStatement(statement, (name) => names.push(name));
  }
  return names;
}

/**
 * Reads the names a TypeScript or JavaScript source declares. `path` picks the parser's dialect
 * by its extension, as TypeScript does: `.tsx` and `.jsx` parse JSX.
 */
export function declarations(source: string, path = "source.ts"): Declarations {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const top = new Set<string>();
  const membersOf = new Map<string, Set<string>>();
  for (const statement of file.statements) {
    declareStatement(statement, (name, members) => {
      top.add(name);
      if (members === undefined) return;
      const own = membersOf.get(name) ?? new Set();
      for (const member of members) own.add(member);
      membersOf.set(name, own);
    });
  }
  return { top, membersOf };
}

/** Whether `symbol` (a name, or `Top.member`) is declared. */
export function resolves(decls: Declarations, symbol: string): boolean {
  const [name, member] = symbol.split(".") as [string, string | undefined];
  if (member === undefined) return decls.top.has(name);
  return decls.membersOf.get(name)?.has(member) ?? false;
}

/** Reads a repository file's text, or undefined when there is no such file. */
export type ReadSource = (path: string) => string | undefined;

/** The problems with a page's anchors. */
export function checkAnchors(
  anchors: readonly Anchor[],
  read: ReadSource,
  cache: Map<string, Declarations | undefined> = new Map(),
): Problem[] {
  const problems: Problem[] = [];
  for (const a of anchors) {
    const anchor = `${a.path}#${a.symbol}`;
    const report = (message: string) =>
      problems.push({
        file: a.file,
        line: a.line,
        ...(a.expanded && { expanded: a.expanded }),
        anchor,
        message,
      });
    if (a.malformed) {
      report("not a checkable anchor: name a symbol as `name` or `Top.member`");
      continue;
    }
    if (a.target !== BLOB + a.path) report(linkProblem(a));
    if (!cache.has(a.path)) {
      const text = read(a.path);
      cache.set(
        a.path,
        text === undefined ? undefined : declarations(text, a.path),
      );
    }
    const decls = cache.get(a.path);
    if (decls === undefined)
      report(`${a.path} is not a file in the repository`);
    else if (!resolves(decls, a.symbol))
      report(`${a.path} declares no ${a.symbol}`);
  }
  return problems;
}

/** What is wrong with the link around an anchor whose target is not the anchor's file. */
function linkProblem(a: Anchor): string {
  if (a.target === PART_OF_TEXT) {
    return "an anchor in a link must be the link's whole text, so its target can be checked";
  }
  if (a.target === NOT_LINKED) {
    return `an anchor must be the whole text of a Markdown link to ${BLOB}${a.path}`;
  }
  return `the link points to ${a.target}, not ${BLOB}${a.path}`;
}

/**
 * A reader for files under `root` that Git tracks or would track (`listed`), refusing paths that
 * leave the root. An ignored file, such as a build output, has no page on GitHub, so it does not
 * resolve.
 */
export function repoReader(
  root: string,
  listed: ReadonlySet<string>,
): ReadSource {
  return (path) => {
    const full = resolve(root, path);
    const rel = relative(root, full);
    if (rel.startsWith("..") || !listed.has(rel)) return undefined;
    if (!existsSync(full) || !statSync(full).isFile()) return undefined;
    return readFileSync(full, "utf8");
  };
}

/** A page with its includes expanded, and the absolute paths of the files the expansion read. */
interface Expansion {
  src: string;
  includes: string[];
}

/** Expands a page's includes as VitePress does; `path` is the page's path on disk. */
type ExpandIncludes = (markdown: string, path: string) => Promise<Expansion>;

/**
 * An expander built on `md`, VitePress's Markdown renderer. VitePress expands a page's includes only when
 * it renders the page (`renderAsync`, given the page's path), leaves the expanded text in `env.src`
 * and the paths of the files it read, nested includes too, in `env.includes`. A line range or a
 * region is sliced out there, so a line that is fenced code in the included file can be prose on
 * the page, and a line outside the range is not on the page at all.
 */
function includeExpander(md: MarkdownRenderer): ExpandIncludes {
  return async (markdown, path) => {
    const env: { path: string; src?: string; includes?: string[] } = { path };
    await md.renderAsync(markdown, env);
    return { src: env.src ?? markdown, includes: env.includes ?? [] };
  };
}

/** A file's text with its line endings made LF, as VitePress reads a page or an include. */
const readText = (path: string) =>
  readFileSync(path, "utf8").replace(/\r\n?/g, "\n");

/** A file a page includes, read on its own: its lines and the anchors it holds. */
interface Included {
  name: string;
  lines: string[];
  anchors: Anchor[];
}

/** What the pages show: their anchors, and the Markdown files their includes read. */
interface Shown {
  anchors: Anchor[];
  /**
   * The absolute paths of the Markdown files the pages' includes read, nested includes too, each
   * once, leaving out the pages themselves: every file VitePress lists in `env.includes`, so a
   * directive in fenced code or a file Git does not list counts as VitePress expands it.
   */
  included: string[];
}

/**
 * The anchors the `pages` show, each read with its includes expanded, as the site renders it: a
 * reference an included file uses resolves by the page's definition, and a line an include's range
 * or region leaves out is not read. An anchor on a line the expansion leaves as the page wrote it
 * keeps the page's line. One on a line between VitePress's `@include-start` and `@include-end`
 * lines (`insideIncludes`), which it writes around an own-line Markdown include, is reported on the
 * included file's own line when exactly one raw line of the page and the files it includes reads
 * the same, and that line, its file read on its own, holds an anchor with the same file and symbol,
 * unless the page or a file it includes holds an inline include (`holdsInlineInclude`); any other
 * is `expanded`. An included file whose own parse throws (a range can leave out frontmatter that
 * does not parse) attributes nothing: its anchors are reported on the expanded page. An anchor two
 * pages show at the same place with the same target is listed once. Also returns the Markdown files
 * the includes read (`Shown.included`).
 */
async function shownAnchors(
  pages: readonly string[],
  find: FindAnchors,
  expand: ExpandIncludes,
  root: string,
): Promise<Shown> {
  const names = new Map(pages.map((page) => [resolve(root, page), page]));
  const read = new Map<string, Included>();
  const included = (path: string): Included => {
    const known = read.get(path);
    if (known !== undefined) return known;
    const rel = relative(root, path);
    const name = names.get(path) ?? (rel.startsWith("..") ? path : rel);
    const text = readText(path);
    let anchors: Anchor[] = [];
    try {
      anchors = find(name, text);
    } catch {
      // The page's own expansion decides the check; only attribution is lost.
    }
    const file = { name, lines: text.split("\n"), anchors };
    read.set(path, file);
    return file;
  };
  const found = new Map<string, Anchor>();
  const markdownIncludes = new Set<string>();
  for (const page of pages) {
    const path = resolve(root, page);
    const markdown = readText(path);
    const { src, includes } = await expand(markdown, path);
    const toPage = pageLines(markdown, src);
    const pageText = markdown.split("\n");
    const lines = src.split("\n");
    const inside = insideIncludes(lines);
    const paths = [...new Set(includes.map((p) => resolve(p)))];
    for (const p of paths) {
      if (p.endsWith(".md") && !names.has(p)) markdownIncludes.add(p);
    }
    const files = paths.map(included);
    // Only an inline include, one with any character beside it on its lines, whitespace included,
    // assembles a line no raw line holds whole; with none, every line inside a pair is a verbatim
    // line of a file in `files`, so a unique text match places it exactly.
    const assembles = [pageText, ...files.map((f) => f.lines)].some((raw) =>
      holdsInlineInclude(raw.join("\n")),
    );
    for (const a of find(page, src)) {
      const line = toPage(a.line);
      const attributed =
        !assembles && inside[a.line - 1] === true
          ? includedAt(a, lines[a.line - 1], pageText, files)
          : undefined;
      const at =
        line === undefined
          ? (attributed ?? { ...a, expanded: true })
          : { ...a, line };
      found.set(
        `${at.file}\n${at.line}\n${at.expanded ?? ""}\n${at.path}#${at.symbol}\n${at.target}`,
        at,
      );
    }
  }
  return { anchors: [...found.values()], included: [...markdownIncludes] };
}

/** An include directive, as VitePress matches it. */
const INCLUDE_DIRECTIVE = /<!--\s*@include:\s*(.*?)\s*-->/g;

/**
 * Whether `text`, a file's whole source, holds an inline include: an include directive with any
 * character before its start or after its end on those lines, a space or a tab included. The
 * source is matched whole, as VitePress matches it, so a directive that runs over several lines
 * counts, and a directive beside another one is beside other text.
 */
function holdsInlineInclude(text: string): boolean {
  return [...text.matchAll(INCLUDE_DIRECTIVE)].some(
    (match) => !aloneOnItsLines(text, match.index, match[0].length),
  );
}

/**
 * Whether `src` holds nothing before `offset` on its line and nothing after `offset + length` on
 * its line. Stricter than VitePress's `isOwnLine` (`plugins/include.ts`), which allows whitespace
 * there: VitePress keeps that whitespace beside the included text, so a line inside an
 * `@include-start`/`@include-end` pair would no longer be a verbatim line of a raw file.
 */
function aloneOnItsLines(src: string, offset: number, length: number): boolean {
  const before = src.lastIndexOf("\n", offset - 1) + 1;
  const newline = src.indexOf("\n", offset + length);
  const after = newline === -1 ? src.length : newline;
  return before === offset && after === offset + length;
}

/**
 * The lines VitePress writes around an own-line Markdown include outside fenced code, which open
 * and close the included text: `<!-- @include-start: <dir> -->` and `<!-- @include-end -->`.
 */
const INCLUDE_MARKER = /^[ \t]*<!-- @include-(start: .*|end) -->[ \t]*$/;

/**
 * For each line of the expanded text `lines`, whether it lies between an `@include-start` line and
 * its `@include-end` line (`INCLUDE_MARKER`), nested pairs counted. A line an inline include
 * assembles, or one a non-Markdown include or an include in fenced code brings in, gets no pair of
 * its own, since VitePress writes the pair only around an own-line Markdown include: it lies inside
 * a pair only when an own-line Markdown include around it brought it in.
 */
function insideIncludes(lines: readonly string[]): boolean[] {
  let depth = 0;
  return lines.map((line) => {
    const marker = INCLUDE_MARKER.exec(line)?.[1];
    if (marker === undefined) return depth > 0;
    depth = marker === "end" ? Math.max(0, depth - 1) : depth + 1;
    return false;
  });
}

/**
 * `a`, which came in with an include on a line that reads `text`, placed on the line of the `files`
 * that reads the same, when that line is the only raw line of the `page` and the `files` that does
 * and holds an anchor with `a`'s file and symbol; undefined otherwise. Raw lines are counted, not
 * anchors, so a copy in fenced code, or on a line an include's range leaves out, also counts.
 */
function includedAt(
  a: Anchor,
  text: string | undefined,
  page: readonly string[],
  files: readonly Included[],
): Anchor | undefined {
  if (text === undefined) return undefined;
  let count = page.filter((line) => line === text).length;
  let place: Anchor | undefined;
  for (const file of files) {
    file.lines.forEach((line, i) => {
      if (line !== text) return;
      count++;
      const holds = file.anchors.some(
        (own) =>
          own.line === i + 1 && own.path === a.path && own.symbol === a.symbol,
      );
      if (holds) place = { ...a, file: file.name, line: i + 1 };
    });
  }
  return count === 1 ? place : undefined;
}

/**
 * Maps a 1-based line of the expanded text to the page's line, for the lines before the first
 * include and after the last; a line in between came in with an include, or sits between two, and
 * maps to undefined.
 */
function pageLines(
  markdown: string,
  src: string,
): (line: number) => number | undefined {
  const page = markdown.split("\n");
  const expanded = src.split("\n");
  const shorter = Math.min(page.length, expanded.length);
  let before = 0;
  while (before < shorter && page[before] === expanded[before]) before++;
  let after = 0;
  while (
    after < shorter - before &&
    page[page.length - 1 - after] === expanded[expanded.length - 1 - after]
  )
    after++;
  return (line) => {
    if (line <= before) return line;
    if (line > expanded.length - after)
      return line - (expanded.length - page.length);
    return undefined;
  };
}

/** What `git ls-files` printed, and its exit code. */
export interface Listing {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Lists the repository's files, tracked or new but not ignored. */
function gitLsFiles(): Listing {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: ROOT },
  );
  return {
    exitCode: listed.exitCode,
    stdout: listed.stdout.toString(),
    stderr: listed.stderr.toString(),
  };
}

/** Whether the site's config leaves `file`, a path under `site/`, out of its pages. */
const excluded = (file: string) =>
  SRC_EXCLUDE.some((glob) => matchesGlob(relative("site", file), glob));

/**
 * Checks the `given` pages, or every page Git lists under `site/` that the site's `srcExclude`
 * does not leave out, and returns the exit code: 1 when an anchor does not resolve, when Git
 * cannot list the files, or when there is no page. `root` is the repository `list` lists, whose
 * `site/` the pages, their includes (`@` ones too) and the renderer are read from; tests replace
 * both.
 */
export async function run(
  given: readonly string[],
  list: () => Listing = gitLsFiles,
  root: string = ROOT,
): Promise<number> {
  const listed = list();
  if (listed.exitCode !== 0) {
    console.error(`doc-anchors: git ls-files failed: ${listed.stderr}`);
    return 1;
  }
  const files = listed.stdout
    .split("\n")
    .filter((file) => file !== "" && existsSync(join(root, file)));
  const read = repoReader(root, new Set(files));
  const site = files.filter(
    (f) => f.startsWith("site/") && f.endsWith(".md") && !excluded(f),
  );
  const pages = given.length > 0 ? given : site;
  if (pages.length === 0) {
    console.error("doc-anchors: no pages to check");
    return 1;
  }
  // One renderer, for the site under `root`, reads the pages and expands their includes.
  const md = await renderer(root);
  const find = await anchorReader(md);
  const expand = includeExpander(md);
  const { anchors, included } = await shownAnchors(pages, find, expand, root);
  const problems = checkAnchors(anchors, read);
  for (const p of problems) {
    const where = p.expanded
      ? `${p.file}, line ${p.line} of the page with its includes expanded`
      : `${p.file}:${p.line}`;
    console.error(`${where}: ${p.anchor}: ${p.message}`);
  }
  if (problems.length > 0) {
    console.error(
      `\n${problems.length} anchor problem(s). Point each anchor at a file and symbol that exist.`,
    );
    return 1;
  }
  console.log(
    // The Markdown files the pages include are checked as the pages show them.
    `doc-anchors: ${anchors.length} anchors in ${pages.length + included.length} pages resolve`,
  );
  return 0;
}

if (import.meta.main) process.exit(await run(process.argv.slice(2)));
