# Step 165 — the changelog on the site, the Unreleased workflow, and the backfill since 0.2.0

Branch: `docs/165-changelog-site` · Reviewer: the director's review ladder · Status: settled [p2-settled] after Codex round 9 (0 P0, 0 valid P1)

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

`git log --merges --oneline v0.2.0..HEAD`, updated after merging `origin/main` (`6d4a6a21`, at
`d223b408`), lists 50 merged pull requests: #143 to #186, merged on `main` before this branch left it; #190, which
arrived with the merge at `1fbce632`; #187, #189 and #191, which arrived with the merge at
`da42d2f1`; #188 and #192, which arrived with the merge at `4db1a588`; #193, which arrived with
the merge of `78fed13b`; #194, #195, #197 and #198, which arrived with the merge at `a15c24ba`; and
#199, #200 and #201, which arrived with the merge at `d223b408`.
Each one was sorted by what a user of the package, of an example or integration, or a reader of the
site sees, from the pull request's subject, its review file and `docs/releases/0.3.0.md`. Every
number from #143 to #201 is in one of three groups:

- **User-visible, with an entry:** memory budgets (#150) and the restore fix inside them (#159);
  calendar intervals and the `grid` entry (#161); deploy-skew detection (#180), with the superseded
  worker's deletions (#185) and the constructor-URL identity (#186) folded into its entries, since
  0.2.0 never had the feature; the load-stop and logout persistence fixes (#175); the joining tab
  with refused credentials (#160); the big-endian snapshot guard (#166); the integration seeding fix
  (#173); the error messages that no longer print snapshot values (#174, #177); the stable Solid 2.0
  upgrade of the integration and examples (#151), with the 2.0.4 patch (#194) folded into its
  entry, which names no patch version; the site's diagrams (#170, #171, #172, #179) and
  its guides for each feature, with the READMEs and site pages brought up to date after memory
  budgets (#156); persistence removals waiting for stop cleanup on open failures (#188), whose
  `Fixed` entry arrived with it from `main`; fetcher identity by imported URL (#193), which fixed
  code added since 0.2.0, so its entry is folded into the `Changed` entry on pages sharing a
  SharedWorker (internal settle round 1, F5); the logout fence for the relayed `clearAll` (#191),
  which closed a gap in the relay added since 0.2.0, so its `Fixed` entry from `main` is folded
  into the `Added` entry on `clearAll` reaching the other workers (internal settle round 2,
  S2-F3).
- **Internal, without an entry:** review checklists, workflow and agent rules, CI and hook changes,
  dev-dependency and Dependabot updates (the examples' chart library among them), mutation and size
  budgets, design and review-update documents, and the `docs/INDEX.md` re-measure (#143, #145, #152
  to #155, #157, #158, #163, #165, #167, #169, #176, #178, #181 to #184, #190); the director row of
  `AGENTS.md` (#187), the pre-commit type check (#189), the `.claude/settings.json` allow-list
  update (#192), the GitHub Actions Dependabot update for the scorecard workflow (#195), the CI
  phase parallelization and review locks (#197), the `guard-bash` block on hand-written CI
  stamps (#198), the step 155 review checklist §12 alignment (#199), the hooks running local
  binaries directly with clarified CI backstop comments (#200), and the dev-dependency update to
  Vite 8.4.0, Biome 2.6.9, Knip 6.49.0 and Fallow 3.50.0 that folds Dependabot #196 (#201; it
  changes `devDependencies` and the examples', reference clients' and site's dependencies only:
  `packages/tscache/package.json` keeps the `vite` peer range `^8.0.0` and has no `dependencies`).
- **Not in `v0.2.0..HEAD`, so without an entry:** #144 and #146 to #149, merged before `v0.2.0`
  and already part of 0.2.0; #162, #164 and #168, Dependabot pull requests closed without a merge;
  #196, a Dependabot pull request closed without a merge after #201 folded it (`gh pr view 196`:
  `CLOSED`, `mergedAt` null).

That is 22 user-visible, 28 internal and 9 outside `v0.2.0..HEAD`: the 59 numbers from #143 to #201,
and the 50 merges are the 22 plus the 28.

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

## Round 3 (Codex, head 8b0fe227)

Codex round 3 (`.reviews/step-165/round-3.md`): 0 P0, 3 P1, 4 P2, `Verdict: merge after fixes`. The
finding check (Claude Fable 5.2, `~/code/tscache-reports/reviews/step-165/check-3.md`): 4 valid,
2 partly, 0 invalid, 0 decision, 1 unverified (counted as valid). Before the fixes, `origin/main`
(`741913b6`: #194, #195, #197, #198) was merged at `a15c24ba`, which confirms R3-7's premise:
`git show origin/main:integrations/package.json` pins `solid-js` and `@solidjs/web` at `2.0.4`.
Every finding is fixed, the optional ones included.

| #    | Finding (Codex)                                                       | Check      | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | --------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P1. Duplicate sections in heading forms the guard did not read (R2-2) | valid      | `scripts/changelog.ts:33`: `UNRELEASED` accepts a closing sequence, `\](?:[ \t]+#+)?[ \t]*$`, so a second `## [Unreleased] ##` is refused as a second unreleased section. `:55-57`, `:105-112`: outside fenced code, a line starting with `[Unreleased]` or `[X.Y.Z]` (not a link reference definition, `[0.2.0]: url`) above a line matching `^ {0,3}-+[ \t]*$` throws `CHANGELOG.md line N underlines "…" as a heading: write it as a "## " heading`. The TSDoc of `release()` lists the heading forms it reads, refuses and does not read; `docs/releasing.md` says the same |
| R3-2 | P1. Empty nested list items passed the empty-release guard (R2-6)     | valid      | `scripts/changelog.ts:48-50`, `:165-166`: an entry is a non-heading line that still holds a letter or digit (`/[\p{L}\p{N}]/u`) once its leading list and block-quote markers, `^(?:\s*(?:[-*+>]\|\d+[.)])(?=\s\|$))*\s*`, are removed; `EMPTY_ITEM` is gone. The TSDoc says this is a line check that cannot see an HTML comment or an entity as empty. `docs/releasing.md` lists `-`, `- -` and `---` as not entries                                                                                                                                                          |
| R3-3 | P1. A ranged include failed on malformed frontmatter it leaves out    | valid      | `site/scripts/check-doc-anchors.ts:588-593`: `included()` catches a throw from `find(name, text)` and keeps `anchors: []`; the expanded page still decides the result, and an anchor from that file is reported on its expanded-page line                                                                                                                                                                                                                                                                                                                                       |
| R3-4 | P2. Worker naming conflated with supersession                         | partly     | `CHANGELOG.md:40-41`: "named after the tscache version and the fetcher module string its pages pass" ("its generation" dropped). `:84-85`: "Two such workers of one deploy each keep their own cache, both write to storage, and neither is superseded", as `sameGeneration` (`packages/tscache/src/rpc/generations.ts:164-173`) and its two-keys warning say. Same wording in `docs/releases/0.3.0.md:35-36`, which used "named by its generation … the fetcher module URL"                                                                                                    |
| R3-5 | P2. The memory-budget entry promised a refetch for cache-only reads   | partly     | `CHANGELOG.md:16-18` and `docs/releases/0.3.0.md:16-17`: "so a later read reports an evicted range as missing and, unless it is cache-only, fetches it again, and never takes it for a confirmed gap"                                                                                                                                                                                                                                                                                                                                                                           |
| R3-6 | P2. An anchor error could point at a line the page never includes     | valid      | `site/scripts/check-doc-anchors.ts:625-652`: `includedAt` attributes an anchor to an included file's line only when exactly one raw line of the page and its included files reads the same and that line, its file read on its own, holds an anchor with the same file and symbol; otherwise the error names the expanded-page line. A page's own line between two includes is counted too                                                                                                                                                                                      |
| R3-7 | P2. The Solid version would be stale at merge                         | unverified | `CHANGELOG.md:109-110`: "the stable Solid 2.0 release", so a patch bump such as #194 (2.0.4) does not make it stale; [The backfill](#the-backfill) runs through #198                                                                                                                                                                                                                                                                                                                                                                                                            |

### Fail-first runs

Each new test was written before its fix and run red, then green after it.

| Command                                                  | Before the fix                                                                                                                                                                                                                                                                                                                                                                                            | After     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `bunx vitest run scripts/changelog.test.ts`              | 4 failed, 34 passed. A second `## [Unreleased] ##` section with `- Left.` released (no throw); a file whose only unreleased heading is `## [Unreleased] ##` threw `no ## [Unreleased] section`; `[0.2.0] - 2026-11-17` underlined with `---` released `0.2.0` a second time (no throw); `### Fixed` above `- -` released (the loop's first new case; `* -`, `- 1.`, `> -` and `---` are in the same loop) | 38 passed |
| `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 3 failed, 93 passed. `FRAG.md{4,4}` with `---`, `a: [`, `---` on lines 1-3: the run threw the YAML parser's error; `A.md{1,1}` and `B.md{2,2}` with the dead anchor on `A.md:3` and fenced at `B.md:2`: `A.md:3: src/a.ts#gone: src/a.ts declares no gone`; a page's own line between two `A.md{1,1}` includes, the same text as `A.md:3`: also `A.md:3`                                                  | 96 passed |

The expected lines of the two attribution tests (11 and 7) were read from VitePress's expansion of
the same files, which wraps each include in `<!-- @include-start -->` and `<!-- @include-end -->`
lines. A guard test passed before and after, as it should: a setext-shaped pair inside fenced code,
and a link reference definition `[0.2.0]: url` above `---`, are not refused.

One-line mutants, each restored and re-run green (134 passed):

- `scripts/changelog.ts:166`, `WORDY.test(line.replace(CONTAINER_MARKERS, ""))` changed to
  `WORDY.test(line)`: "refuses an unreleased section whose only list items are empty" failed.
- `site/scripts/check-doc-anchors.ts:651`, `count === 1` changed to `count >= 1`: both
  "reports the expanded-page line …" tests failed.

### Verification after the fixes

| Command                                                                                              | Result                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts`                   | 2 files, 134 passed (38 and 96)                                                                                                                                                                                                                                                                                                                                                                                          |
| `bun run docs:check`                                                                                 | exit 0: `doc-anchors: 249 anchors in 44 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                                                                                                                                                                                                                                                                                        |
| `bun scripts/test-clocks.ts`                                                                         | `test-clocks: 248 files clean`                                                                                                                                                                                                                                                                                                                                                                                           |
| `tsc --noEmit -p .`, `tsc --noEmit -p site/scripts`, `bun run knip`                                  | exit 0; Knip no issues (the two configuration hints)                                                                                                                                                                                                                                                                                                                                                                     |
| `grep -n '^## ' CHANGELOG.md`; the file from `## [0.2.0]` on, compared with `origin/main`'s by `cmp` | one `## [Unreleased]` (line 8), `## [0.2.0] - 2026-11-17` (176), `## [0.1.0] - 2026-11-13` (374); the 0.2.0 and 0.1.0 sections byte for byte identical                                                                                                                                                                                                                                                                   |
| A `release()` dry run on this branch's `CHANGELOG.md` for `0.3.0`                                    | succeeds: the setext check finds no underlined release heading in the file                                                                                                                                                                                                                                                                                                                                               |
| `wc -c` of the indexed documents this round changed                                                  | `docs/INDEX.md` re-measured: `CHANGELOG.md` 61.3 KB, `docs/releasing.md` 21.2 KB, `docs/releases/` 29.7 KB                                                                                                                                                                                                                                                                                                               |
| `~/code/tscache-reports/bin/heavy-run.sh "165 r3-fixes ci" bun run ci` at `8bd341d0`                 | passed, exit 0, stamp `head=8bd341d0` `exit=0`: Vitest 199 files and 4160 tests; `docs:check` (`249 anchors in 44 pages resolve`, `12 diagrams in 107 pages parse`); `docs:build` complete; `event-orders (bound 5): 6/6 cases passed`; Playwright 232 passed (the `preview` server exits with code 143 when it is stopped, as before); every size within its budget (`worker` 21.59 kB of 22.08 kB); the bench smoke ok |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `741913b6`)                         | exit 0                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Round 4 (Codex, head f949056b)

Gate file `.reviews/step-165/round-4.md`, finding check `reviews/step-165/check-4.md` in
`tscache-reports`. `origin/main` moved to `d6391b46` (#199, internal; see
[The backfill](#the-backfill)). Every finding is fixed.

| #    | Finding (Codex)                                                         | Check       | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ----------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4-1 | P1. A multiline setext heading bypassed the duplicate-release guard     | valid       | `scripts/changelog.ts:106-164`: `walk` and `sectionStarts` tracks the first line of the open paragraph (outside fences; blank lines, fences, ATX headings, underlines and thematic breaks close it; a link reference definition does not start it) and throws when a `^ {0,3}-+[ \t]*$` underline closes a paragraph whose first line matches `SETEXT_TEXT`. A paragraph starting `Notes on` with `[0.3.0]` on its second line is no longer refused                                                                                                                                         |
| R4-2 | P1. Heading-only Unreleased sections could still cut a release          | valid       | `scripts/changelog.ts:166-220`: `isEntry` and `hasEntry` strips the container markers before the ATX test (`> ### Fixed`, `- ### Fixed` are headings, `- #123 is fixed.` is an entry), and drops a paragraph that starts with no marker and that `^ {0,3}(?:-+\|=+)[ \t]*$` closes; a list item above `---` stays an entry. The grammar boundary (a maintainer's tool for a Keep a Changelog file, not a CommonMark parser; HTML comments, entities and setext headings in block quotes or list items are documented limits) is in the TSDoc of `release()` and `docs/releasing.md:130-137` |
| R4-3 | P1. The default anchor check read excluded fragments as pages           | partly (P2) | `site/.vitepress/src-exclude.ts` exports `SRC_EXCLUDE`, which `site/.vitepress/config.ts:34` passes as `srcExclude` and `site/scripts/check-doc-anchors.ts:732-733` matches, relative to `site/`, with `node:path`'s `matchesGlob`. `site/README.md` is no longer a page: `docs:check` reports `249 anchors in 43 pages` (was 44; `bun site/scripts/check-doc-anchors.ts site/README.md` finds 0 anchors in it)                                                                                                                                                                             |
| R4-4 | P2. Mixed line endings could send a diagnostic to a line the page omits | valid       | `site/scripts/check-doc-anchors.ts:582-583`: `readText` replaces `\r\n?` with `\n`, as VitePress's `readTextFile` does, for each page and each included file                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R4-5 | P2. The memory-budget entry promised refetches without a fetcher        | partly      | `CHANGELOG.md:15-19` and `docs/releases/0.3.0.md:15-18`: "so an evicted range reads as not cached, never as a confirmed gap: a later read fetches it again when the client has a fetcher and the read is not cache-only, and otherwise returns it as an `uncached` miss". `docs/releases/0.3.0.md:34-36`: in the next session too, an evicted range reads as not cached, so a read fetches it again or returns it as an `uncached` miss                                                                                                                                                     |
| R4-6 | P2. The injected root did not control `@` includes                      | valid       | `site/scripts/check-doc-anchors.ts:121-124`: `renderer(root)` calls `disposeMdItInstance()` and creates VitePress's renderer for `join(root, "site")`; `run()` (`:768-770`) creates one and passes it to both `anchorReader(md)` and `includeExpander(md)`, so `noteCodeLines` wraps `md.inline.State` once per renderer. `anchorReader()` with no argument does the same for this repository                                                                                                                                                                                               |

### Fail-first runs

Each new test was written before its fix and run red, then green after it.

| Command                                                  | Before the fix                                                                                                                                                                                                                                                                                                                                                                           | After      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `bunx vitest run scripts/changelog.test.ts`              | 3 failed, 38 passed. `[0.3.0] -`, `2026-12-02`, `-----` released (no throw); a paragraph `Notes on`, `[0.3.0]` above `---` threw `underlines "[0.3.0]" as a heading` (a false refusal); `> ### Fixed` as the only content released (the loop's first case; `- ### Fixed`, `Fixed` above `-----`, `Fixed`/`more` above `-----`, `Fixed` above `=====` and above `-` are in the same loop) | 41 passed  |
| `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 3 failed, 97 passed. `site/snippets/frag.md{4,4}` with malformed YAML on lines 1-3: the run threw `YAMLException`; `B.md` in CRLF: `A.md:3: src/a.ts#gone: …` instead of the expanded-page line 11; `@/parts/b.md`: `Include file not found: <this worktree>/site/parts/b.md`                                                                                                            | 100 passed |

Guards that passed before and after, as they should: `- A fix.` above `---`, `- A fix.`/`more` above
`---`, `- #123 is fixed.`, `Fixed` above a blank line and `---`, and `Fixed` above `***` and `---` all
release; a CRLF page's own line between two includes reports the same expanded-page line (7) as the
LF page.

One-line mutants, each restored and re-run green:

- `scripts/changelog.ts:159`, `paragraph === undefined && !DEFINITION.test(line)` changed to
  `!DEFINITION.test(line)`: "refuses a release heading whose setext text runs over several lines"
  failed.
- `scripts/changelog.ts:202`, `pending = []` on an underline changed to `close()`: "refuses an
  unreleased section holding only group headings" failed.
- `scripts/changelog.ts:172`, `!ATX_HEADING.test(text)` changed to `!ATX_HEADING.test(line)`: the
  same test failed.
- `site/scripts/check-doc-anchors.ts:733`, `matchesGlob(relative("site", file), glob)` changed to
  `matchesGlob(file, glob)`: "reads a fragment the site excludes as no page …" failed.
- `site/scripts/check-doc-anchors.ts:583`, the `\r\n?` replacement removed: "reports the
  expanded-page line when a CRLF included file repeats the anchor's text" failed.
- `site/scripts/check-doc-anchors.ts:122`, `disposeMdItInstance()` removed: "resolves an @ include
  against the site of the repository it checks" failed.

### Not changed

`site/scripts/check-mermaid.ts:121` (`diagramReader`) also creates VitePress's renderer for the
real `site/` while its `run()` takes a `root`, and reads pages without normalizing line endings. Its
header documents that it does not load the site's config, and no finding names it; it is left for
a later step.

### Verification after the fixes

| Command                                                                                | Result                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts`     | 2 files, 141 passed (41 and 100)                                                                                                                                                                                                                                                                                                                                                                                                       |
| `bun run docs:check`                                                                   | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                                                                                                                                                                                                                                                                                                      |
| `bun scripts/test-clocks.ts`                                                           | `test-clocks: 248 files clean`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tsc -p .`, `tsc -p site/scripts`, `bunx biome check .`, `bun run knip`                | exit 0; Knip no issues (the two configuration hints)                                                                                                                                                                                                                                                                                                                                                                                   |
| The file from `## [0.2.0]` on, compared with `origin/main`'s byte for byte             | identical (50413 bytes); `## [Unreleased]` (line 8), `## [0.2.0] - 2026-11-17` (177), `## [0.1.0] - 2026-11-13` (375)                                                                                                                                                                                                                                                                                                                  |
| A `release()` dry run on this branch's `CHANGELOG.md` for `0.3.0`                      | succeeds                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `wc -c` of the indexed documents this round changed                                    | `docs/INDEX.md` re-measured: `CHANGELOG.md` 61.3 KB (61328 bytes, unchanged at one decimal), `docs/releasing.md` 21.2 to 21.7 KB, `docs/releases/` 29.7 to 29.8 KB                                                                                                                                                                                                                                                                     |
| `~/code/tscache-reports/bin/heavy-run.sh "165 r4-fixes ci" bun run ci` at `48c343e3`   | failed, exit 1, at `fallow audit`: `hasEntry` (cyclomatic 17, cognitive 26, CRAP 79.4) and the `sectionStarts` callback (cyclomatic 15, cognitive 17, CRAP 63.6) were above the complexity threshold; fixed by `5abb61e7`, which splits them with no change in behaviour                                                                                                                                                               |
| `~/code/tscache-reports/bin/heavy-run.sh "165 r4-fixes ci 2" bun run ci` at `5abb61e7` | passed, exit 0: `fallow audit` no issues in 18 changed files; Vitest 199 files and 4167 tests; `docs:check` (`249 anchors in 43 pages resolve`, `12 diagrams in 107 pages parse`); `docs:build` complete; `event-orders (bound 5): 6/6 cases passed`; Playwright 232 passed (the `preview` server exits with code 143 when it is stopped, as before); every size within its budget (`worker` 21.59 kB of 22.08 kB); the bench smoke ok |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `d6391b46`)           | exit 0                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Pre-review r5 (Claude Fable 5.2, head 562d84f8), not the gate

Pre-review file `reviews/step-165/pre-review-r5.md` in `tscache-reports`. `origin/main` moved to
`6d4a6a21` (#199, #200, #201, all internal; see [The backfill](#the-backfill)) and is merged at
`d223b408`: the one conflict, in `knip.jsonc`, keeps #201's removal of `ssh-keygen` from
`ignoreBinaries` and this step's `git-cliff` entry in `ignoreDependencies`. Every finding is fixed;
the guards take the review's second redesign option (strictly conservative, documented), with no
new dependency.

| #     | Finding (pre-review)                                                     | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR5-1 | P1. The R4-1 fix stopped refusing setext release headings below a block  | `scripts/changelog.ts:139-168`: `sectionStarts` tracks a run of lines that `endsRun` ends (a blank line, a fence, an ATX heading, a thematic break, a `-` or `=` underline, or a list or block-quote line) and throws when a hyphen underline closes a run any line of which matches `SETEXT_TEXT`, naming that line. A link reference definition (`[0.2.0]: url`) does not match `SETEXT_TEXT`, so `[0.2.0]: url` above `---` still releases. The TSDoc of `release()` and `docs/releasing.md:132-141` say the check refuses on doubt |
| PR5-2 | P1. `>### Fixed` and a definition-only `## [Unreleased]` cut a release   | `scripts/changelog.ts:51` and `:69`: `CONTAINER_MARKERS` and `MARKED` take `>` with or without a following space, as CommonMark does. `:176`: `isEntry` skips a link reference definition's first line once the markers are removed. A definition's title on a line of its own is listed as a limit in the TSDoc of `release()` and in `docs/releasing.md`                                                                                                                                                                             |
| PR5-3 | P2. The memory-budget sentence omitted two read outcomes                 | `CHANGELOG.md:15-17` and `docs/releases/0.3.0.md:15-16`: "with their coverage, so an evicted range reads as never fetched, never as a confirmed gap"; `docs/releases/0.3.0.md:30-33`: "and an evicted range reads as never fetched in the next session too". Neither lists read outcomes any more                                                                                                                                                                                                                                      |
| PR5-4 | P2. `sectionStarts` falsely refused a rule below a list                  | Fixed by PR5-1: a list or block-quote line ends the run, so `[0.2.0] changed the name:` / `- a` / `---` releases                                                                                                                                                                                                                                                                                                                                                                                                                       |
| PR5-5 | P2. The mermaid check kept the faults R4-4 and R4-6 fixed in the anchors | `site/scripts/check-mermaid.ts:126-133`: `renderer(root)` calls `disposeMdItInstance()` and creates VitePress's renderer for `join(root, "site")`, and `readText` replaces `\r\n?` with `\n`; `diagramReader(root)` (`:141`) uses the renderer and `run()` (`:592-595`) passes its `root` and reads pages with `readText`. The header says so. This closes the R4 "Not changed" note                                                                                                                                                   |

**Changed test.** "reads a setext heading whose text starts with other words as no release
heading", which expected `Notes on` / `[0.3.0]` / `---` to release, is replaced by "refuses release
heading text below other lines of a run that hyphens close" (`scripts/changelog.test.ts:269`), which
expects that input to throw. CommonMark reads it as one `Notes on [0.3.0]` heading, which is no
release heading, so the old expectation was right for CommonMark; the guard now refuses it on
purpose because it no longer works out where a paragraph starts (the review's suggested fix, which
names this effect). The base before R4 (`f949056b`) also refused it. The test's comment and
`docs/releasing.md` say so.

### Fail-first runs

Each new test was written before its fix and run red against the previous code (`git show
HEAD:<file>` written over the file, then the new file put back), then green.

| Command                                              | Before the fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | After     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `bunx vitest run scripts/changelog.test.ts`          | 4 failed, 39 passed. Run one by one through `release()`, every case behaved as the review said: `Notes on`, `<!-- note -->`, `Notes`/`=====`, `> ### Fixed`, `>### Fixed`, `- ### Fixed`, a bare `>`, `    code` and `[0.2.0]: url`/`"title"` above `[0.3.0] - 2026-12-02` and `---` all released; `[0.2.0] changed the name:` above `- a` (or `> a`) and `---` threw `underlines … as a heading`; `>### Fixed`, `>>### Fixed`, `[unreleased]: https://example.com/compare/v0.2.0...HEAD` and `> [unreleased]: …` as the only content released | 43 passed |
| `bunx vitest run site/scripts/check-mermaid.test.ts` | 2 failed, 46 passed. `@/parts/d.md` in a fixture root: `Include file not found: <this worktree>/site/parts/d.md`; a page with CR line endings before an include: the include's diagram reported at `site/page.md:4`, a page line holding no diagram, instead of line 12 of the expanded page                                                                                                                                                                                                                                                   | 48 passed |

One-line mutants, each restored and re-run green:

- `scripts/changelog.ts:140`, `MARKED.test(line)` dropped from `endsRun`: "reads a rule below a list
  item that follows release-like text as no heading" failed.
- `scripts/changelog.ts:140`, `UNDERLINE.test(line)` dropped from `endsRun`: the same test failed
  (`=====` case).
- `scripts/changelog.ts:163`, a `SETEXT_TEXT` line counted only right after a run ends (the R4
  first-line model): "refuses a release heading whose setext text runs over several lines",
  "refuses release heading text below other lines …" and "names the line …" failed.
- `scripts/changelog.ts:176`, `!DEFINITION.test(text)` dropped: "refuses an unreleased section
  holding only group headings" failed.
- `scripts/changelog.ts:69`, `MARKED` back to `[-*+>]` followed by a space: this survived at first;
  `>a` above `---` (PR5-4 test) and `>A fix.` above `---` (entry test) were added, and then "reads a
  rule below a list item …" and "takes a list item above a thematic break …" failed.
- `scripts/changelog.ts:51`, `CONTAINER_MARKERS` back to `[-*+>]` followed by a space: "refuses an
  unreleased section holding only group headings" failed.
- `site/scripts/check-mermaid.ts:127`, `disposeMdItInstance()` removed: both new mermaid tests
  failed.
- `site/scripts/check-mermaid.ts:133`, the `\r\n?` replacement removed: "reads a page's line endings
  as VitePress does, so a CR counts as a line" failed. A page with CRLF endings alone maps to the
  same lines either way (VitePress keeps the page's `\r` in `env.src`), so the test uses CR endings.

### Verification after the fixes

| Command                                                                                                                      | Result                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile` after the merge, then `bunx --no-install lefthook install` in the main checkout              | installed; `/usr/bin/grep -l worktrees <main checkout>/.git/hooks/*` prints nothing (exit 1)                                                                   |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-mermaid.test.ts site/scripts/check-doc-anchors.test.ts`        | 3 files, 191 passed                                                                                                                                            |
| `bun run docs:check`                                                                                                         | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                              |
| `bun scripts/test-clocks.ts`                                                                                                 | `test-clocks: 249 files clean`                                                                                                                                 |
| `tsc --noEmit -p .`, `-p site/scripts`, `-p packages/tscache`, `bunx biome check .`, `bun run knip`                          | exit 0; Knip no issues (the two configuration hints)                                                                                                           |
| `bun run fallow`                                                                                                             | `Metrics: dead code 0 · complexity 0 · duplication 0`; one diff-risk warning, the `git-cliff` entry in `.fallowrc.json`, there since round 1                   |
| The file from `## [0.2.0]` on, and the `## [0.2.0]` and `## [0.1.0]` sections, compared with `origin/main`'s (Python, bytes) | identical                                                                                                                                                      |
| A `release()` dry run on this branch's `CHANGELOG.md` for `0.3.0`                                                            | succeeds (25 bytes added)                                                                                                                                      |
| `wc -c` of the indexed documents this batch changed                                                                          | `docs/INDEX.md` re-measured: `CHANGELOG.md` 61.3 to 61.2 KB, `docs/releasing.md` 21.7 to 22.1 KB, `docs/releases/` 29.8 to 29.6 KB; `site/` 310.7 KB unchanged |

## Internal settle round 1 (not the gate)

Frozen head `80f7aa75`. Lanes A, B, C and D reviewed it, and a Claude Fable 5.2 validity check graded
their findings (`reviews/step-165/settle-1-validity.md` in `tscache-reports`): 0 valid P0, 1 valid P1
(F1), 6 valid P2 (F2, F3, F5, F6, F7, F9), 4 valid P3 (F4, F8, F10, F11), 1 observation valid but out
of scope (O1) and 1 decision (O2). Every valid finding except F4 is fixed. `packages/tscache/src/` and
`site/.vitepress/config.ts` are not changed.

| #   | Finding (validity check)                                                       | Action                                                                                                                                                                                                                                                                                                                              | Commit     |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| F1  | P1. The `itemParagraph` and fence-line guards of `hasEntry` survived mutation  | `scripts/changelog.test.ts`: `- ### Fixed` / `Added` / `---` and a lone ` ```md ` / ` ``` ` fence added to the refusal loop (`:343`); `- ...` / `A fix.` / `---` to the entry loop (`:386`); `[0.2.0] changed the name:` / a fence / `---` to the no-heading loop (`:311`)                                                          | `7b42e1e3` |
| F2  | P2. "Never missed" is false for marker lines that cannot interrupt a paragraph | `docs/releasing.md` and the TSDoc of `release()` say "is refused" and name the limit: a marker line such as `2) note`, a bare `*` or a marker indented four spaces still ends the run, so a setext heading wrapped over it is not refused. `hasEntry` and `MARKED` are unchanged                                                    | `73c8ae6a` |
| F3  | P2. `includedPages` duplicated VitePress's include scan for the log count      | `site/scripts/check-doc-anchors.ts`: `shownAnchors` returns `{ anchors, included }`, `included` being the distinct Markdown files in `env.includes` that are not pages; the log counts pages plus those. `includedPages`, `outsideCode`, their six regular expressions and the `dirname` and `normalize` imports are removed        | `e812a424` |
| F4  | P3. No check enforces the no-raw-HTML and no-`{{` rule for `CHANGELOG.md`      | Accepted as P3, not changed: nothing is wrong at `80f7aa75`, and an unclosed tag already fails `docs:build`. No `config.ts` check is added                                                                                                                                                                                          | —          |
| F5  | P2. The #193 fix to post-0.2.0 code sat under `### Fixed`                      | `CHANGELOG.md`: its substance, the `import.meta.resolve` fallback sentence included, is folded into the `Changed` entry on pages sharing a SharedWorker, which names "the 0.3.0 release notes" in prose; the `Fixed` entry is removed (seven `Fixed` entries remain under `## [Unreleased]`). [The backfill](#the-backfill) says so | `fca04ee2` |
| F6  | P2. `cliff()` passed the caller's `GIT_CLIFF_*` variables to git-cliff         | `scripts/changelog.ts`: `cliff(tag, cwd = ROOT)` is exported, leaves every variable starting with `GIT_CLIFF` out of git-cliff's environment and passes `--config <cwd>/cliff.toml`. `docs/releasing.md` says so                                                                                                                    | `9d38ec67` |
| F7  | P2. No test ran the pinned git-cliff against `cliff.toml`                      | `scripts/changelog.test.ts:509`: a throwaway `git init` repository holding a copy of `cliff.toml` and one commit, `GIT_CLIFF_OUTPUT=CHANGELOG.md` stubbed; `cliff("v9.9.9", dir)` exits 0, prints `## [9.9.9] - YYYY-MM-DD`, which `release()` accepts, and writes no `CHANGELOG.md`                                                | `9d38ec67` |
| F8  | P3. `diagramReader` left the LF conversion to `run()`                          | `site/scripts/check-mermaid.ts:148`: the returned reader converts `\r\n?` to `\n` itself. `site/scripts/check-mermaid.test.ts:126` calls it directly on an LF, a bare-CR and a CRLF page with an include                                                                                                                            | `71916b22` |
| F9  | P2. The format 2 sentences overstated what the reader checks                   | `CHANGELOG.md` and `docs/releases/0.3.0.md`: a reader whose time-zone data places a slot boundary (one of those instants) in another slot refuses the snapshot, or skips the stored page, which then reads as never fetched                                                                                                         | `fca04ee2` |
| F10 | P3. The two list-item fence fixtures were not valid CommonMark                 | `scripts/changelog.test.ts`: the `## [0.3.0]` lines inside the fences are indented two spaces, the assertions unchanged (`7b42e1e3`). The TSDoc and `docs/releasing.md` say a fence opened inside a list item is held open until its closing fence (`73c8ae6a`)                                                                     | both       |
| F11 | P3. The status line said round 3                                               | Line 3 updated with this record; `docs/INDEX.md` re-measured in `cf801deb`                                                                                                                                                                                                                                                          | —          |
| O1  | `gitLsFiles` in `check-doc-anchors.ts` splits on `\n` without `-z`             | Pre-existing and out of scope: left for a tooling chore                                                                                                                                                                                                                                                                             | —          |
| O2  | Decision 5's amendment called itself a user decision awaiting approval         | `docs/decisions/05-changelog.md:11`: "Step 165, on the user's request of 2026-11-30; proposed here and approved by the user's merge of this pull request", naming the heading-only git-cliff role as the step's own proposal (Decisions taken, item 1)                                                                              | `b34ca41d` |

**Removed tests.** The seven unit tests of `includedPages` (the "included pages" group of
`site/scripts/check-doc-anchors.test.ts`, added in this step, not Codex contract tests) are removed
with the function. Three tests of the count replace them (`:797`, `:809`, `:818`): a page including
one file twice, a second page including it with a range and a nested include count each file once
(4 pages); an include in fenced code counts, as VitePress expands it (2); a page another page
includes and an included `.ts` file do not count (2). The five log assertions "in 2 pages" pass
unchanged, and `bun site/scripts/check-doc-anchors.ts` prints `249 anchors in 43 pages resolve`
before and after the change.

### Mutants

Each was applied with `sed`, run with `bunx vitest run <test file>`, and restored from a copy; each
file then ran green again.

- `scripts/changelog.ts:185`, `itemParagraph` always `"marked"`: "refuses an unreleased section
  holding only group headings" failed on `- ### Fixed` / `Added` / `---`.
- `scripts/changelog.ts:185`, `itemParagraph` always `"none"`: "takes a list item above a thematic
  break, or one starting with #, for an entry" failed on `- ...` / `A fix.` / `---`.
- `scripts/changelog.ts:122`, `prose(line, i)` for a fence's opening line: "reads a rule below a list
  item that follows release-like text as no heading" failed (`line 9 underlines "[0.2.0] changed the
  name:"`), and "refuses an unreleased section holding only group headings" failed on
  ` ```md ` / ` ``` `.
- `scripts/changelog.ts:351`, the `GIT_CLIFF` filter replaced by `filter(() => true)`: "prints the
  release heading …" failed, `expected '' to match` the heading.
- `scripts/changelog.ts:356`, `"--tag", tag` dropped: the same test failed, `expected '##
  [Unreleased]' to match` the heading.
- `site/scripts/check-doc-anchors.ts:574`, `!names.has(p)` dropped, and separately
  `p.endsWith(".md")` dropped: "counts neither a page another page includes nor an included file
  that is not Markdown" failed each time; with nothing added, seven tests failed, the five "in 2
  pages" log tests among them.
- `site/scripts/check-mermaid.ts:148`, `const markdown = raw`: "counts a bare CR or a CRLF as a line
  ending when called directly" failed on the bare-CR page (`[2, undefined]` for `[5, undefined]`).
  The test was also run red before the fix, with the same result.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 189 passed (44, 96 and 49)                                                                                                                                                                                                                |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                                                                                                                  |
| `bun scripts/test-clocks.ts`                                                                                          | `test-clocks: 249 files clean`                                                                                                                                                                                                                     |
| `bun run typecheck`, `tsc -p site/scripts`, `bun run knip`, `bun run fallow` before each commit                       | exit 0; Knip no issues (the two configuration hints); Fallow `dead code 0 · complexity 0 · duplication 0`, with the `git-cliff` diff-risk warning there since round 1                                                                              |
| The file from `## [0.2.0]` on compared with `origin/main`'s (`6d4a6a21`), `shasum`                                    | identical                                                                                                                                                                                                                                          |
| A `release()` dry run on this branch's `CHANGELOG.md` for `0.3.0`                                                     | succeeds (25 bytes added)                                                                                                                                                                                                                          |
| `wc -c` of the indexed documents this round changed                                                                   | `docs/INDEX.md` re-measured: `docs/decisions/` 251.5 to 251.6 KB, `docs/releasing.md` 22.1 to 22.8 KB, `CHANGELOG.md` 61.2 to 61.1 KB; `docs/releases/` 29.6 KB and `site/` 310.7 KB of Markdown unchanged                                         |
| `~/code/tscache-reports/bin/heavy-run.sh "165 s1-fixes ci" bun run ci` at `cf801deb`                                  | passed, exit 0: Vitest 199 files and 4225 tests; `docs:check` as above; `docs:build` complete; `event-orders (bound 5): 6/6 cases passed`; Playwright 233 passed; every size within its budget (`worker` 21.59 kB of 22.08 kB); the bench smoke ok |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `6d4a6a21`)                                          | exit 0                                                                                                                                                                                                                                             |
| `/usr/bin/grep -l worktrees <main checkout>/.git/hooks/*`                                                             | prints nothing (exit 1)                                                                                                                                                                                                                            |

## Internal settle round 2 (not the gate)

Frozen head `2d8346b7`. Four lanes reviewed it (`reviews/step-165/settle-2-consolidated.md` in
`tscache-reports`): lane A (correctness and tests, Gemini 4 Neon) raised 3 findings (1 P1, 2 P2);
lane B (security, Claude Opus 5.5 through Antigravity, run 7, `security-7.md`) raised 1 P3 (S7.1);
lane C (gate mimic, Claude Opus 5.5) raised none (`Verdict: merge`); lane D (claims and prose,
Gemini 4 Neon) raised 2 (1 P1, 1 P2). A Claude Fable 5.2 validity check (`settle-2-validity.md`)
graded the six: 0 valid P0, 1 valid P1 (S2-F2), 2 valid P2 (S2-F1, partly; S2-F4), 3 valid P3
(S2-F3, partly; S2-F5; S2-F6), none invalid. Every finding is fixed. `packages/tscache/src/` and
`site/.vitepress/config.ts` are not changed.

| #     | Finding (validity check)                                                            | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S2-F1 | P2 (partly). The #188 entry implied deletion at resolve; #175 said "cleaned up"     | `bd5a65a2`. `CHANGELOG.md:143-151`: "a watermark moved back"; the call "used to resolve as soon as the cache's persistence stopped, with nothing deleted"; when the deletion fails, reaches its deadline or is abandoned on supersede, old records can still remain and a later session can load them, with the Persistence, Failures link of `:55`. `CHANGELOG.md:125-127`: "that cache's next removal tries to delete them"                                          |
| S2-F2 | P1. `pageLines()` mapped no page line before or after an include in any test        | `d5969dd4`. `site/scripts/check-doc-anchors.test.ts:731`: a page with a dead anchor on line 1, a whole-file include and a dead anchor on line 5 reports `site/page.md:1:` and `site/page.md:5:` (line 14 of the expanded page)                                                                                                                                                                                                                                         |
| S2-F3 | P3 (partly). The #191 logout fence sat under `### Fixed`                            | `bd5a65a2`. `CHANGELOG.md:56-64`: the `Added` entry on `clearAll` reaching the other workers says a worker that has run a `clearAll` loads nothing more from the database for its life and a persisted cache it first opens afterwards starts empty, as `docs/releases/0.3.0.md:58-62` does; the `Fixed` bullet is removed (6 `Fixed` entries remain). [The backfill](#the-backfill) says so                                                                           |
| S2-F4 | P2. Four branches of `scripts/changelog.ts` survived mutation                       | `e13a1953`. `scripts/changelog.test.ts:79` adds `["--other", "v0.3.0"]` to the refusal list; `:148` a `~~~` line inside a backtick fence, followed by `## [0.3.0] - 2026-12-05`, stays code; `:391` adds `-` / `Fixed` / `---` to the refusal loop; `:158` an unreleased section holding only ` ```ts ` / `const x = 1;` / ` ``` ` releases                                                                                                                            |
| S2-F5 | P3. No test read a bare-CR page                                                     | `d5969dd4`. `site/scripts/check-doc-anchors.test.ts:749-752`: the line-ending test runs for `"\r\n"` and `"\r"`                                                                                                                                                                                                                                                                                                                                                        |
| S2-F6 | P3 (S7.1). A lowercase `git_cliff__changelog__output` passed the `GIT_CLIFF` filter | `eb3e1617`. `scripts/changelog.ts:353`: `!key.toUpperCase().startsWith("GIT_CLIFF")`; the TSDoc (`:344-347`) and `docs/releasing.md:148-150` say "in any case". The real git-cliff test (`scripts/changelog.test.ts:530`) also stubs `git_cliff__changelog__output` to a file in its temporary repository and checks that neither file is written; run before the fix, it failed with `expected '' to match` the heading, so git-cliff 2.14.2 reads the lowercase name |

`docs/INDEX.md` is re-measured in `1c48d995`: `CHANGELOG.md` 61,132 to 61,391 bytes (61.1 to 61.4
KB); `docs/releasing.md` 22,757 to 22,811 bytes (22.8 KB, unchanged); no site page changed.

### Mutants

Each was applied with the Edit tool, run with `bunx vitest run <test file>`, and undone with the
Edit tool; each file then ran green again (`scripts/changelog.test.ts` 46 passed,
`site/scripts/check-doc-anchors.test.ts` 98 passed).

- mutant: broke `before` at `site/scripts/check-doc-anchors.ts:637` (set to 0 after the loop) ->
  "reports a page's own anchors before and after an include on the page's own lines" failed
  (`site/page.md, line 1 of the page with its includes expanded: …` for `site/page.md:1: …`);
  restored & green.
- mutant: broke the `after` offset at `site/scripts/check-doc-anchors.ts:647` (`return line`) ->
  the same test failed (`site/page.md:14: …` for `site/page.md:5: …`); restored & green.
- mutant: broke `/\r\n?/g` to `/\r\n/g` at `site/scripts/check-doc-anchors.ts:507` -> "reads a bare
  CR page's lines as an LF page's" failed (`site/page.md:3: …` for line 7 of the expanded page);
  restored & green.
- mutant: broke `args[0] === "--tag"` to `true` at `scripts/changelog.ts:79` -> "refuses a missing,
  unprefixed, zero-padded or prerelease tag, and extra arguments" failed (`expected [Function] to
  throw an error`); restored & green.
- mutant: broke `marker[0] === fence[0]` to `true` at `scripts/changelog.ts:98` -> "ends a fence
  only at a line of its own fence character" failed (`CHANGELOG.md already has a section for
  0.3.0`); restored & green.
- mutant: broke `text === ""` to `false` at `scripts/changelog.ts:185` -> "refuses an unreleased
  section holding only group headings" failed on `-` / `Fixed` / `---`; restored & green.
- mutant: broke the `code` callback to `() => {}` at `scripts/changelog.ts:221` -> "takes fenced
  code holding text for an entry" failed (`CHANGELOG.md has nothing under ## [Unreleased] to
  release`); restored & green.
- mutant: broke `key.toUpperCase().startsWith` to `key.startsWith` at `scripts/changelog.ts:353` ->
  "prints the release heading with the repository's cliff.toml, whatever GIT_CLIFF variable is
  set, in any case" failed (`expected '' to match` the heading); restored & green.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 193 passed (46, 98 and 49)                                                                                                                                   |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                                     |
| `bun scripts/test-clocks.ts`                                                                                          | `test-clocks: 249 files clean`                                                                                                                                        |
| `bun run typecheck`, `tsc --noEmit -p site/scripts`, `bun run knip`, `bun run fallow`                                 | exit 0; Knip no issues (the two configuration hints); Fallow `dead code 0 · complexity 0 · duplication 0`, with the `git-cliff` diff-risk warning there since round 1 |
| The file from `## [0.2.0]` on compared with `origin/main`'s (`6d4a6a21`), `shasum`                                    | identical (`47fae674…`); headings `## [Unreleased]` (8), `## [0.2.0] - 2026-11-17` (178), `## [0.1.0] - 2026-11-13` (376)                                             |
| A `release()` dry run on this branch's `CHANGELOG.md` for `0.3.0`                                                     | succeeds (25 bytes added)                                                                                                                                             |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `6d4a6a21`)                                          | exit 0                                                                                                                                                                |
| `/usr/bin/grep -l worktrees <main checkout>/.git/hooks/*`                                                             | prints nothing (exit 1)                                                                                                                                               |

## Security lane 7 (Claude, Antigravity Opus 5.5), not the gate

Run 7, head `2d8346b7`: P0 0, P1 0, P2 0, P3 1; S7.1 P3: fixed in `eb3e1617` (S2-F6 above).

## Internal settle round 3 (not the gate)

Frozen head `4f8a3fc0`. Four lanes reviewed it (`reviews/step-165/settle-3-consolidated.md` in
`tscache-reports`): lane A (correctness and tests, Claude Opus 5.5) raised 3 findings (1 P2, 2 P3);
lane B (security, Claude Opus 5.5, run 8, `security-8.md`) raised none; lane C (gate mimic, Gemini 4
Neon) raised none (`Verdict: merge`); lane D (claims and prose, Gemini 4 Neon) raised 2 (1 P2, 1 P3).
In all: 0 P0, 0 P1, 2 P2, 3 P3. Every finding is fixed. `packages/tscache/src/` and runtime code
are not changed.

| #     | Finding                                                                                  | Action                                                                                                                                                                                                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3-F1 | P2. `marker.length >= fence.length` in `closes()` survived both mutations                | `4377a20e`. `scripts/changelog.test.ts:138`: `~~~~` / `~~~` / `## [Unreleased]` / `~~~~` in the unreleased section releases, the heading staying code; `:147`: ` ``` ` / `## [0.2.0] - x` / ` ```` ` above the 0.2.0 section, released as `0.2.0`, throws `already has a section for 0.2.0` |
| S3-F2 | P2. The 0.3.0 persistence bullet left out what `CHANGELOG.md:19-22` qualifies            | `9ec07e45`. `docs/releases/0.3.0.md:30-34`: "once a flush succeeds the stored points and the next session's load stay within what the budget let the worker hold", and "Covered ranges with no point keep their small records."                                                             |
| S3-F3 | P3. The final `close()` in `hasEntry()` survived deletion                                | `4377a20e`. `scripts/changelog.test.ts:217`: `## [Unreleased]` / blank / `Fixed a crash.` at the end of the file, with no blank line after it, releases                                                                                                                                     |
| S3-F4 | P3. The header comment of `site/scripts/check-doc-anchors.ts` stated attribution loosely | `6fabaa08`. `site/scripts/check-doc-anchors.ts:25-29`: "when exactly one raw line of the page and the files it includes reads the same, and that line, its file read on its own, holds the anchor", as the `shownAnchors` and `includedAt` TSDoc says                                       |
| S3-F5 | P3. `CHANGELOG.md` said diagrams are checked "when the site is built"                    | `8da779c8`. `CHANGELOG.md:174-175`: "before the site is published", as `site/README.md:40-41` says                                                                                                                                                                                          |

`docs/INDEX.md` is re-measured in `24f0bb79`: `docs/releases/` 29,662 bytes (29.6 to 29.7 KB);
`CHANGELOG.md` 61,397 bytes (61.4 KB, unchanged).

### Mutants

Each was applied with the Edit tool, run with `bunx vitest run scripts/changelog.test.ts`, and
undone with the Edit tool; the file then ran green again (49 passed).

- mutant: broke `closes()` by dropping `&& marker.length >= fence.length` at
  `scripts/changelog.ts:99` -> "does not end a fence at a shorter line of its fence character"
  failed; restored & green.
- mutant: broke `>=` to `===` at `scripts/changelog.ts:99` -> "ends a fence at a longer line of its
  fence character" failed; restored & green.
- mutant: broke `hasEntry()` by removing the final `close()` at `scripts/changelog.ts:222` ->
  "takes a paragraph that ends the file with no blank line after it for an entry" failed; restored
  & green.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 196 passed                                                                                                                               |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                 |
| `bun scripts/test-clocks.ts`                                                                                          | `test-clocks: 249 files clean`                                                                                                                    |
| `bun run typecheck`, `tsc --noEmit -p site/scripts`, `bun run knip`, `bun run fallow`                                 | exit 0; Knip no issues (the two configuration hints); Fallow `dead code 0 · complexity 0 · duplication 0`, with the `git-cliff` diff-risk warning |
| The file from `## [0.2.0]` on compared with `origin/main`'s (`6d4a6a21`), `shasum`                                    | identical (`47fae674…`); headings `## [Unreleased]` (8), `## [0.2.0] - 2026-11-17` (178), `## [0.1.0] - 2026-11-13` (376)                         |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `6d4a6a21`)                                          | exit 0                                                                                                                                            |
| `/usr/bin/grep -l worktrees <main checkout>/.git/hooks/*`                                                             | prints nothing (exit 1)                                                                                                                           |

## Security lane 8 (Claude), not the gate

Run 8, head `4f8a3fc0`: P0 0, P1 0, P2 0.

## Security lane 9 (Claude), not the gate

Run 9, head `6ceeae2c`: P0 0, P1 0, P2 0 (`reviews/step-165/security-9.md` in `tscache-reports`).

## Finding check (claude-fable-5-2), round 5

`reviews/step-165/check-5.md` in `tscache-reports`, head `6ceeae2c`: 2 valid, 4 partly, 0 invalid,
0 decision.

## Round 5 (Codex, head 6ceeae2c)

Gate file `.reviews/step-165/round-5.md`. Every finding is fixed. `packages/tscache/src/` and
`site/.vitepress/config.ts` are not changed.

Decision #179 (the director's convergence breaker after round 3 of this guard family): the release
script's hand-written fence, heading and definition scanner had needed a fix in five rounds (R2-2,
R3-1, R4-1, PR5-1, R5-1). `scripts/changelog.ts` now reads `CHANGELOG.md` with markdown-it, the
CommonMark parser the site renders it with. `markdown-it@14.3.3` and `@types/markdown-it@14.2.0`
were already in `bun.lock` (through the site's VitePress and TypeDoc) and are promoted to root dev
dependencies in the same commit that imports them: no new package is installed. That commit's
`bun install` also wrote a nested `"@tscache/site/typedoc"` entry (`bun.lock:1726`) beside the
hoisted `"typedoc"` entry (`bun.lock:1590`): both resolve `typedoc@0.28.20` with the same sha512
integrity (`uSKqkh8…Appmplg==`), so no new tarball is trusted, and `bun install --frozen-lockfile`
exits 0 with no changes (S10.1). The promotion was taken under the user's standing grant of
2026-11-28, which covers dev dependencies, is logged as decision #179, and is approved by the user's
merge of this pull request, since `package.json` is a protected path (R7-7).

| #    | Finding (Codex)                                                                              | Check        | Miss class                                                                 | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5-1 | P1. A list-item fence can hide a duplicate release heading (R2-2)                            | valid        | Lane A, model and lens gap: CommonMark edge cases in a regex reader        | `f74e63b6`. `scripts/changelog.ts:87-105` (`sections`): a section starts at a `heading_open` token with tag `h2` and level 0, so a fence opened in a list item or a block quote ends where CommonMark ends it, and a heading inside code, a list item or a block quote starts none. `:176-191` (`refuseSetextReleases`) refuses a level-2 setext heading any line of whose text starts with `[Unreleased]` or `[X.Y.Z]`; `:197-218` (`unreleasedOf`) keeps the one-unreleased-section-first and duplicate-version rules, and also refuses a version named without brackets (`## 0.2.0`) |
| R5-2 | P1. The entry check misclassifies link definitions and prose (PR5-2)                         | valid        | Lane A, model and lens gap: CommonMark edge cases in a regex reader        | `f74e63b6`. `scripts/changelog.ts:107-153` (`visible`, `shows`, `hasEntry`): an entry is a letter or a digit in a token outside every heading (text, a code span, an image, fenced or indented code, an HTML block without its comments and tags). markdown-it takes a link reference definition out of the tokens however it is wrapped, so `[ref]:` above an indented URL is no entry, and `- [Performance]: Resolved a regression.` is a paragraph, so it is one                                                                                                                     |
| R5-3 | P1. Creating a second checker invalidates an existing Mermaid reader                         | partly (P2)  | Lane A, lens gap: the lifetime of `disposeMdItInstance()` across instances | `4007acf6`. `site/scripts/check-mermaid.ts:130` and `site/scripts/check-doc-anchors.ts:124` pass `{ highlight: () => "" }` to `createMarkdownRenderer`, so VitePress creates no Shiki highlighter and its dispose is a no-op (`vitepress/dist/node/chunk-BjrVv9r8.js:19610`). Neither reader uses rendered HTML                                                                                                                                                                                                                                                                         |
| R5-4 | P2. Include diagnostics can still point to a line the page omits (R3-6)                      | partly (nit) | Lane A, edge case: an inline include beside a ranged include               | `deb38991`. `site/scripts/check-doc-anchors.ts:608-629` (`insideIncludes`): an anchor is attributed to an included file only when its expanded line lies between the `<!-- @include-start: … -->` and `<!-- @include-end -->` lines VitePress writes around an own-line Markdown include (`chunk-BjrVv9r8.js:19341`), nested pairs counted; any other is reported on its line of the expanded page. The header comment (`:25-34`) and the `shownAnchors` TSDoc state this rule                                                                                                          |
| R5-5 | P2. The worker-sharing entry overstates when supersession is skipped (R3-4)                  | partly (P2)  | Lane D, prose precision                                                    | `b42011b5`. `CHANGELOG.md:86-91`: "Two workers that differ only in this way (the same worker URL, tscache version and resolved fetcher module, or one of them without a fetcher) each keep their own cache, both write to storage, and neither is superseded; workers that load different fetcher modules are ranked like two deploys, and the lower-ranked one is superseded", as `sameGeneration` (`packages/tscache/src/rpc/generations.ts:164-173`) and N140 decide                                                                                                                 |
| R5-6 | P2. The persistence entry still implies a worker-wide disk bound after a flush (R2-5, S3-F2) | partly (nit) | Lane D, prose precision                                                    | `b42011b5`, `7209e642`. `CHANGELOG.md:19-22`: "deleted from storage at its cache's next flush, so each cache's stored points stay within what memory held for it once that flush succeeds"; `docs/releases/0.3.0.md:30-35` says the same. `site/guides/persistence.md:56-59`, which check-5 names as making the same claim more strongly, now says the same per cache and that another cache's flush can succeed first                                                                                                                                                                  |

`docs/releasing.md` (`31569e52`) now says that the script reads the file with markdown-it and lists
what it refuses; the regex reader's documented limits are removed. `docs/INDEX.md` is re-measured
in `84e24105`: `docs/releasing.md` 22,172 bytes (22.8 to 22.2 KB), `CHANGELOG.md` 61,658 bytes (61.4
to 61.7 KB), `docs/releases/` 29,685 bytes (29.7 KB, unchanged). The `site/` row was not: after
`7209e642` edited `site/guides/persistence.md`, the 43 tracked site pages (`site/api/` excluded) are
310,838 bytes, 310.7 to 310.8 KB, re-measured after round 5 (SR5-F4 below).

### Behaviour that changes with the parser

- A level-2 setext heading that names no release (`Notes` above `-----`) now starts a section, as it
  does on the site, so entries below it are not under `## [Unreleased]`
  (`scripts/changelog.test.ts:438`).
- A heading indented as far as a list item's text after a blank line is part of that item, as
  CommonMark reads it, not a section (`scripts/changelog.test.ts:413`).
- HTML comments, character entities and a link reference definition's title on a line of its own
  are read as CommonMark reads them: a comment alone is no entry (`:497`), `&#65;` is one (`:519`).
- Fenced or indented code counts as an entry when it holds a letter or a digit, as before, so a fence
  holding only `---` is no entry (`:497`); the brief proposed any non-blank code, which would have
  loosened the previous rule.
- A carriage return that ends no line is refused (`:449`): CommonMark reads it as a line ending, so
  markdown-it's line numbers would no longer index the file's `\n`-split lines.

### Test inputs moved, no assertion changed

Three existing tests put a line indented two or more spaces right after the `- A fix.` list item
that `UNRELEASED` ends with. CommonMark, and so the site, reads such a line after a blank line as
part of that list item: `   ## [0.2.0]` is a heading inside the item, `  [0.2.0]` / `   ---  ` a
setext heading inside it, and `    code` a paragraph of it that `[0.3.0] - 2026-12-02` continues. A
new `TOP` paragraph (`scripts/changelog.test.ts:56-60`) now closes the list first in "reads an
indented or extra-spaced level-2 heading as a section, as Markdown does", "refuses a release or
unreleased heading underlined as a setext heading" and "refuses release heading text below other
lines of a run that hyphens close"; each keeps its assertions and every input. The comment in the
last one no longer says the refusal is "on doubt": CommonMark reads `Notes on` / `[0.3.0]` / `---` as
one heading.

### Fail-first runs

| Command                                                                                                                        | Before the fix                                                                                                                                                                                                                                                                                                                                                                                                                                                | After     |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The new `scripts/changelog.test.ts`, `-t release`, against `6ceeae2c`'s `scripts/changelog.ts` (a scratch copy, removed after) | 8 failed: R5-1 (list item, ordered list and block quote fences), R5-2 (wrapped definitions released; `- [Performance]: Resolved a regression.` refused), a heading indented into a list item, a version without brackets, a setext section that names no release, a carriage return that ends no line, and HTML comments or punctuation alone. "takes text beside an HTML comment, an entity, an image or an HTML block for an entry" passed before and after | 58 passed |
| `bunx vitest run scripts/check-mermaid.test.ts -t R5-3`                                                                        | 1 failed: `ShikiError: Shiki instance has been disposed`                                                                                                                                                                                                                                                                                                                                                                                                      | 50 passed |
| `bunx vitest run scripts/check-doc-anchors.test.ts -t R5-4` (in `site/`)                                                       | 1 failed: `FRAG.md:2: src/a.ts#gone: src/a.ts declares no gone` instead of `site/page.md, line 9 of the page with its includes expanded: …`                                                                                                                                                                                                                                                                                                                   | 99 passed |

### Mutants

Each was applied by a one-line text replacement, run with the file's tests, and replaced back; the
file then ran green again.

- mutant: broke `token.level === 0` to `true` at `scripts/changelog.ts:94` -> "reads a heading
  indented into a list item as part of the item, not a section" failed; restored & green.
- mutant: broke `headingDepth === 0 && shows(token)` to `shows(token)` at
  `scripts/changelog.ts:151` -> "refuses an unreleased section holding only group headings" and
  "refuses an unreleased section whose only list items are empty" failed; restored & green.
- mutant: broke the fence check `return WORDY.test(token.content)` to `return true` at
  `scripts/changelog.ts:128` -> "refuses an unreleased section holding only HTML comments or
  punctuation" and "… only group headings" (` ```md ` / ` ``` `) failed; restored & green.
- mutant: broke the `text` child test to `text_m` at `scripts/changelog.ts:110` -> 19 tests failed,
  "takes a list item that starts like a link reference definition for an entry (step 165 R5-2)"
  among them; restored & green.
- mutant: broke the setext refusal to `s.setext && false` at `scripts/changelog.ts:180` -> 4 setext
  refusal tests failed; restored & green.
- mutant: broke `(named?.[1] ?? named?.[2])` to `named?.[1]` at `scripts/changelog.ts:212` ->
  "refuses a version the file names without brackets" failed; restored & green.
- mutant: broke `cr !== -1` to `cr !== -1 && false` at `scripts/changelog.ts:164` -> "refuses a
  carriage return that ends no line" failed; restored & green.
- mutant: removed `{ highlight: () => "" }` at `site/scripts/check-mermaid.ts:130` -> "keeps reading
  a page with code after another reader is created (step 165 R5-3)" failed with `ShikiError`, and
  four later tests that use the file's first reader failed with it; restored & green.
- mutant: broke `inside[a.line - 1] === true` to `true` at `site/scripts/check-doc-anchors.ts:592`
  -> "reports the expanded-page line for an anchor an inline include assembles (step 165 R5-4)"
  failed, reporting `FRAG.md:2`; restored & green.

The same `highlight` option in `site/scripts/check-doc-anchors.ts:124` has no test that fails
without it: `anchorReader` only parses (`md.parse`), which never highlights.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 207 passed (58, 99, 50)                                                                                                                                                                                               |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                                                                                                              |
| `bun scripts/test-clocks.ts`                                                                                          | `test-clocks: 249 files clean`                                                                                                                                                                                                 |
| `tsc --noEmit -p .`, `tsc -p site`, `tsc -p site/scripts`, `bun run knip`, `bun run fallow`, `bun run fallow:health`  | exit 0; Knip no issues (the two configuration hints); Fallow warns that `markdown-it` is a dev dependency an entry imports (`scripts/*.ts` are entries) and keeps the `git-cliff` diff-risk warning; health 15 above threshold |
| A `release()` dry run on this branch's `CHANGELOG.md` for `9.9.9`, and for `0.2.0`                                    | succeeds (25 bytes added); refuses with `already has a section for 0.2.0`                                                                                                                                                      |
| The file from `## [0.2.0]` on compared with `origin/main`'s, `cmp`                                                    | identical                                                                                                                                                                                                                      |

## Security lane 10 (Claude Fable 5.2), not the gate

Run 10, head `62621cb2`: P0 0, P1 0, P2 0, nit 1 (`reviews/step-165/security-10.md` in
`tscache-reports`); S10.1 nit: fixed in `d6f88a36` (SR5-F6 below).

## Post-round-5 internal settle (not the gate)

Frozen head `62621cb2`. Four lanes reviewed it (`reviews/step-165/settle-r5-consolidated.md` in
`tscache-reports`): lane A (correctness and tests, Claude Opus 5.5) raised 2 findings (1 P2, 1 P3);
lane B (security, Claude Fable 5.2, run 10, `security-10.md`) raised 1 nit; lane C (gate mimic,
Gemini 4 Neon) raised 1 P2, the same as lane A's P3; lane D (claims and prose, Gemini 4 Neon) raised
3 (2 P2, 1 P3). In all, 7 raised and 6 unique: 0 P0, 0 P1, 4 P2, 1 P3, 1 nit. Every finding is
fixed. `packages/tscache/src/` and runtime code are not changed; only tests, comments and docs are.

| #      | Finding                                                                                               | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SR5-F1 | P2. Four branches of `scripts/changelog.ts` (`:43`, `:112`, `:131`, `:183`) survived mutation         | `508c4ccf`. `scripts/changelog.test.ts`: `<p></p>` in "refuses an unreleased section holding only HTML comments or punctuation" (`:497`); ``- `memoryStats()` `` in "takes text beside an HTML comment, an entity, an image, an HTML block or a code span for an entry" (`:519`); `[unreleased]` / `---` as the file's only unreleased heading refused "as a heading" (`:306`); `Notes on` / `  [0.3.0] - 2026-12-02` / `---` in "refuses release heading text below other lines of a run that hyphens close" (`:332`) |
| SR5-F2 | P2. The anchor check's comments overstated `insideIncludes`, and nested-pair depth had no anchor test | `13b4175f`. `site/scripts/check-doc-anchors.ts:25-34`, `:535-549` and `:614-620` now say that only an inline include outside every own-line Markdown include is reported on the expanded page; one inside such a pair is attributed as the pair's other lines are. `site/scripts/check-doc-anchors.test.ts:673`: a page includes `OUTER.md`, whose nested `INNER.md` include closes before `OUTER.md:5`'s dead anchor, reported as `OUTER.md:5`                                                                        |
| SR5-F3 | P2. `docs/releasing.md:127-128` listed `Fixed` underlined with hyphens as a group heading             | `03d44a45`. `docs/releasing.md:127-128` lists `### Fixed` or `> ### Fixed`; a top-level `Fixed` / `-----` is a level-2 setext heading, which starts a section (`:135-138`)                                                                                                                                                                                                                                                                                                                                             |
| SR5-F4 | P2. `docs/INDEX.md` sizes stale after `7209e642`                                                      | `e83f8792`. `wc -c`: `docs/releasing.md` 22,139 bytes (22.2 to 22.1 KB), the 43 tracked site pages (`site/api/` excluded) 310,838 bytes (310.7 to 310.8 KB); `CHANGELOG.md` 61,658 bytes (61.7 KB) and `docs/releases/` 29,685 bytes (29.7 KB) unchanged                                                                                                                                                                                                                                                               |
| SR5-F5 | P3. This file cited `sections` as `scripts/changelog.ts:87-104`                                       | `d6f88a36`. Cited as `:87-105`; the round 5 record also names the `site/` size its re-measure missed, and its citations of `site/scripts/check-doc-anchors.ts` and `scripts/changelog.test.ts` move to their lines after `508c4ccf` and `13b4175f`                                                                                                                                                                                                                                                                     |
| SR5-F6 | nit (S10.1). `bun.lock` gained a nested `typedoc` entry the record did not explain                    | `d6f88a36`. The round 5 record says `f74e63b6`'s `bun install` wrote `"@tscache/site/typedoc"` (`bun.lock:1726`): `typedoc@0.28.20` with the same sha512 integrity as the hoisted entry (`bun.lock:1590`), so no new tarball is trusted                                                                                                                                                                                                                                                                                |

### Mutants

Each was applied with the Edit tool, run with the file's tests, and undone with the Edit tool; the
file then ran green again (59 and 100 passed).

- mutant: broke `token.content.replace(COMMENT, "").replace(HTML_TAG, "")` to
  `token.content.replace(COMMENT, "")` at `scripts/changelog.ts:131` -> "refuses an unreleased
  section holding only HTML comments or punctuation" failed; restored & green.
- mutant: broke `visible` by dropping `|| child.type === "code_inline"` at `scripts/changelog.ts:112`
  -> "takes text beside an HTML comment, an entity, an image, an HTML block or a code span for an
  entry" failed; restored & green.
- mutant: broke `RELEASE_TEXT` by dropping its `/i` flag at `scripts/changelog.ts:43` -> "refuses a
  release or unreleased heading underlined as a setext heading", "refuses a release heading whose
  setext text runs over several lines" and "refuses release heading text below other lines of a run
  that hyphens close" failed (each holds an `[Unreleased]` input); restored & green. The new
  lowercase `[unreleased]` / `---` test passed under this mutant, since the pattern's own text is
  lowercase: the flag was already pinned, and the new test pins the refusal of that form.
- mutant: broke `RELEASE_TEXT.test(text.trimStart())` to `RELEASE_TEXT.test(text)` at
  `scripts/changelog.ts:183` -> "refuses release heading text below other lines of a run that
  hyphens close" failed on `Notes on` / `  [0.3.0] - 2026-12-02` / `---`; restored & green.
- mutant: broke `depth = marker === "end" ? Math.max(0, depth - 1) : depth + 1` to
  `depth = marker === "end" ? 0 : 1` at `site/scripts/check-doc-anchors.ts:626` (`:620` at
  `62621cb2`) -> "reports an anchor after a nested own-line include closes on the outer file's own
  line" failed, reporting `site/page.md, line 14 of the page with its includes expanded` instead of
  `OUTER.md:5`; restored & green.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                                                                                       | exit 0, `Checked 651 installs across 782 packages (no changes)`; `git status` clean                                                             |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 209 passed (59, 100, 50)                                                                                                               |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse`                                               |
| `bun scripts/test-clocks.ts`                                                                                          | `test-clocks: 249 files clean`                                                                                                                  |
| `bun run typecheck`, `tsc --noEmit -p site/scripts`, `bun run knip`, `bun run fallow`                                 | exit 0; Fallow keeps the two warnings round 5 recorded (`markdown-it` a dev dependency an entry imports, and the `git-cliff` diff-risk warning) |
| The file from `## [0.2.0]` on compared with `origin/main`'s (`6d4a6a21`), `shasum`                                    | identical (`47fae674…`)                                                                                                                         |
| `git merge-tree --write-tree origin/main HEAD` (`origin/main` at `6d4a6a21`)                                          | exit 0                                                                                                                                          |
| `/usr/bin/grep -l worktrees <main checkout>/.git/hooks/*`                                                             | prints nothing (exit 1)                                                                                                                         |

`bun run ci` runs under the heavy-job lock on the commit that records this section; its result goes
to the director's report, since recording it here would change the head it ran on.

## Finding check (claude-fable-5-2), round 6

`reviews/step-165/check-6.md` in `tscache-reports`, head `0d7b7bdc`: 3 valid, 1 partly, 0 invalid,
0 decision. After the check there is no P0 and no valid P1: R6-1 and R6-2 are P2, R6-3 and R6-4 nits.

## Round 6 (Codex, head 0d7b7bdc)

Codex round 6 (`gpt-6.2-sol`, `.reviews/step-165/round-6.md`): 0 P0, 2 P1, 2 P2,
`Verdict: merge after fixes`. Every finding is fixed with the check's class-closing fix, except
R6-4, where the director's brief scopes the bound to one writer rather than dropping it.
`packages/tscache/src/` and `site/.vitepress/config.ts` are not changed, and no dependency is added.

| #    | Finding (Codex)                                                               | Check        | Miss class                                                                             | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R6-1 | P1. The duplicate guard still accepts existing release headings               | valid (P2)   | Lane A, model gap: the guard listed heading shapes instead of reading the shown text   | `f75f0386`. `scripts/changelog.ts:92-126` (`sections`, `renderedText`): each section also keeps its shown text, the `content` of its inline `text`, `text_special` and `code_inline` children, with a line break as `\n`. `:250-257` (`unreleasedOf`) refuses when that text names the version with `(?<![\d.])X\.Y\.Z(?![\d.])`. `RELEASED` is removed. The TSDoc and `docs/releasing.md:131-133` say "names `X.Y.Z` anywhere in its text"                                                                                    |
| R6-2 | P1. A footnote definition can cut an empty release                            | valid (P2)   | Lane A, lens gap: "as the site shows them" claimed for a parser without the extensions | `f75f0386`. `scripts/changelog.ts:193-210` (`refuseFootnotes`, called at `:305` before `hasEntry`) refuses a line of an `inline` token under Unreleased that, trimmed at the start, matches `FOOTNOTE` (`:52`, `^\[\^[^\s\]]+\]:`). The parser comment (`:43-49`), the `release` TSDoc and `docs/releasing.md:133-136` now say the script reads CommonMark without VitePress's extensions, and site-only syntax is kept out by the entry rule; `docs/releasing.md:222-223` adds "no footnotes" beside raw HTML and `{{ ... }}` |
| R6-3 | P2. A nested inline include can still point the diagnostic at an omitted line | valid (nit)  | Lane A, edge case: an inline include nested in an own-line include                     | `a23f904b`. `site/scripts/check-doc-anchors.ts:588-597`: a page attributes no anchor when a raw line of it or of its included files holds an inline include (`assemblesLine`, `:612-619`: an include directive, matched as VitePress matches it, beside other text). Every line inside a pair is then a copy of a raw line. The header comment (`:25-34`) and the `shownAnchors` TSDoc say so                                                                                                                                  |
| R6-4 | P2. The per-cache disk bound still overstates what a flush guarantees         | partly (nit) | Lane D, prose precision: a single-writer bound stated without its condition            | `d4d5f8a1`. `CHANGELOG.md:19-25`, `docs/releases/0.3.0.md:30-38` and `site/guides/persistence.md:56-61` bound the bytes of points one worker stores for a cache by what its memory held for it at its last successful flush, only while that worker is the one writing. Where two workers of one generation both write (N140), storage can hold the pages of both until a full rewrite by one deletes the other's. The guide's "records" becomes "bytes of points"                                                             |

`docs/INDEX.md` is re-measured in `53a15866` (`wc -c`, 1 KB = 1,000 bytes): `docs/releasing.md`
22,670 bytes (22.1 to 22.7 KB), `docs/releases/` 29,936 bytes (29.7 to 29.9 KB), `CHANGELOG.md`
61,856 bytes (61.7 to 61.9 KB), the 43 tracked site pages (`site/api/` excluded) 311,145 bytes
(310.8 to 311.1 KB).

R6-1 refuses on doubt: a top-level heading such as `## Migrating from 0.3.0` blocks a 0.3.0 cut.
Mapping a soft or hard line break to `\n` goes beyond the check's three child types, so a setext
heading `Notes 1` / `0.2.0` / `---` is not read as `10.2.0`.

### Fail-first runs

| Command                                                                                                                           | Before the fix                                                                                                                                                                                                                                                   | After      |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The new `scripts/changelog.test.ts` against `0d7b7bdc`'s `scripts/changelog.ts` (`git show HEAD:…` over the file, put back after) | 2 failed: "refuses a version the file names anywhere in a heading's text (step 165 R6-1)" and "refuses a footnote definition under unreleased (step 165 R6-2)". "does not read a version inside a longer one (step 165 R6-1)" passed: the old guard was anchored | 62 passed  |
| The new `site/scripts/check-doc-anchors.test.ts` against `0d7b7bdc`'s `site/scripts/check-doc-anchors.ts` (in `site/`)            | 1 failed: "… inside an own-line include (step 165 R6-3)" reported `FRAG.md:2: src/a.ts#gone: src/a.ts declares no gone` instead of `site/page.md, line 13 of the page with its includes expanded: …`                                                             | 101 passed |

### Mutants

Each was applied with `sed` (or `perl`) to a copy of the fixed file written over it, run with the
file's tests, and the fixed file copied back; the file then ran green again (62 and 101 passed).

- mutant: broke `named.test(s.rendered)` to `named.test(s.text)` at `scripts/changelog.ts:255` ->
  "refuses a version the file names anywhere in a heading's text (step 165 R6-1)" failed (on
  `## 0&#46;2.0`); restored & green.
- mutant: dropped the lookbehind `(?<![\\d.])` from the pattern at `scripts/changelog.ts:253` ->
  "does not read a version inside a longer one (step 165 R6-1)" failed (`[10.2.0]`); restored &
  green.
- mutant: dropped the lookahead `(?![\\d.])` from the pattern at `scripts/changelog.ts:253` -> "does
  not read a version inside a longer one (step 165 R6-1)" failed (`[0.2.01]`); restored & green.
- mutant: broke `renderedText`'s line break `return "\n";` to `return "";` at
  `scripts/changelog.ts:122` -> "refuses a version the file names anywhere in a heading's text (step
  165 R6-1)" failed (the `Notes 1` / `0.2.0` / `---` setext heading); restored & green.
- mutant: removed `refuseFootnotes(body);` at `scripts/changelog.ts:305` -> "refuses a footnote
  definition under unreleased (step 165 R6-2)" failed; restored & green.
- mutant: broke `!assembles && inside[a.line - 1] === true` to `inside[a.line - 1] === true` at
  `site/scripts/check-doc-anchors.ts:596` -> "reports the expanded-page line for an anchor an inline
  include assembles inside an own-line include (step 165 R6-3)" failed, reporting `FRAG.md:2`;
  restored & green.
- mutant: broke `return rest !== line && rest.trim() !== "";` to `return rest.trim() !== "";` at
  `site/scripts/check-doc-anchors.ts:618` -> 5 attribution tests failed, "reports an anchor a page
  includes whole once, on the included file's own line" among them; restored & green.

### Verification after the fixes

| Command                                                                                                               | Result                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts site/scripts/check-mermaid.test.ts` | 3 files, 213 passed (62, 101, 50)                                                                 |
| `bun run docs:check`                                                                                                  | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse` |
| `biome check scripts/ site/scripts/`, `tsc -p .`, `tsc -p site/scripts`; the pre-commit hook's `bun run typecheck`    | exit 0                                                                                            |
| A `release()` dry run on this branch's `CHANGELOG.md` for `9.9.9`, and for `0.2.0`                                    | succeeds (25 bytes added); refuses with `already has a section for 0.2.0`                         |
| The file from `## [0.2.0]` on compared with `main`'s (`6d4a6a21`), `shasum`                                           | identical (`47fae674…`)                                                                           |

`bun run ci` runs under the heavy-job lock on the commit that records this section; its result goes
to the director's report, since recording it here would change the head it ran on.

## Post-round-6 settle (Neon re-check + Security run 12), not the gate

Head `e2eef729`. Two reviews read `0d7b7bdc..e2eef729` (in `tscache-reports`,
`reviews/step-165/`): the Neon re-check of lanes C and D (Gemini 4 Neon, `settle-r6-recheck.md`)
raised 2 (1 P1, 1 P2), and security run 12 (Claude Opus 5.5, `security-12.md`) raised 3 (1
low-medium, 1 low, 1 nit). Neon's P1 and S12.1 are the same finding, so 4 are unique. Every one is
fixed. `packages/tscache/src/` and runtime code are not changed.

| #      | Finding                                                                                                                                                                                                                                                                                                                                     | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SR6-F1 | Neon P1, S12.1. A footnote definition shaped like a link reference definition (`[^1]: https://example.com` above a lazy line, or `[^background]: foo` above a blank line and an indented paragraph) left no `inline` token, so `refuseFootnotes` missed it, while the site's footnote plugin read both lines as a footnote and dropped them | `43e57824`. `scripts/changelog.ts:216-239` (`refuseFootnoteReferences`, called at `:338-342` after `refuseFootnotes`) parses the Unreleased section's lines alone, from its heading's end to the next section, with an `env` object, and refuses when `env.references` holds a key starting with `^`, naming the line at which a prefix of the section first defines one. A definition in fenced or indented code never enters `env.references`, and one in an older section is outside the range. `scripts/changelog.test.ts:519`: both scenarios, and `> [^1]: url`, refused on their lines; a fenced `[^1]: url` under Unreleased and `[^old]: url` below `## [0.1.0]` are released |
| SR6-F2 | S12.2. `FOOTNOTE` refused any whitespace in a label; the site's plugin refuses only U+0020, so `[^a<TAB>b]: Fixed the bug.` counted as an entry the site drops                                                                                                                                                                              | `43e57824`. `scripts/changelog.ts:56`: `FOOTNOTE` is `/^\[\^[^ \]]+\]:/`. `scripts/changelog.test.ts:512` refuses `[^a\tb]: Fixed the bug.` on line 9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| SR6-F3 | S12.3 (nit). The lookahead `(?![\d.])` also rejected a trailing full stop, so `## Release 0.2.0.` did not name 0.2.0                                                                                                                                                                                                                        | `43e57824`. `scripts/changelog.ts:283`: the lookahead is `(?!\.?\d)`. `scripts/changelog.test.ts:468` refuses `## Release 0.2.0.`; "does not read a version inside a longer one (step 165 R6-1)" adds `## [0.2.0.1] - 2026-11-17`, still released                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| SR6-F4 | Neon P2. `<!--@include: ./PART1.txt--><!--@include: ./PART2.txt-->` stripped to an empty line under the `/g` replace, so `assemblesLine` returned false and the assembled line was attributed to a raw line                                                                                                                                 | `2db830b9`. `site/scripts/check-doc-anchors.ts:619-625` (`assemblesLine`) counts the directives with `line.match(INCLUDE_DIRECTIVE)` (which leaves `lastIndex` at 0): two or more, or one beside other text, assemble a line. `site/scripts/check-doc-anchors.test.ts:694`: two adjacent includes in an own-line `OUTER.md` assemble a dead link, reported as `site/page.md, line 13 of the page with its includes expanded`                                                                                                                                                                                                                                                           |

### Fail-first runs

| Command                                                                                                                                                                         | Before the fix                                                                                                                                                                                                                                                                                            | After                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts` with the new tests, `e2eef729`'s two source files copied over the fixed ones, put back after | 4 failed, 163 passed: "refuses a version followed by a full stop", "refuses a footnote label with a tab, …", "refuses a footnote definition CommonMark reads as a link reference definition" and "reports the expanded-page line for an anchor two adjacent includes assemble inside an own-line include" | 167 passed (65, 102) |

### Mutants

Each was applied with a one-occurrence string replace to the fixed file, run with the file's tests,
and the fixed file copied back from a saved copy (`cmp` equal); the file then ran green again (65
and 102 passed).

- mutant: broke `key.startsWith("^")` to `key.startsWith("^^")` at `scripts/changelog.ts:231` ->
  "refuses a footnote definition CommonMark reads as a link reference definition" failed; restored
  & green.
- mutant: broke `found[1]?.line ?? lines.length,` to `lines.length,` at `scripts/changelog.ts:341`
  -> the same test failed (the `[^old]: url` below `## [0.1.0]` was refused); restored & green.
- mutant: broke `FOOTNOTE`'s `[^ \]]` back to `[^\s\]]` at `scripts/changelog.ts:56` -> "refuses a
  footnote label with a tab, which the site still reads as a footnote" failed; restored & green.
- mutant: broke `(?!\\.?\\d)` back to `(?![\\d.])` at `scripts/changelog.ts:283` -> "refuses a
  version followed by a full stop" failed; restored & green.
- mutant: broke `(?!\\.?\\d)` to `(?!\\d)` at `scripts/changelog.ts:283` -> "does not read a
  version inside a longer one (step 165 R6-1)" failed (`[0.2.0.1]`); restored & green.
- mutant: broke `hits.length > 1 ||` to `false ||` at `site/scripts/check-doc-anchors.ts:622` ->
  "reports the expanded-page line for an anchor two adjacent includes assemble inside an own-line
  include" failed; restored & green.

### Verification after the fixes

| Command                                                                                                           | Result                                                                                            |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts site/scripts/check-doc-anchors.test.ts`                                | 2 files, 167 passed (65, 102)                                                                     |
| `bun run docs:check`                                                                                              | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse` |
| `biome check` on the four changed files, `bun run typecheck`, `tsc --noEmit -p site/scripts`                      | exit 0                                                                                            |
| `CHANGELOG.md` from `## [0.2.0]` on (both `0.2.0` and `0.1.0`), this branch against `main` (`6d4a6a21`), `shasum` | identical (`47fae674…`); `CHANGELOG.md` is not changed by this settle                             |

`bun run ci` runs under the heavy-job lock on the commit that records this section; its result goes
to the director's report, since recording it here would change the head it ran on.

## Finding check (claude-fable-5-2), round 7

`reviews/step-165/check-7.md` in `tscache-reports`, head `068a7da7`: 6 valid, 1 partly, 0 invalid,
1 decision. After the check there is no P0 and no valid P1: R7-2 and R7-3 are P2, the other six
nits. The round file holds eight findings; the trailing nit is R7-8.

## Round 7 (Codex, head 068a7da7)

Codex round 7 (`.reviews/step-165/round-7.md`): 0 P0, 3 P1, 4 P2, 1 nit, `Verdict: merge after
fixes`. Every finding is resolved with the check's fix. `packages/tscache/src/` and
`site/.vitepress/config.ts` are not changed, and no dependency is added.

| #    | Finding (Codex)                                                      | Check          | Miss class                                                                     | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---- | -------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R7-1 | P1. A valid Markdown link reference blocks a release                 | valid (nit)    | Lane A, prose precision: a fail-safe refusal worded as a fact                  | `f8e2338a`. The refusal stays: markdown-it's key reads a tab as a space, so `[^a b]` (a link on the site) cannot be told from `[^a<TAB>b]` (a footnote) without a hand-written scan, the family decision #179 ended. `scripts/changelog.ts:260` now says the line "defines a link label starting with `^`, which the site can read as a footnote"; the `refuseFootnoteReferences` and `release` TSDoc and `docs/releasing.md:134-136` and `:229-231` say the same. `scripts/changelog.test.ts:565` pins Codex's input as refused on line 11                                                                                                                                                                                                                                                                                                              |
| R7-2 | P1. A formatted duplicate Unreleased heading survives a release      | valid (P2)     | Lane A, model gap: R6-1 moved only the version guard to shown text             | `f8e2338a`. `scripts/changelog.ts:291-305` (`unreleasedOf`): the section cut is still the first whose raw text is `[Unreleased]` in any case, since the splice rewrites that line; any other section whose `rendered` text matches `/\bunreleased\b/i` is refused. TSDoc and `docs/releasing.md:131-133` say a heading such as `## Unreleased notes` is refused too. `scripts/changelog.test.ts:272`: `## **[Unreleased]**`, `## [Unreleased](url)`, `## \[Unreleased\]`, `## Unreleased`, `## [Unreleased] - TBD`, `## unreleased notes`, `## [Un&#114;eleased]` and a setext `**[Unreleased]**` refused; `## Notes on unreleasedness` released                                                                                                                                                                                                         |
| R7-3 | P1. A checked placeholder can cut an empty release                   | valid (P2)     | Lane A, lens gap: R6-2's class (a VitePress extension the script does not run) | `f8e2338a`. Instance: `scripts/changelog.ts:64` (`TASK`, the plugin's predicate: `[`, `x`, `X`, space or no-break space, `]`, space or no-break space) and `:187-199` (`hasEntry`): an `inline` token after `paragraph_open` and `list_item_open` whose text starts with `TASK` is read without its first child's first three characters, as the plugin slices them. `scripts/changelog.test.ts:767` refuses `- [x] ...`, `- [ ] ...`, `- [X] ---`, `- [x]\u00a0...`, `1. [x] ...` and `- - [x] ...`; `:788` releases `- [x] Fixed a crash.`, `- [x]`, `[x] ...` and `> [x] ...`. Class: `scripts/changelog.ts:43-51`, the `release` TSDoc and `docs/releasing.md:138-143`, `:231-234` name emoji shortcodes, attribute braces, custom containers and `[[toc]]` as kept out by rule and call the entry check a CommonMark floor against an empty section |
| R7-4 | P2. A multiline include points the diagnostic at an omitted line     | valid (nit)    | Lane A, edge case: third shape of one rule (after R6-3 and SR6-F4)             | `c4e2c6ca`. `site/scripts/check-doc-anchors.ts:622-642` (`holdsInlineInclude`, `isOwnLine`) replaces the per-line `assemblesLine`: a file holds an inline include when any `INCLUDE_DIRECTIVE` match over its whole source is not on its own line as VitePress's `isOwnLine` reads it (`chunk-BjrVv9r8.js:19361-19364`), which covers inline, adjacent and multi-line directives. `site/scripts/check-doc-anchors.test.ts:694`: Codex's split `PART.txt` directive is reported on line 13 of the expanded page; `:715`: an own-line include split over three lines still names `INNER.md:3`                                                                                                                                                                                                                                                              |
| R7-5 | P2. The changelog promises supersession without the workers' channel | partly (nit)   | Lane D, prose precision: a guarantee stated without its condition              | `b59723cc`. `CHANGELOG.md:49-54` and `docs/releases/0.3.0.md:50-53` say "one writer again, within the limits in [What takes no part](…/guides/workers#what-takes-no-part)", the form the `clearAll` entries use. That section says a SharedWorker without `BroadcastChannel` takes no part and that every browser with `SharedWorker` has it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R7-6 | P2. The backfill omits the stale-worker version warning              | valid (nit)    | Lane D, scope: a development diagnostic of N136 left out of the backfill       | `b59723cc`. `CHANGELOG.md:115-117` and Compatibility in `docs/releases/0.3.0.md:104-106`: a development build also warns once when the worker script a page reaches is of another tscache version or reports none (`warnWorkerLib`, `client/dev.ts:96-106`); nothing is refused for it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R7-7 | P2. The root dependency additions lack recorded user approval        | decision (nit) | Record: whose approval the round 5 record names                                | No code change. The round 5 record above now says the promotion of `markdown-it` and `@types/markdown-it`, already in `bun.lock`, was taken under the user's standing grant of 2026-11-28, which covers dev dependencies, is logged as decision #179, and is approved by the user's merge of this pull request (`package.json` is a protected path)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| R7-8 | nit. The review summary still says round 6 is pending                | valid (nit)    | Record: a hand-kept count on the status line (second time, after F11)          | This commit. Line 3 drops the round count and reads "Status: Codex round 7 fixed; awaiting round 8"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`docs/INDEX.md` is re-measured in `6a53566d` (`wc -c`, 1 KB = 1,000 bytes): `docs/releasing.md`
23,660 bytes (22.7 to 23.7 KB), `docs/releases/` 30,245 bytes (29.9 to 30.2 KB), `CHANGELOG.md`
62,100 bytes (61.9 to 62.1 KB). The 43 tracked site pages (`site/api/` excluded) are unchanged at
311,145 bytes. `56d68d6b` rewraps two doc comments the fixes ran past 100 columns.

R7-2 refuses on doubt, as R6-1 does: any other top-level heading naming "unreleased" as a word
blocks a cut. R7-1 also refuses on doubt: rename a `^` link label to release.

### Fail-first runs

| Command                                                                                                                                        | Before the fix                                                                                                                                                                                                                                                         | After      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The new `scripts/changelog.test.ts` against `068a7da7`'s `scripts/changelog.ts` (`git show HEAD:…` over the file, put back after, `cmp` equal) | 4 failed, 65 passed: R7-2's formatted-heading test, R7-3's task-list refusal test, and the R7-1 test and "refuses a footnote definition CommonMark reads as a link reference definition", both on the old message only (the refusal itself is unchanged)               | 69 passed  |
| The new `site/scripts/check-doc-anchors.test.ts` against `068a7da7`'s `site/scripts/check-doc-anchors.ts`                                      | 1 failed, 103 passed: the R7-4 split-directive test reported `FRAG.md:2: src/a.ts#gone: src/a.ts declares no gone` instead of `site/page.md, line 13 of the page with its includes expanded: …`. The own-line guard passed (the old per-line check also attributed it) | 104 passed |

### Mutants

Each was applied as a one-occurrence string replace to the fixed file, run with the file's tests,
and the fixed file copied back from a saved copy (`cmp` equal); the file then ran green again (69
and 104 passed).

- mutant: broke `/\bunreleased\b/i.test(s.rendered)` to `/\bunreleased\b/i.test(s.text)` at
  `scripts/changelog.ts:300` -> "refuses a second unreleased heading however it is formatted (step
  165 R7-2)" failed (`## [Un&#114;eleased]`); restored & green.
- mutant: broke `/\bunreleased\b/i` to `/unreleased/i` at `scripts/changelog.ts:300` -> the same
  test failed (`## Notes on unreleasedness` refused); restored & green.
- mutant: broke `visible(child, task && i === 0 ? child.content.slice(3) : undefined)` to
  `visible(child, undefined)` at `scripts/changelog.ts:173` -> "refuses an unreleased section whose
  only task-list items show no text (step 165 R7-3)" failed; restored & green.
- mutant: removed `tokens[i - 2]?.type === "list_item_open" &&` at `scripts/changelog.ts:195` ->
  "takes a task-list item with text for an entry (step 165 R7-3)" failed (`[x] ...` at the top
  level); restored & green.
- mutant: broke `TASK`'s `][ \u00a0]` to `][ ]` at `scripts/changelog.ts:64` -> "refuses an
  unreleased section whose only task-list items show no text (step 165 R7-3)" failed
  (`- [x]\u00a0...`); restored & green. Dropping the no-break space inside the box instead survives:
  a box of a space or a no-break space holds no letter or digit, so reading it or not changes no
  result. The test's `- [\u00a0] ...` case, which could not tell, was replaced by `- [x]\u00a0...`.
- mutant: broke `holdsInlineInclude(raw.join("\n")),` to `raw.some(holdsInlineInclude),` (the
  per-line check) at `site/scripts/check-doc-anchors.ts:592` -> "reports the expanded-page line for
  an anchor an include split over two lines assembles inside an own-line include (step 165 R7-4)"
  failed; restored & green.
- mutant: broke `!isOwnLine(text, match.index, match[0].length)` to
  `!isOwnLine(text, match.index, match[0].length) || match[0].includes("\n")` at
  `site/scripts/check-doc-anchors.ts:624` -> "reports an anchor on the included file's own line when
  an own-line include runs over two lines (step 165 R7-4)" failed; restored & green.
- mutant: broke `src.slice(offset + length, after).trim() === ""` to `true` at
  `site/scripts/check-doc-anchors.ts:638` -> the R6-3 and R7-4 expanded-page tests failed; restored &
  green.

### Verification after the fixes

| Command                                                                                                  | Result                                                                                            |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts` and `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 69 passed; 104 passed                                                                             |
| `bun run docs:check`                                                                                     | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse` |
| `biome check` on the four changed script files, `bun run typecheck`                                      | exit 0                                                                                            |
| A `release()` dry run on this branch's `CHANGELOG.md` for `9.9.9`, and for `0.2.0`                       | succeeds (25 bytes added); refuses with `already has a section for 0.2.0`                         |
| `CHANGELOG.md` from `## [0.2.0]` on (both `0.2.0` and `0.1.0`), this branch against `main`, `shasum`     | identical (`47fae674…`)                                                                           |

`bun run ci` runs under the heavy-job lock on the commit that records this section; its result goes
to the director's report, since recording it here would change the head it ran on.

## Finding check (claude-fable-5-2), round 8

`reviews/step-165/check-8.md` in `tscache-reports`, head `29b76488`: 4 valid, 1 partly, 0 invalid,
0 decision. After the check there is no P0 and no valid P1: R8-1 is P2 (Codex graded it P0), the
other four nits.

## Round 8 (Codex, head 29b76488)

Codex round 8 (`.reviews/step-165/round-8.md`): 1 P0, 4 P2, `Verdict: block`. Every finding is
resolved with the check's fix. `packages/tscache/src/`, `site/.vitepress/config.ts` and
`docs/architecture.md` are not changed, and no dependency is added.

| #    | Finding (Codex)                                                        | Check        | Miss class                                                                                | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R8-1 | P0. Bun can restore a git-cliff override that overwrites the changelog | valid (P2)   | Lane A, model gap: settle F6's filter assumed git-cliff reads only the environment passed | `99f19c78`, `316ebb78`. `scripts/changelog.ts:417-444` (`cliffCommand`) resolves `git-cliff-<os>-<arch>/bin/git-cliff<ext>` with `createRequire` from the launcher's real path, with the launcher's mapping (`win32` and `cygwin` to `windows` and `.exe`), and returns `[binary, []]`. The real path is needed: Bun's isolated install keeps the platform package beside the real `git-cliff`, not beside the `node_modules/git-cliff` link, and resolving from the link throws `Cannot find module`. A missing launcher keeps its message; a missing platform binary throws `git-cliff has no … in this workspace (…): run bun install --frozen-lockfile`. The TSDoc of `cliffCommand` and `cliff` (`:452`) and `docs/releasing.md:154-158` say no JavaScript runtime sits between. Tests: `scripts/changelog.test.ts:983` writes a dotenv file holding `GIT_CLIFF_OUTPUT=CHANGELOG.md` into a temporary repository (removed in `finally`), runs `cliff` under `bun -e` there, and asserts the heading is printed and `CHANGELOG.md` is unchanged; `:907` covers the missing-binary refusal. This step's own `cliffCommand` test (`:891`) changes with the design: it asserted `[process.execPath, [launcher]]`, and now asserts an existing `git-cliff-<os>-<arch>/bin/git-cliff` path under the workspace and no arguments |
| R8-2 | P2. Anchor diagnostics can still point to an omitted line              | valid (nit)  | Lane A, edge case: sixth shape of one rule (after R5-4, R6-3, SR6-F4 and R7-4)            | `d523872f`, `f19db365`. `site/scripts/check-doc-anchors.ts:620-643`: `holdsInlineInclude` counts any character beside a directive on its lines, a space or a tab included, as other text (`aloneOnItsLines`, which replaces the copy of VitePress's `isOwnLine` and says why it is stricter), so every line inside an include pair is a verbatim line of a file in `files`. The header comment (`:25-38`) and the comment at `:592-594` say so. `site/scripts/check-doc-anchors.test.ts:715`: an indented `.txt` include, a trailing-tab one and a trailing-space one are each reported on line 13 of the expanded page, not on the omitted `FRAG.md:3`; the split own-line Markdown include test (`:745`) still names `INNER.md:3`. An own-line directive in a CRLF file now has a `\r` beside it, so that file's anchors are reported on the expanded page: attribution is lost there, never wrong                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R8-3 | P2. Image-only headings bypass both duplicate heading guards           | valid (nit)  | Lane A, model gap: third shape of the shown-text guard (after R6-1 and R7-2)              | `99f19c78`. `scripts/changelog.ts:128-143` (`renderedText`) skips no token type: a token with children shows theirs (an image its alt text), any other its `content` (raw inline HTML as written, refused on doubt). The `Section.rendered` TSDoc (`:97-100`) and `docs/releasing.md:133` and `:139-140` say so. `scripts/changelog.test.ts:497`: `## ![0.2.0](release.svg)` and `## <img alt="0.2.0" src="release.svg">` are refused for 0.2.0, `## ![0.3.0](release.svg)` for 0.3.0, and `## ![Unreleased](unreleased.svg)` as a second Unreleased section                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R8-4 | P2. The eviction notes promise disk deletion after persistence stops   | partly (nit) | Lane D, prose precision: an outcome stated without the flush it needs                     | `0da461c1`. `site/guides/persistence.md:56-69`: the record is deleted by the cache's next successful write-behind flush while the cache still persists; if persistence stops first (Failures, `'superseded'` included) or the worker ends first, the record stays and a later session loads that page; the "in this session and the next" sentence starts "Once that flush has succeeded". `CHANGELOG.md:22-25` and `docs/releases/0.3.0.md:30-34` say "next successful (write-behind) flush, while the cache still persists" and link [Loading](https://anishbenji.github.io/tscache/guides/persistence#loading). `docs/architecture.md:638` is not changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R8-5 | P2. The backfill omits the split-worker development warning            | valid (nit)  | Lane D, scope: a development diagnostic of N140 left out (second time, after R7-6)        | `0da461c1`. The worker-sharing entries, `CHANGELOG.md:95-101` and `docs/releases/0.3.0.md:129-133`: a development build of each such worker warns once, in the worker's console (`warnTwoKeys`, `packages/tscache/src/rpc/generations.ts:226-235`). Class: the check read all five `console.warn` sites under `packages/tscache/src`; the one gap left, `warnBudget` (`packages/tscache/src/client/dev.ts:72-89`), is closed in the changelog's memory-budget entry (`CHANGELOG.md:15-18`): a SharedWorker keeps the first budget it received, a budget that reaches a worker already holding a cache is not applied, and a development build warns, as `docs/releases/0.3.0.md:109-111` already said                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`docs/INDEX.md` is re-measured in `b465ec25` (`wc -c`, 1 KB = 1,000 bytes): `docs/releasing.md`
24,003 bytes (23.7 to 24.0 KB), `docs/releases/` 30,456 bytes (30.2 to 30.5 KB), `CHANGELOG.md`
62,554 bytes (62.1 to 62.6 KB), and the 43 tracked site pages (`site/api/` excluded) 311,388 bytes
(311.1 to 311.4 KB). `27ec7a8b`, `4b66910f` and `33c0c98f` rewrap the `docs/releasing.md` item the
R8-1 and R8-3 sentences ran past 100 columns; the Biome Markdown formatter in the pre-commit hook
re-indented the item after the first of them, and the last one leaves it at the measured 24,003
bytes.

R8-3 refuses on doubt, as R6-1 and R7-2 do: raw inline HTML in a heading is read as its source, so
`<img alt="0.3.0">` blocks a cut of 0.3.0.

### Fail-first runs

| Command                                                                                                                                        | Before the fix                                                                                                                                                                                                                                                                                  | After      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The new `scripts/changelog.test.ts` against `29b76488`'s `scripts/changelog.ts` (`git show HEAD:…` over the file, put back after, `cmp` equal) | 3 failed, 68 passed: R8-1's Bun test (`expected '' to match /^## \[9\.9\.9\] …/`: git-cliff wrote the file and printed nothing), the rewritten `cliffCommand` test (`expected [ Array(1) ] to deeply equal []`) and R8-3's image-heading test. The missing-binary test was added after this run | 72 passed  |
| The new `site/scripts/check-doc-anchors.test.ts` against `29b76488`'s `site/scripts/check-doc-anchors.ts`                                      | 1 failed, 104 passed: the R8-2 test reported `FRAG.md:3: src/a.ts#gone: src/a.ts de…` for the indented `.txt` include                                                                                                                                                                           | 105 passed |

### Mutants

Each was applied as a one-occurrence string replace to the fixed file, run with the file's tests,
and the fixed file copied back from a saved copy (`cmp` equal); the file then ran green again.

- mutant: broke `createRequire(realpathSync(launcher))` to `createRequire(launcher)` at
  `scripts/changelog.ts:438` -> the `cliffCommand` test, the existing real git-cliff test and
  "leaves CHANGELOG.md alone when run by Bun beside a .env file naming it (step 165 R8-1)" failed;
  restored & green (70 passed at the time).
- mutant: broke `` `git-cliff has no ${binary} in this workspace `` to
  `` `git-cliff is missing ${binary} in this workspace `` at `scripts/changelog.ts:441` -> "says how
  to install git-cliff when the workspace lacks this platform's binary (step 165 R8-1)" failed;
  restored & green (72 passed).
- mutant: broke `? child.children.map(renderedText).join("")` to `? ""` at
  `scripts/changelog.ts:140` -> "reads an image heading's alt text and inline HTML as its text (step
  165 R8-3)" failed; restored & green (71 passed at the time).
- mutant: broke `return before === offset && after` to
  `return src.slice(before, offset).trim() === "" && after` at
  `site/scripts/check-doc-anchors.ts:642` -> "reports the expanded-page line for an anchor an
  indented or trailing-space own-line include brings in (step 165 R8-2)" failed; restored & green
  (105 passed).
- mutant: broke `&& after === offset + length;` to
  `&& src.slice(offset + length, after).trim() === "";` at `site/scripts/check-doc-anchors.ts:642`
  -> the same test failed; restored & green (105 passed).

### Verification after the fixes

| Command                                                                                                  | Result                                                                                            |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `bunx vitest run scripts/changelog.test.ts` and `bunx vitest run site/scripts/check-doc-anchors.test.ts` | 72 passed; 105 passed                                                                             |
| `bun run docs:check`                                                                                     | exit 0: `doc-anchors: 249 anchors in 43 pages resolve`, `mermaid: 12 diagrams in 107 pages parse` |
| `biome check` on the four changed script files, `bun run typecheck`, `bunx knip`                         | exit 0                                                                                            |
| A `release()` dry run on this branch's `CHANGELOG.md` for `9.9.9`, and for `0.2.0`                       | succeeds (25 bytes added); refuses with `already has a section for 0.2.0`                         |
| `CHANGELOG.md` from `## [0.2.0]` on (both `0.2.0` and `0.1.0`), this branch against `main`, `shasum`     | identical (`47fae674…`)                                                                           |

`bun run ci` runs under the heavy-job lock on the commit that records this section; its result goes
to the director's report, since recording it here would change the head it ran on.

## Round 9 (Codex gpt-6.2-sol, head 770135cf) — P2-only settlement

Finding check `check-9.md` (claude-fable-5-2): 4 valid, 2 partly, 0 invalid, 0 decision; 0 P0, 0 valid
P1, no engine invariant or security finding, all six nits. Fixed: R9-1 (the missing-launcher test builds
its path with `join` and asserts the exact `Error`), R9-3 to R9-5 (`site/guides/persistence.md`,
`docs/releases/0.3.0.md` and `CHANGELOG.md` drop the "stay within" claim; a record left by a stopped
worker "can" be loaded; an evicted range reads as never fetched), R9-6 (the redirect clause says "where
the page can send it" and links the workers guide). Declined (nit): R9-2 needs a UTF-8 BOM whole-file
`.md` include plus a ranged include omitting an identical anchor; exit code and anchor stay exact, and no repo doc has a BOM.
