# Step 164 — pin the `bunx` entries in the `.claude/settings.json` allow-list

Branch: `chore/164-settings-biome-allowlist` · Status: applied by owner (user decision #177 A, `161e7d58`); ready for pre-review, security lane and Codex round 1 (user merge)

## Scope

Step 157, security lane run 1, finding S1.2 (`docs/reviews/step-157.md` on `chore/157-ci-guard-comments`): `.claude/settings.json` auto-approves bare `bunx` commands. With no local binary, `bunx` installs and runs an unlocked latest package from npm, and for three of the six tools the binary name is a different npm package. This step replaces the six entries with `--no-install` forms that name the project's own packages, following step 157's convention for `lefthook.yml` and `scripts/ci.sh`: `-p <package>` where the binary and package names differ, `--no-install` alone where they match.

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

Bare `bunx biome …` and the other bare forms then leave the allow-list and fall back to Claude Code's default prompt; they are not added to `ask` or `deny`.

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

`--no-install` stops a fetch. It does not stop a copy that is already there. When the fake cache also held the real package names (`@biomejs/biome`, `typescript`, `@playwright/test`, `vitest`, `knip`, `fallow`), all six pinned forms ran the cached fakes. Without a local `node_modules`, a pinned form can also run a binary of the same name from `PATH`, such as Homebrew's `fallow` above. This is the residual that step 157's security lane run 2 accepted for `knip` and `vitest`. These are the project's own package names, already cached or installed by the user, and in the worktree the local `node_modules` copy always wins. Pinning versions in the allow-list (`-p vitest@5.1.1`) would duplicate `package.json` and break on every upgrade, so it is not proposed.

## Other mentions left as they are

No document quotes the allow-list entries themselves; `docs/workflow.md` line 14 describes `.claude/settings.json` only as "Permissions, Bash guard hook, Codex plugin". Bare `bunx` commands do appear as usage examples: `bunx vitest run` in `AGENTS.md` line 35 (step 162 owns that file), `CONTRIBUTING.md` line 34 and `docs/benchmarking.md` line 182; `bunx fallow health` in `docs/workflow.md` line 30; and `bunx tsc` in the Codex prompt in `scripts/codex-review.sh` line 85. Once the edit lands these prompt in Claude Code rather than run unattended; `bun run test` stays auto-approved through `Bash(bun run *)`. `lefthook.yml`, `scripts/ci.sh` and `.claude/hooks/` belong to step 157 and are unchanged here.
