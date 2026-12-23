import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { check, format, isAllowed } from "./check-push-email";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Each test builds a throwaway repository and feeds the check the lines git
// gives a pre-push hook on stdin. No network: "remote" refs are written
// straight into refs/remotes/.

const SCRIPT = fileURLToPath(new URL("check-push-email.ts", import.meta.url));
const ZERO = "0".repeat(40);
const OTHER = "someone@example.com";
/** The repository's own address (user decision #141 A); any noreply address passes. */
const ALLOWED_EMAIL = "anishbenji@users.noreply.github.com";
const DEPENDABOT = "49699333+dependabot[bot]@users.noreply.github.com";
const GITHUB = "noreply@github.com";

/**
 * The fixed advice after the offence rows (decision #154 A): the same for
 * every offence, with no ref name and no per-ref command.
 */
const ADVICE = [
  "",
  "To fix, set your GitHub noreply address (github.com/settings/emails):",
  "  git config user.email <you>@users.noreply.github.com",
  "Rewrite the listed commits, or re-create the listed tags, with that address, then push again.",
  "Never rewrite a commit or tag that is already pushed: others may have fetched it.",
  'For the common case, a branch: docs/workflow.md, "One-time setup", item 4 (Git hooks).',
].join("\n");

/**
 * `s` as one single-quoted shell word: each `'` closes the quote, adds an
 * escaped `'`, and reopens it. For paths written into the test's shell
 * scripts, so an apostrophe in the checkout or temp path cannot break them
 * (Codex round 4, R4-1).
 */
const shQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** Asserts that `text` ends in the fixed advice and names no ref or peel. */
function expectFixedAdvice(text: string): void {
  expect(text.endsWith(ADVICE)).toBe(true);
  expect(text).not.toContain("^{}");
  expect(text).not.toContain("refs/");
  expect(text).not.toContain("git rebase");
  expect(text).not.toContain("git tag");
}

/**
 * The environment for the throwaway repository: none of the GIT_* variables
 * a surrounding hook sets (GIT_DIR would point every command at this
 * repository), none of the LEFTHOOK* variables a developer may export for
 * another checkout (LEFTHOOK_CONFIG would replace the config under test), no
 * global or system config (signing, hooks), fixed dates.
 */
function repoEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_") && !key.startsWith("LEFTHOOK")) {
      env[key] = value;
    }
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
}

let dir: string;
let env: NodeJS.ProcessEnv;

function git(args: string[], extra: NodeJS.ProcessEnv = {}): string {
  return execFileSync("git", args, {
    cwd: dir,
    env: { ...env, ...extra },
    encoding: "utf8",
  }).trim();
}

/** Commits a new file as `author`, committed by `committer`; returns the SHA. */
function commit(
  name: string,
  author = ALLOWED_EMAIL,
  committer = ALLOWED_EMAIL,
  message = name,
): string {
  writeFileSync(join(dir, name), name);
  git(["add", name]);
  git(["commit", "-q", "-m", message], {
    GIT_AUTHOR_NAME: "A",
    GIT_AUTHOR_EMAIL: author,
    GIT_COMMITTER_NAME: "C",
    GIT_COMMITTER_EMAIL: committer,
  });
  return git(["rev-parse", "HEAD"]);
}

/** Creates the annotated tag `name` on `target`, tagged by `tagger`; returns the tag object's SHA. */
function tag(name: string, target: string, tagger = ALLOWED_EMAIL): string {
  // A tag of a tag is meant here; the hint git prints for one is noise.
  git(["-c", "advice.nestedTag=false", "tag", "-a", name, "-m", name, target], {
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: tagger,
  });
  return git(["rev-parse", `refs/tags/${name}`]);
}

/** Marks `sha` as already on the remote, as `git fetch` would. */
function onRemote(branch: string, sha: string): void {
  git(["update-ref", `refs/remotes/origin/${branch}`, sha]);
}

const line = (local: string, remote: string, ref = "refs/heads/main") =>
  `${ref} ${local} ${ref} ${remote}\n`;

const run = (stdin: string) => check(stdin, { cwd: dir, env });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tscache-push-email-"));
  env = repoEnv();
  git(["init", "-q", "-b", "main"]);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Each test spawns about ten git processes: the worst took about 1.2 s over
