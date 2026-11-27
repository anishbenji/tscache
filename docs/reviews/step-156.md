# Step 156 — type check in pre-commit

Branch: `chore/156-precommit-typecheck` · Reviewers: Claude Fable 5.2 pre-review 1, Claude Opus 5.5 security lane 1 (both triaged below) · Status: pre-review 1 and security lane 1 fixed, awaiting Codex round 1

## Scope

User decision, 2026-11-27 (relayed by the director): run `bun run typecheck` in Lefthook's `pre-commit` set, so a commit that fails the type check is refused where it is made instead of at pre-push or in CI.

- `lefthook.yml`: a `typecheck` job in `pre-commit`, which already runs its jobs in parallel, beside Biome (staged files) and gitleaks. Knip and every other pre-push check stay at pre-push, and pre-push keeps its own `tsc`: it also guards a push of commits made with hooks skipped. The header comment records the decision and the measured time.
- `AGENTS.md`, Toolchain hard rules, "Hook staging": pre-commit = Biome (staged) + gitleaks + tsc + commitlint.
- No other current document lists the hook stages. `docs/workflow.md` (One-time setup, item 4) mentions only how to install the hooks and exercise the pre-push set, `docs/supply-chain.md` says only that gitleaks runs at pre-commit, and `CONTRIBUTING.md` names only the `commit-msg` hook; all three stay true. `docs/history/starter-prompt.md` also lists the stages but is historical text kept as written. Review files are indexed by the `docs/reviews/` directory row of `docs/INDEX.md`, which needs no change.

## Measured time

`bun run typecheck` runs `tsc` (TypeScript 7, the native compiler) on the five projects. Warm runs on 2026-11-27, `/usr/bin/time -p bun run typecheck`, 1-minute load average about 3: 0.64 s, 0.66 s and 0.66 s wall (2.3 to 2.4 s user: the native compiler checks in parallel). The director measured 0.6 s the same day.

Inside the hook the job runs in parallel with Biome and gitleaks. On this branch's first commit Lefthook reported typecheck 1.22 s, Biome 1.72 s and 1.73 s for the whole pre-commit set (the jobs compete for the CPU when they run together). On the scratch commit below: typecheck 0.50 s, Biome 0.54 s, 0.55 s in all.

Measured again for pre-review 1 (2026-11-27, warm, 1-minute load average about 4), with the files of the fix commit: `/usr/bin/time -p bunx biome check --write ...` on three files took 0.41, 0.27 and 0.25 s; `bun run typecheck` alone 0.64, 0.59 and 0.59 s. `bunx lefthook run pre-commit` with `lefthook.yml` staged took 0.78, 0.77 and 0.79 s for the set (typecheck 0.76 to 0.78 s, Biome 0.37 to 0.40 s, gitleaks 0.03 to 0.08 s); the same set without the type check (`--job biome --job gitleaks`) 0.27 s. On a typical small commit the type check is therefore the longest job and sets the set's time, about 0.5 s more than before; when Biome has more to check, as on the first commit, it runs alongside and adds little. Under load (this machine often runs heavy jobs at a load of 7 or more) the set takes longer. Pre-commit is no longer sub-second in every case, so `AGENTS.md` and the `lefthook.yml` header give the measured figure instead.

## Partial staging

`tsc` reads the working tree: it takes its files from each project's `include` globs on disk. Lefthook (2.2.2) hides the unstaged hunks of partially staged files while the pre-commit jobs run and restores them afterwards, so for those files the job sees the staged content. Edits to files with nothing staged, and untracked `.ts` files, can still pass or refuse a commit. A commit can pass on an edit to a file with nothing staged, or on an untracked file it imports (the committed snapshot fails), or fail on one (the committed snapshot passes); an untracked scratch file with a type error under an included directory refuses every commit, a docs-only one included. This is accepted rather than worked around (no stash of unstaged changes in the hook): the director's per-commit check, `~/code/tscache-reports/bin/check-commits.sh` (outside the repository), runs the type check and Knip on every commit of a branch before its first review round and before every push, so fix commits from later rounds are checked one by one too. `bun run ci` does not re-check each commit: `scripts/ci.sh` runs gitleaks and commitlint over `main..HEAD`, and the type check, Knip and the tests on the head only. A per-commit type check in CI would be a change to `scripts/ci.sh` and a separate decision. The `lefthook.yml` comment beside the job says the same.

## Verification

