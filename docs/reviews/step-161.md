# Step 161 — scope the workflow's hook-guard claim

Branch: `chore/161-workflow-guard-scope` · Reviewer: the director's review ladder · Rounds: 2 · Status: settled · Merge: by the user only, never auto-merge (protected path)

## Scope

The step began as the `AGENTS.md` and `docs/workflow.md` text for a Gemini 4 Neon implementer trial (Edit A of the director's proposal `neon-implementer-trial-2026-11-27.md`, outside the repository). Under Anish's decision of 2026-11-29, tscache does not use Neon until it has worked on another project, so that text was dropped: commit `cab2cb4f` restores `main`'s text in `AGENTS.md`, `docs/workflow.md` and `docs/INDEX.md`, and the branch adds no Neon, Antigravity or Gemini text. The approved Roles row (`proposals/neon-tscache/AGENTS-role-row.md`, in the director's reports) is kept outside the repository for later and is not added here.

What remains is Codex round 1's R1-2: a sentence on `main` in `docs/workflow.md` that overstated which agents the hook-bypass guard covers. The branch was renamed from `docs/161-neon-implementer-trial` to `chore/161-workflow-guard-scope`, because `AGENTS.md` (Steps) puts workflow changes on a `chore/` branch.

## What changed

### `docs/workflow.md`, "What the check reads" (the commit-address check)

Before:

```
anyone with push access can skip hooks (the agents' guard blocks that for agents; the maintainer can), so an escape
```

After:

```
anyone with push access can skip hooks (the Bash guard, `.claude/hooks/guard-bash.sh`, is a tripwire for literal hook-bypass commands and runs only in Claude Code and Agent SDK sessions that load the project settings; no such guard reaches a Codex agent, and the maintainer can skip hooks), so an escape
```

The rest of the sentence, and the P3 grading of deliberate escapes, are unchanged.

### `docs/INDEX.md`, one size and the measurement note

`docs/workflow.md` measured as the index states (`wc -c`, 1 KB = 1,000 bytes): 21,719 bytes at `c5f276d5`, 18.5 KB → 21.7 KB. The `AGENTS.md` row is `main`'s, unchanged, because this step no longer changes that file. The other rows are unchanged. The opening paragraph's "measured on 2026-11-11" now reads "re-measured when a document changes" (round 2, R2-2).

Not changed: `AGENTS.md`, `CLAUDE.md`, `docs/review-checklist.md`, `scripts/`, `lefthook.yml`, `.github/` and every source and test file.

## Codex round 2

On head `6189f780`. One P2 and one nit; verdict merge after fixes. Finding check (Fable 5.2): 0 valid, 1 partly, 1 invalid. No P0 or P1, so no round 3.

| #    | Sev | Finding                                                                                | Check        | Fix                                                                                                                                                                                                       | Commit     |
| ---- | --- | -------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| R2-1 | P2  | `docs/workflow.md:33` overstates the Bash guard ("blocks") and names only Claude Code  | partly (nit) | accepted as a nit: the clause calls the guard a tripwire for literal hook-bypass commands that runs only in Claude Code and Agent SDK sessions that load the project settings; the guard itself unchanged | `c5f276d5` |
| R2-2 | nit | PR1-5 re-raised: the index dates the re-measured `docs/workflow.md` size to 2026-11-11 | invalid      | already rejected (PR1-5) and the reason holds; the index wording changed anyway, to "re-measured when a document changes", so the finding cannot recur                                                    | `fac02e98` |

## Codex round 1

On head `670e9ce5`. One P0, one P2 and one nit; verdict block. Finding check (Fable 5.2): 3 valid.

| #    | Sev | Finding                                                                      | Check | Fix                                                                                                                                                   | Commit      |
| ---- | --- | ---------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| R1-1 | P0  | The step would publish the superseded director-led Neon trial text           | valid | accepted, fixed differently from the suggestion: under Anish's 2026-11-29 decision all Neon text is reverted to `main`'s and no builder role is added | `cab2cb4f`  |
| R1-2 | P2  | `docs/workflow.md:33` says the agents' guard blocks hook bypasses for agents | valid | accepted: the clause names the Claude Code Bash guard, limits it to Claude Code sessions that load it, and says no such guard reaches a Codex agent   | `4a9b98b2`  |
| R1-3 | nit | A workflow change on a `docs/` branch (PR1-4)                                | valid | accepted: branch renamed to `chore/161-workflow-guard-scope` (unpushed, so no history rewrite); `Branch:` line updated; PR1-4 below is now accepted   | this commit |

## Pre-review 1 (Claude Opus 5.5), not the gate

On head `9c7ea843`, against the dropped trial text. One P2 and four nits.

| #     | Sev | Finding                                                                                                                               | Triage                                                                                                            | Commit      |
| ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------- |
| PR1-1 | P2  | "the permission hook" is undefined in the repository, and the repository's own permission rules in `.claude/settings.json` go unnamed | moot: the sentence was in the dropped trial text (it had been fixed in `150b2dce`, then reverted in `cab2cb4f`)   | —           |
| PR1-2 | nit | `docs/workflow.md` rows 2-4 and prompts B and E still name a Claude thread as implementer                                             | moot: concerned only the dropped trial text                                                                       | —           |
| PR1-3 | nit | The Roles table row says only "Claude"                                                                                                | moot: concerned only the dropped trial text                                                                       | —           |
| PR1-4 | nit | Branch prefix `docs/` while the index says agent changes go on `chore/`                                                               | accepted (was rejected): renamed to `chore/161-workflow-guard-scope`, per R1-3                                    | this commit |
| PR1-5 | nit | The index's "measured on 2026-11-11" date no longer covers the re-measured rows                                                       | rejected: earlier steps re-measured rows the same way without changing the date; the step now re-measures one row | —           |

## Verification

Docs only, so no full `bun run ci` (no Playwright, bench or Vitest run): no source, test or configuration file changes. Checks run in the worktree after merging `origin/main` (`1ffb19d0`):

- `bun run docs:check`, after `bun run build` (the site snippets type-check against the package's `dist/`): exit 0; "doc-anchors: 249 anchors in 42 pages resolve", "mermaid: 12 diagrams in 106 pages parse".
- `bunx biome check` on the changed files: no fixes, exit 0.
- `git diff --check`: no whitespace errors.
- `git diff origin/main...HEAD --stat`: only `docs/workflow.md`, `docs/INDEX.md` and this file.

Round 2 fixes, on `fac02e98` plus this file: `bun run docs:check` exit 0 (same anchor and diagram counts); `bunx biome check docs/workflow.md docs/INDEX.md docs/reviews/step-161.md` exit 0; `git diff --check` clean; `bun run ci` through the heavy-job lock, exit 0 (Playwright 229 passed).

## Contract-test changes

None.

## Decision concerns

None.
