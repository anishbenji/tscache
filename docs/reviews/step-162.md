# Step 162 — name Gemini 4 Neon sessions in the AGENTS.md Director row

Branch: `chore/162-agents-neon-director` · Reviewer: the director's review ladder · Rounds: 0 (pending Codex round 1) · Status: pre-review settled · Merge: by the user only, never auto-merge

## Scope

Updates the `Director` row in `AGENTS.md` (`## Roles`) to read `Claude, or Gemini 4 Neon in a session the user starts, when one runs` (user decision of 2026-11-30: Neon directs tscache during owner-started sessions; Neon implementer/builder roles remain held outside the repository, as `docs/reviews/step-161.md` records). Updates the matching agent-list and hook-guard scope lines in `AGENTS.md` and `docs/workflow.md`, and re-measures both files' byte sizes in `docs/INDEX.md`.

`AGENTS.md` (Merging) already scopes auto-merge to "only as the director's brief and path checks allow"; under the current director brief and guard configuration, Neon-directed PRs go to the user for merge unless an explicit auto-merge allow-list is configured for this repository.

## Pre-review (Claude), not the gate

- **Pre-review 1 (Claude Opus 5.5, readonly), head `1eb34f9f`:** 0 P0, 0 P1, 0 P2, 4 P3.
  - P3 `AGENTS.md:3` (intro named only Claude and Codex): fixed, added Gemini 4 Neon (as director) and native reading.
  - P3 `docs/workflow.md:11` (`AGENTS.md` "Read by" cell omitted Neon): fixed.
  - P3 `docs/workflow.md:33` (hook-guard sentence named only Codex): fixed, now names Codex or Gemini 4 Neon.
  - P3 `AGENTS.md:14` ("when one runs" wording): kept verbatim as approved for the Director row.
  - Decision concerns (auto-merge scope, relation to step 161's hold on Neon builder roles): recorded in `## Scope` above.
- **Neon reviewer (Gemini 4 Neon, readonly), head `1eb34f9f`:** 0 findings (`merge`).
