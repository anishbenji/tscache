# Step 157 — hook tools from `./node_modules/.bin`, and what `bun run ci` re-checks per commit

Branch: `chore/157-ci-guard-comments` · Reviewers: Claude security lanes 1 to 5, pre-reviews 1 to 3 (Claude and Neon, advisory), Codex rounds 1 and 2 · Rounds: 2 · Status: Codex round 2 fixed; awaiting round 3 · Verdict after triage: merge after fixes (round 2)

Changelog: none (internal)

## Scope

Two P3 findings from step 156's security reviews (outside the repository, `~/code/tscache-reports/reviews/step-156/`):

- **Round 4, S4.1.** `bunx biome` resolves the binary name, not `@biomejs/biome`. With no local Biome it installs the unrelated npm package `biome` (0.3.3, an environment-variable manager) and runs it. The parent thread inspected the cached copy: no install scripts, and its preflight only creates an empty `~/.biome`. Benign today, but an unknown package fetched by a hook is a supply-chain hole. The three Biome commands now run as `bunx --no-install biome`: the pre-commit and pre-push jobs in `lefthook.yml` (lines 23 and 77 since the merge of `origin/main`; see "Merge of `origin/main`") and `scripts/ci.sh` line 60; security lane run 1 tightened them to `bunx --no-install -p @biomejs/biome biome`. The parent thread put this change first, in its own commit, on 2026-11-30. Codex round 2 (R2-1) replaced every `bunx` form in the hooks, and the `scripts/ci.sh` Biome line, with the checkout's own binary, `./node_modules/.bin/<bin>`; see "Codex round 2".
- **Round 1, P3-2.** Two comments claimed more than `bun run ci` does. `scripts/ci.sh` said it re-runs "the commit-time checks over every commit"; `.claude/hooks/guard-bash.ts` said a hook bypass "is caught before merge however it was done". `bun run ci` re-checks gitleaks and commitlint over every commit of the branch; the type check, Biome, Knip and the tests run on the checked-out tree, not per commit (Codex round 1, R1-2, and round 2, R2-4; before that the comments said "on the head only", then "once"). Both comments now say that; the guard's header adds that a commit that skipped the other checks is caught only if that tree still fails them or review notices. `.claude/hooks/guard-bash.sh` and `.claude/hooks/guard-bash.test.sh` (lines 187–189, pre-review 1) carried shorter forms of the same claim and are corrected the same way.

`scripts/ci.sh` and `.claude/hooks/` are protected paths. User decision 168 A (2026-11-27) authorizes the `scripts/ci.sh` and `guard-bash.ts` comment edits; the `--no-install` line is the parent thread's instruction of 2026-11-30; the matching comment-only edits in `guard-bash.sh` and `guard-bash.test.sh` (zero logic or test-case changes) were approved by the director under the standing full decision authority (2026-11-28), and the PR stays user-merge only (`Never` paths). The guard is frozen (decision of 2026-10-03): its behaviour and tests do not change, only comment lines.

The other statements P3-2 lists (`AGENTS.md` line 37, `CLAUDE.md` line 5, `docs/workflow.md` lines 15 and 133) are outside this step's brief and unchanged here to avoid conflicting with step 156 (`PR #189`, `chore/156-precommit-typecheck`), which owns and updates all three files. PR #189 is now merged on `main` (`d166ca0c`) and merged into this branch: on the merged tree `AGENTS.md` line 37 (imported at `CLAUDE.md` line 1) says `bun run ci` re-checks gitleaks and commitlint over every commit in `main..HEAD`, runs Biome, tsc, Knip and the tests on the head only, and does not repeat the push-email check; `CLAUDE.md` line 5 and `docs/workflow.md` line 133 say the same per-commit and head-only split; `docs/workflow.md` line 15 says `bun run ci` re-runs gitleaks and commitlint per commit.

## Changed lines

- `scripts/ci.sh`: line 155 after the merge of #197 (line 60 before it), `bunx biome ci .` to `./node_modules/.bin/biome ci .` (security lane run 1, S1.1, as `bunx --no-install -p @biomejs/biome biome ci .`; Codex round 2, R2-1, in its final form), is the one non-comment change. Every other changed line is a comment. The other `bunx` calls in `scripts/ci.sh` are unchanged: they run after `bun install --frozen-lockfile`.
- `.claude/hooks/guard-bash.ts`, `.claude/hooks/guard-bash.sh` and `.claude/hooks/guard-bash.test.sh` (lines 187–189, PR1-2): comment lines only.
- `lefthook.yml` (line numbers of the merged file): the five tool commands run the checkout's own binary, with their flags unchanged (Codex round 2, R2-1): Biome at pre-commit (line 23, `./node_modules/.bin/biome check --write --no-errors-on-unmatched --files-ignore-unknown=true {staged_files}`, inside step 156's piped `fixed` group), commitlint (line 40, `./node_modules/.bin/commitlint --edit {1}`), Biome at pre-push (line 81, `./node_modules/.bin/biome check .`), Knip (line 83, `./node_modules/.bin/knip`) and Vitest (line 92, `./node_modules/.bin/vitest run --passWithNoTests`). Security lane run 1 (S1.1, S1.2) had made them `bunx --no-install` forms, with `-p @biomejs/biome` and `-p @commitlint/cli`.
- `scripts/check-push-email.test.ts` (merge of `origin/main`): the pre-commit runtime tests' set-up, so that the pinned Biome command finds Biome in the throwaway repository. See "Merge of `origin/main`".
- `scripts/check-push-email.test.ts` (Codex round 1, R1-1): two regression tests for `--no-install`, and an optional environment parameter on `runPreCommit`. See "Codex round 1".
- `scripts/check-push-email.test.ts` (security lane run 5, S5.1 and S5.2): the Biome-missing test pins an unreachable registry, the static test matches `bunx` or `bun x` anywhere in a command, and a new static test checks the `scripts/ci.sh` Biome line. See "Post-round-1 security lane 5 and Neon review".
- `scripts/check-push-email.test.ts` (Codex round 2): the static tests and the Biome fixture follow the direct binaries, with stricter assertions. See "Codex round 2".

