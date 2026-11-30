# Step 157 — `bunx --no-install biome`, and what `bun run ci` re-checks per commit

Branch: `chore/157-ci-guard-comments` · Reviewer: none yet · Rounds: 0 · Status: open · Verdict after triage: —

## Scope

Two P3 findings from step 156's security reviews (outside the repository, `~/code/tscache-reports/reviews/step-156/`):

- **Round 4, S4.1.** `bunx biome` resolves the binary name, not `@biomejs/biome`. With no local Biome it installs the unrelated npm package `biome` (0.3.3, an environment-variable manager) and runs it. The parent thread inspected the cached copy: no install scripts, and its preflight only creates an empty `~/.biome`. Benign today, but an unknown package fetched by a hook is a supply-chain hole. The three Biome commands now run as `bunx --no-install biome`: the pre-commit and pre-push jobs in `lefthook.yml` (lines 7 and 51) and `scripts/ci.sh` line 58. The parent thread put this change first, in its own commit, on 2026-11-30.
- **Round 1, P3-2.** Two comments claimed more than `bun run ci` does. `scripts/ci.sh` said it re-runs "the commit-time checks over every commit"; `.claude/hooks/guard-bash.ts` said a hook bypass "is caught before merge however it was done". `bun run ci` re-checks gitleaks and commitlint over every commit of the branch; the type check, Biome, Knip and the tests run on the head only. Both comments now say that; the guard's header adds that a commit that skipped the other checks is caught only if the head still fails them or review notices. `.claude/hooks/guard-bash.sh` carried a shorter form of the same claim ("`bun run ci` re-checks commits") and is corrected the same way.

`scripts/ci.sh` and `.claude/hooks/` are protected paths. User decision 168 A (2026-11-27) authorizes the two comment edits; the `--no-install` line is the parent thread's instruction of 2026-11-30. The guard is frozen (decision of 2026-10-03): its behaviour and tests do not change, only comment lines.

The other statements P3-2 lists (`AGENTS.md` line 37, `CLAUDE.md` line 5, `docs/workflow.md` lines 15 and 129) are outside this step's brief and unchanged here; the security review left the `AGENTS.md` wording to step 156.

## Changed lines

- `scripts/ci.sh`: line 58, `bunx biome ci .` to `bunx --no-install biome ci .`, is the one non-comment change. Every other changed line is a comment.
- `.claude/hooks/guard-bash.ts` and `.claude/hooks/guard-bash.sh`: comment lines only.
- `lefthook.yml`: the two Biome `run:` commands.

The comment-only claim was checked on the second commit: `git diff -U0 <first commit> -- scripts/ci.sh .claude/hooks | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE '^[+-](#|//)'` prints nothing.

## Other `bunx biome` hits

`grep -rn "bunx biome"` over `lefthook.yml`, `scripts/`, `package.json`, `.github/` and `docs/` finds, besides the three commands changed here, only past review files under `docs/reviews/` that record commands run in earlier steps. They are records, not instructions, and stay as written. Outside the searched paths, `.claude/settings.json` line 6 allows `Bash(bunx biome *)`; it is a permission pattern, unchanged.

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