// five parallel Vitest runs at load up to about 18 (2026-11-27), so the
// default 5 s holds.
describe("check-push-email", () => {
  it("passes an existing branch whose outgoing commits use the allowed address", () => {
    const base = commit("a");
    onRemote("main", base);
    const head = commit("b");
    expect(run(line(head, base))).toEqual([]);
  });

  it("refuses an outgoing commit with another author address", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER, ALLOWED_EMAIL);
    const head = commit("c");
    expect(run(line(head, base))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("refuses an outgoing commit with another committer address", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", ALLOWED_EMAIL, OTHER);
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "committer", email: OTHER },
    ]);
  });

  it("reports both fields when both are wrong", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER, "third@example.com");
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "author", email: OTHER },
      { sha: bad, field: "committer", email: "third@example.com" },
    ]);
  });

  it("does not check commits already pushed, before the remote SHA", () => {
    const old = commit("a", OTHER, OTHER);
    onRemote("main", old);
    const head = commit("b");
    expect(run(line(head, old))).toEqual([]);
  });

  it("checks a new branch's commits that no remote-tracking ref holds", () => {
    const old = commit("a", OTHER, OTHER);
    onRemote("main", old);
    git(["checkout", "-q", "-b", "feat"]);
    const good = commit("b");
    expect(run(line(good, ZERO, "refs/heads/feat"))).toEqual([]);
    const bad = commit("c", OTHER);
    expect(run(line(bad, ZERO, "refs/heads/feat"))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("checks every commit of a new branch when nothing is on a remote", () => {
    const bad = commit("a", OTHER);
    const head = commit("b");
    expect(run(line(head, ZERO))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("falls back to the new-branch range when the remote SHA is unknown here", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER);
    const unknown = "1".repeat(40);
    expect(run(line(bad, unknown))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("checks nothing for a deleted ref", () => {
    commit("a", OTHER, OTHER);
    const remote = git(["rev-parse", "HEAD"]);
    expect(run(line(ZERO, remote))).toEqual([]);
  });

  it("ignores Co-Authored-By trailers, which are message text", () => {
    const base = commit("a");
    onRemote("main", base);
    const head = commit(
      "b",
      ALLOWED_EMAIL,
      ALLOWED_EMAIL,
      `b\n\nCo-Authored-By: Someone <${OTHER}>`,
    );
    expect(run(line(head, base))).toEqual([]);
  });

  it("checks every ref pushed at once, and nothing for empty stdin", () => {
    const base = commit("a");
    onRemote("main", base);
    const good = commit("b");
    git(["checkout", "-q", "-b", "feat"]);
    const bad = commit("c", OTHER);
    const stdin = line(good, base) + line(bad, ZERO, "refs/heads/feat");
    expect(run(stdin)).toEqual([{ sha: bad, field: "author", email: OTHER }]);
    expect(run("")).toEqual([]);
  });

  it("does not check commits merged in from another remote-tracking ref", () => {
    const base = commit("a");
    onRemote("feat", base);
    git(["checkout", "-q", "-b", "other"]);
    const merged = commit("b", OTHER, OTHER);
    onRemote("main", merged);
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "merge", "other"], {
      GIT_AUTHOR_NAME: "A",
      GIT_AUTHOR_EMAIL: ALLOWED_EMAIL,
      GIT_COMMITTER_NAME: "C",
      GIT_COMMITTER_EMAIL: ALLOWED_EMAIL,
    });
    const head = git(["rev-parse", "HEAD"]);
    const feat = "refs/heads/feat";
    expect(run(line(head, base, feat))).toEqual([]);
    const bad = commit("c", OTHER);
    expect(run(line(bad, base, feat))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("refuses a non-empty row that is not four fields", () => {
    const base = commit("a");
    expect(() => run(`refs/heads/main ${base} refs/heads/main\n`)).toThrow(
      /malformed pre-push line/,
    );
  });

  it("throws when git log fails, for a local SHA this clone does not have", () => {
    const base = commit("a");
    onRemote("main", base);
    expect(() => run(line("2".repeat(40), base))).toThrow(/git log/);
  });

  it("passes commits by a bot's and GitHub's noreply addresses (#147 A)", () => {
    const base = commit("a");
    onRemote("main", base);
    commit("b", DEPENDABOT, GITHUB);
    const head = commit("c", ALLOWED_EMAIL.toUpperCase(), GITHUB.toUpperCase());
    expect(run(line(head, base))).toEqual([]);
  });

  it("formats each offence with the short hash, field, address, the rule and a fix", () => {
    const text = format([
      { sha: "a".repeat(40), field: "author", email: OTHER },
    ]);
    expect(text).toContain(`aaaaaaaaaaaa author ${OTHER}`);
    expect(text).toContain("an address ending in @users.noreply.github.com");
    expect(text).toContain(`or exactly ${GITHUB}`);
    expect(text).toContain("<you>@users.noreply.github.com");
    expectFixedAdvice(text);
  });

  it("names every offending sha and field, then the same fixed advice", () => {
    const text = format([
      { sha: "a".repeat(40), field: "author", email: OTHER },
      { sha: "a".repeat(40), field: "committer", email: GITHUB.slice(1) },
      { sha: "c".repeat(40), field: "tagger", email: "", tag: "v1" },
    ]);
    const rows = text
      .split("\n")
      .filter((row) => row.startsWith("  ") && !row.includes("git config"));
    expect(rows).toEqual([
      `  aaaaaaaaaaaa author ${OTHER}`,
      `  aaaaaaaaaaaa committer ${GITHUB.slice(1)}`,
      "  cccccccccccc tagger  (tag v1)",
    ]);
    expectFixedAdvice(text);
    const commitsOnly = format([
      { sha: "a".repeat(40), field: "committer", email: OTHER },
    ]);
    expect(commitsOnly.slice(commitsOnly.indexOf("\n\n"))).toBe(
      text.slice(text.indexOf("\n\n")),
    );
  });

  it("passes a clean SSH-signed commit when log.showSignature is set", () => {
    const base = commit("a");
    onRemote("main", base);
    const key = join(dir, ".git", "signing-key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    const pub = readFileSync(`${key}.pub`, "utf8").trim();
    const signers = join(dir, ".git", "allowed-signers");
    writeFileSync(signers, `${ALLOWED_EMAIL} namespaces="git" ${pub}\n`);
    git(["config", "gpg.format", "ssh"]);
    git(["config", "user.signingkey", key]);
    git(["config", "gpg.ssh.allowedSignersFile", signers]);
    git(["config", "log.showSignature", "true"]);
    git(["config", "commit.gpgSign", "true"]);
    const head = commit("b");
    // The commit is signed and verifies; the config makes plain git log print
    // the signature next to every formatted record.
    expect(
      git(["log", "-1", "--no-show-signature", "--format=%G?", head]),
    ).toBe("G");
    expect(git(["log", "-1", "--format=%H", head])).not.toBe(head);
    expect(run(line(head, base))).toEqual([]);
  });

  it("parses ref names with a no-break space or a reflog expression", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER);
    const nbsp = "refs/heads/fix email";
    expect(run(line(bad, ZERO, nbsp))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
    const reflog = `HEAD@{1 day ago} ${bad} refs/heads/main ${base}\n`;
    expect(run(reflog)).toEqual([{ sha: bad, field: "author", email: OTHER }]);
    expect(() => run(`HEAD@{1 day ago} ${bad} refs/heads/main\n`)).toThrow(
      /malformed pre-push line/,
    );
  });

  it("parses a local ref holding U+2028, U+2029, U+00A0 and spaces", () => {
    const base = commit("a");
    onRemote("main", base);
    const head = commit("b");
    const ref = "refs/heads/a b c d e f";
    expect(run(`${ref} ${head} refs/heads/main ${base}\n`)).toEqual([]);
    const bad = commit("c", OTHER);
    expect(run(`${ref} ${bad} refs/heads/main ${base}\n`)).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
    expect(() => run(`${ref} ${head}\n`)).toThrow(/malformed pre-push line/);
    expect(() => run(`${head} ${base}\n`)).toThrow(/malformed pre-push line/);
  });

  // Decision #154 A: NUL-framed git log, so no byte inside an address can
  // shift the fields; Git cannot store a NUL in an address.
  it("reads the committer even when the author address holds U+001F", () => {
    const base = commit("a");
    onRemote("main", base);
    const author = "a@users.noreply.github.com\x1fb@users.noreply.github.com";
    const bad = commit("b", author, OTHER);
    expect(git(["log", "-1", "--format=%ae", bad])).toBe(author);
    // The author address is not well formed, so it is refused too.
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "author", email: author },
      { sha: bad, field: "committer", email: OTHER },
    ]);
  });

  it("refuses an author address with an interior space", () => {
    const base = commit("a");
    onRemote("main", base);
    const author = "me@gmail.com x@users.noreply.github.com";
    const bad = commit("b", author);
    expect(git(["log", "-1", "--format=%ae", bad])).toBe(author);
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "author", email: author },
    ]);
  });

  it("refuses a tagger address with an interior space", () => {
    const base = commit("a");
    onRemote("main", base);
    const tagger = "me@gmail.com x@users.noreply.github.com";
    const v1 = tag("v1", base, tagger);
    expect(run(line(v1, ZERO, "refs/tags/v1"))).toEqual([
      { sha: v1, field: "tagger", email: tagger, tag: "v1" },
    ]);
  });

  it("reads UTF-8 whatever i18n.logOutputEncoding says", () => {
    const base = commit("a");
    onRemote("main", base);
    git(["config", "i18n.logOutputEncoding", "UTF-16"]);
    const head = commit("b");
    expect(run(line(head, base))).toEqual([]);
    const bad = commit("c", OTHER);
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("passes a large clean history, beyond the default output buffer", () => {
    // Both of the check's git reads must pass spawnSync's 1 MiB (1,048,576
    // bytes) default buffer. `git log -z --format=%H` prints 41 bytes per
    // SHA-1 commit (the sha and a NUL), so it needs more than 25,575 commits:
    // 26,000 print 1,066,000 bytes. `git cat-file --batch` prints each raw
    // commit with its header line, about 280 bytes each, so it passes the
    // default far sooner. fast-import writes them in one process, without
    // compressing them, and only the hook's own Bun process checks them:
    // with compression and a second check in this process, the test took 5.5
    // to 6.3 s in the weekly flake hunt, over Vitest's 5 s (step 189).
    const count = 26_000;
    const ident = `A <${ALLOWED_EMAIL}> 1767225600 +0000`;
    const stream = Array.from({ length: count }, (_, i) =>
      [
        "commit refs/heads/main",
        `committer ${ident}`,
        "data 1",
        `${i % 10}`,
        "",
      ].join("\n"),
    ).join("");
    execFileSync(
      "git",
      ["-c", "pack.compression=0", "fast-import", "--quiet"],
      { cwd: dir, env, input: stream },
    );
    const head = git(["rev-parse", "refs/heads/main"]);
    const result = script(line(head, ZERO));
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("exits 1 naming the commit as a Bun script, and 0 when clean", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER);
    const refused = spawnSync("bun", [SCRIPT], {
      cwd: dir,
      env,
      input: line(bad, base),
      encoding: "utf8",
      // Only ends a hung child; no assertion depends on it. Below the test's
      // 5 s, since Vitest's timer cannot interrupt a synchronous spawnSync.
      timeout: 4_000,
    });
    expect(refused.error).toBeUndefined();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${bad.slice(0, 12)} author ${OTHER}`);
    expectFixedAdvice(refused.stderr.trimEnd());

    const passed = spawnSync("bun", [SCRIPT], {
      cwd: dir,
      env,
      input: line(base, base),
      encoding: "utf8",
      timeout: 4_000,
    });
    expect(passed.error).toBeUndefined();
    expect(passed.status).toBe(0);
  });

  // Decision #153 A: an annotated tag's tagger is checked with the same rule.
  it("refuses a new annotated tag by another tagger on a pushed commit (#153 A)", () => {
    const base = commit("a");
    onRemote("main", base);
    const v1 = tag("v1", base, OTHER);
    expect(run(line(v1, ZERO, "refs/tags/v1"))).toEqual([
      { sha: v1, field: "tagger", email: OTHER, tag: "v1" },
    ]);
  });

  it("passes the same annotated tag by an allowed tagger", () => {
    const base = commit("a");
    onRemote("main", base);
    const v1 = tag("v1", base, ALLOWED_EMAIL.toUpperCase());
    expect(run(line(v1, ZERO, "refs/tags/v1"))).toEqual([]);
  });

  it("checks a lightweight tag as the commits it names, as before", () => {
    const base = commit("a");
    onRemote("main", base);
    git(["tag", "light", base]);
    expect(run(line(base, ZERO, "refs/tags/light"))).toEqual([]);
    const bad = commit("b", OTHER);
    git(["tag", "light2", bad]);
    expect(run(line(bad, ZERO, "refs/tags/light2"))).toEqual([
      { sha: bad, field: "author", email: OTHER },
    ]);
  });

  it("checks each level of a nested tag, and the commits under it", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER);
    const inner = tag("inner", bad, "third@example.com");
    const outer = tag("outer", inner, OTHER);
    expect(run(line(outer, ZERO, "refs/tags/outer"))).toEqual([
      { sha: outer, field: "tagger", email: OTHER, tag: "outer" },
      { sha: inner, field: "tagger", email: "third@example.com", tag: "inner" },
      { sha: bad, field: "author", email: OTHER },
    ]);
    const clean = tag("clean", tag("cleaninner", base));
    expect(run(line(clean, ZERO, "refs/tags/clean"))).toEqual([]);
  });

  it("ignores replace refs: a refused commit stays refused after git replace", () => {
    const base = commit("a");
    onRemote("main", base);
    const bad = commit("b", OTHER, OTHER);
    const v1 = tag("v1", base, OTHER);
    const before = run(line(bad, base));
    expect(before).toEqual([
      { sha: bad, field: "author", email: OTHER },
      { sha: bad, field: "committer", email: OTHER },
    ]);
    // What `git replace --edit` does, without an editor: a copy of each object
    // with the allowed address, recorded as its replacement.
    for (const [sha, type] of [
      [bad, "commit"],
      [v1, "tag"],
    ] as const) {
      const raw = git(["cat-file", type, sha]).replaceAll(OTHER, ALLOWED_EMAIL);
      const copy = execFileSync(
        "git",
        ["hash-object", "-t", type, "-w", "--stdin"],
        { cwd: dir, env, input: `${raw}\n`, encoding: "utf8" },
      ).trim();
      git(["replace", sha, copy]);
    }
    expect(git(["log", "-1", "--format=%ae %ce", bad])).toBe(
      `${ALLOWED_EMAIL} ${ALLOWED_EMAIL}`,
    );
    expect(run(line(bad, base))).toEqual(before);
    expect(run(line(v1, ZERO, "refs/tags/v1"))).toEqual([
      { sha: v1, field: "tagger", email: OTHER, tag: "v1" },
    ]);
  });

  it("gives a refused tag the fixed advice, and no rebase or tag command", () => {
    const text = format([
      { sha: "b".repeat(40), field: "tagger", email: OTHER, tag: "v1" },
    ]);
    expect(text).toContain(`bbbbbbbbbbbb tagger ${OTHER} (tag v1)`);
    expect(text).toContain("tagger");
    expectFixedAdvice(text);
    expect(text).toContain(
      "Never rewrite a commit or tag that is already pushed",
    );
    expect(text).not.toContain("git rebase");
  });

  /** Writes `raw` as a loose object of `type` without git's checks; returns its SHA. */
  function literally(type: "commit" | "tag", raw: string | Buffer): string {
    return execFileSync(
      "git",
      ["hash-object", "-t", type, "-w", "--literally", "--stdin"],
      { cwd: dir, env, input: raw, encoding: "utf8" },
    ).trim();
  }

  /** Makes a throwaway SSH key in the test's repository and signs with it. */
  function sshSigning(): void {
    const key = join(dir, ".git", "signing-key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    git(["config", "gpg.format", "ssh"]);
    git(["config", "user.signingkey", key]);
  }

  // Security lane run 3 and decision #155 A: the identities are read from each
  // outgoing commit's raw header, so the bytes checked are the bytes pushed.
  it("reads the stored address of an ISO-2022-JP commit, not a re-encoded one (S3.1)", () => {
    const base = commit("a");
    onRemote("main", base);
    const email = "a\x1b$Bme@gmail.com\x1b(Bx@users.noreply.github.com";
    git(
      [
        "-c",
        "i18n.commitEncoding=ISO-2022-JP",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "bad",
      ],
      {
        GIT_AUTHOR_NAME: "A",
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: "C",
        GIT_COMMITTER_EMAIL: email,
      },
    );
    const bad = git(["rev-parse", "HEAD"]);
    expect(git(["cat-file", "commit", bad])).toContain("encoding ISO-2022-JP");
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "author", email },
      { sha: bad, field: "committer", email },
    ]);
  });

  it("refuses a commit whose header is not UTF-8, without printing its bytes", () => {
    const base = commit("a");
    onRemote("main", base);
    const tree = git(["rev-parse", `${base}^{tree}`]);
    const ident = `<${ALLOWED_EMAIL}> 1767225600 +0000`;
    const raw = Buffer.concat([
      Buffer.from(`tree ${tree}\nparent ${base}\nauthor Ren`),
      Buffer.from([0xe9]),
      Buffer.from(` ${ident}\ncommitter C ${ident}\n\nlatin-1\n`),
    ]);
    const bad = literally("commit", raw);
    const offences = run(line(bad, base));
    expect(offences).toEqual([{ sha: bad, field: "header", email: "" }]);
    const text = format(offences);
    expect(text).toContain(`${bad.slice(0, 12)} header (not valid UTF-8)`);
    expect(text).not.toContain("�");
  });

  it("refuses a merged signed tag's tagger in the mergetag header (S3.2, #155 A)", () => {
    const base = commit("a");
    onRemote("main", base);
    sshSigning();
    git(["checkout", "-q", "-b", "side"]);
    const side = commit("b");
    const signed = (name: string, tagger: string) =>
      git(["tag", "-s", "-m", name, name, side], {
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: tagger,
      });
    signed("st", OTHER);
    signed("clean", ALLOWED_EMAIL);
    git(["checkout", "-q", "main"]);
    const merge = (name: string) => {
      git(["merge", "-q", "--no-ff", "-m", `merge ${name}`, name], {
        GIT_AUTHOR_NAME: "A",
        GIT_AUTHOR_EMAIL: ALLOWED_EMAIL,
        GIT_COMMITTER_NAME: "C",
        GIT_COMMITTER_EMAIL: ALLOWED_EMAIL,
      });
      return git(["rev-parse", "HEAD"]);
    };
    const bad = merge("st");
    expect(git(["cat-file", "commit", bad])).toContain(
      `\n tagger T <${OTHER}>`,
    );
    expect(run(line(bad, base))).toEqual([
      { sha: bad, field: "merged tagger", email: OTHER, tag: "st" },
    ]);
    git(["reset", "-q", "--hard", base]);
    const good = merge("clean");
    expect(git(["cat-file", "commit", good])).toContain("\nmergetag object ");
    expect(run(line(good, base))).toEqual([]);
  });

  it("checks every tagger line of a tag object, the first one included (S3.3)", () => {
    const base = commit("a");
    onRemote("main", base);
    const tagObject = (first: string, second: string) =>
      literally(
        "tag",
        [
          `object ${base}`,
          "type commit",
          "tag v1",
          `tagger n <${first}> 1 +0000`,
          `tagger n <${second}> 1 +0000`,
          "",
          "msg",
          "",
        ].join("\n"),
      );
    const firstBad = tagObject(OTHER, ALLOWED_EMAIL);
    expect(run(line(firstBad, ZERO, "refs/tags/v1"))).toEqual([
      { sha: firstBad, field: "tagger", email: OTHER, tag: "v1" },
    ]);
    const secondBad = tagObject(ALLOWED_EMAIL, OTHER);
    expect(run(line(secondBad, ZERO, "refs/tags/v1"))).toEqual([
      { sha: secondBad, field: "tagger", email: OTHER, tag: "v1" },
    ]);
  });

  it("names a tag object's first tag line, as git does (S3.3)", () => {
    const base = commit("a");
    onRemote("main", base);
    const v1 = literally(
      "tag",
      `object ${base}\ntype commit\ntag v1\ntag v2\ntagger n <${OTHER}> 1 +0000\n\nmsg\n`,
    );
    expect(run(line(v1, ZERO, "refs/tags/v1"))).toEqual([
      { sha: v1, field: "tagger", email: OTHER, tag: "v1" },
    ]);
  });

  // Neon lane, finding 1: the two tag refusals that no other test reaches.
  it("refuses a pushed tag object with no tagger line (S2.1)", () => {
    const base = commit("a");
    onRemote("main", base);
    const bare = literally(
      "tag",
      `object ${base}\ntype commit\ntag v1\n\nmsg\n`,
    );
    expect(run(line(bare, ZERO, "refs/tags/v1"))).toEqual([
      { sha: bare, field: "tagger", email: "", tag: "v1" },
    ]);
  });

  it("refuses a pushed tag whose header is not UTF-8", () => {
    const base = commit("a");
    onRemote("main", base);
    const raw = Buffer.concat([
      Buffer.from(`object ${base}\ntype commit\ntag v1\ntagger Ren`),
      Buffer.from([0xe9]),
      Buffer.from(` <${ALLOWED_EMAIL}> 1 +0000\n\nmsg\n`),
    ]);
    const bad = literally("tag", raw);
    expect(run(line(bad, ZERO, "refs/tags/v1"))).toEqual([
      { sha: bad, field: "header", email: "" },
    ]);
  });

  it("prints addresses and tag names with control characters escaped (S3.4)", () => {
    const base = commit("a");
    onRemote("main", base);
    const email = "me\x1b[2K\x1b[1A@gmail.com";
    const bad = commit("b", email);
    const result = script(line(bad, base));
    expect(result.status).toBe(1);
    expect(
      [...result.stderr].filter((c) => c !== "\n" && c.charCodeAt(0) < 0x20),
    ).toEqual([]);
    expect(result.stderr).toContain(
      `${bad.slice(0, 12)} author me\\u{1b}[2K\\u{1b}[1A@gmail.com`,
    );
    const text = format([
      {
        sha: "d".repeat(40),
        field: "tagger",
        email: "x\u009b\x7f@gmail.com",
        tag: "a\x1b]0;TITLE\x07b",
      },
    ]);
    expect(text).toContain(
      "dddddddddddd tagger x\\u{9b}\\u{7f}@gmail.com (tag a\\u{1b}]0;TITLE\\u{7}b)",
    );
  });

  /** Runs the script as a Bun script with `stdin`. */
  function script(stdin: string) {
    const result = spawnSync("bun", [SCRIPT], {
      cwd: dir,
      env,
      input: stdin,
      encoding: "utf8",
      // Only ends a hung child; no assertion depends on it.
      timeout: 4_000,
    });
    expect(result.error).toBeUndefined();
    return result;
  }

  it("exits 0 and says nothing was checked for empty pre-push input", () => {
    const result = script("\n");
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("no pre-push input; nothing checked");
  });

  it("exits 1 naming a refused tag's tagger as a Bun script", () => {
    const base = commit("a");
    onRemote("main", base);
    const v1 = tag("v1", base, OTHER);
    const result = script(line(v1, ZERO, "refs/tags/v1"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${v1.slice(0, 12)} tagger ${OTHER} (tag v1)`,
    );
    expectFixedAdvice(result.stderr.trimEnd());
  });

  it("exits 1 for a malformed row and for an unknown local SHA", () => {
    const base = commit("a");
    onRemote("main", base);
    const malformed = script(`refs/heads/main ${base}\n`);
    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toContain("malformed pre-push line");
    const unknown = script(line("2".repeat(40), base));
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("git log");
  });
});

// User decision #147 A: any GitHub noreply address, or GitHub's own address,
// matched exactly and case-insensitively; every lookalike is refused.
describe("isAllowed", () => {
  it.each([
    ALLOWED_EMAIL,
    DEPENDABOT,
    GITHUB,
    ALLOWED_EMAIL.toUpperCase(),
    "Anishbenji@Users.NoReply.GitHub.com",
    DEPENDABOT.toUpperCase(),
    GITHUB.toUpperCase(),
    "NoReply@GitHub.com",
  ])("allows %j", (email) => {
    expect(isAllowed(email)).toBe(true);
  });

  it.each([
    "x@users.noreply.github.com.evil",
    "users.noreply.github.com",
    "x@xusers.noreply.github.com",
    "x@users-noreply.github.com",
    "noreply@github.com.evil",
    "x@noreply.github.com",
    "",
    "someone@gmail.com",
    OTHER,
    "me@gmail.com x@users.noreply.github.com",
    "a@users.noreply.github.com\x1fb@users.noreply.github.com",
    "me@gmail.com\tx@users.noreply.github.com",
    "<me@gmail.com>x@users.noreply.github.com",
    "a@b@users.noreply.github.com",
    "x@users.noreply.github.com\n",
    "x\x7f@users.noreply.github.com",
    "a\u009Bb@users.noreply.github.com",
  ])("refuses %j", (email) => {
    expect(isAllowed(email)).toBe(false);
  });
});

/**
 * The Lefthook config at `<cwd>/lefthook.yml` as Lefthook reads it, dumped
 * as JSON in `cwd`. LEFTHOOK_CONFIG names that file, so a developer's
 * lefthook-local.yml elsewhere is never merged in.
 */
function dumpConfig(cwd: string) {
  const lefthook = join(ROOT, "node_modules", ".bin", "lefthook");
  return JSON.parse(
    execFileSync(lefthook, ["dump", "--format", "json"], {
      cwd,
      env: { ...env, LEFTHOOK_CONFIG: join(cwd, "lefthook.yml") },
      encoding: "utf8",
    }),
  );
}

/**
 * The tracked `lefthook.yml` as Lefthook reads it, dumped in the throwaway
 * repository: a developer's lefthook-local.yml in the checkout would
 * otherwise be merged in.
 */
function lefthookDump() {
  copyFileSync(join(ROOT, "lefthook.yml"), join(dir, "lefthook.yml"));
  return dumpConfig(dir);
}

/**
 * A package runner: Bun's, npm's, pnpm's or Yarn's way to run a package's
 * binary, which can resolve it from PATH, a cache or a registry (step 157,
 * R2-1 to R2-3, S4.1, S7.1). Case-insensitive, any whitespace.
 */
const RUNNER =
  /\b(bunx|bun\s*x|npx|pnpx|pnpm\s+dlx|yarn\s+dlx|npm\s+(?:exec|x))\b/i;

/**
 * A Lefthook job, legacy command or script, or hook, as `lefthook dump`
 * prints it: only the fields that hold something the shell runs.
 */
type Job = {
  run?: unknown;
  files?: unknown;
  script?: unknown;
  runner?: unknown;
  skip?: unknown;
  only?: unknown;
  group?: { jobs?: Job[] };
};
type Hook = Job & {
  jobs?: Job[];
  commands?: Record<string, Job>;
  scripts?: Record<string, Job>;
};

/**
 * The `run` commands of a `skip` or `only` condition: each `{ run }` entry of
 * a list (a lone `{ run }` too, which `lefthook validate` refuses but `dump`
 * prints). `true`, `merge`, `rebase` and `{ ref }` entries run nothing.
 */
function conditionRuns(condition: unknown): string[] {
  return (Array.isArray(condition) ? condition : [condition]).flatMap(
    (entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { run?: unknown }).run === "string"
        ? [(entry as { run: string }).run]
        : [],
  );
}

/**
 * What one job, command, script or hook runs itself, its group aside: `run`,
 * a string `files` command, the `runner` with the script it starts (a script
 * job without a runner runs the script itself), and the `run` of each `skip`
 * and `only` condition. `name` is the script's name for a legacy `scripts:`
 * entry, whose key is the script.
 */
function ownRuns(job: Job, name?: string): string[] {
  const script = typeof job.script === "string" ? job.script : name;
  const launch = [job.runner, script].filter(
    (part): part is string => typeof part === "string",
  );
  return [
    ...(typeof job.run === "string" ? [job.run] : []),
    ...(typeof job.files === "string" ? [job.files] : []),
    ...(launch.length === 0 ? [] : [launch.join(" ")]),
    ...conditionRuns(job.skip),
    ...conditionRuns(job.only),
  ];
}

/** Every executable string of `jobs`, in order, nested groups included. */
function runs(jobs: Job[]): string[] {
  return jobs.flatMap((job) => [
    ...ownRuns(job),
    ...runs(job.group?.jobs ?? []),
  ]);
}

/**
 * Every executable string of every hook in a `lefthook dump` result, as
 * [hook, command] pairs: the hook's own `files`, `skip` and `only`, its
 * jobs, and legacy `commands:` and `scripts:` entries.
 */
function hookCommands(dump: Record<string, unknown>): [string, string][] {
  return Object.entries(dump)
    .filter(
      (entry): entry is [string, Hook] =>
        typeof entry[1] === "object" &&
        entry[1] !== null &&
        !Array.isArray(entry[1]),
    )
    .flatMap(([hook, config]) =>
      [
        ...ownRuns(config),
        ...runs(config.jobs ?? []),
        ...runs(Object.values(config.commands ?? {})),
        ...Object.entries(config.scripts ?? {}).flatMap(([name, script]) =>
          ownRuns(script, name),
        ),
      ].map((command): [string, string] => [hook, command]),
    );
}

/**
 * Every [hook, command] pair the tracked lefthook.yml runs, in dump order.
 * The static test pins the collected list to it exactly, and `runPreCommit`
 * starts Lefthook only when every collected pair is on it (security lane
 * run 8, S8.1).
 */
const APPROVED_HOOK_COMMANDS: readonly (readonly [string, string])[] = [
  ["commit-msg", "./node_modules/.bin/commitlint --edit {1}"],
  ["pre-commit", "gitleaks git --staged --pre-commit --redact"],
  [
    "pre-commit",
    "./node_modules/.bin/biome check --write --no-errors-on-unmatched --files-ignore-unknown=true {staged_files}",
  ],
  ["pre-commit", "bun run typecheck"],
  ["pre-push", "bun ../check-push-email.ts"],
  ["pre-push", "bash scripts/check-ci-stamp.sh"],
  ["pre-push", "bun run typecheck"],
  ["pre-push", "bun run build >/dev/null"],
  ["pre-push", "./node_modules/.bin/biome check ."],
  ["pre-push", "./node_modules/.bin/knip"],
  ["pre-push", "bun run check:integrations"],
  ["pre-push", "bun run fallow"],
  ["pre-push", "bun run fallow:health"],
  ["pre-push", "./node_modules/.bin/vitest run --passWithNoTests"],
];

/** The top-level keys of the tracked lefthook.yml's dump, sorted. */
const DUMP_KEYS = ["commit-msg", "pre-commit", "pre-push", "source_dir"];

/**
 * The keys a hook, job or group may have: those the tracked lefthook.yml
 * uses. Anything else Lefthook reads (`env`, `root`, `files`, `only`,
 * `interactive`, legacy `commands:` and `scripts:`) is refused.
 */
const CONFIG_KEYS = new Set([
  "name",
  "run",
  "script",
  "runner",
  "use_stdin",
  "skip",
  "group",
  "jobs",
  "piped",
  "parallel",
  "stage_fixed",
]);

/**
 * Where a `skip` may stand, and its one allowed value: the CI-stamp
 * condition on the pre-push `checks` job, as tracked. Any other `skip`
 * drops a hook or job without changing a command string, so the exact
 * command list still passes (Codex round 4, R4-3).
 */
const STAMP_SKIP_PATH = "pre-push.jobs[1]";
const STAMP_SKIP = JSON.stringify([{ run: "bash scripts/check-ci-stamp.sh" }]);

/**
 * What a `lefthook dump` result holds outside the tracked lefthook.yml's
 * shape, one entry per problem ([] when none): a top-level key other than
 * the three hooks and `source_dir` (`rc`, `remotes`, another hook), or a
 * key outside CONFIG_KEYS on a hook, job or group at any depth, or a `skip`
 * other than the CI-stamp one at STAMP_SKIP_PATH. The command list alone
 * misses these: a job's `env:` changes what an approved command does without
 * changing its string, `remotes:` runs another repository's hooks (security
 * lane run 8, S8.2), and `skip: true` stops a command from running at all
 * (Codex round 4, R4-3).
 */
function dumpShapeProblems(dump: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const keys = Object.keys(dump).sort();
  if (JSON.stringify(keys) !== JSON.stringify(DUMP_KEYS)) {
    problems.push(`top-level keys ${JSON.stringify(keys)}`);
  }
  const visit = (path: string, node: unknown): void => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) {
      problems.push(`${path} is not an object`);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!CONFIG_KEYS.has(key)) {
        problems.push(`${path}.${key}`);
      } else if (key === "skip") {
        if (path !== STAMP_SKIP_PATH || JSON.stringify(value) !== STAMP_SKIP) {
          problems.push(`${path}.skip`);
        }
      } else if (key === "group") {
        visit(`${path}.group`, value);
      } else if (key === "jobs") {
        if (Array.isArray(value)) {
          for (const [i, job] of value.entries()) {
            visit(`${path}.jobs[${i}]`, job);
          }
        } else {
          problems.push(`${path}.jobs is not a list`);
        }
      }
    }
  };
  for (const hook of DUMP_KEYS) {
    if (hook !== "source_dir" && hook in dump) {
      visit(hook, dump[hook]);
    }
  }
  return problems;
}

