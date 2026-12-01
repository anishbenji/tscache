# Step 165 — the changelog on the site, the Unreleased workflow, and the backfill since 0.2.0

Branch: `docs/165-changelog-site` · Reviewer: the director's review ladder · Rounds: 2 · Status: Codex round 2 fixed; awaiting round 3

## Scope

User request of 2026-11-30:

1. `CHANGELOG.md` follows Keep a Changelog, with a hand-written `## [Unreleased]` section above 0.2.0,
   in plain language for a library user or a site reader, grouped as `Added`, `Changed`, `Fixed`,
   `Removed`, `Security` and `Documentation`. It backfills every user-visible change merged since
   `v0.2.0`, plus a short entry on the documentation site since 2026-11-13. The 0.2.0 and 0.1.0
   sections stay as released.
2. The documentation site shows the file as a page that includes it, never a copy, linked from the
   top navigation and the sidebar.
3. `bun run changelog` keeps the hand-written `## [Unreleased]` text when a release is cut.
4. `docs/releasing.md` documents the rule, and `docs/INDEX.md` lists `CHANGELOG.md`.

`package.json`, `docs/releasing.md`, `site/` and `CHANGELOG.md` are on the protected-path list: this
pull request is for the user's merge.

## What changed

| Commit                                                                                 | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs(changelog): add an unreleased section with every change since 0.2.0`             | `CHANGELOG.md`: the header names Keep a Changelog and semantic versioning; `## [Unreleased]` with `Added`, `Changed`, `Fixed`, `Security` and `Documentation`. No `Removed` group: nothing was removed. The 0.2.0 and 0.1.0 sections are byte for byte as before                                                                                                                                                                                                                                                             |
| `chore(changelog): release the hand-written unreleased entries with bun run changelog` | New `scripts/changelog.ts` and `scripts/changelog.test.ts` (15 tests); `package.json` `changelog` runs the script; `cliff.toml` renders only the release heading; `.fallowrc.json` lists `git-cliff` under `ignoreDependencies`, since the script runs it as a command, which Fallow cannot see (Knip sees it through `spawnSync`); `docs/releasing.md`: step 1 of Cutting a release uses the new command, a new section The changelog states the `## [Unreleased]` rule, and Current state says where the 0.3.0 entries are |
| `docs(site): show CHANGELOG.md as the site's changelog page`                           | New `site/changelog.md` (an `outline: 2` frontmatter, removed two commits later, and `<!--@include: ../CHANGELOG.md-->`); `site/.vitepress/config.ts`: Changelog in the top `nav` and in the sidebar's More group; `site/scripts/check-doc-anchors.ts`: the no-argument run also checks every Markdown file a page includes (`includedPages`), with four new tests; `site/README.md`: one sentence on the include                                                                                                            |
| `docs(index): list CHANGELOG.md and re-measure releasing.md and the site`              | `docs/INDEX.md`: a `CHANGELOG.md` row (58.6 KB), `docs/releasing.md` 18.5 to 20.4 KB, `site/` 42 to 43 tracked Markdown pages and 307.4 to 308.8 KB (`main` already measured 308.5 KB before this step); 309.1 KB after the two later site commits                                                                                                                                                                                                                                                                           |
| `docs(changelog): say which cases warn against an older worker script`                 | `CHANGELOG.md`: the entry on older worker scripts says that only the memory budget warns, and that a calendar interval is refused before anything is sent; `docs/INDEX.md`: `CHANGELOG.md` at 58.6 KB                                                                                                                                                                                                                                                                                                                        |
| `fix(site): drop the changelog page's frontmatter, which the biome hook rewrote`       | `site/changelog.md` is the include alone; see [`bun run ci`](#bun-run-ci)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### The backfill

`git log --merges --oneline v0.2.0..HEAD`, updated after merging `origin/main` (`78fed13b`), lists
43 merged pull requests: #143 to #186, merged on `main` before this branch left it; #190, which
arrived with the merge at `1fbce632`; #187, #189 and #191, which arrived with the merge at
`da42d2f1`; #188 and #192, which arrived with the merge at `4db1a588`; and #193, which arrived with
the merge of `78fed13b`. Each one was sorted by what a user of the package, of an example or
integration, or a reader of the site sees, from the pull request's subject, its review file and
`docs/releases/0.3.0.md`. Every number from #143 to #193 is in one of three groups:

- **User-visible, with an entry:** memory budgets (#150) and the restore fix inside them (#159);
  calendar intervals and the `grid` entry (#161); deploy-skew detection (#180), with the superseded
  worker's deletions (#185) and the constructor-URL identity (#186) folded into its entries, since
  0.2.0 never had the feature; the load-stop and logout persistence fixes (#175); the joining tab
  with refused credentials (#160); the big-endian snapshot guard (#166); the integration seeding fix
  (#173); the error messages that no longer print snapshot values (#174, #177); the Solid 2.0.3
  upgrade of the integration and examples (#151); the site's diagrams (#170, #171, #172, #179) and
  its guides for each feature, with the READMEs and site pages brought up to date after memory
  budgets (#156); the logout fence for the relayed `clearAll` (#191), persistence removals waiting
  for stop cleanup on open failures (#188), and fetcher identity by imported URL (#193), whose
  `Fixed` entries arrived with them from `main`.
- **Internal, without an entry:** review checklists, workflow and agent rules, CI and hook changes,
  dev-dependency and Dependabot updates (the examples' chart library among them), mutation and size
  budgets, design and review-update documents, and the `docs/INDEX.md` re-measure (#143, #145, #152
  to #155, #157, #158, #163, #165, #167, #169, #176, #178, #181 to #184, #190); the director row of
  `AGENTS.md` (#187), the pre-commit type check (#189), and the `.claude/settings.json` allow-list
  update (#192).
- **Not in `v0.2.0..HEAD`, so without an entry:** #144 and #146 to #149, merged before `v0.2.0`
  and already part of 0.2.0; #162, #164 and #168, Dependabot pull requests closed without a merge.

That is 21 user-visible, 22 internal and 8 outside `v0.2.0..HEAD`: the 51 numbers from #143 to #193,
and the 43 merges are the 21 plus the 22.

A fix to a feature added since 0.2.0 changes that feature's entry rather than adding a `Fixed` one,
as the new rule in `docs/releasing.md` says. The entries name no step, review round, decision
number or architecture section.

## How `git-cliff --prepend` handled `## [Unreleased]`

Checked in a scratch repository under `/tmp` (deleted afterwards; no repository history touched),
with this repository's `cliff.toml` before the change and a `CHANGELOG.md` holding the old header, a
hand-written `## [Unreleased]` and a 0.1.0 section, on tags `v0.1.0` plus two commits:
`git-cliff --unreleased --prepend CHANGELOG.md --tag v0.2.0` inserted `## [0.2.0] - <date>`, with
the generated commit groups, directly below the header and above `## [Unreleased]`. The hand-written
entries stayed under `## [Unreleased]`, below the release they belonged to. `--prepend` cannot read
or move them, and a postprocessor only sees git-cliff's own output, so a script does it.

git-cliff 2.14.2 also showed, with `--unreleased --tag vX.Y.Z`: the heading's date is the date of
the run, and the heading is printed with or without commits since the last tag. In one scratch run
whose tags were dated out of order, it printed an older release's heading as well, which the
script refuses (it checks that the heading names the requested version).

## Verification

| Command                                                             | Result                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bun install --frozen-lockfile` (fresh worktree)                    | 629 packages installed                                                                                                                                                                                                                                                                           |
| `./node_modules/.bin/tsc --noEmit -p packages/tscache`              | exit 0                                                                                                                                                                                                                                                                                           |
| `bun run typecheck`                                                 | exit 0                                                                                                                                                                                                                                                                                           |
| `bunx vitest run scripts/changelog.test.ts`                         | 15 passed                                                                                                                                                                                                                                                                                        |
| `bunx vitest run site/scripts/check-doc-anchors.test.ts`            | 83 passed                                                                                                                                                                                                                                                                                        |
| `bun run knip`                                                      | no issues (the two expected configuration hints, `.svelte` and `.vue`)                                                                                                                                                                                                                           |
| `bun run fallow`                                                    | no issues in the changed files; before `.fallowrc.json` listed `git-cliff`, it reported `git-cliff` as an unused dev dependency                                                                                                                                                                  |
| `bun run fallow:health`                                             | 96 (floor 95); 91 while `git-cliff` was reported unused                                                                                                                                                                                                                                          |
| `bun scripts/test-clocks.ts`                                        | 242 files clean                                                                                                                                                                                                                                                                                  |
| `bun run docs:check`                                                | `doc-anchors: 249 anchors in 44 pages resolve` (the 43 site pages and `CHANGELOG.md`); `mermaid: 12 diagrams in 43 pages parse`                                                                                                                                                                  |
| `bun run docs:build`                                                | build complete; `site/.vitepress/dist/changelog.html` written                                                                                                                                                                                                                                    |
| Built page, read with a script over `changelog.html`'s `<main>`     | title `Changelog \| tscache`; one `h1`, `Changelog`; `h2`s `[Unreleased]`, `[0.2.0] - 2026-11-17`, `[0.1.0] - 2026-11-13`; no `@include` left; links only to its own headings and to keepachangelog.com, semver.org and the site; two links to `/tscache/changelog` (top navigation and sidebar) |
| `bun run changelog --tag v0.3.0` in a scratch repository (below)    | the entries moved under `## [0.3.0] - 2026-11-30` byte for byte, an empty `## [Unreleased]` above, the 0.2.0 and 0.1.0 sections byte for byte unchanged                                                                                                                                          |
| `~/code/tscache-reports/bin/heavy-run.sh "165 build ci" bun run ci` | see [`bun run ci`](#bun-run-ci)                                                                                                                                                                                                                                                                  |

**Scratch run of `bun run changelog`.** A new repository under `/tmp` with `scripts/changelog.ts`,
`cliff.toml` and `CHANGELOG.md` copied from this branch, a `package.json` holding only this
branch's `changelog` script, `node_modules` linked to the worktree's for `git-cliff`, tags `v0.1.0`
and annotated `v0.2.0`, and one commit after them. Results: `bun run changelog --tag v0.3.0` exited
0 and the file's only difference was the two added lines (`## [0.3.0] - 2026-11-30` and a blank
line) below `## [Unreleased]`; the entries and the older sections compared equal with `cmp`. Run
again, it refused with `CHANGELOG.md already has a section for 0.3.0`; `--tag v0.4.0` refused with
`CHANGELOG.md has nothing under ## [Unreleased] to release`; no tag and `v0.4.0-rc.1` printed the
usage line; each refusal exited 1 and left the file unchanged. The scratch directory was deleted.

## `bun run ci`

**Run 1, at `74ae9018`: failed in `docs:check`.** Build, Vitest (197 files, 4048 tests) and the
integration checks passed; `check-mermaid.ts` then threw `YAMLException: can not read a block
mapping entry` on `site/changelog.md`. The pre-commit hook runs `biome check --write` on staged
files with `stage_fixed`, and Biome 2.6.8 formats Markdown: it committed the page's frontmatter
(`---`, `outline: 2`, `---`) as a thematic break and a `## outline: 2` heading. My `docs:check`,
`docs:build` and HTML inspection had run on the file as written, before the commit. VitePress then
read a frontmatter block running from the first `---` into the included changelog. Fix:
`e113f876` drops the frontmatter (no other site page has any); `docs:check` (`249 anchors in 44
pages`, `12 diagrams in 107 pages`, the generated `api/` pages now present) and `docs:build` pass,
and the built page shows the same headings and links as above, with no `<hr>` and no `outline`
text. `f0dde997` adds a line to `site/README.md` saying why pages carry no frontmatter (Biome
inserts a blank line after the opening `---`, checked with `biome format` on a sample page), and
`docs/INDEX.md` re-measures `site/` at 309.1 KB.

**Run 2, at `5c2312db`: passed, exit 0.** Vitest 197 files and 4048 tests; `docs:check`
(`249 anchors in 44 pages resolve`, `12 diagrams in 107 pages parse`); `docs:build`; Playwright 230
passed; every size within its budget; the bench smoke and the e2e bench smoke ok.

## Decisions taken

The brief asks for none of these to be put to the user; each is the recommended option.

1. **git-cliff prints the heading only.** Options: (a) the script moves the entries under the heading
   and git-cliff adds nothing more (taken); (b) keep git-cliff's commit list below the hand-written
   entries, as the 0.2.0 section has. (b) would put several hundred subjects (545 commits since `v0.2.0`, before git-cliff's skips) such as review-round
   answers under 0.3.0, which the plain-language rule excludes; the commit history stays in Git.
2. **Keep git-cliff** rather than compute the heading in the script: no dependency change, and the
   documented command stays `bun run changelog --tag vX.Y.Z`. The cost is one `ignoreDependencies`
   line for Fallow.
3. **The anchor check reads included Markdown files** rather than leaving `CHANGELOG.md` unread: the
   changelog page publishes the file's text, and the check's rule that every anchor on the site
   resolves would otherwise not cover it. The included file is checked as a page of its own, so a
   problem names `CHANGELOG.md` and its own line. The Mermaid check already expands includes.
   Round 2 (R2-4) changed how: an included file is now checked only as the pages that include it
   show it, and a problem still names the included file's own line when one line matches.
4. **No version link references** (`[0.2.0]: https://github.com/.../compare/...`), which Keep a
   Changelog's example has: the released headings had none, and the script would have to write one
   per release. The headings render as plain text in brackets.
5. **The site's default outline on the changelog page** (levels 2 and 3, so the releases and their
   groups). An `outline: 2` frontmatter, listing the releases only, was tried and removed: the
   pre-commit Biome hook rewrites frontmatter (see [`bun run ci`](#bun-run-ci)), and no other site
   page has any.

## Contract-test changes

None.

## Decision concerns

- **Decision 5 is amended** (`docs/decisions/05-changelog.md`, `## Amendment, 2026-11-30`). The
  amendment is normative decision text, written for the user's approval at merge: the entries under
  `## [Unreleased]` are written by hand, in plain language, per pull request, rather than derived
  from commit subjects, and git-cliff renders only the `## [X.Y.Z] - YYYY-MM-DD` heading through
  `scripts/changelog.ts`. The resolution, git-cliff, stands, so architecture §7's row is unchanged.

## Pre-review 1 (Claude Fable 5.2, Opus 5.5 security lane 1, and Neon), not the gate

Three advisory reviews of `1fbce632`: Claude Fable 5.2, Neon, and the Opus 5.5 security lane
(`165-sec-1`: 0 findings, `Verdict: no findings`). Every finding was taken; none was disputed.

| #   | From        | Finding                                                                                                                                                                                                                                                                        | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Fable, Neon | P1. The Security entry gave `hydrate`'s prefixes for `decodeSnapshot` too, which throws `invalid encoded snapshot:`, and claimed that logging the message no longer logs snapshot data                                                                                         | `a63fb5a1`: the entry names `invalid encoded snapshot:` for `decodeSnapshot` and `invalid snapshot:` or `invalid segment payload:` for `hydrate`, and says, as `site/usage/snapshots.md` and `docs/releases/0.3.0.md` do, that most messages name the field and type while a few print an already-validated timestamp or slot index, so an application logs the error's name only                                                                                       |
| 2   | Fable       | P1. `` `clearAll` reaches every worker `` overclaimed against the limits in architecture §4.10.1 and §4.10.7 and the release notes                                                                                                                                             | `a63fb5a1`: retitled `` `clearAll` reaches the other workers ``, with "within the limits in Sensitive data and logout" linking to the site's section                                                                                                                                                                                                                                                                                                                    |
| 3   | Fable       | P2. The entry put the worker URL inside the SharedWorker's name                                                                                                                                                                                                                | `a63fb5a1`: named by the tscache version and the fetcher module URL (`generationKey` in `src/client/hosting.ts`); a change to either, or to the worker URL, starts a new worker                                                                                                                                                                                                                                                                                         |
| 4   | Fable       | P2. The entry typed every `interval` as `number \| CalendarInterval`                                                                                                                                                                                                           | `a63fb5a1`: `CacheConfig.interval` is `number \| CalendarInterval`; `ResolvedCacheConfig.interval` and `FetchRequest.interval` are `number \| ResolvedCalendarInterval`                                                                                                                                                                                                                                                                                                 |
| 5   | Neon        | P2. `scripts/changelog.ts` split on `\n` only: a CRLF file's headings kept `\r`, so the duplicate-version check missed them, and the added lines would mix line endings                                                                                                        | `f057391e`: the file is parsed with CRLF normalised and written back with CRLF on every line when it had any; two tests, written first and seen failing                                                                                                                                                                                                                                                                                                                 |
| 6   | Neon        | P2. The script ran `git-cliff` from `PATH`: a direct `bun scripts/changelog.ts` needed `bun run`'s `PATH`, and could pick up an unpinned global git-cliff                                                                                                                      | `f057391e`: `cliffCommand` runs the workspace's launcher, `node_modules/git-cliff/lib/cli/cli.js`, with the current runtime (`process.execPath`), and says to run `bun install --frozen-lockfile` when it is missing. Not `node_modules/.bin/git-cliff`: that is a symlink to the same launcher, whose `#!/usr/bin/env node` line needs `node` on `PATH`. Knip then reported `git-cliff` unused, so `knip.jsonc` ignores it as `.fallowrc.json` does; two tests         |
| 7   | Neon        | P3. The fence parser let a backtick line with an info string close a fence, and took a code span such as ` ```code``` ` at the start of a line for an opening fence                                                                                                            | `f057391e`: CommonMark's rules, an opening backtick fence's info string holds no backtick and a closing fence has nothing after its marker but spaces; two tests, seen failing first                                                                                                                                                                                                                                                                                    |
| 8   | Fable, Neon | P2/P3. `includedPages` stripped a region or a range but not both, resolved only `@/`, and followed a directive shown in a code span (`site/README.md`) or in fenced code                                                                                                       | `d1ad8cd6`: as VitePress's `processIncludes` does (read in `site/node_modules/vitepress`), the range `{a,b}` then the region `#name` are stripped, and a path starting with `@`, with or without `/`, resolves against `site/`. Directives in fenced code or code spans are skipped; VitePress expands them all the same, which the TSDoc says, so a page must not show the directive as an example. Three tests, seen failing first                                    |
| 9   | Fable, Neon | P2/P3. The backfill did not re-check the merges at the head, missed #190 and did not account for every number                                                                                                                                                                  | This file, [The backfill](#the-backfill): re-run at `1fbce632`, every number from #143 to #190 classified                                                                                                                                                                                                                                                                                                                                                               |
| 10  | Fable       | Decision concern. The step changes how decision 5 is applied without recording it                                                                                                                                                                                              | `fcbcaa31`: a dated amendment in `docs/decisions/05-changelog.md`; see [Decision concerns](#decision-concerns)                                                                                                                                                                                                                                                                                                                                                          |
| 11  | Fable, Opus | Nits. A test comment said git-cliff prints the last release when no commit follows its tag, which the scratch runs did not show; the release date's time zone was unstated; entries could hold raw HTML or `{{ ... }}`, which VitePress compiles as Vue; `docs/INDEX.md` sizes | `f057391e`: the comment describes the out-of-order-tags run. `a7220dd0`: "the date of the run in UTC" in `docs/releasing.md`, `cliff.toml` and the script, checked under `TZ=Pacific/Kiritimati` (UTC+14, already 1 December locally) printing `2026-11-30`; the `## [Unreleased]` rule forbids raw HTML and `{{ ... }}` outside code spans. `365e0c73`: `CHANGELOG.md` 58.9 KB, `docs/releasing.md` 20.5 KB, `docs/decisions/` 246.1 KB; `site/` unchanged at 309.1 KB |

`f057391e`'s body has a line starting `CommonMark:`, which commitlint took for a footer and warned
about (`footer-leading-blank`, a warning, not an error); the commit stands, since commits are not
rewritten.

### Verification after the fixes

| Command                                                                                                                                                                     | Result                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx --no-install vitest run scripts/changelog.test.ts`                                                                                                                    | 21 passed (15 before; the 6 new ones failed before their fixes)                                                                                                                                                                                                                                                                             |
| `bunx --no-install vitest run site/scripts/check-doc-anchors.test.ts`                                                                                                       | 86 passed (83 before; the 3 new ones failed before the fix)                                                                                                                                                                                                                                                                                 |
| A scratch repository under `/tmp` with this branch's script, `cliff.toml` and a CRLF copy of `CHANGELOG.md`; `env PATH=/usr/bin:/bin bun scripts/changelog.ts --tag v0.3.0` | exit 0 with neither `git-cliff` nor `node` on `PATH`; `## [0.3.0] - 2026-11-30` added below `## [Unreleased]`, 1051 CRLF line endings and no bare LF; run again, `already has a section for 0.3.0`, exit 1. Deleted afterwards                                                                                                              |
| `bun run typecheck`                                                                                                                                                         | exit 0                                                                                                                                                                                                                                                                                                                                      |
| `bun run knip`                                                                                                                                                              | no issues (the two configuration hints)                                                                                                                                                                                                                                                                                                     |
| `bun run fallow`, `bun run fallow:health`                                                                                                                                   | no issues in the changed files; health 96 (floor 95)                                                                                                                                                                                                                                                                                        |
| `bun scripts/test-clocks.ts`                                                                                                                                                | 242 files clean                                                                                                                                                                                                                                                                                                                             |
| `bun run docs:check`                                                                                                                                                        | `doc-anchors: 249 anchors in 44 pages resolve`; `mermaid: 12 diagrams in 107 pages parse`                                                                                                                                                                                                                                                   |
| `bun run docs:build`, then `changelog.html`'s `<main>` read with a script                                                                                                   | build complete; one `h1`, `Changelog`; `h2`s `[Unreleased]`, `[0.2.0] - 2026-11-17`, `[0.1.0] - 2026-11-13`; no `@include` left; the new wording present, the Sensitive data and logout link included; two links to `/tscache/changelog`                                                                                                    |
| `~/code/tscache-reports/bin/heavy-run.sh "165 pre-fix ci" bun run ci` at `365e0c73`                                                                                         | passed, exit 0: Vitest 197 files and 4057 tests (4048 before, plus the 9 new ones); `docs:check` (`249 anchors in 44 pages resolve`, `12 diagrams in 107 pages parse`); `docs:build`; Playwright 230 passed (the `preview` server SIGTERM lines are its shutdown); every size within its budget; the bench smoke and the e2e bench smoke ok |

### Pre-review 2 and security lane 2 (head `c75d4801`), not the gate

- **Security lane 2 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-165/security-2.md`):** 0 findings (`Verdict: no findings`). Verified pinned `git-cliff` launcher path, `spawnSync` safety, CRLF and fence regex linearity, `repoReader` boundary enforcement, `knip.jsonc`/`.fallowrc.json` scope, and clean `CHANGELOG.md` content.
- **Neon advisory re-check:** 0 P0, 0 P1, 0 P2 (`Verdict: merge`; 1 Windows-CRLF P3 in `outsideCode` noted).
- **Pre-review 2 (Claude Opus 5.5):** 0 P0, 0 P1, 1 P2 (`CHANGELOG.md:94-96` `Changed` entry still said "every SharedWorker"), 2 P3s (list-indented fences and multiline `CODE_SPAN` across `<!--`, deferred), 2 nits (`CHANGELOG.md:124-126` "or what was expected" for `decodeSnapshot`; `docs/reviews/step-165.md:54-59` "Not in `v0.2.0..HEAD`" wording). The P2 and both nits are fixed in this commit, and `bun run docs:check` passed. Step 165 is settled internally and ready for Codex round 1.

## Round 1 (Codex, head da42d2f1)

Codex round 1 (`.reviews/step-165/round-1.md`): 0 P0, 8 P1, 3 P2, `Verdict: merge after fixes`. The
finding check (Claude Fable 5.2, `~/code/tscache-reports/reviews/step-165/check-1.md`): 5 valid,
5 partly, 1 invalid, 0 decision. Every finding is acted on; R1-8, found invalid as a failure
scenario, still gets the two-word parity qualifier.

| #     | Finding (Codex)                                                                 | Check   | Action                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1  | P1. The fallback `clearAll` entry promised deletion                             | valid   | `aa283e1c`: it "now tries to empty the whole store, including caches no tab opened in that session, within the limits in" Sensitive data and logout, with the same link as the other two `clearAll` entries                                                                                                                                                                                               |
| R1-2  | P1. `release` trimmed the entries and rewrote a mixed file with one line ending | partly  | `68971fc2`: the heading is spliced in after the `## [Unreleased]` line, with that line's ending; every other byte stays. A body that starts right below the heading gets a blank line after the release heading, as before                                                                                                                                                                                |
| R1-3  | P1. A heading-only `## [Unreleased]` passed the release guard                   | valid   | `68971fc2`: the section needs a line that is neither blank nor an ATX heading (`^ {0,3}#{1,6}(?:[ \t]\|$)`); `#123 is fixed.` still counts as an entry                                                                                                                                                                                                                                                    |
| R1-4  | P1. A zero-padded tag could consume the entries                                 | partly  | `68971fc2`: each number of the tag is `0\|[1-9]\d*`; `v0.03.0`, `v00.3.0` and `v0.3.00` print the usage line before git-cliff runs                                                                                                                                                                                                                                                                        |
| R1-5  | P1. A ranged include could publish an anchor the check never read               | partly  | `7e198d3e`: each page is also read with its includes expanded by VitePress (`renderAsync`, then `env.src`, as `check-mermaid.ts` does). An anchor only that text holds is checked and named by its line on the expanded page; one whose text and target the pages or included files already hold is not checked twice, so `CHANGELOG.md` problems keep naming `CHANGELOG.md` and its line                 |
| R1-6  | P1. A CRLF fence hid the includes after it                                      | partly  | `7e198d3e`: `outsideCode` replaces `\r\n` and `\r` with `\n` before scanning; this also stops a `~~~\r` line from failing to open a fence                                                                                                                                                                                                                                                                 |
| R1-7  | P1. The memory budget entry promised a hard memory and disk cap                 | partly  | `aa283e1c`: a soft budget for the cached points, "so the budget can be exceeded while they are held", and "so storage holds no more than memory did, as a successful flush deletes evicted pages' records"                                                                                                                                                                                                |
| R1-8  | P1. The logout entry omitted the `cacheChanged` subscription                    | invalid | The check found no failure: the first `cacheChanged` listener subscribes the client by itself (`packages/tscache/src/client/changes.ts:4-7`, `:31`). `aa283e1c` adds "where subscribed" anyway, for parity with `docs/releases/0.3.0.md:128`                                                                                                                                                              |
| R1-9  | P2. The auth entry implied that pending reads resume                            | valid   | `aa283e1c`: "reads keep returning `auth-pending` for what is not cached until `updateAuth` supplies new ones, and the application reads those ranges again"                                                                                                                                                                                                                                               |
| R1-10 | P2. The bundle sizes predated the final merge                                   | valid   | `aa283e1c`: the entry names the entries that grow and says each stays within its brotli size budget, with the sizes left to the 0.3.0 release notes, so a later merge cannot make it stale. The brief's word "trimmed" is not used: history since `v0.2.0` raised budgets (`48ca012b`, `58e96340`) rather than trimmed the bundles. `docs/releases/0.3.0.md`'s figures are not refreshed here (see below) |
| R1-11 | P2. The backfill audit was stale at the head                                    | valid   | This commit: [The backfill](#the-backfill) re-run at `da42d2f1`, 40 merges: #187 and #189 internal, #191 user-visible with its entry from `main`, #188 still open; 19, 21 and 9 for #143 to #191                                                                                                                                                                                                          |

### Fail-first runs

Each new test was written before its fix and run red, then green after it.

| Command                                                  | Before the fix                                                                                                                                                                                                                                                                                                                            | After     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `bunx vitest run scripts/changelog.test.ts`              | 5 failed, 23 passed: the refusal list (`v0.03.0`, `v00.3.0`, `v0.3.00` accepted), an LF file with a CRLF entry line (older sections came back CRLF), the leading and trailing whitespace of the entries (trimmed), a `### Fixed`-only section (no throw), and `run` with `v0.03.0` on a temporary `CHANGELOG.md` (exit 0, file rewritten) | 28 passed |
| `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 2 failed, 87 passed: the CRLF fences (`[]` in place of `["site/real.md"]`) and a page including `{2,2}` of a three-line fence whose middle line is a dead anchor (exit 0 in place of 1)                                                                                                                                                   | 89 passed |

Four guard tests passed before and after, as they should: a release with an entry right below the
heading, `#123 is fixed.` as an entry, zero components (`v0.0.0`, `v1.0.10`), and an anchor in a
whole include reported once, on the included file's line.

### Not changed

- `docs/releases/0.3.0.md` still gives the step 135 sizes (6.09, 18.48, 20.68, 15.22 and 3.65 kB),
  which `docs/benchmarking.md:28` already shows as stale. The release notes are written at the
  release (`docs/releasing.md`, step 1), when the sizes are measured on the release build.

### Verification after the fixes

| Command                                                                                              | Result                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts`                   | 2 files, 117 passed (28 and 89)                                                                                                                                                                                                |
| `bun scripts/test-clocks.ts`                                                                         | 242 files clean                                                                                                                                                                                                                |
| `tsc --noEmit -p .`, `tsc -p site/scripts`, `bun run knip`                                           | exit 0; Knip no issues (the two configuration hints)                                                                                                                                                                           |
| `bun run docs:check`                                                                                 | `doc-anchors: 249 anchors in 44 pages resolve` (the count is unchanged: the expanded changelog page adds no anchor that `CHANGELOG.md` does not hold); `mermaid: 12 diagrams in 107 pages parse`                               |
| `grep -n '^## ' CHANGELOG.md`; the file from `## [0.2.0]` on, compared with `origin/main`'s by `cmp` | one `## [Unreleased]` (line 8), `## [0.2.0] - 2026-11-17` (157), `## [0.1.0] - 2026-11-13` (355); the 0.2.0 and 0.1.0 sections byte for byte identical; #191's entry kept                                                      |
| `~/code/tscache-reports/bin/heavy-run.sh "165 r1 ci" bun run ci` at `aa283e1c`                       | passed, exit 0: Vitest 197 files and 4092 tests; `docs:check` as above; `docs:build` complete; Playwright 230 passed; every size within its budget (`worker` 21.53 kB of 22.08 kB); the bench smoke and the e2e bench smoke ok |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `e93f1d30`)                         | exit 0                                                                                                                                                                                                                         |

### Post-round-1 verification (head `40aaa158`), not the gate

- **Security lane 3 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-165/security-3.md`):** P0 0, P1 0, P2 0, P3 0 (`Verdict: no findings`). Verified `TAG` linearity and leading-zero refusal before `git-cliff`, splicing byte preservation, CRLF fence normalization, VitePress `includePlugin` expansion, `repoReader` boundary enforcement, `CHANGELOG.md` safety limits and Vue template hygiene, and unchanged `bun.lock`.
- **Neon advisory re-check:** 0 P0, 0 P1, 0 P2, 0 P3 (`Verdict: merge`). Verified R1-1 through R1-11, backfill audit completeness across all 40 merged PRs in `v0.2.0..HEAD`, and `docs/INDEX.md` sizes. Ready for Codex round 2.

## Round 2 (Codex, head 15beb1ab)

Codex round 2 (`.reviews/step-165/round-2.md`): 0 P0, 6 P1, 2 P2, `Verdict: merge after fixes`. The
finding check (Claude Fable 5.2, `~/code/tscache-reports/reviews/step-165/check-2.md`): 3 valid,
5 partly, 0 invalid, 0 decision. Every finding is fixed, the optional ones included.

| #    | Finding (Codex)                                                     | Check  | Action                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1. Superseded workers' removals were said to delete                | valid  | `696ec8f0`: "its invalidations and clears still try to delete what they remove from storage", with the link to [Persistence, Failures](https://anishbenji.github.io/tscache/guides/persistence#failures) that `docs/releases/0.3.0.md:49` uses                                                                                                                                                                         |
| R2-2 | P1. A spaced existing release heading bypassed the duplicate guard  | valid  | `3ecebb40`: the file's headings are read with `RELEASED`, `^ {0,3}##[ \t]+\[(X.Y.Z)\](?:[ \t]\|$)`, so trailing or extra spaces and an indent of up to three spaces still name the version; git-cliff's heading is still checked exactly with `RELEASE`. Sections start at any level-2 ATX heading (`^ {0,3}##(?:[ \t]\|$)`), and `## [Unreleased]` is found however it is spaced, so the loose check is not dead code |
| R2-3 | P1. A failed write could truncate `CHANGELOG.md`                    | partly | `3ecebb40`: new `writeAtomic(file, text)` writes `<file>.tmp.<pid>.<random hex>` (flag `wx`) beside the file and renames it over the file; on a failed write it removes the temporary file and rethrows. `run` writes through it                                                                                                                                                                                       |
| R2-4 | P1. The anchor check rejected valid pages that include a fragment   | partly | `f6756d0a`: each page is read only with its includes expanded by VitePress (`env.src`, and `env.includes` for the files read); included files are not checked on their own. An anchor that came in with an include is reported on the included file's own line when exactly one line of the included files reads the same and holds the same anchor; otherwise on its expanded-page line                               |
| R2-5 | P1. The disk bound was stated beyond counted segment bytes (R1-7)   | partly | `696ec8f0`: "so stored points stay within what memory held once a flush succeeds; covered ranges with no point keep their small records"                                                                                                                                                                                                                                                                               |
| R2-6 | P1. A bare list marker passed the empty-release guard (R1-3)        | partly | `3ecebb40`: a line matching `^\s*(?:[-*+]\|\d+[.)])\s*$` is not an entry; `docs/releasing.md` lists "list markers with no text, such as a bare `-`" among what is not an entry, and states the spacing rule and the atomic write                                                                                                                                                                                       |
| R2-7 | P2. The superseded entry omitted the rank rule and reload caveat    | partly | `696ec8f0`: "the lower-ranked one (the lower tscache version, else the earlier start) stops writing", and "a reload into the newer build joins its worker"                                                                                                                                                                                                                                                             |
| R2-8 | P2. The auth entry named only `updateAuth` as the way to restore it | valid  | `696ec8f0`: "until `updateAuth`, or a tab that opens with other credentials, supplies new ones, and the application reads those ranges again"                                                                                                                                                                                                                                                                          |

### Fail-first runs

Each new test was written before its fix and run red, then green after it.

| Command                                                  | Before the fix                                                                                                                                                                                                                                                                                                                                                                                                                                  | After     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `bunx vitest run scripts/changelog.test.ts`              | Run against `15beb1ab`'s `scripts/changelog.ts`: 5 failed, 29 passed. `0.2.0` under `## [0.2.0] - 2026-11-17  `, `##  [0.2.0]  -  2026-11-17` and `## [0.2.0]` accepted (no throw); an indented `   ## [0.2.0]` accepted and ` ##  [Unreleased]\t` not found; `### Fixed` with only `-`, `*`, `+`, `1.`, `2)` or `  -  ` released; both `writeAtomic` tests (`writeAtomic is not a function`)                                                   | 34 passed |
| `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 3 failed, 90 passed, after a refactor-only change that gives `run` a `root` (89 passed with it). A fragment's `[...][ref]` defined on the page: `FRAG.md:3 ... an anchor must be the whole text of a Markdown link`; a page whose `[ref]` points elsewhere: the same unlinked message in place of `the link points to https://example.com/wrong`; `{2,2}` of a file whose line 5 is dead: `FRAG.md:5: src/a.ts#gone: src/a.ts declares no gone` | 93 passed |

Guard tests that passed before and after, as they should: a list item with text after a bare `-`
still releases, and a dead anchor on the line a `{2,2}` include shows is still reported, as
`FRAG.md:2`.

### Verification after the fixes

| Command                                                                                              | Result                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts`                   | 2 files, 127 passed (34 and 93)                                                                                                                                                                                                                                                                                                                                      |
| `bun scripts/test-clocks.ts`                                                                         | 242 files clean                                                                                                                                                                                                                                                                                                                                                      |
| `tsc --noEmit -p .`, `tsc --noEmit -p site/scripts`, `bun run knip`                                  | exit 0; Knip no issues (the two configuration hints)                                                                                                                                                                                                                                                                                                                 |
| `bun site/scripts/check-doc-anchors.ts`                                                              | `doc-anchors: 249 anchors in 44 pages resolve`; the count is unchanged: 43 pages under `site/` plus `CHANGELOG.md`, which holds no anchor and is now checked as `site/changelog.md` shows it                                                                                                                                                                         |
| `grep -n '^## ' CHANGELOG.md`; the file from `## [0.2.0]` on, compared with `origin/main`'s by `cmp` | one `## [Unreleased]` (line 8), `## [0.2.0] - 2026-11-17` (160), `## [0.1.0] - 2026-11-13` (358); the 0.2.0 and 0.1.0 sections byte for byte identical; #191's entry kept                                                                                                                                                                                            |
| `~/code/tscache-reports/bin/heavy-run.sh "165 r2 ci" bun run ci` at `696ec8f0`                       | passed, exit 0: Vitest 197 files and 4102 tests; `docs:check` (`249 anchors in 44 pages resolve`, `12 diagrams in 107 pages parse`); `docs:build` complete; Playwright 230 passed (the `preview` server exits with code 143 when it is stopped, as before); every size within its budget (`worker` 21.53 kB of 22.08 kB); the bench smoke and the e2e bench smoke ok |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `e93f1d30`)                         | exit 0                                                                                                                                                                                                                                                                                                                                                               |

### Post-round-2 verification (head `4543fc0f`), not the gate

- **Security lane 4 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-165/security-4.md`):** P0 0, P1 0, P2 0, P3 0 (`Verdict: no findings`). Verified `writeAtomic` CSPRNG suffix + `wx` creation + same-dir rename + failure cleanup, linear heading/empty-item regexes, expanded-page include checking and `repoReader` boundary enforcement, `CHANGELOG.md` safety limits and Vue template hygiene, and unchanged `bun.lock`.
- **Neon advisory re-check:** 0 P0, 0 P1, 0 P2 (`Verdict: merge`; 1 P3 nit on CRLF own-line attribution fallback noted). Ready for Codex round 3.
