# Step 157 — `bunx --no-install biome`, and what `bun run ci` re-checks per commit

Branch: `chore/157-ci-guard-comments` · Reviewer: none yet · Rounds: 0 · Status: open · Verdict after triage: —

## Scope

Two P3 findings from step 156's security reviews (outside the repository, `~/code/tscache-reports/reviews/step-156/`):

- **Round 4, S4.1.** `bunx biome` resolves the binary name, not `@biomejs/biome`. With no local Biome it installs the unrelated npm package `biome` (0.3.3, an environment-variable manager) and runs it. The parent thread inspected the cached copy: no install scripts, and its preflight only creates an empty `~/.biome`. Benign today, but an unknown package fetched by a hook is a supply-chain hole. The three Biome commands now run as `bunx --no-install biome`: the pre-commit and pre-push jobs in `lefthook.yml` (lines 7 and 51) and `scripts/ci.sh` line 59; security lane run 1 tightened them to `bunx --no-install -p @biomejs/biome biome`. The parent thread put this change first, in its own commit, on 2026-11-30.
- **Round 1, P3-2.** Two comments claimed more than `bun run ci` does. `scripts/ci.sh` said it re-runs "the commit-time checks over every commit"; `.claude/hooks/guard-bash.ts` said a hook bypass "is caught before merge however it was done". `bun run ci` re-checks gitleaks and commitlint over every commit of the branch; the type check, Biome, Knip and the tests run on the head only. Both comments now say that; the guard's header adds that a commit that skipped the other checks is caught only if the head still fails them or review notices. `.claude/hooks/guard-bash.sh` carried a shorter form of the same claim ("`bun run ci` re-checks commits") and is corrected the same way.

`scripts/ci.sh` and `.claude/hooks/` are protected paths. User decision 168 A (2026-11-27) authorizes the two comment edits; the `--no-install` line is the parent thread's instruction of 2026-11-30. The guard is frozen (decision of 2026-10-03): its behaviour and tests do not change, only comment lines.

The other statements P3-2 lists (`AGENTS.md` line 37, `CLAUDE.md` line 5, `docs/workflow.md` lines 15 and 129) are outside this step's brief and unchanged here; the security review left the `AGENTS.md` wording to step 156.

## Changed lines

- `scripts/ci.sh`: line 59, `bunx biome ci .` to `bunx --no-install -p @biomejs/biome biome ci .` (security lane run 1, S1.1), is the one non-comment change. Every other changed line is a comment. The other `bunx` calls in `scripts/ci.sh` are unchanged: they run after `bun install --frozen-lockfile`.
- `.claude/hooks/guard-bash.ts` and `.claude/hooks/guard-bash.sh`: comment lines only.
- `lefthook.yml`: the two Biome `run:` commands (lines 7 and 51, `bunx --no-install -p @biomejs/biome biome`), and after security lane run 1 (S1.2) commitlint (line 15, `bunx --no-install -p @commitlint/cli commitlint`), Knip (line 53) and Vitest (line 62), which gain `--no-install`.

The comment-only claim was checked on the second commit: `git diff -U0 <first commit> -- scripts/ci.sh .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing.

## Other `bunx biome` hits

`grep -rn "bunx biome"` over `lefthook.yml`, `scripts/`, `package.json`, `.github/` and `docs/` finds, besides the three commands changed here, only past review files under `docs/reviews/` that record commands run in earlier steps. They are records, not instructions, and stay as written. Outside the searched paths, `.claude/settings.json` line 6 allows `Bash(bunx biome *)`; it is a permission pattern, unchanged here. Moving it to the `-p @biomejs/biome` form goes to a later tooling step (director decision, 2026-11-30): it changes the permission prompts of every interactive session and the briefs' `bunx biome check` habit, and is better done with those documents in one step.

## Security lane

Run 1 (Claude), base `68d2f1d9`, head `7529a7e1`: P0 0, P1 0, P2 0, P3 2. The director took option A for both (`~/code/tscache-reports/decisions-resolved.md`, "step 157 security lane 1").

- **S1.1 P3: fixed in `5fcf7a44`.** `--no-install` skips installing, not running an existing cached bunx install: after a plain `bunx biome` with no local Biome, the unrelated npm `biome` stays in Bun's cache (`.bunx-<uid>/biome@latest/`), and a later hook in a checkout without `node_modules` runs it with `check --write`. The three Biome commands (`lefthook.yml` lines 7 and 51, `scripts/ci.sh` line 59) now run `bunx --no-install -p @biomejs/biome biome …`, which looks for a cached `@biomejs/biome`, not `biome`, and stops when there is no local copy.
- **S1.2 P3: fixed in `5fcf7a44`.** `bunx commitlint`, `bunx knip` and `bunx vitest run` in `lefthook.yml` fetched an unlocked latest when the local binary was missing. Commitlint's bin name differs from its package (`@commitlint/cli`), so it runs as `bunx --no-install -p @commitlint/cli commitlint`; `knip` and `vitest` are both package and bin names (`node_modules/<package>/package.json` `bin`), so they gain `--no-install` only. The `.claude/settings.json` allow-list goes to a later tooling step (see "Other `bunx biome` hits").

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

## Verification

- `bunx --no-install biome --version` in the worktree: `Version: 2.6.8`, exit 0.
- In an empty scratch directory outside the worktree, with no `node_modules` and `PATH` reduced to Bun's directory, `/usr/bin` and `/bin`: `bunx --no-install biome --version` prints `error: Could not find an existing 'biome' binary to run. Stopping because --no-install was passed.`, exit 1, and the directory stays empty.
- `bunx lefthook validate`: `All good`. `bash -n` on `scripts/ci.sh` and `.claude/hooks/guard-bash.sh`: no errors.
- `bash .claude/hooks/guard-bash.test.sh`: `guard-bash: all cases pass`.
- `bun run typecheck`: exit 0. Both commits passed the pre-commit and commit-msg hooks.

## Contract-test changes

None.

## Decision concerns

None.