The comment-only claim was checked on `c29af285..7529a7e1`: `git diff -U0 c29af285..7529a7e1 -- scripts/ci.sh .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing (and the same check on `f892650b..257e4a53 -- .claude/hooks` under Verification below prints nothing).

## Other `bunx biome` hits

`grep -rn "bunx biome"` over `lefthook.yml`, `scripts/`, `package.json`, `.github/` and `docs/` finds, besides the three commands changed here, only past review files under `docs/reviews/` that record commands run in earlier steps, and the `"bunx biome check ."` case in `scripts/check-push-email.test.ts` (line 996), a runner form the static test must flag. The review files are records, not instructions, and stay as written. Outside the searched paths, `.claude/settings.json` line 6 allowed `Bash(bunx biome *)` when this step began; it is a permission pattern, not changed by this step. The later tooling step the director chose for it (2026-11-30) landed on `main` as PR #192 (`161e7d58`), which pins it to `Bash(bunx --no-install -p @biomejs/biome biome *)`; this branch has it since the merge of `970f404d`.

## Security lane

Run 1 (Claude), base `68d2f1d9`, head `7529a7e1`: P0 0, P1 0, P2 0, P3 2. The director took option A for both (`~/code/tscache-reports/decisions-resolved.md`, "step 157 security lane 1").

- **S1.1 P3: fixed in `5fcf7a44`.** `--no-install` skips installing, not running an existing cached bunx install: after a plain `bunx biome` with no local Biome, the unrelated npm `biome` stays in Bun's cache (`.bunx-<uid>/biome@latest/`), and a later hook in a checkout without `node_modules` runs it with `check --write`. The three Biome commands (`lefthook.yml` lines 23 and 77 of the merged file, `scripts/ci.sh` line 60) now run `bunx --no-install -p @biomejs/biome biome …`, which looks for a cached `@biomejs/biome`, not `biome`, and stops when there is neither a local copy nor a cached bunx copy of `@biomejs/biome@latest`. Such a cached copy is the real Biome package, at whatever version was latest when it was fetched rather than the locked one; the same holds for `@commitlint/cli@latest` (S1.2), as Run 2 notes for Knip and Vitest. That case was not probed separately. `scripts/commitlint-config.test.sh` line 8 still runs a plain `bunx commitlint`; `scripts/ci.sh` runs it after `bun install --frozen-lockfile`, so the local copy wins.
- **S1.2 P3: fixed in `5fcf7a44`.** `bunx commitlint`, `bunx knip` and `bunx vitest run` in `lefthook.yml` fetched an unlocked latest when the local binary was missing. Commitlint's bin name differs from its package (`@commitlint/cli`), so it runs as `bunx --no-install -p @commitlint/cli commitlint`; `knip` and `vitest` are both package and bin names (`node_modules/<package>/package.json` `bin`), so they gain `--no-install` only. The `.claude/settings.json` allow-list goes to a later tooling step (see "Other `bunx biome` hits").

Both `bunx --no-install` forms are superseded by Codex round 2: the hooks and `scripts/ci.sh` line 60 now run `./node_modules/.bin/<bin>` (see "Codex round 2"). The probes below record the earlier forms.

Scratch runs (Bun 1.4.5), in an empty directory outside the worktree, `PATH` reduced to Bun's directory, `/usr/bin` and `/bin`. For S1.1, `BUN_INSTALL_CACHE_DIR` pointed at a scratch cache holding a fake `.bunx-501/biome@latest/` entry (a `package.json`, `node_modules/biome/` with a shell script that prints a marker, the `node_modules/.bin/biome` link, the directory mode 700 and an empty `biome@latest.lock`, as Bun writes them; Bun ignored the entry until the mode and lock matched). The real `~/.bun/install/cache` was not touched.

| Command                                                     | Directory                                                                | Output                                                                                               | Exit |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---- |
| `bunx --no-install biome --version`                         | scratch, fake cache                                                      | `FAKE-BIOME-MARKER --version` (the fake ran)                                                         | 0    |
| `bunx --no-install -p @biomejs/biome biome --version`       | scratch, fake cache                                                      | `error: Could not find an existing 'biome' binary to run. Stopping because --no-install was passed.` | 1    |
| `bunx --no-install -p @biomejs/biome biome --version`       | worktree root, and `packages/tscache` (fake cache and real environment)  | `Version: 2.6.8`                                                                                     | 0    |
| `bunx --no-install -p @commitlint/cli commitlint --version` | worktree root                                                            | `@commitlint/cli@21.2.4`                                                                             | 0    |
| `bunx --no-install knip --version`                          | worktree root                                                            | `6.45.1`                                                                                             | 0    |
| `bunx --no-install vitest --version`                        | worktree root                                                            | `vitest/5.1.1 darwin-arm64 node-v26.13.0`                                                            | 0    |
| the same three                                              | scratch, empty scratch cache, and again with the real cache and `TMPDIR` | `error: Could not find an existing '<bin>' binary to run. Stopping because --no-install was passed.` | 1    |

The scratch directories stayed empty after every run (no install). The commit `5fcf7a44` passed its own pre-commit and commit-msg hooks, which ran the new Biome and commitlint commands.

Run 2 (Claude), base `68d2f1d9`, head `bef46545`: P0 0, P1 0, P2 0, P3 0. S1.1 and S1.2 are fixed. A new probe put fake `biome`, `knip` and `commitlint` scripts first on `PATH` in an empty directory: plain `bunx --no-install biome` and `bunx --no-install knip` ran the fakes, while the `-p @biomejs/biome` and `-p @commitlint/cli` forms refused (exit 1); in the worktree the local `node_modules` copy wins. `knip` and `vitest` without `-p` can still fall back to `PATH` or a cached copy of their own name, but both names are the real packages, `PATH` is already trusted for `bun`, `git`, `gitleaks` and `lefthook`, and without `node_modules` the pre-push job fails anyway (Knip runs after `bun run build`; Vitest runs beside a failing type check). Not reported as a finding.

Run 3 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-157/security-3.md`), base `68d2f1d9`, head `6b876ebd`: P0 0, P1 0, P2 0, P3 0 (`Verdict: no findings`). Confirmed the `f892650b..6b876ebd` delta in `.claude/hooks/guard-bash.{sh,ts,test.sh}` is strictly comment-only, accurate against `scripts/ci.sh` and `lefthook.yml`, and introduces no injection, supply-chain or CI-integrity issues.

