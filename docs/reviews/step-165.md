# Step 165 — the changelog on the site, the Unreleased workflow, and the backfill since 0.2.0

Branch: `docs/165-changelog-site` · Reviewer: the director's review ladder · Rounds: 0 · Status: implemented, awaiting review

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

`git log v0.2.0..HEAD --first-parent --merges` lists pull requests #143 to #186. Each one was sorted
by what a user of the package, of an example or integration, or a reader of the site sees, from the
pull request's subject, its review file and `docs/releases/0.3.0.md`:

- **User-visible, with an entry:** memory budgets (#150) and the restore fix inside them (#159);
  calendar intervals and the `grid` entry (#161); deploy-skew detection (#180), with the superseded
  worker's deletions (#185) and the constructor-URL identity (#186) folded into its entries, since
  0.2.0 never had the feature; the load-stop and logout persistence fixes (#175); the joining tab
  with refused credentials (#160); the big-endian snapshot guard (#166); the integration seeding fix
  (#173); the error messages that no longer print snapshot values (#174, #177); the Solid 2.0.3
  upgrade of the integration and examples (#151); the site's diagrams (#170, #171, #172, #179) and
  its guides for each feature, with the READMEs and site pages brought up to date after memory
  budgets (#156).
- **Internal, without an entry:** review checklists, workflow and agent rules, CI and hook changes,
  dev-dependency and Dependabot updates (the examples' chart library among them), mutation and size
  budgets, design and review-update documents (#143, #145, #152 to #155, #157, #158, #163, #165,
  #167, #169, #176, #178, #181 to #184).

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

None.