/**
 * A tracked file Lefthook would read beside or instead of lefthook.yml: a
 * `lefthook-local.*` anywhere, and at the root or in `.config/` any
 * `lefthook*` or `.lefthook*` other than lefthook.yml itself. The tests
 * dump only the copied lefthook.yml, so such a file would run unchecked on
 * a real hook (security lane run 8, S8.2). Case-insensitive: on a macOS
 * volume, which ignores case by default, Lefthook reads `LEFTHOOK-LOCAL.YML`
 * as `lefthook-local.yml` (Codex round 4, R4-2). The caller still compares
 * the primary file name exactly, so a tracked `LEFTHOOK.YML` is reported.
 */
const LEFTHOOK_OVERRIDE = /(^|\/)lefthook-local\.|^(\.config\/)?\.?lefthook/i;

describe("lefthook.yml pre-push", () => {
  it("runs the check first, as a script job with stdin, under a piped hook", () => {
    const dump = lefthookDump();
    const hook = dump["pre-push"];
    expect(hook.piped).toBe(true);
    expect(hook.parallel).toBeUndefined();
    expect(hook.jobs[0]).toEqual({
      name: "push-email",
      script: "../check-push-email.ts",
      runner: "bun",
      use_stdin: true,
    });
    expect(hook.jobs[1].name).toBe("checks");
    expect(hook.jobs[1].skip).toEqual([
      { run: "bash scripts/check-ci-stamp.sh" },
    ]);
    expect(dump.source_dir).toBe("scripts/");
  });

  it("check-ci-stamp.sh skips only on a clean tree matching a passing stamp", () => {
    const stampScript = join(ROOT, "scripts", "check-ci-stamp.sh");
    const runStamp = () =>
      spawnSync("bash", [stampScript], { cwd: dir, env, encoding: "utf8" });
    const nodeV = spawnSync("node", ["-v"], {
      env,
      encoding: "utf8",
    }).stdout.trim();
    const bunV = spawnSync("bun", ["-v"], {
      env,
      encoding: "utf8",
    }).stdout.trim();

    commit("seed.txt");
    const head = git(["rev-parse", "HEAD"]);
    const stampPath = join(
      dir,
      git(["rev-parse", "--git-dir"]),
      "ci-verified-stamp",
    );

    // Missing stamp -> do not skip.
    expect(runStamp().status).toBe(1);

    // Matching PASS stamp on clean tree -> skip (exit 0).
    writeFileSync(
      stampPath,
      `head=${head}\nbase=${head}\nexit=0\nfinished=2026-12-01T00:00:00Z\nnode=${nodeV}\nbun=${bunV}\n`,
    );
    expect(runStamp().status).toBe(0);

    // Untracked file makes tree dirty -> do not skip.
    writeFileSync(join(dir, "untracked.txt"), "x\n");
    expect(runStamp().status).toBe(1);
    rmSync(join(dir, "untracked.txt"));
    expect(runStamp().status).toBe(0);

    // Non-zero exit stamp -> do not skip.
    writeFileSync(
      stampPath,
      `head=${head}\nbase=${head}\nexit=1\nfinished=2026-12-01T00:00:00Z\nnode=${nodeV}\nbun=${bunV}\n`,
    );
    expect(runStamp().status).toBe(1);

    // Stale HEAD -> do not skip.
    writeFileSync(
      stampPath,
      `head=0000000000000000000000000000000000000000\nbase=${head}\nexit=0\nfinished=2026-12-01T00:00:00Z\nnode=${nodeV}\nbun=${bunV}\n`,
    );
    expect(runStamp().status).toBe(1);
  });
});