## Pre-review (Claude Fable 5.2, Claude Opus 5.5 and Neon), not the gate

Pre-review 1, on head `f892650b`: Claude Fable 5.2 found P0 0, P1 0, P2 0, P3 4; Neon found one P2, which the director reproduced. All five are accurate and were fixed before Codex round 1.

| #     | Sev | Source | Finding                                                                                                                                                                                                                                                 | Decision | Resolution                                                                                                                                                                                                                                                                             | Commit     |
| ----- | --- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| PR1-1 | P2  | Neon   | The backstop comments in `.claude/hooks/guard-bash.sh` (lines 6–7) and `.claude/hooks/guard-bash.ts` (lines 20–26) do not say that `bun run ci` leaves out one hook: the pre-push push-email check (`scripts/check-push-email.ts`, `AGENTS.md` line 37) | accepted | Both comments now say that `bun run ci` does not repeat the push-email check; the `.ts` header adds that the check needs the refs being pushed. Comment lines only: the guard's logic and tests do not change.                                                                         | `257e4a53` |
| PR1-2 | P3  | Fable  | `.claude/hooks/guard-bash.test.sh` line 187 still says `bun run ci` "re-checks every commit on the branch"                                                                                                                                              | accepted | The comment now matches the guard: gitleaks and commitlint per commit, the tree checks on the head, and not the push-email check.                                                                                                                                                      | `257e4a53` |
| PR1-3 | P3  | Fable  | Scope cites `docs/workflow.md` line 129, a SharedWorker row of the review-areas table; the "`bun run ci` is the backstop" sentence is line 133                                                                                                          | accepted | Checked with `grep -n backstop docs/workflow.md` (lines 15 and 133); Scope now cites lines 15 and 133.                                                                                                                                                                                 | `6b876ebd` |
| PR1-4 | P3  | Fable  | Verification describes only the first two commits (`bunx --no-install biome`), not the checks run after `5fcf7a44`                                                                                                                                      | accepted | Verification below is rewritten with the checks run on this step's final commits.                                                                                                                                                                                                      | `6b876ebd` |
| PR1-5 | P3  | Fable  | S1.1 says the `-p @biomejs/biome` form stops when there is no local copy, without the cached-`@latest` caveat Run 2 concedes for Knip and Vitest                                                                                                        | accepted | S1.1 now says the form also runs a cached bunx copy of `@biomejs/biome@latest`, the real package at an unlocked version, and that the same holds for `@commitlint/cli@latest`. It notes that `scripts/commitlint-config.test.sh` line 8 runs from `scripts/ci.sh` after `bun install`. | `6b876ebd` |

Pre-review 2 (re-check before Codex r1), on head `6b876ebd`:

- **Claude Opus 5.5 (readonly):** 0 P0, 0 P1, 2 P2 (both review-file record gaps) and 2 nits; code and comments verified accurate. Fixed in this commit: added `.claude/hooks/guard-bash.test.sh` and the authorization note to Scope and Changed lines; noted that `CLAUDE.md` line 5 (along with `AGENTS.md` line 37 and `docs/workflow.md` lines 15 and 133) is already owned and updated by step 156 (`PR #189`); updated title to `bunx --no-install -p @biomejs/biome` and replaced `<first commit>` with `c29af285`.
- **Neon advisory review (readonly):** 0 P0, 0 P1, 0 P2, 1 P3 (same `guard-bash.test.sh` omission in Changed lines, fixed above); `Verdict: merge`.

## Verification

On `257e4a53` (the comment fixes) and again for the review-file commit, with the newest `~/.nvm` Node first on `PATH`:

- `git diff -U0 f892650b -- .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing: the hook changes are comment lines only.
- `bash -n .claude/hooks/guard-bash.sh` and `bash -n scripts/ci.sh`: no errors.
- `bash .claude/hooks/guard-bash.test.sh`: `guard-bash: all cases pass`.
- `bunx --no-install lefthook validate`: `All good`.
- `./node_modules/.bin/tsc --noEmit -p packages/tscache`: exit 0.
- `bun run knip`: exit 0 (two configuration hints, no findings).
- `~/code/tscache-reports/bin/heavy-run.sh "157 pre-fix ci" bun run ci` on `257e4a53`: exit 0. Vitest 193 files and 3909 tests passed, the event orders at bound 5 passed (2 files, 6 tests), Playwright 229 passed, and the bench smoke passed.
- Both commits passed their own pre-commit (gitleaks, Biome) and commit-msg (commitlint) hooks.

Earlier, on the first commits: `bunx --no-install biome --version` in the worktree printed `Version: 2.6.8` (exit 0); in an empty scratch directory outside the worktree with `PATH` reduced to Bun's directory, `/usr/bin` and `/bin` it printed `error: Could not find an existing 'biome' binary to run. Stopping because --no-install was passed.` (exit 1) and the directory stayed empty. The probes of `5fcf7a44` are in Security lane above.

## Merge of `origin/main`

The merge commit brings in `origin/main` at `d166ca0c`, which includes step 156 (PR #189: the pre-commit type check, run after Biome in a piped `fixed` group, and its runtime tests in `scripts/check-push-email.test.ts`). `lefthook.yml` conflicted in `pre-commit`: this branch had pinned the top-level `biome` job, which step 156 moved into the `fixed` group. The merged file keeps step 156's structure and comments exactly (the header, gitleaks beside the piped `fixed` group of `biome` then `typecheck`, the partial-staging and deletion comments) and puts this step's `bunx --no-install -p @biomejs/biome biome check --write --no-errors-on-unmatched --files-ignore-unknown=true {staged_files}` inside the group. The commitlint, `biome-full`, `knip` and `tests` commands merged without conflict and keep this step's pinned forms. `git diff origin/main -- lefthook.yml` after the merge shows only those five `run:` lines.

With the pinned command, 7 of step 156's 11 pre-commit tests (10 runtime tests) failed: `error: Could not find an existing 'biome' binary to run. Stopping because --no-install was passed.` The tests run the hook in a throwaway repository with no `node_modules`; they found Biome through `ROOT/node_modules/.bin` on `PATH`, and the recording stub through a stub directory before it. `bunx -p @biomejs/biome` ignores `PATH`. It runs the bin that `node_modules/@biomejs/biome/package.json` names (checked in an empty scratch directory: a `node_modules/.bin/biome` alone gives the error above; a package directory whose `bin` names a marker script runs the marker, with or without a version field). This is the protection the pin is meant to give, so the hook stays as it is and the tests' set-up changes:

- `hookRepo` links the repository's `node_modules/@biomejs/biome` into the throwaway repository's `node_modules/@biomejs/biome`, as `bun install` would place it. The `existsSync` guard (SEC4-1 of step 156) is kept, and its message now names the pinned command.
- `stubBin` replaces that link with a recording package (`package.json` with `bin.biome`, and a `bin/biome` script that logs its arguments to `biome.log` and then runs the repository's Biome). The `gitleaks` stub stays in the stub directory on `PATH`.
- `runPreCommit` no longer puts `ROOT/node_modules/.bin` on `PATH`: it was there only for Biome. So the tests now check that the hook finds Biome through the package, not through `PATH`.

Every assertion is unchanged. Path (f)'s `biomeArgs()` must contain `notes.txt`, which shows that bunx runs the recording package. Path (c) is refused with `lint/suspicious/noDebugger`, which shows that the real Biome runs through the link. The dump test still asserts the group's job names, order, `piped`, `stage_fixed` and the `typecheck` job, and does not inspect the Biome command string.

Checks on the merge commit `9561f0ab`, with the newest `~/.nvm` Node first on `PATH`:

- `bunx --no-install lefthook validate`: `All good`.
- `bash -n .claude/hooks/guard-bash.sh` and `bash -n scripts/ci.sh`: no errors.
- `bash .claude/hooks/guard-bash.test.sh`: `guard-bash: all cases pass`.
- `bunx --no-install vitest run scripts/check-push-email.test.ts`: 80 tests passed; before the test changes, 7 failed and 73 passed.
- `bun scripts/test-clocks.ts`: `test-clocks: 242 files clean`.
- `bun run typecheck`: exit 0.
- The merge commit passed its own pre-commit hook (gitleaks, then the `fixed` group: the pinned Biome, then the type check) and its commit-msg hook (commitlint).
- `~/code/tscache-reports/bin/heavy-run.sh "157 merge ci" bun run ci`: exit 0. Vitest ran 196 files and 4040 tests, all passed. The event orders at bound 5 passed (2 files, 6 tests). Playwright passed 230 tests, and the bench smoke passed.

Post-merge verification (head `77264b67`), not the gate:

- **Security lane 4 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-157/security-4.md`):** 0 findings (`Verdict: no findings`). Verified `lefthook.yml` preserves step 156's structure with all five pinned `bunx` commands, `.claude/hooks/*` and `scripts/ci.sh` are unchanged since run 3 (`git diff --stat 6b876ebd..77264b67 -- .claude/hooks scripts/ci.sh` is empty), and `scripts/check-push-email.test.ts` temp-dir symlinks/stubs weaken zero assertions.
- **Neon advisory re-check:** 0 findings (`Verdict: merge`).
- **Pre-review 3 (Claude Opus 5.5):** 0 code bugs, 2 P2 doc/comment catches (`scripts/check-push-email.test.ts:1168` stale "stubs first on PATH" comment; line 90 above "11 pre-commit runtime tests" vs "11 pre-commit tests (10 runtime tests)"), both fixed in this commit (`bunx --no-install vitest run scripts/check-push-email.test.ts`: 80 passed). Step 157 is settled internally and ready for Codex round 1.

## Codex round 1

Head `db071b41` (`.reviews/step-157/round-1.md`): 0 P0, 1 P1, 1 P2; verdict `merge after fixes`. Finding check (`~/code/tscache-reports/reviews/step-157/check-1.md`, read-only): 1 valid, 1 partly, 0 invalid, 0 decision.

