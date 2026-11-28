# Step 161 — AGENTS.md and workflow text for the Neon implementer trial

Branch: `docs/161-neon-implementer-trial` · Reviewer: the director's review ladder · Rounds: 0 · Status: awaiting review · Merge: by the user only, never auto-merge (the user's merge starts the trial)

## Scope

User decision of 2026-11-27, applied 2026-11-28 (director brief edit (i)): Gemini 4 Neon joins as a second implementer on a trial of four steps that a director assigns to it, without replacing Claude and without both models building the same step. Sol (Codex) stays the merge gate and the contract-test author; Neon is the only Gemini model that takes a role. This step is Edit A of the director's proposal `neon-implementer-trial-2026-11-27.md` (outside the repository, in the director's reports): the text in `AGENTS.md` and `docs/workflow.md` that names Neon as the implementer on trial steps. The director-brief half (Edit B) is outside the repository and not part of this step.

The proposal's patch (`neon-implementer-trial-2026-11-27.agents.patch`, made against `origin/main` 69d52c13) applied cleanly on `b4ca1ac6` (`git apply --check`, then `git apply`), so the five changes below are the patch's text, unaltered. The step also updates the two file sizes in `docs/INDEX.md` that the proposal names.

## What changed

### 1. `AGENTS.md`, line 3 (who the file binds)

Before:

```
Shared rules for every coding agent on this repo: Claude (via T3 Code or Claude Code) and Codex (via T3 Code or the Codex CLI). `CLAUDE.md` imports this file; Codex reads it natively.
```

After:

```
Shared rules for every coding agent on this repo: Claude (via T3 Code or Claude Code), Codex (via T3 Code or the Codex CLI) and, on trial steps, Gemini 4 Neon (via T3 Code's Antigravity provider). `CLAUDE.md` imports this file; Codex and Antigravity read it natively.
```

### 2. `AGENTS.md`, Roles, a new paragraph after the table

Before: none (the table is followed directly by "The per-step pipeline, the review loop, copy-paste prompts and the adversarial-review schedule are in `docs/workflow.md`.").

After:

```
**Implementer trial (user decision, 2026-11-27).** On the steps a director assigns to it during the trial (four; the user sets the number), Gemini 4 Neon is the implementer in place of Claude, with the Implementer row's duties and limits. Contract tests, the reviewer, the director and the approver do not change. Every other step stays Claude's, and when the trial ends the user decides whether Neon remains an implementer. No other Gemini model takes any role here. No Claude Code hook (the Bash guard, the permission hook) guards a Gemini agent, and it does not load `CLAUDE.md`; git hooks still run, and every rule in this file binds it all the same.
```

### 3. `AGENTS.md`, Process, TDD line

Before:

```
Codex writes the failing contract tests from the architecture doc; Claude implements against them.
```

After:

```
Codex writes the failing contract tests from the architecture doc; the implementer (Claude, or Gemini 4 Neon on a trial step) builds against them.
```

### 4. `docs/workflow.md`, line 3

Before:

```
Claude implements; Codex writes contract tests and reviews; the user approves and merges.
```

After:

```
Claude implements (Gemini 4 Neon on trial steps, `AGENTS.md` Roles); Codex writes contract tests and reviews; the user approves and merges.
```

### 5. `docs/workflow.md`, line 11, the "Read by" cell of the `AGENTS.md` row

Before: ``Codex natively; Claude through `CLAUDE.md` `` · After: ``Codex and Antigravity natively; Claude through `CLAUDE.md` `` (the column width is unchanged, so the table stays aligned).

### 6. `docs/INDEX.md`, two sizes

Measured as the index states, `wc -c` in kilobytes (1 KB = 1,000 bytes), after the edits above: `AGENTS.md` 9,542 bytes, 7.9 KB → 9.5 KB (the old figure was already stale: main had 8,754 bytes); `docs/workflow.md` 21,581 bytes, 18.5 KB → 21.6 KB. The index's "measured on" date and the other rows are unchanged, as the brief limits the step to these two sizes.

Not changed: `CLAUDE.md`, `docs/review-checklist.md`, `scripts/`, `lefthook.yml`, `.github/` and every source and test file.

## Pre-review 1 (Claude Opus 5.5), not the gate

On head `9c7ea843`. One P2 and four nits.

| #     | Sev | Finding                                                                                                                               | Triage                                                                                                                                                                                                 | Commit      |
| ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| PR1-1 | P2  | "the permission hook" is undefined in the repository, and the repository's own permission rules in `.claude/settings.json` go unnamed | accepted: the sentence now names the Bash guard, the permission rules in `.claude/settings.json` and any user-level hook; this departs from Edit A's exact wording (director, full decision authority) | this commit |
| PR1-2 | nit | `docs/workflow.md` rows 2-4 and prompts B and E still name a Claude thread as implementer                                             | rejected: that loop is for runs without a director (line 5), and the trial runs only under a director, whose brief names the model                                                                     | —           |
| PR1-3 | nit | The Roles table row says only "Claude"                                                                                                | rejected: the paragraph under the table states the trial; Edit A kept the row                                                                                                                          | —           |
| PR1-4 | nit | Branch prefix `docs/` while the index says agent changes go on `chore/`                                                               | rejected: precedent #132 (`docs/105-agents-lines`)                                                                                                                                                     | —           |
| PR1-5 | nit | The index's "measured on 2026-11-11" date no longer covers two rows                                                                   | rejected: earlier steps re-measured rows the same way without changing the date                                                                                                                        | —           |

## Verification

Docs only, so no full `bun run ci` (no Playwright, bench or Vitest run): no source, test or configuration file changes. Checks run in the worktree:

- `git apply --check` of the proposal's patch on `b4ca1ac6`: applies; then `git apply`.
- `bun run docs:check`, after `bun run build` (the site snippets type-check against the package's `dist/`; without a build, `tsc -p site` fails with TS2307 in a fresh worktree): exit 0; "doc-anchors: 249 anchors in 42 pages resolve", "mermaid: 12 diagrams in 42 pages parse".
- `bunx biome check AGENTS.md docs/workflow.md docs/INDEX.md docs/reviews/step-161.md`: "Checked 4 files", no fixes, exit 0.
- `git diff --cached --check`: no whitespace errors, exit 0.

## Contract-test changes

None.

## Decision concerns

None.
