#!/usr/bin/env bash
# Full quality gate — superset of the lefthook pre-push hook. GitHub Actions
# runs this same script (.github/workflows/ci.yml), so a local pass and a CI
# pass mean the same thing.
set -euo pipefail

# The commit the branch is compared against. Actions sets CI_BASE, because a
# pull request checkout has no local `main`.
base="${CI_BASE:-main}"
# Fallow's audit compares against the same base. Left unset, it compares a
# pushed branch against its upstream and audits only unpushed commits.
export FALLOW_AUDIT_BASE="${FALLOW_AUDIT_BASE:-$base}"
# Start without the built package, as a fresh checkout does: a dist/ left
# by an earlier build let a check that ran before the build pass locally
# and fail on GitHub (#34).
rm -rf packages/tscache/dist

bun install --frozen-lockfile
bash .claude/hooks/guard-bash.test.sh
bash scripts/commitlint-config.test.sh
bash scripts/review-watch.test.sh
bash scripts/flake-hunt.test.sh
# With no usable scratch directory the test must stop, never touch the
# real review script (step 14 R9-1).
before=$(git hash-object scripts/codex-review.sh)
nomktemp=$(mktemp -d)
printf '#!/bin/sh\nexit 1\n' >"$nomktemp/mktemp"
chmod +x "$nomktemp/mktemp"
if PATH="$nomktemp:$PATH" bash scripts/review-watch.test.sh >/dev/null 2>&1; then
  echo "review-watch.test.sh ran without a scratch directory" >&2
  exit 1
fi
[ "$(git hash-object scripts/codex-review.sh)" = "$before" ] || {
  echo "review-watch.test.sh changed scripts/codex-review.sh" >&2
  exit 1
}
rm -rf "$nomktemp"
# Backstop for skipped git hooks: re-run gitleaks and commitlint over every
# commit on the branch, however a hook was bypassed. Only those two run per
# commit; the type check, Biome, Knip and the tests below run once, on the
# checked-out tree.
# `-m` includes merge diffs, so a secret added while resolving a merge is
# scanned too. Skipped when HEAD is the base itself (a run on main): the
# range holds no commits, and commitlint rejects an empty one.
if [ "$(git rev-parse "$base")" != "$(git rev-parse HEAD)" ]; then
  gitleaks git --log-opts="-m ${base}..HEAD" --redact --no-banner .
  bunx commitlint --from "$base" --to HEAD
fi
# Tests read no wall clock, time nothing and sleep for nothing, and
# Playwright never retries (docs/testing.md).
bun scripts/test-clocks.ts
bun run typecheck
# Built before Knip: the examples' Vite configs import @anishbenji/tscache/vite from
# dist/, and Knip loads them; a fresh checkout has no dist/ yet.
bun run --filter @anishbenji/tscache build   # includes publint + attw (esm-only profile)
# Linted after the build: the type-aware promise rules read @anishbenji/tscache's
# types from dist/, so before the build they miss its promises in the examples,
# reference clients and snippets (step 116 PR-1). dist/ is gitignored, and Biome
# honours .gitignore (biome.json, vcs.useIgnoreFile), so it is not linted.
bunx --no-install -p @biomejs/biome biome ci .
# Generated before Fallow and the site's type check: the site's config imports
# TypeDoc's sidebar, site/api/ is gitignored, and a fresh checkout has none.
bun run --cwd site api
bunx knip
bun run fallow
# The health floor: the project's Fallow health score (0-100) may not drop
# below 95 (step 83 set it at 90; step 112 raised it).
bun run fallow:health
# Without TSCACHE_EVENT_ORDERS, so a value exported by the caller cannot
# change this run's bound: it keeps the harness default, bound 3, set only
# in packages/tscache/test/persist-orders.ts.
env -u TSCACHE_EVENT_ORDERS bunx vitest run --passWithNoTests
# The persistence event-order tests once more at bound 5: every order of up
# to 5 events (packages/tscache/test/persist-orders.ts; user decision 135).
# The run above keeps bound 3. This one takes minutes (user decision 173 A:
# in the foreground, as a plain step).
orders_files=(
  packages/tscache/test/persister-event-orders.test.ts
  packages/tscache/test/persist-hosted-event-orders.test.ts
)
# Vitest reads the paths as filters, and the repository config passes with
# no tests, so a renamed file would drop out of the run unnoticed.
for f in "${orders_files[@]}"; do
  [ -f "$f" ] || {
    echo "event-order test file missing: $f" >&2
    exit 1
  }
done
# The verbose reporter prints each test as it ends: the default one prints
# nothing until the run ends, minutes later, and a review round kills
# `bun run ci` after 600 s without output (scripts/review-watch.sh).
TSCACHE_EVENT_ORDERS=5 bunx vitest run --passWithNoTests=false --reporter=verbose \
  "${orders_files[@]}"
# What npm would publish: exactly the manifest, README, license and the
# built code with its declarations, every entry among it; no test, fixture
# or source map (scripts/check-pack.ts).
bun run check:pack
# The integration snippets type-check against the built package, as an
# app would see it (starter §5, §7).
bun run check:integrations
# The documentation site: its code examples type-check against the built
# package and run against the mock backend, each checked for the data it
# produces, and the build fails on a dead link or a missing code include.
bun run docs:check
bun run docs:run
bun run docs:build
bunx playwright test --pass-with-no-tests
# Performance (docs/benchmarking.md): the package entries' sizes against
# their budgets, and every benchmark and end-to-end scenario once, its
# result checked. The timings run in the separate bench job, which gates the
# cases in packages/tscache/bench/gated.json and reports the rest.
bun scripts/size.ts
bun scripts/bench.ts smoke
bun scripts/bench.ts e2e --smoke
