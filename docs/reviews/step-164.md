# Step 164 — pin the `bunx` entries in the `.claude/settings.json` allow-list

Branch: `chore/164-settings-biome-allowlist` · Reviewer: Codex `gpt-6.2-sol` (round 1), Claude Fable 5.2 (pre-review + finding check r1), Claude Opus 5.5 (security lane 1) + Neon (advisory) · Rounds: 1 · Status: settled (0 P0, 0 P1; R1-1 and R1-2 review-file wording P2s fixed) · Merge: by the user only (Never path `.claude/settings.json`)

## Scope

Follow-up from step 157's security lane run 1 (finding S1.2: `.claude/settings.json` auto-approved bare `bunx` commands, which with no local binary fetch and run an unlocked latest package from npm, and for three of the six tools the binary name is an unrelated npm package). This step stands alone regardless of merge order with step 157. It replaces the six entries in `.claude/settings.json` with `--no-install` forms that name the project's own packages: `-p <package>` where the binary and package names differ, `--no-install` alone where they match.

## Which package provides each binary

From `node_modules/.bin` and each package's `bin` field after `bun install --frozen-lockfile` (Bun 1.4.5):

| Binary       | Provided by (devDependency) | Same-named npm package            | Pinned form                                        |
| ------------ | --------------------------- | --------------------------------- | -------------------------------------------------- |
| `biome`      | `@biomejs/biome` 2.6.8      | `biome`, unrelated                | `bunx --no-install -p @biomejs/biome biome`        |
| `tsc`        | `typescript` 7.0.2          | `tsc`, unrelated                  | `bunx --no-install -p typescript tsc`              |
| `playwright` | `@playwright/test` 1.65.1   | `playwright`, not a devDependency | `bunx --no-install -p @playwright/test playwright` |
| `vitest`     | `vitest` 5.1.1              | same package                      | `bunx --no-install vitest`                         |
| `knip`       | `knip` 6.45.1               | same package                      | `bunx --no-install knip`                           |
| `fallow`     | `fallow` 3.43.2             | same package                      | `bunx --no-install fallow`                         |

Bun already maps a bare `tsc` to the `typescript` package: in the fake-cache probe below, `bunx --no-install tsc` ignored a cached `tsc` entry and ran a cached `typescript` one. The pinned form names `typescript` explicitly anyway, so it does not depend on that undocumented alias.

## Applied edit