// Every hook command that runs a dev tool runs the checkout's own copy,
// `./node_modules/.bin/<bin>`, never through a package runner. Bun's
// resolver differs between releases (Actions pins 1.4.2, where
// `bunx -p @biomejs/biome biome` can run the first `biome` on PATH), and
// bunx also reads its cache, the temp directory, the registry and proxy
// settings; `npx biome` with no local copy fetches an unrelated npm package.
// A direct path does none of that: in a checkout without node_modules the
// command is missing and the hook stops (step 157, Codex round 2, R2-1 to
// R2-3; this replaces the `bunx --no-install` forms of security lane run 1,
// S1.1 and S1.2). The collector reads every string Lefthook executes, at
// every depth: `run`, `files`, a script job's runner and script, and the
// `run` of each `skip` and `only` condition, legacy `commands:` and
// `scripts:` included. The collected list must equal the approved list
// exactly, so any added, changed or extended command fails, whatever its
// shell syntax (`&& "biome" ci .`, `sh -c "biome …"`, `npm x -y biome@latest`;
// Codex round 3, R3-2 and R3-3, security lane run 7, S7.1); a name-matching
// deny-list could not follow the shell's quoting. A package runner anywhere in
// a command fails too, with a message naming it. The commands alone are not
// the whole config: the dump's top-level keys and every hook, job and group
// key must match the tracked file's shape (no `rc`, `remotes`, `env`), and no
// `lefthook-local.*` or other override file may be tracked (security lane
// run 8, S8.2). `scripts/ci.sh` runs Biome the same way.
describe("lefthook.yml tool commands", () => {
  it("runs no command through a package runner", () => {
    const commands = hookCommands(lefthookDump()).map(([, run]) => run);
    expect(commands.length).toBeGreaterThan(5);
    expect(commands.filter((run) => RUNNER.test(run))).toEqual([]);
  });

  it.each([
    "bunx biome check .",
    "FOO=1 bun  x knip",
    "npx biome check .",
    "pnpx knip",
    "pnpm dlx knip",
    "yarn  dlx vitest run",
    "NPM EXEC commitlint --edit {1}",
    "npm x -y biome@latest check .",
  ])("treats %j as a package runner", (run) => {
    expect(RUNNER.test(run)).toBe(true);
  });

  it.each([
    "./node_modules/.bin/biome check .",
    "bun run typecheck",
    "bash scripts/check-ci-stamp.sh",
    "bun ../check-push-email.ts",
  ])("does not treat %j as a package runner", (run) => {
    expect(RUNNER.test(run)).toBe(false);
  });

  it("runs exactly the approved commands, conditions and script jobs included", () => {
    expect(hookCommands(lefthookDump())).toEqual(APPROVED_HOOK_COMMANDS);
  });

  it("uses only the approved keys, and no override file is tracked", () => {
    expect(dumpShapeProblems(lefthookDump())).toEqual([]);
    const tracked = execFileSync("git", ["ls-files", "-z"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(tracked).toContain("lefthook.yml");
    expect(
      tracked.filter(
        (path) => path !== "lefthook.yml" && LEFTHOOK_OVERRIDE.test(path),
      ),
    ).toEqual([]);
  });

  it.each([
    "lefthook-local.yml",
    "lefthook-local.yaml",
    "packages/x/lefthook-local.toml",
    ".lefthook.yml",
    ".lefthook-local.json",
    ".lefthook/pre-commit/x.sh",
    ".config/lefthook.yml",
    ".config/lefthook-local.yml",
    "lefthook.toml",
    // macOS volumes are case-insensitive by default, so Lefthook loads these
    // as the lower-case names (Codex round 4, R4-2).
    "LEFTHOOK-LOCAL.YML",
    "Lefthook-Local.yml",
    "LEFTHOOK.TOML",
    ".Config/lefthook.yml",
  ])("treats %j as a Lefthook override file", (path) => {
    expect(LEFTHOOK_OVERRIDE.test(path)).toBe(true);
  });

  it.each([
    "docs/lefthook.md",
    "scripts/lefthook-notes.ts",
    ".config/other.yml",
  ])("does not treat %j as a Lefthook override file", (path) => {
    expect(LEFTHOOK_OVERRIDE.test(path)).toBe(false);
  });

  // Each config is the tracked lefthook.yml with one addition, dumped by the
  // real Lefthook, so the shape check sees Lefthook's own field names.
  it.each([
    [
      "a top-level rc",
      (tracked: string) => `${tracked}\nrc: ./rc.sh\n`,
      [
        'top-level keys ["commit-msg","pre-commit","pre-push","rc","source_dir"]',
      ],
    ],
    [
      "top-level remotes",
      (tracked: string) =>
        `${tracked}\nremotes:\n  - git_url: file:///nowhere\n    ref: main\n    configs:\n      - lefthook.yml\n`,
      [
        'top-level keys ["commit-msg","pre-commit","pre-push","remotes","source_dir"]',
      ],
    ],
    [
      "a top-level extends",
      (tracked: string) => {
        writeFileSync(
          join(dir, "extra.yml"),
          "pre-push:\n  jobs:\n    - name: extra\n      run: ./node_modules/.bin/knip\n",
        );
        return `${tracked}\nextends:\n  - ${join(dir, "extra.yml")}\n`;
      },
      [
        'top-level keys ["commit-msg","extends","pre-commit","pre-push","source_dir"]',
      ],
    ],
    [
      "another hook",
      (tracked: string) =>
        `${tracked}\npost-checkout:\n  jobs:\n    - run: ./node_modules/.bin/knip\n`,
      [
        'top-level keys ["commit-msg","post-checkout","pre-commit","pre-push","source_dir"]',
      ],
    ],
    [
      "a job's env",
      (tracked: string) =>
        tracked.replace(
          "      use_stdin: true\n",
          "      use_stdin: true\n      env:\n        PATH: /tmp\n",
        ),
      ["pre-push.jobs[0].env"],
    ],
    [
      "a nested group job's root",
      (tracked: string) =>
        tracked.replace(
          "                  run: ./node_modules/.bin/knip\n",
          "                  run: ./node_modules/.bin/knip\n                  root: packages/\n",
        ),
      ["pre-push.jobs[1].group.jobs[1].group.jobs[2].root"],
    ],
    [
      "a hook's files",
      (tracked: string) =>
        tracked.replace(
          "pre-commit:\n  parallel: true\n",
          "pre-commit:\n  parallel: true\n  files: git ls-files\n",
        ),
      ["pre-commit.files"],
    ],
    // `skip` drops a job without changing a command string, so the only one
    // allowed is the CI-stamp condition on the pre-push `checks` job, exactly
    // as tracked (Codex round 4, R4-3).
    [
      "a skipped pre-push Vitest job",
      (tracked: string) =>
        tracked.replace(
          "            run: ./node_modules/.bin/vitest run --passWithNoTests\n",
          "            run: ./node_modules/.bin/vitest run --passWithNoTests\n            skip: true\n",
        ),
      ["pre-push.jobs[1].group.jobs[4].skip"],
    ],
    [
      "a skipped pre-push hook",
      (tracked: string) =>
        tracked.replace(
          "pre-push:\n  piped: true\n",
          "pre-push:\n  piped: true\n  skip: true\n",
        ),
      ["pre-push.skip"],
    ],
    [
      "a checks job skipped always",
      (tracked: string) =>
        tracked.replace(
          "      skip:\n        - run: bash scripts/check-ci-stamp.sh\n",
          "      skip: true\n",
        ),
      ["pre-push.jobs[1].skip"],
    ],
    [
      "a checks job skipped on another command",
      (tracked: string) =>
        tracked.replace(
          "        - run: bash scripts/check-ci-stamp.sh\n",
          '        - run: "true"\n',
        ),
      ["pre-push.jobs[1].skip"],
    ],
    [
      "a checks job skipped on merges too",
      (tracked: string) =>
        tracked.replace(
          "        - run: bash scripts/check-ci-stamp.sh\n",
          "        - run: bash scripts/check-ci-stamp.sh\n        - merge\n",
        ),
      ["pre-push.jobs[1].skip"],
    ],
    [
      "the CI-stamp skip on another job",
      (tracked: string) =>
        tracked.replace(
          "            run: ./node_modules/.bin/vitest run --passWithNoTests\n",
          "            run: ./node_modules/.bin/vitest run --passWithNoTests\n            skip:\n              - run: bash scripts/check-ci-stamp.sh\n",
        ),
      ["pre-push.jobs[1].group.jobs[4].skip"],
    ],
    [
      "a skipped pre-commit Biome job",
      (tracked: string) =>
        tracked.replace(
          "            stage_fixed: true\n",
          "            stage_fixed: true\n            skip: true\n",
        ),
      ["pre-commit.jobs[1].group.jobs[0].skip"],
    ],
  ])("refuses %s", (_, edit, problems) => {
    const tracked = readFileSync(join(ROOT, "lefthook.yml"), "utf8");
    const edited = edit(tracked);
    expect(edited).not.toBe(tracked);
    writeFileSync(join(dir, "lefthook.yml"), edited);
    expect(dumpShapeProblems(dumpConfig(dir))).toEqual(problems);
  });

  it("refuses a hook, job or jobs list of the wrong type, and an empty dump", () => {
    expect(
      dumpShapeProblems({
        "commit-msg": "x",
        "pre-commit": { jobs: {} },
        "pre-push": { jobs: [null, { group: [] }] },
        source_dir: "scripts/",
      }),
    ).toEqual([
      "commit-msg is not an object",
      "pre-commit.jobs is not a list",
      "pre-push.jobs[0] is not an object",
      "pre-push.jobs[1].group is not an object",
    ]);
    expect(dumpShapeProblems({})).toEqual(["top-level keys []"]);
  });

  it("collects a nested job's skip condition", () => {
    const commands = runs([
      {
        group: {
          jobs: [
            {
              run: "./node_modules/.bin/knip",
              skip: [{ run: "bunx knip --version" }],
            },
          ],
        },
      },
    ]);
    expect(commands).toEqual([
      "./node_modules/.bin/knip",
      "bunx knip --version",
    ]);
    expect(commands.filter((run) => RUNNER.test(run))).toEqual([
      "bunx knip --version",
    ]);
  });

  it("collects a nested job's only condition, and skips conditions that run nothing", () => {
    const commands = runs([
      {
        group: {
          jobs: [
            {
              run: "./node_modules/.bin/vitest run",
              skip: true,
              only: ["merge", { ref: "main" }, { run: "npx vitest --version" }],
            },
          ],
        },
      },
    ]);
    expect(commands).toEqual([
      "./node_modules/.bin/vitest run",
      "npx vitest --version",
    ]);
  });

  // A config Lefthook 2.2.2 dumps with every executable field this collector
  // reads, so the field names and shapes are Lefthook's, not assumed.
  it("collects every executable field of a real dump, at hook, job and group depth", () => {
    writeFileSync(
      join(dir, "lefthook.yml"),
      [
        "pre-commit:",
        "  files: hook-files",
        "  skip:",
        "    - merge",
        "    - run: hook-skip",
        "  only:",
        "    - run: hook-only",
        "  jobs:",
        "    - name: job",
        "      run: job-run",
        "      files: job-files",
        "      only:",
        "        - ref: main",
        "        - run: job-only",
        "    - name: script",
        "      script: job-script.sh",
        "      runner: job-runner",
        "    - group:",
        "        jobs:",
        "          - run: nested-run",
        "            skip:",
        "              - run: nested-skip",
        "  commands:",
        "    legacy:",
        "      run: legacy-run",
        "      files: legacy-files",
        "      skip:",
        "        - run: legacy-skip",
        "  scripts:",
        '    "legacy.sh":',
        "      runner: legacy-runner",
        "      only:",
        "        - run: legacy-only",
        "source_dir: scripts/",
        "",
      ].join("\n"),
    );
    expect(hookCommands(dumpConfig(dir))).toEqual(
      [
        "hook-files",
        "hook-skip",
        "hook-only",
        "job-run",
        "job-files",
        "job-only",
        "job-runner job-script.sh",
        "nested-run",
        "nested-skip",
        "legacy-run",
        "legacy-files",
        "legacy-skip",
        "legacy-runner legacy.sh",
        "legacy-only",
      ].map((run) => ["pre-commit", run]),
    );
  });

  it("runs Biome in scripts/ci.sh from ./node_modules/.bin", () => {
    const lines = readFileSync(join(ROOT, "scripts", "ci.sh"), "utf8")
      .split("\n")
      // Trimmed: the gate's commands sit indented inside its phase functions.
      .map((line) => line.trim())
      .filter((line) => /\bbiome\b/.test(line) && !line.startsWith("#"));
    expect(lines).toEqual(["./node_modules/.bin/biome ci ."]);
  });
});

describe("lefthook.yml pre-commit", () => {
  // Lefthook 2.2.2 skips a pre-commit run job only when nothing is staged,
  // deleted files included (StagedFilesWithDeleted), unless the job has a
  // file template, `files` or a filter: the type check must have none, so a
  // commit that only deletes a still-imported module is type-checked too
  // (step 156, Neon lane 2).
  it("runs gitleaks beside Biome then the type check, a plain run job, in a piped group", () => {
    const hook = lefthookDump()["pre-commit"];
    expect(hook.parallel).toBe(true);
    expect(hook.jobs.map((job: { name: string }) => job.name)).toEqual([
      "gitleaks",
      "fixed",
    ]);
    const group = hook.jobs[1].group;
    expect(group.piped).toBe(true);
    expect(group.parallel).toBeUndefined();
    expect(group.jobs.map((job: { name: string }) => job.name)).toEqual([
      "biome",
      "typecheck",
    ]);
    expect(group.jobs[0].stage_fixed).toBe(true);
    expect(group.jobs[1]).toEqual({
      name: "typecheck",
      run: "bun run typecheck",
    });
  });

  // The runtime tests below run the hook's `fixed` group (Biome, then the
  // type check, piped) in the throwaway repository, one case for each path a
  // commit can take through it (step 156, Codex rounds 3 and 4; the paths are
  // listed in docs/reviews/step-156.md). The tracked lefthook.yml and
  // biome.json are copied in; Biome is the repository's own, reached through
  // a recording wrapper at the throwaway repository's node_modules/.bin/biome,
  // which the hook runs as `./node_modules/.bin/biome` (step 157): the wrapper
  // appends its arguments to biome.log, then runs the repository's Biome;
  // `typecheck` is a stub script that appends "ran" and, when there is one,
  // the working-tree a.ts to ran.log, then exits with `code`. No real tsc, no
  // gitleaks. When the group is skipped, Lefthook 2.2.2 exits 1 for
  // `--job fixed` too, so the marker, not the status alone, tells a skipped
  // type check from a failed one; biome.log tells whether Biome ran.
  const LEFTHOOK = join(ROOT, "node_modules", ".bin", "lefthook");
  const BIOME = join(ROOT, "node_modules", "@biomejs", "biome", "bin", "biome");
  /** What the hook's `./node_modules/.bin/biome` runs in the throwaway repository. */
  const repoBiome = () => join(dir, "node_modules", ".bin", "biome");

  /**
   * The recording Biome wrapper's text: it appends each argument, one per
   * line, to `logPath`, then runs `biome` with the same arguments.
   */
  const biomeWrapper = (logPath: string, biome: string) =>
    `#!/bin/sh\nprintf '%s\\n' "$@" >> ${shQuote(logPath)}\nexec ${shQuote(biome)} "$@"\n`;

  function hookRepo(code: 0 | 1): void {
    const bun = spawnSync("bun", ["--version"], { env, encoding: "utf8" });
    if (bun.error !== undefined || bun.status !== 0) {
      throw new Error(
        "bun must be on PATH: the pre-commit type check runs `bun run typecheck`",
      );
    }
    // The throwaway repository has no node_modules of its own, so only the
    // wrapper below runs the repository's Biome; without that Biome every case
    // fails on a missing binary instead of on what it checks (security lane 4,
    // S4.1; step 157).
    if (!existsSync(BIOME)) {
      throw new Error(
        `the repository's Biome must be installed at ${BIOME}: the test repository's node_modules/.bin/biome runs it (run \`bun install --frozen-lockfile\`)`,
      );
    }
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(repoBiome(), biomeWrapper(join(dir, "biome.log"), BIOME), {
      mode: 0o755,
    });
    copyFileSync(join(ROOT, "lefthook.yml"), join(dir, "lefthook.yml"));
    copyFileSync(join(ROOT, "biome.json"), join(dir, "biome.json"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        private: true,
        scripts: {
          typecheck: `echo ran >> ran.log && { test ! -f a.ts || cat a.ts >> ran.log; } && exit ${code}`,
        },
      }),
    );
  }

  /**
   * Runs Lefthook's pre-commit hook on the throwaway repository's
   * lefthook.yml, after checking it, so a regressed hook stops the test
   * before anything runs (R3-1): every command must be on
   * APPROVED_HOOK_COMMANDS (a package runner is named first, for a clearer
   * message; S8.1), and the dump must have the tracked file's shape (S8.2).
   */
  function runPreCommit(args: string[], path: string[] = []) {
    const dump = dumpConfig(dir);
    const commands = hookCommands(dump);
    const runners = commands.filter(([, run]) => RUNNER.test(run));
    if (runners.length > 0) {
      throw new Error(
        `the copied lefthook.yml runs a package runner, so Lefthook is not started: ${JSON.stringify(runners)}`,
      );
    }
    const approved = new Set(
      APPROVED_HOOK_COMMANDS.map((pair) => JSON.stringify(pair)),
    );
    const unapproved = commands.filter(
      (pair) => !approved.has(JSON.stringify(pair)),
    );
    if (unapproved.length > 0) {
      throw new Error(
        `the copied lefthook.yml runs commands not on the approved list, so Lefthook is not started: ${JSON.stringify(unapproved)}`,
      );
    }
    const problems = dumpShapeProblems(dump);
    if (problems.length > 0) {
      throw new Error(
        `the copied lefthook.yml has keys outside the approved shape, so Lefthook is not started: ${JSON.stringify(problems)}`,
      );
    }
    return spawnSync(LEFTHOOK, ["run", "pre-commit", ...args], {
      cwd: dir,
      env: {
        ...env,
        LEFTHOOK_CONFIG: join(dir, "lefthook.yml"),
        PATH: [...path, env.PATH ?? ""].join(delimiter),
      },
      encoding: "utf8",
    });
  }

  const runFixed = () => runPreCommit(["--job", "fixed"]);

  // The wrapper's Biome path comes from ROOT, the checkout path, and its log
  // path from dir, the temp directory, so the wrapper quotes both for the
  // shell: an apostrophe (a checkout under `O'Connor`) would otherwise leave
  // the wrapper a shell syntax error, and every case that runs Biome would
  // fail on that (Codex round 4, R4-1). A marker script stands in for Biome.
  it.each([
    ["its Biome path", false],
    ["both its paths", true],
  ])("builds a Biome wrapper that runs with an apostrophe in %s", (_, both) => {
    const sub = join(dir, "o'c");
    mkdirSync(sub);
    const marker = join(sub, "marker");
    writeFileSync(
      marker,
      `#!/bin/sh\nprintf 'ran %s\\n' "$@" >> "$(dirname "$0")/marker.log"\n`,
      { mode: 0o755 },
    );
    const wrapperLog = join(both ? sub : dir, "wrapper.log");
    const wrapper = join(dir, "wrapper");
    writeFileSync(wrapper, biomeWrapper(wrapperLog, marker), { mode: 0o755 });
    const result = spawnSync(wrapper, ["it's one"], {
      env,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(readFileSync(wrapperLog, "utf8")).toBe("it's one\n");
    expect(readFileSync(join(sub, "marker.log"), "utf8")).toBe(
      "ran it's one\n",
    );
  });

  /** Writes `name` with `content` and stages it. */
  function stage(name: string, content: string): void {
    writeFileSync(join(dir, name), content);
    git(["add", name]);
  }

  /** The content of `name` in the throwaway repository, "" when it is missing. */
  const log = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch {
      return "";
    }
  };

  const ranLog = () => log("ran.log");

  /**
   * Makes a stub directory for `runPreCommit`'s `path`, first on PATH, and
   * returns it. Its `gitleaks` appends "ran" to gitleaks.log and exits 1, so
   * a gitleaks run the test does not expect fails it, and the real gitleaks
   * never runs. Its `biome` appends "ran" to path-biome.log and exits 0: the
   * hook runs `./node_modules/.bin/biome`, so a Biome found on PATH is a
   * regression, and passing would let the type check run.
   */
  function stubBin(): string {
    const stubs = join(dir, "stub-bin");
    mkdirSync(stubs);
    const stub = (name: string, marker: string, code: 0 | 1) =>
      writeFileSync(
        join(stubs, name),
        `#!/bin/sh\necho ran >> ${shQuote(join(dir, marker))}\nexit ${code}\n`,
        { mode: 0o755 },
      );
    stub("gitleaks", "gitleaks.log", 1);
    stub("biome", "path-biome.log", 0);
    return stubs;
  }

  /** The arguments the wrapped Biome was run with, one per element; [] when it never ran. */
  const biomeArgs = () => log("biome.log").split("\n").filter(Boolean);

  // A hook that regressed to a package runner must fail these tests before
  // Lefthook runs it: run, a package runner can fetch and execute a package
  // from the caller's registry before any assertion sees it (Codex round 3,
  // R3-1, S5.1). A stub `bunx` first on PATH records whether it ran.
  it("refuses to run a copied hook that uses a package runner, and runs nothing", () => {
    hookRepo(0);
    writeFileSync(
      join(dir, "lefthook.yml"),
      "pre-commit:\n  jobs:\n    - name: probe\n      run: bunx --version\n",
    );
    const stubs = stubBin();
    writeFileSync(
      join(stubs, "bunx"),
      `#!/bin/sh\necho ran >> ${shQuote(join(dir, "bunx.log"))}\nexit 0\n`,
      { mode: 0o755 },
    );
    stage("a.txt", "a\n");
    expect(() => runPreCommit([], [stubs])).toThrow(/package runner/);
    expect(existsSync(join(dir, "bunx.log"))).toBe(false);
  });

  // npm reads flags before its command, so `npm --yes exec` is no RUNNER
  // match, yet fetches the package as `npx` does: the guard refuses any
  // command not on the approved list, not only the RUNNER spellings
  // (security lane run 8, S8.1). A stub `npm` first on PATH records whether
  // it ran.
  it("refuses to run a copied hook with a command not on the approved list, and runs nothing", () => {
    hookRepo(0);
    const run = "npm --yes exec @biomejs/biome@latest -- check .";
    expect(RUNNER.test(run)).toBe(false);
    writeFileSync(
      join(dir, "lefthook.yml"),
      `pre-commit:\n  jobs:\n    - name: probe\n      run: ${run}\n`,
    );
    const stubs = stubBin();
    writeFileSync(
      join(stubs, "npm"),
      `#!/bin/sh\necho ran >> ${shQuote(join(dir, "npm.log"))}\nexit 0\n`,
      { mode: 0o755 },
    );
    stage("a.txt", "a\n");
    expect(() => runPreCommit([], [stubs])).toThrow(/approved list/);
    expect(existsSync(join(dir, "npm.log"))).toBe(false);
  });

  // A job's `env:` changes what an approved command does without changing
  // its string (`PATH`, `NODE_OPTIONS`): the guard refuses any key outside
  // the tracked file's shape (security lane run 8, S8.2). The type-check stub
  // records the variable the added `env:` sets.
  it("refuses to run a copied hook whose job sets env, and runs nothing", () => {
    hookRepo(0);
    const tracked = readFileSync(join(ROOT, "lefthook.yml"), "utf8");
    const typecheck = "            run: bun run typecheck\n";
    expect(tracked).toContain(typecheck);
    writeFileSync(
      join(dir, "lefthook.yml"),
      tracked.replace(
        typecheck,
        `${typecheck}            env:\n              PROBE: set\n`,
      ),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        private: true,
        scripts: { typecheck: 'echo "probe=$PROBE" >> env.log' },
      }),
    );
    stage("a.ts", "export const a = 1;\n");
    expect(() => runPreCommit(["--job", "fixed"], [stubBin()])).toThrow(
      /approved shape/,
    );
    expect(existsSync(join(dir, "env.log"))).toBe(false);
  });

  // Path (a): nothing Biome can check is staged, so Biome is skipped and the
  // group goes on. The deleted file is a JSON module, which an import can name
  // as well as a .ts one: a job filtered to `*.ts` files, or one that names
  // {staged_files}, would skip it (Codex round 3).
  function runFixedOnDeletion(code: 0 | 1) {
    hookRepo(code);
    commit("imported.json");
    git(["rm", "-q", "imported.json"]);
    return runFixed();
  }

  it("refuses a commit that only deletes a file when the type check fails", () => {
    const result = runFixedOnDeletion(1);
    expect(ranLog(), result.stdout + result.stderr).toBe("ran\n");
    expect(result.status).not.toBe(0);
  });

  it("passes a commit that only deletes a file when the type check passes", () => {
    const result = runFixedOnDeletion(0);
    expect(ranLog(), result.stdout + result.stderr).toBe("ran\n");
    expect(result.status).toBe(0);
  });

  // Path (b): Biome rewrites a staged file (a value import of a type becomes
  // `import type`, TS1484 under verbatimModuleSyntax before the fix). The type
  // check must start after Biome has written the fix to the working tree, and
  // Lefthook stages the fix (`stage_fixed`) once the group ends (Codex round 4).
  it("type-checks the file as Biome rewrote it, then stages the rewrite", () => {
    hookRepo(0);
    stage("types.ts", "export type Range = { from: number; to: number };\n");
    stage(
      "a.ts",
      'import { Range } from "./types";\n\nexport const range: Range = { from: 0, to: 1 };\n',
    );
    const result = runFixed();
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(0);
    const seen = ranLog().split("\n");
    expect(seen[0], output).toBe("ran");
    expect(seen[1], output).toBe('import type { Range } from "./types";');
    expect(git(["show", ":a.ts"]).split("\n")[0]).toBe(
      'import type { Range } from "./types";',
    );
  });

  // Path (c): Biome refuses a staged file (a lint error with no safe fix).
  // The piped group stops there: the type check does not run and the commit
  // is refused. The rule name in the output shows that Biome ran and refused,
  // rather than the group being skipped (which also exits 1 for --job fixed).
  it("refuses the commit and skips the type check when Biome refuses a file", () => {
    hookRepo(0);
    stage("a.ts", "export function stop() {\n  debugger;\n}\n");
    const result = runFixed();
    const output = result.stdout + result.stderr;
    expect(output).toContain("lint/suspicious/noDebugger");
    expect(ranLog(), output).toBe("");
    expect(result.status).not.toBe(0);
  });

  // Paths (d) and (e): Biome passes a staged file unchanged; the type check
  // runs on it and its exit status decides the commit.
  function runFixedOnCleanFile(code: 0 | 1) {
    hookRepo(code);
    stage("a.ts", "export const x = 1;\n");
    return runFixed();
  }

  it("refuses the commit when Biome passes a file and the type check fails", () => {
    const result = runFixedOnCleanFile(1);
    expect(ranLog(), result.stdout + result.stderr).toBe(
      "ran\nexport const x = 1;\n",
    );
    expect(result.status).not.toBe(0);
  });

  it("passes the commit when Biome passes a file and the type check passes", () => {
    const result = runFixedOnCleanFile(0);
    expect(ranLog(), result.stdout + result.stderr).toBe(
      "ran\nexport const x = 1;\n",
    );
    expect(result.status).toBe(0);
  });

  // Path (f): only files Biome does not handle are staged. Biome runs on them
  // and checks nothing (`--files-ignore-unknown=true`,
  // `--no-errors-on-unmatched`), and the type check still runs. The stub
  // Biome's log shows that Biome ran on the file rather than being skipped,
  // which would leave the type check's marker and status the same (Codex
  // round 5).
  it("type-checks a commit that stages only files Biome does not handle", () => {
    hookRepo(1);
    stage("notes.txt", "notes\n");
    const result = runPreCommit(["--job", "fixed"], [stubBin()]);
    const output = result.stdout + result.stderr;
    expect(biomeArgs(), output).toContain("notes.txt");
    expect(log("path-biome.log"), output).toBe("");
    expect(ranLog(), output).toBe("ran\n");
    expect(result.status).not.toBe(0);
  });

  // Path (g): a file is partly staged. Lefthook hides the unstaged hunk while
  // the jobs run, so the type check sees the staged content, and restores the
  // hunk afterwards (the lefthook.yml comment beside the job). Lefthook 2.2.2
  // cannot save the hunk before a repository's first commit, hence the seed.
  it("type-checks the staged part of a partly staged file and keeps the rest", () => {
    hookRepo(0);
    commit("seed.txt");
    stage("a.ts", "export const x = 1;\n");
    const unstaged = 'export const x = 1;\nexport const y: number = "two";\n';
    writeFileSync(join(dir, "a.ts"), unstaged);
    const result = runFixed();
    expect(ranLog(), result.stdout + result.stderr).toBe(
      "ran\nexport const x = 1;\n",
    );
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe(unstaged);
    expect(git(["show", ":a.ts"])).toBe("export const x = 1;");
  });

  // Path (i), (b) and (g) together: Biome rewrites a partly staged file. The
  // type check sees the rewritten staged part, the rewrite is staged, and the
  // unstaged hunk comes back on top of the rewrite.
  it("type-checks and stages Biome's rewrite of a partly staged file and keeps the rest", () => {
    hookRepo(0);
    commit("seed.txt");
    stage("types.ts", "export type Range = { from: number; to: number };\n");
    const body = "\nexport const range: Range = { from: 0, to: 1 };\n";
    stage("a.ts", `import { Range } from "./types";\n${body}`);
    writeFileSync(
      join(dir, "a.ts"),
      `import { Range } from "./types";\n${body}export const more = 2;\n`,
    );
    const result = runFixed();
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(0);
    const fixed = `import type { Range } from "./types";\n${body}`;
    expect(ranLog(), output).toBe(`ran\n${fixed}`);
    expect(git(["show", ":a.ts"])).toBe(fixed.trimEnd());
    expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe(
      `${fixed}export const more = 2;\n`,
    );
  });

  // Biome missing: the throwaway repository has no node_modules/.bin/biome,
  // and the stub directory's `biome`, which exits 0, is first on PATH. The
  // hook's `./node_modules/.bin/biome` must stop there, before the type
  // check, without falling back to the `biome` on PATH, a bunx cache or the
  // registry (Codex round 1, R1-1; round 2, R2-1 to R2-3).
  it("refuses the commit, and runs no Biome from PATH, when Biome is missing", () => {
    hookRepo(0);
    rmSync(repoBiome());
    stage("a.ts", "export const x = 1;\n");
    const result = runPreCommit(["--job", "fixed"], [stubBin()]);
    const output = result.stdout + result.stderr;
    expect(log("path-biome.log"), output).toBe("");
    expect(biomeArgs(), output).toEqual([]);
    expect(ranLog(), output).toBe("");
    expect(result.status).not.toBe(0);
    expect(output).toContain("node_modules/.bin/biome");
  });

  // Path (h): nothing is staged (`git commit --allow-empty`). The commit's
  // tree is its parent's, so there is nothing to check: Lefthook skips every
  // job and the commit is not refused, even with a type check that would fail
  // on the working tree. The whole hook runs here (`--job fixed` exits 1 when
  // the group is skipped), with the stub gitleaks and Biome first on PATH and
  // the recording Biome in node_modules/.bin. a.ts, committed clean
  // with the seed, then holds an unstaged lint error that Biome refuses, so a
  // Biome run over tracked files (`{all_files}`) would refuse the commit as
  // well as log it, and the stub gitleaks fails if it runs (Codex round 5).
  it("passes an empty commit without running the type check", () => {
    hookRepo(1);
    stage("a.ts", "export const x = 1;\n");
    commit("seed.txt");
    writeFileSync(
      join(dir, "a.ts"),
      "export function stop() {\n  debugger;\n}\n",
    );
    const result = runPreCommit([], [stubBin()]);
    const output = result.stdout + result.stderr;
    expect(biomeArgs(), output).toEqual([]);
    expect(log("path-biome.log"), output).toBe("");
    expect(log("gitleaks.log"), output).toBe("");
    expect(ranLog(), output).toBe("");
    expect(result.status).toBe(0);
  });
});
