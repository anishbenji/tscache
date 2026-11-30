# Step 163 — re-measure stale size rows in docs/INDEX.md

Branch: `docs/163-index-stale-rows` · Reviewer: Codex `gpt-6.2-sol` (round 1), Claude Opus 5.5 + Neon (pre-review), Claude Fable 5.2 (finding check) · Rounds: 1 · Status: settled (0 P0, 0 P1; R1-1 and R1-2 fixed) · Merge: by the user under the current director configuration (no Never paths, but the active Neon director's guard refuses auto-merge for this repository)

## Scope

Re-measures every tracked file and folder listed in `docs/INDEX.md` (`wc -c`, 1 KB = 1,000 bytes, rounded to 1 decimal place) against `origin/main` (`7366ca1e`) and updates the three stale rows (`docs/benchmarks/mutation.md`, `docs/guides/patterns.md`, and `site/`).

## Measurements (`7366ca1e`)

| Row                           | Old                  | New                  | Measured (`wc -c`)                                        |
| ----------------------------- | -------------------- | -------------------- | --------------------------------------------------------- |
| `docs/benchmarks/mutation.md` | 35.3 KB              | 36.0 KB              | 36,013 bytes                                              |
| `docs/guides/patterns.md`     | 13.5 KB              | 13.7 KB              | 13,662 bytes                                              |
| `site/`                       | 307.4 KB of Markdown | 308.5 KB of Markdown | 308,517 bytes across 42 tracked `.md` outside `site/api/` |

Every other row in `docs/INDEX.md` except `AGENTS.md` (see "Not changed" below) — including `docs/benchmarking.md` (74.6 KB), `docs/architecture.md` (410.0 KB), `docs/decisions/` (149 files, 245.6 KB, 8 §7 files plus N1–N141), `docs/releases/` (3 files, 28.2 KB), and `docs/design/` (4 files, 607.8 KB) — matches its listed size and count on `7366ca1e`.

## Not changed

- `AGENTS.md` (listed 7.9 KB, measured 8,823 bytes on `7366ca1e`): intentionally deferred to step 162 (`chore/162-agents-neon-director`), which edits `AGENTS.md` and re-measures its row to 9.2 KB on a separate branch.

## Verification

- `bun run typecheck`: exit 0.
- `bunx --no-install -p @biomejs/biome biome check .`: exit 0.
- `bun run build && bunx --no-install knip`: exit 0.
- `bun run ci`: exit 0 (on `0d9d6635`).

## Pre-review (Claude), not the gate

- **Pre-review 1 (Claude Opus 5.5, readonly), head `0d9d6635`:** 0 P0, 0 P1, 1 P2 (`AGENTS.md` deferral undocumented on the branch), 1 nit (missing `docs/reviews/step-163.md`). Both resolved by adding this file recording the measurements, the full-index check, and the step-162 deferral of `AGENTS.md`.
- **Neon reviewer (Gemini 4 Neon, readonly), head `0d9d6635`:** 0 findings (`merge`).

## Finding check (Claude Fable 5.2), round 1

- `0 valid, 1 partly, 0 invalid, 0 decision, 1 unverified` (`~/code/tscache-reports/reviews/step-163/check-1.md`; the unverified premise holds by the director's guard configuration, so R1-1 is accepted).

## Codex round 1

Head `441c3ade` (`.reviews/step-163/round-1.md`, `model: gpt-6.2-sol`, high): 0 P0, 0 P1, 2 P2 (both in this review file; all 29 size-bearing rows in `docs/INDEX.md` verified against `7366ca1e`; host `bun run ci` exit 0); verdict `merge after fixes`. Settled on round 1 after fixing both review-file lines (no round 2 needed).

| #    | Sev | Finding                                                                        | Check (Fable 5.2)                                                                            | Resolution                                                                                                                      |
| ---- | --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P2  | Header at `:3` says auto-merge allowed, ignoring the active guard refusal      | Unverified (external guard); confirmed valid by director (`agy-guard.py` refuses auto-merge) | Updated `:3` to state merge is by the user under the current director configuration (no Never paths, guard refuses auto-merge). |
| R1-2 | P2  | Summary at `:17` says "Every other row" without excluding deferred `AGENTS.md` | Partly (nit): `:21` already states the deferral, but `:17` alone overstates                  | Updated `:17` to exclude `AGENTS.md` explicitly (`except AGENTS.md (see "Not changed" below)`).                                 |
