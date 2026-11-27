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
# Backstop for skipped git hooks: re-run the commit-time checks over every
# commit on the branch, however a hook was bypassed. `-m` includes merge
# diffs, so a secret added while resolving a merge is scanned too. Skipped
# when HEAD is the base itself (a run on main): the range holds no commits,
# and commitlint rejects an empty one.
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
bunx biome ci .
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
# The run above keeps bound 3. This one takes minutes, so it runs in the
# background beside the steps below, after the main run so it does not
# slow it; its output is printed and its status checked at the end, and the
# trap stops it when a step fails first.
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
orders_log=$(mktemp)
# Node runs Vitest's CLI (the package's `bin`) itself, not through `bunx`,
# so the background job is Vitest's main process on every OS and the trap's
# signals reach it: on Linux, `bunx` starts Node as a child and the signals
# would reach only `bun` (step 143 R3-1).
TSCACHE_EVENT_ORDERS=5 node node_modules/vitest/vitest.mjs run --passWithNoTests=false \
  "${orders_files[@]}" >"$orders_log" 2>&1 &
orders_pid=$!
orders_started=$SECONDS
# Whether the run is still going: `jobs -pr` lists its pid. Bash reaps a
# finished job at once, and its pid may then belong to another process. A
# non-empty list is not enough: when a signal stops the script during a
# later step, the trap runs while that step is still alive, and `jobs` lists
# the step too.
orders_running() {
  case $'\n'"$(jobs -pr)"$'\n' in
    *$'\n'"$orders_pid"$'\n'*) return 0 ;;
  esac
  return 1
}
# On an early exit (a later step failed, or a signal): stop the run if it is
# still going, print what it wrote so a failure of its own is not lost, and
# remove the log.
stop_orders() {
  if orders_running; then
    # By jobspec, not pid: the run can end and be reaped between the check
    # and the kill, and bash then skips a reaped job instead of signalling a
    # pid that may have been reused. Not `%1`: job numbers shift. The spec
    # matches by prefix, so no other command here may start with
    # `TSCACHE_EVENT_ORDERS=5`: an ambiguous spec signals nothing.
    kill %TSCACHE_EVENT_ORDERS=5 2>/dev/null || true
    # Vitest stops on SIGTERM from its event loop, which a main thread
    # blocked in synchronous code never reaches: after 5 s, SIGKILL, as
    # scripts/review-watch.sh does. Vitest's watchdog then kills its workers.
    local grace=0
    while orders_running && [ "$grace" -lt 5 ]; do
      sleep 1
      grace=$((grace + 1))
    done
    if orders_running; then
      kill -KILL %TSCACHE_EVENT_ORDERS=5 2>/dev/null || true
      wait "$orders_pid" 2>/dev/null || true
    fi
    echo "Event-order run at bound 5 stopped early; its output so far:"
  else
    echo "Event-order run at bound 5 had finished; its output:"
  fi
  cat "$orders_log" 2>/dev/null || true
  rm -f "$orders_log"
}
trap stop_orders EXIT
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
# The bound 5 event-order run started after Vitest: wait for it, show its
# output, and fail with its status. Its output goes to a temporary file, so
# a line every 30 s keeps this log growing while it runs: a review round
# kills `bun run ci` after 600 s without output (scripts/review-watch.sh).
# Those lines also keep that watchdog from stopping a hung run, so the run
# has its own deadline from its start: 1200 s is 2.3 times the slowest
# healthy local run (512 s), and on GitHub it fires at about 22 minutes,
# before the job's 25-minute limit. The EXIT trap then stops the run and
# prints its output. A run that has finished is judged by its own status,
# however long it took; the deadline stops only a run still going.
orders_deadline=1200
echo "Waiting for the event-order run at bound 5"
waited=0
while orders_running; do
  if [ $((SECONDS - orders_started)) -ge "$orders_deadline" ]; then
    echo "Event-order run at bound 5 still running ${orders_deadline} s after its start; stopping it" >&2
    exit 124
  fi
  sleep 5
  waited=$((waited + 5))
  if [ $((waited % 30)) -eq 0 ]; then
    echo "Event-order run at bound 5 still running after ${waited} s of waiting"
  fi
done
orders_status=0
wait "$orders_pid" || orders_status=$?
trap - EXIT
cat "$orders_log"
rm -f "$orders_log"
# Exit only on failure, so a step added below still runs.
[ "$orders_status" -eq 0 ] || exit "$orders_status"
