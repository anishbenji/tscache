# Development and Review Workflow

How each step is built, tested and reviewed. The commit plan of starter §11 (①–⑭) is complete; later steps are numbered as `AGENTS.md` (Steps) says. Claude implements; Codex writes contract tests and reviews; the user approves and merges. Roles and hard rules are in `AGENTS.md`.

The primary driver is **T3 Code**. When a director thread runs the project, it delegates each step to a child agent in its own git worktree and starts every review round through its budgeted round script (`AGENTS.md`, Review rounds); otherwise one Claude thread works each step, plus a Codex thread for contract tests. Reviews are automated — Codex runs headless through `scripts/codex-review.sh`, and the loop goes review → triage → fix until every finding is settled. The fallback is the **Claude Code CLI**, which runs the same script. Both read the same repository files.

## Files that drive the agents

| File                                           | Read by                                                      | Purpose                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENTS.md`                                    | Codex and Gemini 4 Neon natively; Claude through `CLAUDE.md` | Shared rules, roles, review rules                                                                                                                                                                                               |
| `docs/INDEX.md`                                | Everyone, at the start of a task                             | Which document to read when, with sizes and owners, and how to read one decision (`docs/decisions/`)                                                                                                                            |
| `CLAUDE.md`                                    | Claude                                                       | Imports `AGENTS.md`, plus Claude-only notes                                                                                                                                                                                     |
| `.claude/settings.json`                        | Claude Code, and Agent SDK hosts that load project settings  | Permissions, Bash guard hook, Codex plugin                                                                                                                                                                                      |
| `.claude/hooks/guard-bash.sh`, `guard-bash.ts` | Claude                                                       | Tripwire for literal `bun test`, git-hook bypasses and direct writes to the CI stamp files; threat model in the `.ts` header, regression cases in `guard-bash.test.sh`. `bun run ci` re-runs gitleaks and commitlint per commit |
| `.codex/config.toml`                           | Codex, once the project is trusted                           | Pins `gpt-6.2-sol` at high effort                                                                                                                                                                                               |
| `docs/review-checklist.md`                     | Reviewer                                                     | Invariants every review checks, and the findings format                                                                                                                                                                         |
| `docs/testing.md`                              | Everyone                                                     | Rules for clocks, waiting, timing and shared state in tests; `scripts/flake-hunt.sh` and the `Flake hunt` workflow                                                                                                              |
| `scripts/codex-review.sh`                      | Claude                                                       | Runs `bun run ci`, then a headless read-only Codex review (prompts C and D live here)                                                                                                                                           |
| `scripts/review-watch.sh`                      | Claude                                                       | Runs `codex-review.sh` under a silence watchdog; Codex sessions can stall without output                                                                                                                                        |
| `.reviews/step-NN/`                            | Claude                                                       | Raw review output per round (gitignored)                                                                                                                                                                                        |
| `docs/reviews/step-NN.md`                      | Everyone                                                     | Findings and triage for each step                                                                                                                                                                                               |

## One-time setup

Do steps 1–2 yourself; T3 Code (a Claude thread) can do the rest with your approval.

1. **Install the Codex CLI on your `PATH`.** T3 Code and ChatGPT.app each bundle a private copy that the terminal, `scripts/codex-review.sh` and the Claude Code plugin cannot see. Use `brew install --cask codex` (native binary) or `bun add -g @openai/codex` (Node launcher; needs `node` on `PATH`). Check with `codex --version`; sign in with ChatGPT on first run if asked.
2. **Trust the project in Codex** so `.codex/config.toml` loads. Untrusted projects ignore the project `.codex/` directory, and T3 Code may never show the prompt. In a terminal: `cd ~/code/tscache && codex`, choose **Trust and continue**, then quit. Codex records this in `~/.codex/config.toml` as `[projects."<repo path>"]` with `trust_level = "trusted"`; check with `grep -A1 'code/tscache' ~/.codex/config.toml`.
3. **Toolchain:** Node `^22.18.0 || ^24.11.0 || >=26.0.0` (tsdown's range), Bun and `gitleaks` (`brew install gitleaks`) must be on `PATH` — Lefthook and `scripts/ci.sh` call `gitleaks` directly. The commit-address check's tests (`scripts/check-push-email.test.ts`) also need OpenSSH's `ssh-keygen` with `-Y` signing support, which git's SSH signing calls; macOS and the CI image (`ubuntu-24.04`) ship it. Fallow is a pinned devDependency (`bun run fallow`), installed by `bun install`. Besides its audit, the pre-push hook and `scripts/ci.sh` run a health floor, `bun run fallow:health` (`fallow health --min-score 95`, under a second): a change that drops the project's Fallow health score below 95 fails both. `bunx fallow health --score` shows the gated score and its deductions (plain `bunx fallow health` also deducts churn hotspots from git history and reports a lower number, which the gate does not use), and `bunx fallow health --targets` lists refactoring targets.
4. **Git hooks** are installed by Lefthook. If they go missing: `bunx lefthook install`. Exercise the pre-push set without pushing: `bunx lefthook run pre-push --force </dev/null` (without `--force`, every `run` job is skipped when there is nothing to push). While `scripts/check-ci-stamp.sh` passes (a clean checkout whose `HEAD`, Node and Bun versions match the stamp of a passing `bun run ci` that scanned the full `main..HEAD` commit range: the stamp's `base` must have the same merge bases with `HEAD` as the local `main`, step 176), the hook skips its `checks` group, so this command, like a real push, runs only the commit-address check. Keep the `</dev/null`: the commit-address check reads git's pre-push lines from stdin, and Lefthook waits for its stdin to end before it finishes that job, so without it the run waits on the terminal. With no input the check prints "no pre-push input; nothing checked" and passes.

   **What the check reads.** It checks four identities, read from the raw objects being pushed: each outgoing commit's author and committer, the tagger of each pushed annotated tag, and the tagger of each signed tag a merge commit embeds (`git merge --no-ff <signed tag>` copies the tag, tagger included, into the commit's `mergetag` header). Each must be a GitHub noreply address; a commit or tag header that is not valid UTF-8 is refused too. The check guards against the maintainer or an agent publishing a private address by accident. It is not a defence against someone hiding one on purpose: anyone with push access can skip hooks (the Bash guard, `.claude/hooks/guard-bash.sh`, is a tripwire for literal hook-bypass commands, and this repository wires it only into Claude Code and Agent SDK sessions that load the project settings; the repository configures no such guard for a Codex or Gemini 4 Neon agent — a host's own hooks may call the same checker, `.claude/hooks/guard-bash.ts` — and the maintainer can skip hooks), so an escape that needs a deliberately built commit (an odd encoding, control bytes, a hand-made header) is a limit, graded P3 at most, not a blocker.

   **When the check refuses a push**, it lists each offending commit or tag (short sha, field, address) and points here. First set your noreply address (`git config user.email <you>@users.noreply.github.com`, from github.com/settings/emails). In the common case the listed commits are unpushed commits on the branch you have checked out: run `git rebase -r --exec 'git commit --amend --no-edit --allow-empty' <base>` on that branch, where `<base>` is the last pushed commit (for example `origin/main`); `--allow-empty` keeps the rebase from stopping at a commit made empty on purpose, such as one that re-triggers CI. The amend makes you the committer of each rewritten commit and keeps each author; add `--reset-author` to the amend only when the refused author rows are your own commits, because it makes you the author of every commit in the range. For a refused tag, re-create it with that address before it is pushed; for a refused `merged tagger` row, re-create the signed tag, then redo the merge. A `header` row (`not valid UTF-8`) is not about the address: the commit's author or committer name, or a merged tag's message, holds bytes that are not UTF-8 (a Latin-1 `user.name`, or `i18n.commitEncoding` set to another encoding). Set `user.name` in UTF-8 and unset `i18n.commitEncoding`, then rewrite as above. For a merged tag, re-create the tag with its message saved as UTF-8, then redo the merge: a tag re-created from the same non-UTF-8 message keeps those bytes, and the merge may re-encode them and break the embedded signature. Never rewrite a commit or a tag that is already pushed: others may have fetched it.
5. **Codex plugin for the Claude Code CLI (fallback only):** `claude plugin marketplace add openai/codex-plugin-cc`, then `claude plugin install codex@openai-codex`; confirm with `claude plugin list`, then run `/codex:setup` once inside Claude Code.
6. **Browser for the Playwright tests** (part of `bun run ci`): `bunx playwright install chromium`, once, and again when the locked Playwright version changes.
7. **T3 Code:** open threads at the repository root. Check that Codex threads offer GPT-6.2 Sol and that Claude threads load the project settings — asking a Claude thread to run `bun test --help` must be blocked. If it runs, T3 is not loading `.claude/settings.json`; the rule still applies through `AGENTS.md`.
8. **Final check:** `bun run ci` passes.

## Per-step loop

| #   | Who           | Action                                                                                                                               | Engine logic | Other steps |
| --- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ----------- |
| 0   | You           | `git switch -c feat/NN-slug main`                                                                                                    | ✓            | ✓           |
| 1   | Codex thread  | Contract tests — prompt A. Leave uncommitted.                                                                                        | ✓            | —           |
| 2   | Claude thread | Implement — prompt B                                                                                                                 | ✓            | ✓           |
| 3   | Claude thread | Review loop — prompt E (below)                                                                                                       | ✓            | ✓           |
| 4   | Claude thread | `git push -u origin feat/NN-slug`, then open a pull request whose body is the merge request from `docs/reviews/step-NN.md`           | ✓            | ✓           |
| 5   | You           | Read the pull request, wait for the checks, merge it on GitHub (merge commit). Then locally: `git switch main && git pull --ff-only` | ✓            | ✓           |

Keep tooling off step branches. Changes to hooks, scripts, agent configuration or this workflow go on their own `chore/NN-slug` branch from `main` with their own review loop, so a step review covers only the step's code.

## GitHub

The repository is public on GitHub. `main` accepts changes only through a pull request whose required checks, `ci` and `bench`, passed; force-pushes and deletion are blocked, and pull requests merge with a merge commit so the small-commit history survives. Both are jobs of `.github/workflows/ci.yml`: `ci` aggregates three parallel jobs, `ci-static`, `ci-orders` and `ci-e2e`, and passes only when all three succeed, and `bench` runs the performance gate (`docs/benchmarking.md`). Each of the three jobs runs one phase of `scripts/ci.sh` (`static`, `orders`, `e2e`); together they are the same gate as a local `bun run ci`, which runs all three in turn. `ci-static` sets `CI_BASE` to the pull request's base commit for the checks that compare against it. The user merges; a director may set auto-merge only as `AGENTS.md` (Merging) allows.

Also enabled, all on the free plan: secret scanning with push protection, CodeQL default setup, Dependabot alerts and monthly update pull requests (`.github/dependabot.yml`), and private vulnerability reporting (`SECURITY.md`). A Dependabot pull request is a proposal: upgrading a dependency is still a decision for the user.

Actions in the workflow are pinned to commit SHAs. The GitHub CLI (`gh`, `brew install gh`, then `gh auth login`) opens pull requests and reads CI results.

## Review loop

The reviewer reads only committed history (`git diff main...feat/NN-slug`), so commit before each round. `NN` is the step number: two digits (`07`), or three or more without a leading zero (`102`); both review scripts reject anything else.

1. **Review.** `scripts/review-watch.sh NN` (in the background), which runs `scripts/codex-review.sh NN` with stdin closed under a silence watchdog: no output for ten minutes (`REVIEW_SILENCE_SECONDS`) kills the session and exits 124, and the round is retried. The script runs `bun run ci` on the host (Codex's read-only sandbox cannot install or build), then runs `codex exec` read-only in a fresh session with prompt C and the CI result. The two halves can run apart: `codex-review.sh NN --ci-only` runs only `bun run ci`, which stamps a clean `HEAD`, and `codex-review.sh NN --reuse-ci` reviews with that stamped result instead of running CI again (exit 79 if `scripts/check-ci-stamp.sh --any-exit` rejects the stamp: it is missing or stale, the tree is dirty, the Node or Bun version differs, or CI scanned a range other than `main..HEAD`), so a review need not hold the heavy-job lock (`AGENTS.md`, Toolchain hard rules). With `--any-exit`, a matching stamp of a failed run is accepted too, and Codex gets the result as `FAIL`; pre-push calls `scripts/check-ci-stamp.sh` without the flag and requires a passing stamp (`exit=0`). The model comes from `.codex/config.toml`; the script sets effort high. Output: `.reviews/step-NN/round-K.md`.
2. **Adversarial review**, for steps in the schedule below: `scripts/codex-review.sh NN --adversarial "<focus>"` (effort xhigh). Output: `.reviews/step-NN/adversarial-K.md`.
3. **Validate every finding** before acting on it: reproduce it with a failing test, or confirm it by reading the code and the cited doc section. A finding that does not survive validation is rejected with the evidence.
4. **Triage.** Accepted findings are fixed in small commits, test first where behaviour changes. Rejections take one sentence citing the doc section. "Decision concerns" are never acted on — they go to the user. Record the round in `docs/reviews/step-NN.md` and commit it as `docs(review): step NN round K triage`.
5. **Re-review** when the round had a P0 or P1, accepted or contested (one bounded exception under a director: `[p2-settled]`, below). Run the script again. Later rounds read the triage file, check that accepted fixes landed, and may contest a rejection with a reason.
6. **Settled** when a round reports no P0 or P1, new or re-raised. That round's P2s, P3s and nits are still triaged (fixed or rejected) but do not trigger another round. A re-raised rejection that the triage answers with a doc citation does not block settling.
7. **Convergence check.** If the same area draws findings in two consecutive rounds, the fixes are not converging: stop patching, then redesign the area or escalate to the user, and record which in the triage. More rounds on a design that keeps leaking only produce more patches. Under a director there is a second trigger: if a step still fails to converge after three fix rounds, even across different areas, the director records a scope or redesign decision instead of automatically starting another round.
8. **Cap.** Stop after ten rounds without settling and escalate to the user (raised from four on 2026-10-06: the user wants to hear about a loop only when it is clearly not converging; the convergence check in step 7 still catches an area that keeps leaking).

The Claude thread runs the loop without stopping between rounds, then reports the final triage to the user. Each round uses a fresh Codex session, so the reviewer carries no context from writing the contract tests or from earlier rounds beyond the triage file.

**Under a director**, an internal settling ladder surrounds the Codex rounds, which stay the merge gate. Before round 1 come a pre-review by a fresh Claude session, a security lane and, optionally, a second-family lane (Gemini 4 Neon). A fresh Claude pre-review is also required before every later Codex round that includes changes beyond triage-only edits or a CI rerun; a Gemini recheck may run in addition, never instead. After each Codex round an independent session checks every finding (valid, partly, invalid or a decision) before triage. The security lane is required on every branch that touches a file not ending in `.md`, even if only a comment in TypeScript, a script or YAML changes, and again before each later round whose commits since its last run (merges from `main` included) touch such a file. After fixing a P0 or P1 from the Claude pre-review or the security lane, run that lane once more: one follow-up pass, at most two runs per lane before a gate round. The review file records the lanes that ran. The director's brief (outside the repository) is authoritative for the details of this ladder. `[p2-settled]` is the bounded exception to step 5: when a round has no P0, the independent check leaves no valid P1, and no security or engine-invariant finding appeared in it (even one later rejected or downgraded), the director may close the loop without another Codex round, provided the fixes change at most 40 lines and no core engine code, an independent check of their diff finds no new P0 or P1 and no missed sibling issue, and `bun run ci` passes and stamps the fixed head. `docs/reviews/README.md` has the full conditions, including which reviewers qualify for the two checks, and they decide. Outside those conditions, step 5 applies to a round that reported a P0 or P1, and step 6 still settles a round with only P2s and below.

**Decisions under a standing grant.** Where this document sends a decision to the user, a director running under an explicit standing grant from the user may take a routine, scoped decision itself and record it, with the options, in its decision log (outside the repository) rather than block overnight. The grant sets the limits; whatever it leaves out still goes to the user.

## Prompts

Replace `NN`, `<name>`, `<modules>` and `feat/NN-slug` before sending. Prompts C (review) and D (adversarial review) are generated by `scripts/codex-review.sh`; print one with `--print-prompt` to paste into a Codex thread by hand.

**A — Contract tests (Codex, engine-logic changes only)**

```text
You are the contract-test author for step NN (<name>) (see AGENTS.md → Roles).
Read docs/architecture.md (§2, §4, §5), the file of every decision that touches this step (docs/decisions/), and docs/history/starter-prompt.md §3.
Write failing Vitest tests in packages/tscache/test/ that pin the specified behaviour of <modules>, importing from the paths in architecture §4. Cover happy paths, every documented rejection, fenceposts (inclusive ends, single-slot ranges, snap-outward, segment slot cap, gap exactly K vs K+1), and property-style checks where the doc asks for them.
Test the contract, not an implementation: no assertions on private helpers or internal layout the doc does not specify.
Do not create or edit anything under src/. Do not add dependencies; if a property test needs a library, say so instead. Do not commit.
Finish with a table of each test and the doc section it enforces, then any spec ambiguities you hit. Do not resolve ambiguities yourself.
```

**B — Implement (Claude)**

```text
Implement step NN (<name>) per docs/architecture.md on branch feat/NN-slug.
[Engine-logic changes:] Codex's contract tests are in the working tree. Make them pass without weakening them; if one looks wrong, stop and tell me which and why.
Small Conventional Commits, `bun run ci` green after each; contract tests go in the same commit as the code that makes them pass.
```

**E — Review loop (Claude)**

```text
Run the review loop in docs/workflow.md for step NN on feat/NN-slug[, with an adversarial pass focused on <focus>].
Validate every finding before fixing it, write docs/reviews/step-NN.md using the template in docs/reviews/README.md, and re-review until all findings are settled.
Do not act on "Decision concerns" — list them for me.
```

### Claude Code CLI equivalents

The CLI runs prompts B and E and the review script exactly as T3 Code does. The Codex plugin is an alternative for one-off reviews:

| Purpose                    | CLI                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Contract tests (A)         | `/codex:rescue --fresh --background <prompt A>`                                                      |
| One-off review             | `/codex:review --base main --background` (not steerable; Codex applies the `AGENTS.md` review rules) |
| One-off adversarial review | `/codex:adversarial-review --base main --background <focus>`                                         |
| Collect output             | `/codex:status`, `/codex:result`                                                                     |

Never enable the plugin's review gate; it loops Claude and Codex and drains usage. The review loop above replaces it.

## Adversarial-review schedule

| Step                      | Focus                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| ③ Coverage index          | Inclusive-range fenceposts and snap-outward; ms↔slot conversion confined to one site; merge and subtraction on adjacent, touching and nested ranges |
| ⑤ Merge / put path        | Atomic reject leaves no partial state; new-wins across segment boundaries; K-split and slot-cap edges; overlap-warning cost when off                |
| ⑦ Invalidation suite      | Volatile region never gaining authority; watermark moving backwards; version-mismatch clear racing a put                                            |
| ⑨ RPC + handshake         | Cache-owned buffers never transferred; mismatch handling; payload still valid for IndexedDB and SSR                                                 |
| ⑩ SharedWorker + fallback | Fallback order and pinning; tab death; the no-SharedWorker path (Samsung Internet, Opera Mobile, and Chrome for Android before 148)                 |
| ⑪ Fetcher orchestration   | Dedup keying, flank coalescing, `authInvalid`/`updateAuth` races, `get` never blocking on auth                                                      |
| ⑫ Playwright suite        | Tests passing for the wrong reason (pages vs contexts), flakiness, timing assumptions                                                               |

The Bash guard (`.claude/hooks/guard-bash.ts`) is frozen and excluded from adversarial review: it is a tripwire for common accidents, and `bun run ci`, which re-runs gitleaks and commitlint on every commit (Biome, tsc, Knip and the tests on the head only), is the backstop. Change it only for an accident actually observed, with a regression case.

## Model choice

- **Claude threads:** when a director runs the project, its brief sets the model and effort for each task. Otherwise use Opus 5.5 by default, and the most capable model your plan offers only for the hardest design or concurrency work.
- **Codex:** GPT-6.2 Sol at high effort for prompts A and C; xhigh for prompt D (the review script sets this). Avoid Ultrafast for reviews: it uses the subscription limit about 8× faster.
