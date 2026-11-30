# Step 163 — re-measure stale size rows in docs/INDEX.md

Branch: `docs/163-index-stale-rows` · Reviewer: the director's review ladder · Rounds: 0 (pending Codex round 1) · Status: pre-review settled · Merge: auto-merge allowed (no Never paths)

## Scope

Re-measures every tracked file and folder listed in `docs/INDEX.md` (`wc -c`, 1 KB = 1,000 bytes, rounded to 1 decimal place) against `origin/main` (`7366ca1e`) and updates the three stale rows (`docs/benchmarks/mutation.md`, `docs/guides/patterns.md`, and `site/`).

## Measurements (`7366ca1e`)

| Row                           | Old                  | New                  | Measured (`wc -c`)                                        |
| ----------------------------- | -------------------- | -------------------- | --------------------------------------------------------- |
| `docs/benchmarks/mutation.md` | 35.3 KB              | 36.0 KB              | 36,013 bytes                                              |
| `docs/guides/patterns.md`     | 13.5 KB              | 13.7 KB              | 13,662 bytes                                              |
| `site/`                       | 307.4 KB of Markdown | 308.5 KB of Markdown | 308,517 bytes across 42 tracked `.md` outside `site/api/` |

Every other row in `docs/INDEX.md` — including `docs/benchmarking.md` (74.6 KB), `docs/architecture.md` (410.0 KB), `docs/decisions/` (149 files, 245.6 KB, 8 §7 files plus N1–N141), `docs/releases/` (3 files, 28.2 KB), and `docs/design/` (4 files, 607.8 KB) — matches its listed size and count on `7366ca1e`.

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