| #    | Sev           | Finding                                                                                                                                                  | Check                                                                                                                                                                      | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1            | No regression test covers the five `--no-install` hook commands: removing the flag leaves every test green while a checkout without dependencies fetches | Valid: the dump test checks only the `typecheck` run string, `hookRepo` always links Biome, and four of the five commands never run in a test                              | Two tests in `scripts/check-push-email.test.ts`. "lefthook.yml bunx commands" walks every hook in the Lefthook dump, nested groups included, and asserts exactly five `bunx` commands, each starting `bunx --no-install `, the two Biome ones with `-p @biomejs/biome biome` and commitlint with `-p @commitlint/cli commitlint`. "refuses the commit without installing anything when Biome is missing" runs the `fixed` group with the Biome link removed and `BUN_INSTALL_CACHE_DIR` on an empty directory: non-zero status, `Stopping because --no-install was passed`, no type-check run, and `node_modules/@biomejs` and the cache still empty. |
| R1-2 | P2, check: P3 | `scripts/ci.sh:40` and `.claude/hooks/guard-bash.ts:21` say the tree checks run on `HEAD`; they read the checked-out tree, which may be dirty            | Partly (P3): literally true; the per-commit versus once point is right, and the Actions gate checks out a clean `HEAD`. `guard-bash.sh:7` and `guard-bash.test.sh:188` too | Comment lines only: `scripts/ci.sh` lines 39–41, `guard-bash.ts` lines 20–27, `guard-bash.sh` lines 6–9 and `guard-bash.test.sh` lines 187–189 now say the type check, Biome, Knip and the tests run once, on the checked-out tree. `AGENTS.md` line 37, `CLAUDE.md` line 5 and `docs/workflow.md` line 133 keep "on the head only": outside this step's scope, left for a follow-up docs step.                                                                                                                                                                                                                                                       |

Red, then green (Bun 1.4.5, `bunx --no-install vitest run scripts/check-push-email.test.ts`; each mutant made on a copy-backed `lefthook.yml`, which was restored and checked clean with `git status` afterwards):

- Knip's line without `--no-install` (`run: bunx knip`): the static test fails, `AssertionError: bunx knip: expected false to be true`. It reads the dump only and starts no `bunx`.
- The pre-commit Biome line without `--no-install`, with `BUN_CONFIG_REGISTRY` and `NPM_CONFIG_REGISTRY` set to `http://127.0.0.1:9/` so that an install attempt is refused on the machine: both tests fail. The runtime test's output lacks the `--no-install` message and shows `error: ConnectionRefused downloading package manifest @biomejs/biome`, the install attempt the test exists to forbid.
- Restored `lefthook.yml`: 82 tests pass (80 before plus the two new ones), three runs in a row.

Comment-only proof on the working tree against `db071b41`: `git diff -U0 db071b41 -- scripts/ci.sh .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing (exit 1). `bash -n` on `scripts/ci.sh`, `.claude/hooks/guard-bash.sh` and `.claude/hooks/guard-bash.test.sh`: no errors. `bash .claude/hooks/guard-bash.test.sh`: `guard-bash: all cases pass`. `bun scripts/test-clocks.ts`: `test-clocks: 242 files clean`.

Checks on the fix commit `f055fbb7`, with the newest `~/.nvm` Node first on `PATH`:

- The commit passed its own pre-commit hook (gitleaks, then the `fixed` group: the pinned Biome, then the type check) and its commit-msg hook (commitlint).
- `bun run typecheck`: exit 0.
- `~/code/tscache-reports/bin/heavy-run.sh "157 r1 ci" bun run ci`: exit 0. Vitest ran 196 files and 4042 tests, all passed. The event orders at bound 5 passed (2 files, 6 tests). Playwright passed 230 tests, and the bench smoke passed.
- `git merge-tree --write-tree origin/main HEAD` against `origin/main` at `e93f1d30`: exit 0, no conflicts.

### Post-round-1 security lane 5 and Neon review

Security lane run 5 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-157/security-5.md`), base `e93f1d30`, head `b72e0722`: P0 0, P1 0, P2 2, P3 0. The Neon post-r1 review found the same two items. Both found zero issues in `lefthook.yml`, `scripts/ci.sh` and `.claude/hooks/`, which this fix leaves unchanged; only `scripts/check-push-email.test.ts` and this file change.

- **S5.1 P2: fixed.** The Biome-missing runtime test passed only `BUN_INSTALL_CACHE_DIR`, so a regression that dropped `--no-install` would fetch from the real registry, and with `-p` dropped too, install and run the unrelated npm `biome`. The test now also sets `BUN_CONFIG_REGISTRY` and `NPM_CONFIG_REGISTRY` to `http://127.0.0.1:9/`, and its comment says so.
- **S5.2 P2: fixed.** The static test counted only commands starting with `bunx`, so a new hook command written as `FOO=1 bunx …` or `bun x …` was not checked, and nothing tested the Biome command in `scripts/ci.sh` (line 60). The static test now counts every command matching `/\bbun\s*x\b/` (still exactly five, each with one such call, starting `bunx --no-install `). A new test reads `scripts/ci.sh` and asserts its only non-comment Biome line is `bunx --no-install -p @biomejs/biome biome ci .`.
- **Note: fixed.** Scope, Changed lines and S1.1 cited `scripts/ci.sh` line 59; the command is on line 60 since round 1 added a comment line.

Red, then green (`vitest run scripts/check-push-email.test.ts` in a scratch copy of `scripts/`, `lefthook.yml` and the configs under `/tmp`, with the worktree's `node_modules` linked, so the worktree's `lefthook.yml` and `scripts/ci.sh` were never edited):

