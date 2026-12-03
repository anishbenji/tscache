# Step 171 — Prepare release 0.3.0

Branch: `chore/171-release-0-3-0` · Reviewer: Codex · Rounds: 2 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected path: `packages/tscache/src/rpc/protocol.ts`)

## Scope

This step is step 1 of "Cutting a release" in `docs/releasing.md` for 0.3.0, on a branch from `main` at `dbbeedbf` (the merge of #206), following the 0.2.0 preparation (`docs/reviews/step-120.md`, #149). It changes no behaviour, workflow or setting, and creates no tag; nothing is pushed, staged or published.

- `packages/tscache/package.json`: `version` 0.2.0 → 0.3.0, no other field.
- `packages/tscache/src/rpc/protocol.ts`: `LIB_VERSION` 0.2.0 → 0.3.0, the only change under `src/`.
- `bun.lock`: the workspace entry of `packages/tscache` records 0.3.0 (one line, written by `bun install`).
- `CHANGELOG.md`: cut by `bun run changelog --tag v0.3.0`.
- `docs/releases/0.3.0.md`: finished as the GitHub release text.
- Current-release wording in `README.md`, `packages/tscache/README.md`, `site/index.md`, `site/guides/fetcher.md`, `site/guides/workers.md`, `site/troubleshooting.md`, `docs/guides/patterns.md` and `docs/releasing.md`; `docs/INDEX.md` rows re-measured.

## Version bump

| Place                                  | Before  | After   | Check                                                                   |
| -------------------------------------- | ------- | ------- | ----------------------------------------------------------------------- |
| `packages/tscache/package.json`        | `0.2.0` | `0.3.0` | `npm pack --dry-run` reports `version: 0.3.0`                           |
| `LIB_VERSION` in `src/rpc/protocol.ts` | `0.2.0` | `0.3.0` | `bunx vitest run packages/tscache/test/version.test.ts`: 1 passed       |
| `bun.lock`, `packages/tscache` entry   | `0.2.0` | `0.3.0` | `bun install` rewrote the line; `bun install --frozen-lockfile` exits 0 |

All three land in one commit (`16c14d84`), with the test fixture that the new version needs ([Outside the brief](#outside-the-brief-a-test-fixture-tied-to-020)), so no commit has a version test that fails. `LIB_VERSION` keeps its length (`"0.2.0"` and `"0.3.0"` are five characters each), so the change cannot move an entry's size beyond Brotli's noise.

## Changelog

The `## [Unreleased]` section was read as a whole before the cut: plain language, no raw HTML, no `{{ ... }}` outside code spans, no footnotes or `^` labels, no step, round or decision numbers, and every site URL in the section (`guides/persistence#loading`, `#failures`, `#sensitive-data-and-logout`, `guides/workers#one-sharedworker-per-generation`, `#what-takes-no-part`) points at a heading that exists, checked by hand against the two pages. It covers the user-visible merges since `v0.2.0` (55 first-parent merges up to `dbbeedbf`): memory budgets, calendar intervals and the `grid` entry, deploy skew (`superseded`, the `clearAll` relay, `ConfigError.code`, the redirected worker URL), the credential, persistence, big-endian and integration fixes, the error-message change, the Solid 2.0 upgrade and the documentation site. The rest are tooling, tests, CI, review files, dependency bumps of development tools and design documents, which take no entry.

`bun run changelog --tag v0.3.0` printed `changelog: the ## [Unreleased] entries are now ## [0.3.0] - 2026-12-03` and added two lines (`365b75f9`). Checked against `origin/main` (`dbbeedbf`):

- `## [Unreleased]` is empty and stays the first section.
- The body of `## [0.3.0] - 2026-12-03` up to `## [0.2.0]` and the body of `## [Unreleased]` on `main` have the same SHA-256 (`de5c84cd…`).
- Everything from `## [0.2.0]` to the end of the file has the same SHA-256 on both (`598791a4…`).

## Release notes

`docs/releases/0.3.0.md` lost its "(in preparation)" title and "Not released yet" paragraph and now has the shape of `0.2.0.md`: an introduction, the install line (`npm install @anishbenji/tscache@~0.3.0`), Highlights, Compatibility, Fixes, Entries and sizes, Known limits, Stability (`~0.3.0`) and Links.

Audited against the `0.3.0` changelog section and `main`:

- **Highlights.** The two lists that the draft had separated with a blank line are one list. "Deploys no longer collide" gains the redirected worker URL (changelog, Added), linking to `guides/workers#one-sharedworker-per-generation`.
- **Compatibility** is grouped as compile-time breaks, older pages and workers, and behaviour changes; the bullets keep the draft's wording except where they were merged. The type exports were checked in `src/entries/`: `MemoryStats` and `ConfigErrorCode` from the root and `./engine`, `EngineOptions` from `./engine`, `CalendarInterval` and `ResolvedCalendarInterval` from the root, `./engine` and `./fetcher`, and `CalendarInterval` from the new `./grid`, which the draft did not name.
- **Internal references removed:** decision numbers (N88, N101, N103, N66) and "user decision #106 C"; the plain references to architecture §3.1, §3.2 and the §4.10.1 links stay.
- **Fixes** is new: the four changelog fixes the draft did not mention (a failed load keeps its records; the whole-store clear when the persistence code failed to load; the big-endian refusal; the integrations' failed server snapshot), plus a pointer to the credential and removal changes listed under Compatibility, and a paragraph for the Solid 2.0 upgrade and the documentation site.
- **Sizes.** The draft's step-by-step size bullets, which no longer matched `main`, are replaced by a table measured on this branch, below.
- **Known limits** gains one item: the fetcher module's `import()` is still unbounded (`Orchestrator#import` in `src/orchestrator/orchestrator.ts` awaits `import()` with no deadline).
- **Links.** Every site URL in the notes points at an existing heading: `guides/patterns#memory`, `concepts/events#change-events`, `guides/persistence#loading`, `#failures`, `#sensitive-data-and-logout`, `concepts/grid#calendar-intervals`, `guides/workers#one-sharedworker-per-generation`, `#stale-scripts-after-a-deploy`, `#what-takes-no-part`, and the pages `guides/ssr` and `guides/fetcher`; the architecture links target `#4101-public-surface-all-additive` (heading `#### 4.10.1 Public surface (all additive)`). An in-page link to "Behaviour changes" was left as plain text, since a GitHub release body may not resolve it.

## Sizes

`bun run build`, then `bun run size`, on this branch (Brotli, 1 kB = 1,024 bytes):

| Entry                  | 0.2.0 notes | 0.3.0    | Budget   |
| ---------------------- | ----------- | -------- | -------- |
| `index`                | 5.00 kB     | 6.55 kB  | 6.81 kB  |
| `index (lazy)`         | 12.72 kB    | 18.83 kB | 19.05 kB |
| `index (lazy, nested)` | 5.36 kB     | 6.98 kB  | 6.98 kB  |
| `worker`               | 13.98 kB    | 21.72 kB | 22.08 kB |
| `worker (lazy)`        | 5.36 kB     | 6.91 kB  | 7.41 kB  |
| `engine`               | 10.11 kB    | 15.39 kB | 15.64 kB |
| `fetcher`              | 0.17 kB     | 0.17 kB  | 0.64 kB  |
| `grid`                 | —           | 3.66 kB  | 4.14 kB  |
| `vite`                 | 1.24 kB     | 1.24 kB  | 1.45 kB  |

Every row is within its budget (`packages/tscache/bench/budgets.json`); `index (lazy, nested)` is the closest, at its budget to two decimals (budget 7,152 bytes). `bun run check:pack` exits 0, and `npm pack --dry-run` in `packages/tscache` reports `@anishbenji/tscache` 0.3.0: 31 files, 128.5 kB packed, 425.5 kB unpacked (0.2.0: 27 files, 81.6 kB, 271.4 kB).

## Documents that name the current release

`git grep -n '0\.2\.0'` and `git grep -n 'in preparation'` over `README.md`, `packages/tscache/README.md`, `site/` (outside `site/api/`) and `docs/` (outside `docs/reviews/` and the 0.1.0 and 0.2.0 notes), sorted into the lines that name the current release and the ones that name 0.2.0 as history:

- **Changed** (`aea47363`): `site/index.md` ("What it leaves out", "Known limits" now "The limits of 0.3.0", Status `~0.3.0`); `README.md` and `packages/tscache/README.md` (the known-limits links; the package README's stability examples read 0.4.0, 0.3.1 and `~0.3.0`); `site/guides/fetcher.md`, `site/guides/workers.md:30` and `site/troubleshooting.md:57`, which say the fetcher import has no timeout "in 0.3.0", checked against `src/orchestrator/orchestrator.ts`; `docs/guides/patterns.md` ("Known limits of 0.3.0"; no link targets the old anchor, `git grep known-limits-of`).
- **`docs/releasing.md`.** "Current state" is dated 3 December 2026 (anchor `#current-state-3-december-2026`, whose one link is in the same file) and its last bullet now says that from this branch's merge `main` carries 0.3.0, which is not on npm until the maintainer tags the merge and approves the staged version, so `latest` is still 0.2.0. The 0.1.0 and 0.2.0 facts are unchanged. The dry-run paragraph no longer says `main` and `latest` both say 0.2.0: with `main` at 0.3.0 above `latest`, a dry run on `main` passes without the version warning.
- **Left as history:** the lines that name 0.1.0 or 0.2.0 workers, pages or tabs as older releases (`site/concepts/events.md`, `site/guides/persistence.md`, `site/guides/workers.md`, `site/how-it-works/tabs.md`, `site/troubleshooting.md:30-32`, `site/usage/client.md`, the architecture, decisions and the M5 design), `docs/design/m5-deploy-skew.md:31` (`LIB_VERSION` at the time of the proposal) and `:356` ("which is in preparation", part of the design's own history), as step 120 left `docs/architecture.md`'s `lib: '0.1.0'`.

`docs/INDEX.md`, `wc -c` after the last edit (1 KB = 1,000 bytes): `docs/releases/` 36,617 bytes → 36.6 KB (was 32.6 KB; 36,414 before R1-1 and R1-2), its row no longer says "in preparation"; `docs/releasing.md` 24,132 → 24.1 KB (was 24.0); `docs/guides/patterns.md` 15,073 → 15.1 KB (14,100 after `aea47363`, 14,495 with the logout qualifiers of S1.1, 14,611 with R1-1, 15,073 with R2-1 and R2-2); `docs/benchmarking.md` 76,210 → 76.2 KB (was 74.6), after the size row of PR1-2 and Biome's re-padding of its table; `site/`, 43 tracked Markdown pages outside `site/api/`, 325,112 → 325.1 KB (324,571 before R1-1 added its sentence to `site/index.md`, 324,687 before R2-1 and R2-2). Unchanged figures: `README.md` 9,028 (9.0 KB), `packages/tscache/README.md` 8,085 (8.1 KB), `CHANGELOG.md` 64,181 (64.2 KB).

## Verification

| Command                                                                                       | Result                                                                                                           |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile` (before and after the bump)                                   | exit 0 both times                                                                                                |
| `bunx vitest run packages/tscache/test/version.test.ts scripts/changelog.test.ts`             | 2 files, 74 tests passed                                                                                         |
| `bun run changelog --tag v0.3.0`                                                              | exit 0; hashes above                                                                                             |
| `bun run build`, then `bun run size`                                                          | exit 0; every entry within budget (table above)                                                                  |
| `bun run check:pack`; `npm pack --dry-run` in `packages/tscache`                              | exit 0; 31 files, 128.5 kB packed, 425.5 kB unpacked                                                             |
| `bun run docs:check`                                                                          | exit 0; 249 anchors in 43 pages resolve, 12 diagrams parse                                                       |
| `bin/check-commits.sh` (the director's, after the fold)                                       | `typecheck=ok knip=ok` on each of the five commits                                                               |
| `heavy-run.sh "171-build: ci" with-node.sh bun run ci`, then `bash scripts/check-ci-stamp.sh` | `9c76ec78`: exit 0; Vitest 205 files, 4,355 tests; bound-5 6/6; Playwright 238; bench smoke `ok`; `STAMP_VALID`. |

**Per commit.** The director folded the unpushed branch with `bin/fold-unpushed.sh` (seven commits into five) so that the test fixture lands in the version commit. The branch is now `16c14d84` (`chore(release): bump the version to 0.3.0`: `package.json`, `protocol.ts`, `bun.lock` and the test fixture), `365b75f9` (`docs(changelog): cut the 0.3.0 section`), `75d69ef9` (`docs(release): finish the 0.3.0 release notes`), `aea47363` (`docs: describe 0.3.0 as the current release`) and `631c9fad` (`docs(review): step 171 scope and verification`), and the pre-review fixes on top change Markdown files only. Only `16c14d84` changes a file that `tsc`, Knip or Vitest reads, so every commit has the version and the fixture together; `bin/check-commits.sh` reports `typecheck=ok knip=ok` on each of the five.

Not run: the supply-chain checklist (the maintainer's step before step 1), the GitHub dry run (step 3, after the merge), and every later step (tag, stage, approval, GitHub release).

## Outside the brief: a test fixture tied to 0.2.0

The first full `bun run ci`, on the branch before the fold, failed one of 4,355 Vitest tests: `packages/tscache/test/m3-memory-client.test.ts`, "an older worker's client resolves without sending the budget, warns once, and memoryStats rejects" (`expected "warn" to be called 1 times, but got 2 times`). The test's stand-in for an older worker (`installOlderSharedWorker`) answered its hello with a literal `lib: "0.2.0"`. When the test was written (`02e4cf9a`) that equalled `LIB_VERSION`; step 135 (`6b47bcc4`) later added the development warning for a worker script of another tscache version (`warnWorkerLib` in `src/client/dev.ts`, N136), which stayed silent here only while the version was 0.2.0. With `LIB_VERSION` at 0.3.0 the stand-in also triggers that warning, so the test saw two.

The stand-in now reports `LIB_VERSION`, in the version commit `16c14d84`. It still models what the test is about, a worker without the `'memoryBudget'` feature; every assertion is unchanged, including the one warning, which must be the budget's. No product code changes. The other fixtures that name 0.2.0 were checked: `test/generations.test.ts` uses it as a deliberately older version, and `test/calendar-surface.test.ts:164` counts no warnings, so both pass and are left alone.

## Contract-test changes

`packages/tscache/test/m3-memory-client.test.ts`: the hello of `installOlderSharedWorker` reports `LIB_VERSION` in place of `"0.2.0"`, as above. No assertion is changed.

This is not a weakening. At 0.2.0 the literal equalled `LIB_VERSION`, so the fixture modelled a worker of the same version that lacks the `'memoryBudget'` feature; reporting `LIB_VERSION` restores exactly that at 0.3.0. A literal `"0.2.0"` would now also make the stand-in a worker of another version, which brings in the version-skew warning (`warnWorkerLib`), a separate behaviour with tests of its own (`packages/tscache/test/deploy-skew-rpc.test.ts:1085-1087`). The test still asserts one warning, the budget's, and every other assertion as before.

## Pre-review (Claude), not the gate

- **Pre-review 1 (Claude Fable 5.2), head `631c9fad`:** 0 P0, 0 P1, 3 P2, all three fixed in the commit after `631c9fad`:
  - PR1-1 P2 (this file still named the commits from before the fold and said a test failed on some of them): the commits above are the five on the branch, and the fold is recorded under Verification.
  - PR1-2 P2 (`docs/benchmarking.md`, the entry sizes in the "Exact budgets" row were step 160's, not this head's): the row gives this head's `bun run size` figures (the table under Sizes, re-measured on `631c9fad`) and keeps step 160's as history, as step 120 did.
  - PR1-3 P2 (this file did not say why the fixture change is not a weakening): explained under Contract-test changes.
- **Neon review 1, head `631c9fad`:** 0 P0, 0 P1, 1 P2, a duplicate of PR1-1, fixed with it.

## Security lane (Claude), not the gate

run 1, head 631c9fad: P0 0, P1 0, P2 2

- S1.1 P2: fixed in this commit
- S1.2 P2: fixed in this commit

## Finding check (Claude Fable 5.2), round 1

- `3 valid, 0 partly, 0 invalid, 1 decision`.

## Codex round 1

Head `9c76ec78`: 0 P0, 0 P1, 4 P2. Settled on round 1 (`[p2-settled]`).

- R1-1 P2 (a stale worker script rejects only when its protocol version differs): qualified in `site/index.md`, `docs/guides/patterns.md` and `docs/releases/0.3.0.md`.
- R1-2 P2 (the redirected worker URL lost its qualifier in the 0.3.0 Highlights): restored, with the final-script-URL fallback.
- R1-3 decision (`site/index.md` says `~0.3.0` before npm has it): Option A, Decision #182; left as in 0.1.0 and 0.2.0 (`docs/reviews/step-120.md:12`), Pages leads npm only from merge to approval.
- R1-4 P2 (no passing `bun run ci` recorded): the run on `9c76ec78` is under Verification; the failure before the fold stays under Outside the brief.

## Finding check (Claude Fable 5.2), round 2

- `2 valid, 0 partly, 0 invalid, 0 decision`.

## Codex round 2

- R2-1 P2, head `52d8d4bc` (the deploy summaries said the older worker is superseded; ranking is by tscache version first, and workers differing only in having a fetcher, or in the string naming one module, are one generation): reworded in `site/index.md` and `docs/guides/patterns.md`. Settled on round 2 (`[p2-settled]`).
- R2-2 P2 (the memory summaries did not say the budget is soft and counts the cached points only, with pinned pages above it): qualified in the same two files.

## Decision concerns

#182 (R1-3, Option A under the 2026-11-28 grant), under Codex round 1.
