# Step 162 — name Gemini 4 Neon sessions in the AGENTS.md Director row

Branch: `chore/162-agents-neon-director` · Reviewer: Codex `gpt-6.2-sol` (round 1), Claude Opus 5.5 + Neon (pre-review), Claude Fable 5.2 (finding check) · Rounds: 1 · Status: settled (0 P0, 0 P1; R1-1 P2/P3 fixed) · Merge: by the user only, never auto-merge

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

## Finding check (Claude Fable 5.2), round 1

- `0 valid, 1 partly, 0 invalid, 0 decision` (`~/code/tscache-reports/reviews/step-162/check-1.md`).

## Codex round 1

Head `5f5c730c` (`.reviews/step-162/round-1.md`, `model: gpt-6.2-sol`, high): 0 P0, 0 P1, 1 P2; verdict `merge after fixes`. Host `bun run ci` exit 0. Settled on round 1 after applying the one-sentence wording fix (no round 2 needed).

| #    | Sev | Finding                                                                      | Check (Fable 5.2)                                                                                                                                                                               | Resolution                                                                                                                                                                                 |
| ---- | --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1-1 | P2  | `docs/workflow.md:33` understates hook coverage for configured Neon sessions | Partly (P3): repo wires `.claude/hooks/guard-bash.sh` only for Claude Code / Agent SDK, but claiming "no such guard reaches" overstates host hooks; do not name host-local paths in public docs | Scoped `docs/workflow.md:33` to what this repository configures, noting a host's own hooks may call `.claude/hooks/guard-bash.ts` (and re-measured `docs/workflow.md` in `docs/INDEX.md`). |