- `scripts/ci.sh` line 60 reverted to `bunx biome ci .`: the new test fails, `expected [ 'bunx biome ci .' ] to deeply equal [ Array(1) ]`.
- A sixth hook command `FOO=1 bunx fallow-health`, and separately `bun x --no-install fallow-health`: the static test fails, `expected [ …(6) ] to have a length of 5 but got 6`.
- The pre-commit Biome line without `--no-install`: the runtime test fails offline with `error: ConnectionRefused downloading package manifest @biomejs/biome`; no environment had to be added by hand.
- The unchanged copy, and the worktree: 83 tests pass (82 before plus the `scripts/ci.sh` test).

Checks on the fix commit `fd2bcdb5`, with the newest `~/.nvm` Node first on `PATH`:

- The commit passed its own pre-commit hook (gitleaks, then the `fixed` group: the pinned Biome, then the type check) and its commit-msg hook (commitlint).
- `bunx --no-install vitest run scripts/check-push-email.test.ts`: 83 passed. `bun scripts/test-clocks.ts`: `test-clocks: 242 files clean`. `bun run typecheck`: exit 0.
- `~/code/tscache-reports/bin/heavy-run.sh "157 sec5 ci" bun run ci`: exit 0. Vitest ran 196 files and 4043 tests, all passed. The event orders at bound 5 passed (2 files, 6 tests). Playwright passed 230 tests, and the bench smoke passed. A first run, before the commit, failed only `scripts/flake-hunt.test.sh` "no changed test files fails", which expects no test file changed since `HEAD` and so fails on an uncommitted test edit.
- `git merge-tree --write-tree origin/main HEAD` against `origin/main` at `e93f1d30`: exit 0, no conflicts.

## Codex round 2 (head b3bc3969)

Head `b3bc3969` (`.reviews/step-157/round-2.md`): 0 P0, 2 P1, 2 P2; verdict `merge after fixes`. Finding check (`~/code/tscache-reports/reviews/step-157/check-2.md`, read-only): 0 valid, 4 partly, 0 invalid, 0 decision. The check raised one director decision on the fix shape for R2-1.

Director decision (2026-12-01, full grant of 2026-11-28; `~/code/tscache-reports/decisions-resolved.md`, "2026-12-01: step 157 Codex round 2, R2-1"): option A. The five `lefthook.yml` tool commands and `scripts/ci.sh` line 60 run the checkout's own binary, `./node_modules/.bin/<bin>`, with their flags unchanged. This supersedes the `bunx --no-install` forms of S1.1 and S1.2. A direct path involves no Bun resolver, so it behaves the same on Bun 1.4.2 (Actions) and 1.4.5 (local). It never reads a bunx cache or `TMPDIR`, never falls back to `PATH`, and never contacts a registry or proxy. In a checkout without `node_modules` the command is missing and the hook stops. Rejected: (B) raise the Actions Bun pin and isolate `TMPDIR`, `HOME` and the proxy variables in the tests, which leaves developers on Bun 1.4.2 exposed and touches the release and bench workflows; (C) keep `bunx --no-install` and link `node_modules/.bin/biome` in the fixture, which leaves the 1.4.2 `PATH` fallback open. The check's recommendation to leave `scripts/ci.sh` unchanged was not taken: line 60 is the line S1.1 already changed, and the direct path keeps it in the same form as the hooks.

| #    | Sev           | Finding                                                                                                                                                               | Check                                                                                                                                                            | Resolution                                                                                                                                                                                                                                          |
| ---- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1            | Actions pins Bun 1.4.2, where `bunx -p @biomejs/biome biome` can resolve `biome` from `PATH`; the fixture links only the package, and a user can run a system `biome` | Partly, kept P1: the 1.4.2 resolver claim is unverified here (every recorded probe ran on 1.4.5), but the pin is real and `repoEnv()` passes the caller's `PATH` | Option A above: `./node_modules/.bin/<bin>` in all five hook commands and `scripts/ci.sh` line 60. No Bun resolver is involved, so the 1.4.2 behaviour no longer matters and was not probed. The fixture writes `node_modules/.bin/biome` directly. |
| R2-2 | P1, check: P3 | The Biome-missing test can run a Biome cached under the temp directory                                                                                                | Partly (P3): `TMPDIR` is inherited; the effect is a false red, never a false green                                                                               | Moot under option A: a direct path reads no bunx cache. The test no longer sets `BUN_INSTALL_CACHE_DIR`.                                                                                                                                            |
| R2-3 | P2, check: P3 | Only the default registry is overridden; a user-level scoped registry or a proxy stays open                                                                           | Partly (P3): reachable only after `--no-install` is removed; the comment overstated "offline, without contacting npm"                                            | Moot under option A: a direct path contacts no registry or proxy. The test no longer sets `BUN_CONFIG_REGISTRY` or `NPM_CONFIG_REGISTRY`, and the overstated comment is gone.                                                                       |
| R2-4 | P2, check: P3 | `scripts/ci.sh:40` and `.claude/hooks/guard-bash.ts:22` say the tree checks run "once"; the event-order tests run at bound 3 and again at bound 5                     | Partly (P3 nit): "once" meant "not per commit"; `guard-bash.sh` and `guard-bash.test.sh` carry no count                                                          | Comment lines only: both now say the checks run "on the checked-out tree, not per commit". The `scripts/ci.sh` change is in `721fc926`. For `guard-bash.ts`, see the note below the table.                                                          |

**`guard-bash.ts` (R2-4): committed by the user (`a2b69b2d`).** The one-line comment change to `.claude/hooks/guard-bash.ts` line 22 ("once, on the checked-out tree" became "on the checked-out tree, not per commit") was left uncommitted for the user after the session's guard refused unattended edits to hooks, and Anish committed it in `a2b69b2d` (comment-only, 87 characters).

