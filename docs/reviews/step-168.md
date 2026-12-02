# Step 168 — fold Dependabot #196 dev-dependencies and Vite 8.4 `--bypass-lock`

Branch: `chore/168-dev-deps-vite-84` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 2 · Status: settled · Verdict after triage: merge

Changelog: none (internal). Dev-dependency bumps, a flag for the e2e and demo preview servers, and two tool-config lines; no library or public behaviour change, and `CHANGELOG.md` is not edited.

Dependency approval: approved by the user on 2026-12-01 (16:22 IST, after reviewing the Vite 8.4 `--bypass-lock` impact analysis for Dependabot PR #196) to fold #196's 15 dev-dependency bumps (including Vite 8.4's win32 optional dependency `napi-windows-process-start-time@0.1.0`) with `--bypass-lock` in a `chore/` step for user merge.

Merge: by the user only (the branch bumps dependencies and supersedes Dependabot PR #196).

## Commits

After folding the unpublished branch in round 1 so every commit passes `bun run ci` and no intermediate commit carries the redacted local path:

1. `chore(deps): bump dev-dependencies from #196 with Vite 8.4 --bypass-lock` — all 15 dev-dependency updates from #196, `--bypass-lock` in `scripts/demo.ts` and `playwright.config.ts`, `biome.json` `$schema` 2.6.9, and `knip.jsonc` `ssh-keygen` cleanup.
2. `docs(review): add step 168 review record` — this file.
3. `test(e2e): check a stock vite preview starts beside playwright's` — `e2e/examples/preview-lock.spec.ts` (Codex round 2, R2-1).
4. `docs(review): record step 168 codex round 2` — this file's round 2 update.

Base: `origin/main` `970f404d` (includes #197).

## The 15 dev-dependency bumps from #196

| Package                | From    | To      | Where (`package.json`)                                                                    |
| ---------------------- | ------- | ------- | ----------------------------------------------------------------------------------------- |
| `@biomejs/biome`       | ^2.6.8  | ^2.6.9  | root                                                                                      |
| `@types/bun`           | ^1.4.4  | ^1.4.5  | root                                                                                      |
| `fallow`               | ^3.43.2 | ^3.50.0 | root                                                                                      |
| `knip`                 | ^6.45.1 | ^6.49.0 | root                                                                                      |
| `lefthook`             | ^2.2.2  | ^2.2.4  | root                                                                                      |
| `vitest`               | ^5.1.1  | ^5.1.2  | root                                                                                      |
| `vite`                 | ^8.3.8  | ^8.4.0  | `packages/tscache`, `site`, all eight `examples/*`, all four `reference/*` (14 manifests) |
| `@tanstack/query-core` | 5.108.0 | 5.108.4 | `examples/benchmark`                                                                      |
| `ws`                   | ^8.23.0 | ^8.23.1 | `examples/mock-backend`                                                                   |
| `@types/react`         | ^19.3.0 | ^19.3.3 | `integrations`, `examples/react-lwcharts`, `examples/react-ssr`, `reference/react`        |
| `@angular/common`      | ^22.2.6 | ^22.3.0 | `integrations`                                                                            |
| `@angular/core`        | ^22.2.6 | ^22.3.0 | `integrations`                                                                            |
| `svelte`               | ^5.58.0 | ^5.59.2 | `integrations`                                                                            |
| `vue`                  | ^3.5.45 | ^3.5.46 | `integrations`                                                                            |
| `mermaid`              | 12.3.0  | 12.4.0  | `site`                                                                                    |

All are dev dependencies; the published package's runtime dependencies are unchanged. Installed versions after `bun install --frozen-lockfile` (Bun 1.4.5): `biome --version` gives `Version: 2.6.9`, `fallow --version` gives `fallow 3.50.0`, `knip --version` gives `6.49.0`, `vitest --version` gives `vitest/5.1.2`, `lefthook version` gives `2.2.4`, `site/node_modules/mermaid/package.json` has `12.4.0`, and `bun.lock` resolves `vite@8.4.0`.

## Vite 8.4 `vite:command-lock` and `--bypass-lock` (`19cb7a31`)

Vite 8.4.0 adds a `vite:command-lock` plugin (`node_modules/.bun/vite@8.4.0+…/node_modules/vite/dist/node/cli.js:849`). `vite dev` and `vite preview` each publish a lock record under `<cacheDir>/lock` (`cli.js:804`), and a second process with the same command, root, config file and mode fails with `Found another Vite preview process for this project at <url> (PID <pid>). Pass --bypass-lock to bypass this check.` (`cli.js:741`), whatever its port. `--bypass-lock` leaves the plugin out of that one process (`cli.js:970` for dev, `cli.js:1070` for preview) and `vite build` skips its own lock (`cli.js:1031`); the lock in any process started without the flag is unchanged.

The e2e suite runs two previews of the same built apps: `playwright.config.ts` serves each selected example and reference client with `vite preview` on its examples port, and the `demo` web server (`scripts/demo.ts --reuse-builds`) serves the same `dist/` again on the demo ports. Both are read-only (`--strictPort`, no rebuild in `--reuse-builds`). Under Vite 8.4.0 whichever starts second exits 1, which fails Playwright's web-server start.

Changes:

- `scripts/demo.ts:112–116`: `serve()` appends `--bypass-lock` after `--strictPort`, with a comment.
- `playwright.config.ts:112–116`: the `selected.map(...)` preview command appends `--bypass-lock` after `--strictPort`, with a comment.

Either flag alone lets the pair start (a bypassing process neither checks nor publishes a lock); both are set so neither server depends on how the other was started, for example `bun run demo` beside a manually started preview. Since round 2, `e2e/examples/preview-lock.spec.ts` tests this for both flags (see Codex round 2).

Sibling call sites and tests checked:

- `e2e/demo/launcher.spec.ts:172` finds leftover app servers with `pgrep -f -- "--port <port> --strictPort"`. The flag goes after `--strictPort`, so that substring still matches.
- The launcher spec replaces the app servers with `DEMO_SERVE_SCRIPT` (`e2e/demo/launcher.spec.ts:1024`, `:1086`), whose argv (`bun <script> <app> <port>`) is unchanged. No unit test under `scripts/demo/` asserts `serve()`'s argv (`grep -rn "strictPort\|bypass" scripts/demo/` finds none).
- `scripts/demo-bench.ts:345–355` starts one `vite preview` of `examples/benchmark` for the bench and is not changed: it is a standalone run (`bun scripts/demo-bench.ts`), not one of Playwright's web servers, and starts only one preview of that app. The e2e and demo previews of `examples/benchmark` now pass `--bypass-lock`, so they publish no lock that would refuse it.
- `vite dev` and `vite build` callers are not changed and keep the lock.

## Biome `$schema` (`19cb7a31`)

`biome.json:2` now names `https://biomejs.dev/schemas/2.6.9/schema.json` (was `2.6.8`). No rule changed. `biome check biome.json playwright.config.ts scripts/demo.ts` reports `Checked 3 files … No fixes applied.`

## Knip 6.49 configuration hint (`16cdab42`)

With Knip 6.49.0, `knip` printed a new configuration hint, `ssh-keygen  Remove from knip.jsonc → ignoreBinaries`. Knip 6.49.0 lists `'ssh-keygen'` among its built-in system binaries (`node_modules/.bun/knip@6.49.0/node_modules/knip/dist/constants.js:177`; Knip 6.45.1's `dist/` has no match). The entry and its comment are removed from `knip.jsonc`; the root `package.json` requires `knip ^6.49.0`. After the change `knip` exits 0 with the two pre-existing hints (`.svelte`, `.vue`). Run against the same config, Knip 6.45.1 (the main checkout's install) reports `Unlisted binaries (1) ssh-keygen scripts/check-push-email.test.ts`, which shows the removal depends on the 6.49 floor.

## Other tool output after the bumps

- Fallow 3.50.0 prints two `WARN` lines (hidden `.claude` directory skipped; entry glob `scripts/*.ts` matches one folder level). Fallow 3.43.2 prints the same two warnings (the second worded as "matches 7 fewer files than before fallow 3.34.0"), so they are not new; `fallow audit` and `fallow health --min-score 95` pass (health score 96). Not changed in this step.
- Vite 8.4.0 prints `The runner config loader is deprecated and will be removed in Vite 9. Use bundle or native instead.` for every `vite … --configLoader runner` (the `preview` and build scripts of the examples and reference clients). The string is absent from Vite 8.3.8's `dist/node`. A warning only; not changed in this step.
- The site build's `configLoader: 'native'` warning (`import "./mermaid-class" without a file extension`) and the chunk-size warning are also printed by Vite 8.3.x (`VITE_CONFIG_NATIVE_IGNORE_WARNING` appears in 8.3.8's `dist/node`).
- Biome 2.6.9, Vitest 5.1.2 and Mermaid 12.4.0 reported no new failures or warnings in the CI run below.

## Verification

- Reproduction, light, in the worktree: after `bun run build` and `bun run --cwd examples/vanilla-uplot build`, a scratch script started two `bun run --cwd examples/vanilla-uplot preview --host 127.0.0.1 --port <p> --strictPort` processes on ports 5791 and 5792. Without the flag the second exited 1 with `Found another Vite preview process for this project at http://127.0.0.1:5791/ (PID …). Pass --bypass-lock to bypass this check.`; with `--bypass-lock` on both, both answered HTTP 200. Both processes were stopped by the script and `lsof -iTCP:5791-5792 -sTCP:LISTEN` was empty afterwards.
- Fail-first check, through the heavy-job lock: with both `--bypass-lock` additions removed from the working tree, `E2E_EXAMPLES=vanilla-uplot,demo bunx --no-install -p @playwright/test playwright test --project=demo e2e/demo/hub.spec.ts` exited 1: `[WebServer] Error: Found another Vite preview process for this project at http://127.0.0.1:19101/ (PID 18287).` and `Error: Process from config.webServer was not able to start. Exit code: 1`. With both restored (`git status` clean), the same command exited 0 with `24 passed (11.7s)`.
- Full CI on `19cb7a31` (clean tree), `heavy-run.sh "168 build ci (was 167)" bun run ci`: exit 0, started 2026-12-01T10:57:28Z, stamp `finished=2026-12-01T11:02:08Z`, `node=v26.13.0`, `bun=1.4.5`. It includes the script tests, `tsc` for every project, Biome (`Checked 1011 files`), Knip, `fallow audit` (`No issues in 20 changed files`), `fallow health --min-score 95` (96), Vitest (`Test Files 198 passed (198)`, `Tests 4105 passed (4105)`), the pack check, integrations and docs checks, the site build, event orders (`6/6 cases passed`), Playwright (`232 passed (2.2m)`), size and bench smoke checks.
- `16cdab42`: the pre-commit hook (gitleaks, Biome, typecheck) and commit-msg hook passed; `knip` exit 0; `biome check knip.jsonc` clean.
- `git merge-tree --write-tree origin/main HEAD` exit 0; `git diff --check origin/main...HEAD` exit 0.
- `/usr/bin/grep -l 'worktrees' <main checkout>/.git/hooks/*` prints nothing (exit 1).

## Security lane 1 and Neon review (`9b368d10`)

- **Security lane 1 (Opus 5.5):** 0 P0, 0 P1, 2 P2 (`Verdict: findings`, non-blocking). Both fixed in this file:
  - **S1.1 [P2] Unrecorded optional dependency in `bun.lock`:** `vite@8.4.0` adds `napi-windows-process-start-time@0.1.0` (`os: win32`, `optionalDependencies`), used by Vite's `vite:command-lock` on Windows only (never installed on macOS or Linux, and never loaded by preview processes passing `--bypass-lock`). Verified publisher via `npm view napi-windows-process-start-time maintainers repository.url`: `sapphi-red <green@sapphi.red>` (Vite core maintainer), `https://github.com/sapphi-red/napi-windows-process-start-time`. `bun audit` reports the same 7 pre-existing transitive dev-only advisories as `main` (`cross-spawn`, `katex`, `minimatch`, `qs`, under Stryker, `git-cliff`, TypeDoc and Mermaid); zero new advisories introduced.
  - **S1.2 [P2] Local absolute path in public review file:** replaced the local checkout path on line 83 with `<main checkout>/.git/hooks/*`.
- **Neon advisory review (`168-neon-r1`):** 0 findings, verdict `merge`.

## Codex round 1 (`gpt-6.2-sol`, verdict merge after fixes)

| Finding                                                                | Severity | Triage & resolution                                                                                                                                                   |
| ---------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R1-1:** Vite 8.4 bump landed before `--bypass-lock` (red mid-commit) | P1       | Valid. Folded the unpublished branch via `bin/fold-unpushed.sh` so the dev-dependency bump, `--bypass-lock`, Biome schema, and Knip cleanup land in one green commit. |
| **R1-2:** Local checkout path remained in branch history (S1.2)        | P2       | Valid. Folded the review-record commits into a single `docs(review)` commit so no commit in `origin/main..HEAD` contains the local path.                              |
| **R1-3:** Dependency approval missing from review record               | P2       | Valid. Recorded the user's 2026-12-01 16:22 IST approval above (covering all 15 bumps from #196 and Vite 8.4's win32 optional dependency).                            |

## Codex round 2 (`gpt-6.2-sol`, verdict merge after fixes)

On head `064c9ca7`. One P1; the three round 1 fixes confirmed. Finding check (Fable 5.2): 0 valid, 1 partly (P2), 0 invalid. No P0 or P1 remains after triage, so no round 3.

| Finding                                                                                  | Severity | Check       | Triage & resolution                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R2-1:** No test that Playwright's preview starts beside a locking stock `vite preview` | P1       | partly (P2) | Fixed. `e2e/examples/preview-lock.spec.ts` starts a stock `vite preview` of `examples/vanilla-uplot` (no `--bypass-lock`) on `5299 + offset` while Playwright's preview of the app is up, asserts it prints its URL, answers HTTP 200 and stays running. |

The check graded it P2: removing the flag fails loudly at web-server start with a message naming the fix, and CI starts no stock preview. It confirmed the gap by reading the code: the round 1 fail-first check removed both flags together, and with only the Playwright flag removed no existing test would fail, because the demo's previews bypass the lock and never check it.

The spec takes the reverse order of the reviewer's suggestion (Playwright's preview first, the stock one second), which the check recommended: without `--bypass-lock`, Playwright's preview publishes a lock and the stock preview exits 1. It follows `docs/testing.md`: no sleep or timer, the wait ends when Vite prints `Local:` or the process exits, and a hang ends at the test's 60 s timeout. The stock preview runs in its own process group (`detached: true`); `finally` sends the group SIGTERM and waits with `expect.poll` until no process of the group remains, sending SIGKILL and failing the test if one does after 10 s. Port `5299 + offset` is below the docs server's `5300 + offset` and above every app's port (`e2e/examples/apps.ts:8–19`).

