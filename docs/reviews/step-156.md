# Step 156 — type check in pre-commit

Branch: `chore/156-precommit-typecheck` · Reviewer: pending · Status: implemented, not yet reviewed

## Scope

User decision, 2026-11-27 (relayed by the director): run `bun run typecheck` in Lefthook's `pre-commit` set, so a commit that fails the type check is refused where it is made instead of at pre-push or in CI.

- `lefthook.yml`: a `typecheck` job in `pre-commit`, which already runs its jobs in parallel, beside Biome (staged files) and gitleaks. Knip and every other pre-push check stay at pre-push, and pre-push keeps its own `tsc`: it also guards a push of commits made with hooks skipped. The header comment records the decision and the measured time.
- `AGENTS.md`, Toolchain hard rules, "Hook staging": pre-commit = Biome (staged) + gitleaks + tsc + commitlint.
- No other current document lists the hook stages. `docs/workflow.md` (One-time setup, item 4) mentions only how to install the hooks and exercise the pre-push set, `docs/supply-chain.md` says only that gitleaks runs at pre-commit, and `CONTRIBUTING.md` names only the `commit-msg` hook; all three stay true. `docs/history/starter-prompt.md` also lists the stages but is historical text kept as written. Review files are indexed by the `docs/reviews/` directory row of `docs/INDEX.md`, which needs no change.

## Measured time

`bun run typecheck` runs `tsc` (TypeScript 7, the native compiler) on the five projects. Warm runs on 2026-11-27, `/usr/bin/time -p bun run typecheck`, 1-minute load average about 3: 0.64 s, 0.66 s and 0.66 s wall (2.3 to 2.4 s user: the native compiler checks in parallel). The director measured 0.6 s the same day.

Inside the hook the job runs in parallel with Biome, so it adds little to the hook's wall time. On this branch's first commit Lefthook reported typecheck 1.22 s, Biome 1.72 s and 1.73 s for the whole pre-commit set (the jobs compete for the CPU when they run together). On the scratch commit below: typecheck 0.50 s, Biome 0.54 s, 0.55 s in all.

## Partial staging

`tsc` checks the working tree, not the staged snapshot. A commit of part of the changes can therefore pass on an edit that is not staged (the committed snapshot fails) or fail on one (the committed snapshot passes). This is accepted rather than worked around (no stash of unstaged changes in the hook): the director's per-commit check, `~/code/tscache-reports/bin/check-commits.sh` (outside the repository), runs the type check and Knip on every commit of a branch before its first review round. `bun run ci` does not re-check each commit: `scripts/ci.sh` runs gitleaks and commitlint over `main..HEAD`, and the type check, Knip and the tests on the head only. A per-commit type check in CI would be a change to `scripts/ci.sh` and a separate decision. The `lefthook.yml` comment beside the job says the same.

## Verification

- `bunx lefthook validate` (Lefthook 2.2.2): "All good".
- Refused commit: a scratch line `export const scratchTypeError: number = "not a number";` at the end of `packages/tscache/src/base64.ts`, staged and committed. The typecheck job failed with `packages/tscache/src/base64.ts(57,14): error TS2322: Type 'string' is not assignable to type 'number'.`; Biome and gitleaks passed; no commit was made. The scratch line was then removed and the tree was clean again.
- Clean commits: this branch's two commits went through the full pre-commit set, typecheck included.

## Contract-test changes

None.

## Decision concerns

None.