- `bunx lefthook validate` (Lefthook 2.2.2): "All good".
- Refused commit: a scratch line `export const scratchTypeError: number = "not a number";` at the end of `packages/tscache/src/base64.ts`, staged and committed. The typecheck job failed with `packages/tscache/src/base64.ts(57,14): error TS2322: Type 'string' is not assignable to type 'number'.`; Biome and gitleaks passed; no commit was made. The scratch line was then removed and the tree was clean again.
- Clean commits: this branch's two commits went through the full pre-commit set, typecheck included.
- `~/code/tscache-reports/bin/heavy-run.sh "156 child: ci" bun run ci`, run on the tree of `19172617` plus this review file: exit 0. Vitest 180 files, 3,517 tests; Playwright 202 tests; bench smoke ok.
- Pre-review 1 fixes (comments and docs only): `bunx lefthook validate`, "All good"; the review file formatted with Biome; the fix commit went through the pre-commit set. No second `bun run ci`: no code, test or configuration value changed.
- Security lane 1 fixes (comments and docs only): the same checks, same results.

## Pre-review 1 (Claude Fable 5.2), not the gate

On head `e2eff8bd`. No P0 or P1; predicted verdict: merge after fixes. Each finding was checked against the files before it was fixed.

| #     | Sev | Finding                                                                                                                                   | Decision | Resolution                                                                                                                                                                                                                                                  | Commit      |
| ----- | --- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| PR1-1 | P2  | "Sub-second" is still stated for pre-commit (`lefthook.yml` header, `AGENTS.md` Hook staging), while this file records 1.73 s for the set | accepted | Measured again (Measured time): the set takes about 0.8 s warm on a small commit, and the type check is its longest job. The header states the figures; `AGENTS.md` replaces "(sub-second)" with "(about 0.8 s warm)" and changes nothing else on the line. | this commit |
| PR1-2 | P2  | The partial-staging comment names unstaged edits only; tsc also reads untracked `.ts` files under the projects' `include` globs           | accepted | The `lefthook.yml` comment and Partial staging now say that unstaged edits and untracked `.ts` files can pass or refuse a commit; the reason it is accepted (`check-commits.sh` before every first review round) is kept. No stash in the hook.             | this commit |
| PR1-3 | P2  | Verification has no `bun run ci` result                                                                                                   | accepted | The ci run made before review is recorded under Verification.                                                                                                                                                                                               | this commit |

## Security lane 1 (Claude Opus 5.5), not the gate

On head `a0c1a376`. No P0, P1 or P2; verdict: merge. The lane tested the hook in scratch repositories (Lefthook 2.2.2, TypeScript 7.0.2, Bun 1.4.2). Each finding was checked against the files before it was fixed.

| #     | Sev | Finding                                                                                                                                                                   | Decision    | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Commit      |
| ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| SEC-1 | P3  | The `lefthook.yml` comment and Partial staging say tsc never sees the staged snapshot, but Lefthook hides the unstaged hunks of partially staged files while the jobs run | accepted    | Both now say that tsc reads the working tree, that Lefthook hides the unstaged hunks of partially staged files, and that edits to files with nothing staged and untracked `.ts` files can still pass or refuse a commit. The reason it is accepted now names both runs of `check-commits.sh`: before the first review round and before every push (director decision, 2026-11-27).                                                                                                                          | this commit |
| SEC-2 | P3  | The "ci re-checks every commit" statements do not cover the new commit-time type check, which ci runs on the head only                                                    | accepted    | In this step's scope, each statement now says what ci re-runs per commit (gitleaks and commitlint) and what it runs on the head only (tsc, Knip and the tests): the tail of the `AGENTS.md` Hook staging line, `CLAUDE.md` (the guard note), and `docs/workflow.md` (the guard row of the file table, which Biome re-pads as a whole, and the frozen-guard paragraph under the adversarial-review schedule). `scripts/ci.sh` and the guard are not edited; their stale lines are listed for the user below. | this commit |
| SEC-3 | P3  | A `lefthook-local.yml` or `.lefthook-local.yml` override can skip the new job without any flag the guard sees, and the auto-merge path check matches only `lefthook.yml`  | known limit | No repository change. Pre-existing for every hook job; ci still type-checks the head. Extending the path-check regex (outside the repository) is the director's proposal to take to the user. Not gitignored: an untracked override stays visible in `git status`.                                                                                                                                                                                                                                          | —           |

For the user (protected or frozen files, not edited here): `scripts/ci.sh:38-39` says ci re-runs "the commit-time checks over every commit on the branch", and `.claude/hooks/guard-bash.ts:20-22` says "a hook bypass is caught before merge however it was done". Both hold for gitleaks and commitlint only: the Biome (staged) and type-check jobs are re-run on the head only.

## Contract-test changes

None.

## Decision concerns

None.