Changed test assertions in `scripts/check-push-email.test.ts`. None is weakened; each replaced assertion checks what the direct path makes possible:

- **Static, `lefthook.yml` (replaces "runs all five with --no-install, and Biome and commitlint by package").** Was: exactly five commands match `bunx` or `bun x`, each starting `bunx --no-install `, with `-p @biomejs/biome biome` twice and `-p @commitlint/cli commitlint` once. Now, in two tests that walk every hook and nested group: (1) no command contains `bunx` or `bun x`, a check over more than five commands; (2) the commands whose first word is `./node_modules/.bin/…`, or ends in `biome`, `commitlint`, `knip` or `vitest`, are exactly commit-msg `./node_modules/.bin/commitlint`, pre-commit `./node_modules/.bin/biome`, and pre-push `./node_modules/.bin/biome`, `./node_modules/.bin/knip` and `./node_modules/.bin/vitest`. A bare `biome` or a sixth tool command fails it, but only when the tool is the command's first word; security lane run 6 (S6.1, below) closes that gap.
- **Static, `scripts/ci.sh`.** The only non-comment Biome line is now expected to be `./node_modules/.bin/biome ci .`.
- **Fixture.** `hookRepo` writes a recording wrapper at the throwaway repository's `node_modules/.bin/biome`, the path the hook runs: it appends its arguments to `biome.log`, then runs the repository's Biome. The `@biomejs/biome` package link and the wrapper package are gone. `stubBin` now puts a stub `biome` first on `PATH` beside the stub `gitleaks`: it appends to `path-biome.log` and exits 0, so if it ran, the type check would run too. Paths (f) and (h) also assert `path-biome.log` is empty.
- **Biome missing (replaces "refuses the commit without installing anything when Biome is missing").** Was: the bunx message `Stopping because --no-install was passed`, no type-check run, non-zero status, and empty `node_modules/@biomejs` and bunx cache directories. Now: with `node_modules/.bin/biome` removed and the stub `biome` first on `PATH`, `path-biome.log` is empty (no `PATH` fallback), `biome.log` is empty, `ran.log` is empty (no type check), the status is non-zero, and the output names `node_modules/.bin/biome`. The cache and registry assertions are dropped because a direct path has no install step to forbid.

Red, then green (Bun 1.4.5, `./node_modules/.bin/vitest run scripts/check-push-email.test.ts`; each mutant made in place with the Edit tool and reverted the same way, then checked against `git diff`):

- `lefthook.yml` Knip as `bunx --no-install knip`: both `lefthook.yml` static tests fail, `expected [ 'bunx --no-install knip' ] to deeply equal []` and the tool list missing Knip.
- `lefthook.yml` Vitest as `FOO=1 bun x vitest run --passWithNoTests`: both fail the same way.
- `lefthook.yml` line 23 as bare `biome check --write …`: nine tests fail. The tool-list test fails (`"biome"` in place of `"./node_modules/.bin/biome"`). The Biome-missing test fails on its first assertion, the `PATH` sentinel: `path-biome.log` is `"ran\n"`. The seven runtime tests without the stub directory fail with `sh: biome: command not found`.
- `scripts/ci.sh` line 60 as `bunx biome ci .`: the `scripts/ci.sh` test fails, `expected [ 'bunx biome ci .' ] to deeply equal [ './node_modules/.bin/biome ci .' ]`.
- Restored: 84 tests pass (83 before; the static test is now two), three runs in a row. `bun run test -- scripts/check-push-email.test.ts`, which puts the checkout's `node_modules/.bin` (and its real `biome`) on `PATH`, also passes 84.

Comment-only proof against `origin/main` (`e93f1d30`), on the working tree:

- `git diff -U0 origin/main -- .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing (exit 1).
- The same pipeline on `scripts/ci.sh` with `grep -vE '^[+-]#'` prints only `-bunx biome ci .` and `+./node_modules/.bin/biome ci .`.

Checks on the fix commit `721fc926`, with the newest `~/.nvm` Node first on `PATH`:

- The commit passed its own pre-commit hook (gitleaks, then the `fixed` group: `./node_modules/.bin/biome`, then the type check) and its commit-msg hook (`./node_modules/.bin/commitlint`).
- `./node_modules/.bin/lefthook validate`: `All good`.
- `bash -n` on `scripts/ci.sh`, `.claude/hooks/guard-bash.sh` and `.claude/hooks/guard-bash.test.sh`: no errors.
- `bash .claude/hooks/guard-bash.test.sh`: `guard-bash: all cases pass`.
- `./node_modules/.bin/vitest run scripts/check-push-email.test.ts`: 84 passed.
- `bun scripts/test-clocks.ts`: `test-clocks: 242 files clean`. `bun run typecheck`: exit 0. `git diff --check`: clean.
- `~/code/tscache-reports/bin/heavy-run.sh "157 r2 ci" bun run ci` on `721fc926`, with this file and the uncommitted `guard-bash.ts` comment in the working tree: exit 0. Vitest ran 196 files and 4044 tests, all passed. The event orders at bound 5 passed (2 files, 6 tests). Playwright passed 230 tests, and the bench smoke passed. A first run failed only `biome ci .`, on this file's round 2 table before Biome's Markdown formatting (`biome check --write docs/reviews/step-157.md` fixed it).
- `git merge-tree --write-tree origin/main HEAD` against `origin/main` at `e93f1d30`: exit 0, no conflicts.

### Post-round-2 security lane 6 and Neon review

Security lane run 6 (Claude Opus 5.5, `~/code/tscache-reports/reviews/step-157/security-6.md`), base `e93f1d30`, head `b77d9038`: P0 0, P1 0, P2 1, P3 0. It found no issues in `lefthook.yml`, `scripts/ci.sh` or `.claude/hooks/*`, which this fix leaves unchanged. The Neon post-r2 review (`157-neon-r2`) gave `Verdict: merge`.

- **S6.1 P2: fixed.** The tool-list test picked commands by their first word only, and the runner test rejected only `bunx` and `bun x`, so `npx biome check .`, `pnpm dlx knip`, `FOO=1 biome check .` or `env vitest run` passed both. Now (1) a command fails if it contains `bunx`, `bun x`, `npx`, `pnpm dlx`, `yarn dlx` or `npm exec` anywhere (case-insensitive, any whitespace); (2) every mention of `biome`, `commitlint`, `knip` or `vitest` as a word anywhere in a command yields one `[hook, tool, local]` entry. `local` is true only when that mention is the command's head, `./node_modules/.bin/<tool>`. The entries must be exactly the five tools, all local. A second mention in one command (`./node_modules/.bin/biome check . && biome ci .`) adds a non-local entry and fails. Twelve `it.each` cases pin the helpers: six runner forms, and six non-local tool forms, including `FOO=1 biome check .`, `npx biome check .` and `env vitest run`.

Red, then green: a throwaway Bun script under `/tmp` ran the round 2 first-word filter and `bun x` regex beside the new helpers on `FOO=1 biome check .`, `npx biome check .`, `env vitest run` and `pnpm dlx knip`. The old checks caught none of the four; the new ones caught all four. `lefthook.yml` was never edited. A first draft of the helper judged `local` per command, not per mention, and the `&& biome ci .` case failed until it was fixed.

Checks on the fix commit, with the newest `~/.nvm` Node first on `PATH`:

- `bunx vitest run scripts/check-push-email.test.ts`: 96 passed (84 before plus the 12 `it.each` cases).
- `bun scripts/test-clocks.ts`: `test-clocks: 242 files clean`.
- The fix commit `e3137c67` passed its own pre-commit hook (gitleaks, then the `fixed` group: `./node_modules/.bin/biome`, then the type check) and its commit-msg hook.
- `~/code/tscache-reports/bin/heavy-run.sh "157 sec6 ci" bun run ci` on `e3137c67`, with the uncommitted `guard-bash.ts` comment in the working tree: exit 0. Vitest ran 196 files and 4056 tests, all passed. The event orders at bound 5 passed (2 files, 6 tests). Playwright passed 230 tests, and the bench smoke passed.

## Merge of `origin/main` at `970f404d` (#197, #195, #194)

The merge commit `b21b2307` brings in `origin/main` at `970f404d`, which includes PR #197 (`chore/166-ci-and-review-locks`: `scripts/ci.sh` split into `static`, `orders` and `e2e` phases with a CI stamp, `scripts/check-ci-stamp.sh`, and the `skip: - run: bash scripts/check-ci-stamp.sh` entry on the pre-push `checks` job), #195 and #194 (the `solid-js` and `@solidjs/web` bump; `bun install --frozen-lockfile` was run after the merge).

- `scripts/ci.sh` conflicted. The merged file is #197's version with this step's two changes reapplied inside `run_static`: the per-commit backstop comment above `gitleaks` and `commitlint` (lines 133–139), and `./node_modules/.bin/biome ci .` (line 155). `git diff origin/main -- scripts/ci.sh` shows only those two hunks.
- `lefthook.yml` merged without conflict: #197's `skip` block (lines 61–62) and this step's five `./node_modules/.bin/` commands (lines 23, 40, 81, 83, 92). `git diff origin/main -- lefthook.yml` shows only those five `run:` lines.
- `.claude/hooks/*`: `git diff ca0a584b -- .claude/hooks` is empty.
- `scripts/check-push-email.test.ts` merged without conflict and keeps #197's `check-ci-stamp.sh` tests and this step's direct-binary tests. One test needed a change for #197's layout: "runs Biome in scripts/ci.sh from ./node_modules/.bin" filtered lines starting with `#`, but #197 moved the gate's commands into indented functions, so an indented comment naming `biome.json` and the indented `  ./node_modules/.bin/biome ci .` line both reached the assertion and it failed. The filter now trims each line first; the assertion (exactly `["./node_modules/.bin/biome ci ."]`) is unchanged. Mutant check: with line 155 temporarily set back to `bunx biome ci .`, `bunx vitest run scripts/check-push-email.test.ts -t "runs Biome in scripts/ci.sh"` failed (1 failed, 96 skipped), and passed once the line was restored.

Checks, with the newest `~/.nvm` Node first on `PATH`:

- `bunx vitest run scripts/check-push-email.test.ts`: 97 passed (1 failed before the trim).
- The merge commit passed its own pre-commit and commit-msg hooks (commitlint: 0 problems, 1 `footer-leading-blank` warning).
- `bunx --no-install lefthook install` in `/Users/anishbenjamin/code/tscache`, then `/usr/bin/grep -l 'worktrees' /Users/anishbenjamin/code/tscache/.git/hooks/*`: no output (exit 1).
- `~/code/tscache-reports/bin/heavy-run.sh "157 merge-197 ci" bun run ci` on `b21b2307` (this file's line-number updates were uncommitted in the working tree): exit 0. Vitest ran 198 files and 4121 tests, all passed. The event orders at bound 5 passed (6/6 cases). Playwright passed 232 tests, and the bench smoke passed.

## Contract-test changes

None.

## Decision concerns

None (Anish committed `.claude/hooks/guard-bash.ts` line 22 in `a2b69b2d`).