The six entries in `permissions.allow`, in place, nothing else changed (applied by the owner under user decision #177 A and committed as `161e7d58`):

| Current                         | Replacement                                                      |
| ------------------------------- | ---------------------------------------------------------------- |
| `"Bash(bunx vitest *)"`         | `"Bash(bunx --no-install vitest *)"`                             |
| `"Bash(bunx biome *)"`          | `"Bash(bunx --no-install -p @biomejs/biome biome *)"`            |
| `"Bash(bunx tsc *)"`            | `"Bash(bunx --no-install -p typescript tsc *)"`                  |
| `"Bash(bunx knip*)"`            | `"Bash(bunx --no-install knip*)"`                                |
| `"Bash(bunx playwright test*)"` | `"Bash(bunx --no-install -p @playwright/test playwright test*)"` |
| `"Bash(bunx fallow *)"`         | `"Bash(bunx --no-install fallow *)"`                             |

The step's agent could not make this edit directly because the machine's PreToolUse hook refuses any agent edit to `.claude/settings.json`; the owner applied the six lines in the worktree, and `python3 -m json.tool` plus the repository's pre-commit and commit-msg hooks accepted `161e7d58`.

Bare `bunx biome …` and the other bare forms then lose project-level auto-approval and prompt in Claude Code's default permission mode unless a rule in another settings scope (user, local or CLI) allows them; they are not added to `ask` or `deny`.

## Verification

### In the worktree

Each pinned form runs the local devDependency (exit 0): `-p @biomejs/biome biome --version` gives `Version: 2.6.8`; `-p typescript tsc --version` gives `Version 7.0.2`; `-p @playwright/test playwright --version` gives `Version 1.65.1`; `vitest --version` gives `vitest/5.1.1`; `knip --version` gives `6.45.1`; `fallow --version` gives `fallow 3.43.2`. `bunx --no-install -p @playwright/test playwright test --list --project=<missing>` reaches the local Playwright test runner (`node_modules/.bun/playwright@1.65.1`), which then rejects the unknown project.

### In an empty scratch directory

All runs ran in a new empty directory under `/tmp`, outside the worktree, and the directory was still empty afterwards. Each run was one of the six commands with `--version` (`playwright test --version` for Playwright).

| Setup                                                                                                                            | `-p @biomejs/biome biome`, `-p typescript tsc`, `-p @playwright/test playwright test` | `vitest`                                    | `knip`                | `fallow`                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------- | ------------------------------------------------ |
| `PATH` reduced to Bun, `/usr/bin` and `/bin`; scratch `TMPDIR`; real Bun cache                                                   | refuse, exit 1                                                                        | runs cached `vitest@latest` (5.1.2), exit 0 | refuse, exit 1        | refuse, exit 1                                   |
| Real `PATH`, real `TMPDIR` and Bun cache                                                                                         | refuse, exit 1                                                                        | runs cached `vitest@latest` (5.1.2), exit 0 | refuse, exit 1        | runs `/opt/homebrew/bin/fallow` (3.51.0), exit 0 |
| Reduced `PATH`; scratch `BUN_INSTALL_CACHE_DIR` holding fake `biome`, `tsc`, `playwright`, `vitest`, `knip` and `fallow` entries | refuse, exit 1                                                                        | runs the fake, exit 0                       | runs the fake, exit 0 | runs the fake, exit 0                            |

The refusal message is `error: Could not find an existing '<bin>' binary to run. Stopping because --no-install was passed.` In the same fake cache, the bare forms `bunx --no-install biome` and `bunx --no-install playwright` ran the fakes (exit 0): `-p` is what stops the npm packages named after the binaries. The fake entries followed Bun's layout (`.bunx-<uid>/<package>@latest/` with `package.json`, `node_modules/<package>/`, the `node_modules/.bin/<bin>` link, and a mode-600 `<package>@latest.lock`); the real `~/.bun/install/cache` was not touched.

### What `--no-install` does not stop

`--no-install` stops a fetch. It does not stop a copy that is already there. When the fake cache also held the real package names (`@biomejs/biome`, `typescript`, `@playwright/test`, `vitest`, `knip`, `fallow`), all six pinned forms ran the cached fakes. Without a local `node_modules`, a pinned form can also run a binary of the same name from `PATH`, such as Homebrew's `fallow` above. This residual is accepted here (the project's own package names, already cached or installed by the user): in a worktree with `node_modules`, the local `node_modules` copy wins for unversioned commands. Pinning versions in the allow-list (`-p vitest@5.1.1`) would duplicate `package.json` and break on every upgrade, so it is not proposed.

One further pre-existing residual carried over from `main`: `"Bash(bunx --no-install knip*)"` (like `main`'s `"Bash(bunx knip*)"`) has no space before `*`, so it matches `knip@latest` (which skips local `node_modules/.bin/knip` for a cached `knip@latest`) and any already-cached or `PATH` binary whose name starts with `knip` (`knip-bun`, etc.). Likewise `"Bash(bunx --no-install -p @playwright/test playwright test*)"` matches `playwright test-server`, though `-p @playwright/test` fixes the package. Both entries are strictly narrower than `main` (no npm fetch) and are accepted as pre-existing residuals; tightening them later requires replacing `knip*` with a single space-delimited wildcard rule `"Bash(bunx --no-install knip *)"` and `"Bash(bunx --no-install -p @playwright/test playwright test *)"` (Claude Code's sole trailing ` *` already matches the bare command with zero arguments), an owner edit to `.claude/settings.json`.