Red→green, each through the heavy-job lock, with `E2E_EXAMPLES=vanilla-uplot ./node_modules/.bin/playwright test --project=examples e2e/examples/preview-lock.spec.ts`:

- Red: with `--bypass-lock` removed from `playwright.config.ts:116` only, exit 1, `1 failed`: `Error: Found another Vite preview process for this project at http://127.0.0.1:19101/ (PID 65644).` (`expect(code, output).toBeUndefined()`, received `1`).
- Green: with the flag restored by edit (`git diff --quiet playwright.config.ts` exit 0), exit 0, `1 passed (1.4s)`.
- Sibling (`scripts/demo.ts:116`): with `--bypass-lock` removed from `serve()` only and `E2E_EXAMPLES=vanilla-uplot,demo`, exit 1, `1 failed`: `Error: Found another Vite preview process for this project at http://127.0.0.1:19401/ (PID 19633).`, the demo's preview of the app. The flag was restored by edit (`git diff --quiet scripts/demo.ts playwright.config.ts` exit 0). `bun run ci` selects every app and the demo, so the spec covers both flags there.

After each run `lsof -nP -iTCP:19101 -iTCP:19299 -iTCP:19401 -sTCP:LISTEN` printed nothing (exit 1).

Verification on the round 2 tree (`064c9ca7` plus the new spec; the review record was edited after):

- `bun scripts/test-clocks.ts`: `test-clocks: 248 files clean`.
- `biome check e2e/examples/preview-lock.spec.ts playwright.config.ts`: `Checked 2 files … No fixes applied.`
- `bun run typecheck`: exit 0. `bun run knip`: exit 0 with the two pre-existing hints (`.svelte`, `.vue`).
- Full CI, `heavy-run.sh "168 r2-finish ci" bun run ci`: exit 0, lock taken 2026-12-01T22:58:38Z, log last written 2026-12-01T23:03:22Z, Node v26.13.0, Bun 1.4.5. Biome `Checked 1013 files`, `fallow audit` `No issues in 23 changed files`, `fallow health --min-score 95` (96), Vitest `Test Files 198 passed (198)` and `Tests 4105 passed (4105)`, event orders `6/6 cases passed`, Playwright `233 passed (2.2m)` (232 before, plus the new spec).