## Other mentions left as they are

No document quotes the allow-list entries themselves; `docs/workflow.md` line 14 describes `.claude/settings.json` only as "Permissions, Bash guard hook, Codex plugin". Bare `bunx` commands do appear as usage examples: `bunx vitest run` in `AGENTS.md` line 35 (and `.claude/hooks/guard-bash.ts` line 226, `CONTRIBUTING.md` line 34, `docs/benchmarking.md` line 182), `bunx fallow health` in `docs/workflow.md` line 30, `bunx playwright test` in `site/README.md` line 46, and `bunx tsc` in the Codex prompt in `scripts/codex-review.sh` line 85. Once this edit lands those bare forms lose project-level auto-approval and prompt in Claude Code's default permission mode unless a rule in another settings scope allows them; `bun run test` stays auto-approved through `Bash(bun run *)`, and updating `AGENTS.md` line 35 (not changed by step 162) stays for a separate follow-up if wanted. `lefthook.yml`, `scripts/ci.sh` and `.claude/hooks/` belong to step 157 and are unchanged here.

## Pre-review (Claude Fable 5.2 and Neon), not the gate

- **Claude Fable 5.2 (`8f9ae43e`, predicted verdict: merge after fixes):** 0 P0, 0 P1, 3 P2 in this review file and the pre-existing `knip*` wildcard: (1) added `site/README.md:46` and clarified `AGENTS.md:35` follow-up; (2) documented `knip*` missing word boundary as an accepted pre-existing residual; (3) inlined S1.2 and accepted-residual context so step 164 stands alone regardless of merge order with step 157.
- **Neon reviewer (`8f9ae43e`, advisory):** 0 P0, 0 P1, 1 P2 on the same pre-existing `knip*` / `playwright test*` glob boundary (verified `knip@latest` / `vitest@latest` cache bypass and `playwright test-server`); qualified line 61 and documented the residual above.

## Security lane (Claude), not the gate

- run 1, head `8f9ae43e`: P0 0, P1 0, P2 1 (`~/code/tscache-reports/reviews/step-164/security-1.md`). S1.1 P2: accepted pre-existing residual (narrower than `main`, no npm fetch; documented above; tightening `knip*` to a space-delimited wildcard requires a separate owner edit to `.claude/settings.json`). Nothing widens, `-p` cannot be smuggled, no typosquats, JSON and hooks intact.

## Codex round 1

Head `f9a1d9b0` (`.reviews/step-164/round-1.md`, `model: gpt-6.2-sol`, high): **0 P0, 0 P1, 2 review-file wording P2s**; confirmed `.claude/settings.json` has the exact six approved replacements and host `bun run ci` exit 0; verdict `merge after fixes`.

**Finding check (Claude Fable 5.2, `~/code/tscache-reports/reviews/step-164/check-1.md`):** `1 valid, 1 partly, 0 invalid, 0 decision`.

| #    | Sev | Finding                                                                  | Check (Fable 5.2)                                                          | Resolution                                                                                                                                                                                                      |
| ---- | --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P2  | Lines 67 and 39 overstate when bare `bunx` commands prompt across scopes | Partly (nit): user/local/CLI scopes combine with project rules             | Qualified lines 39 and 67 to "lose project-level auto-approval and prompt in Claude Code's default permission mode unless a rule in another settings scope allows them".                                        |
| R1-2 | P2  | Line 63 (and 76) suggests redundant exact + wildcard rules               | Valid: sole trailing ` *` already matches zero-arg commands (`Bash(ls *)`) | Updated lines 63 and 76 to name a single space-delimited wildcard rule per command (`"Bash(bunx --no-install knip *)"` and `"Bash(bunx --no-install -p @playwright/test playwright test *)"`); deferral stands. |

Settled on round 1 (no round 2 needed: `.claude/settings.json` unchanged since Codex r1; both review-file wording items resolved).
