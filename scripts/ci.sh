#!/usr/bin/env bash
# Full quality gate — superset of the lefthook pre-push hook. GitHub Actions
# runs these same phases (.github/workflows/ci.yml), so a local pass and a CI
# pass mean the same thing.
#
#   bash scripts/ci.sh [all|static|orders|e2e]
#
# Default: all. On a clean tree, `all` atomically records the result (head,
# base, exit, finished, node, bun) and last 30 lines of output in the worktree's
# git dir (`ci-verified-stamp`, `ci-verified-tail.log`) so `codex-review.sh
# --reuse-ci` and `lefthook.yml` can verify it without re-running the gate.
set -euo pipefail

phase="${1:-all}"
case "$phase" in
  all|static|orders|e2e) ;;
  *)
    echo "usage: $0 [all|static|orders|e2e]" >&2
    exit 2
    ;;
esac

# The commit the branch is compared against. Actions sets CI_BASE, because a
# pull request checkout has no local `main`.
base="${CI_BASE:-main}"
# Fallow's audit compares against the same base. Left unset, it compares a
# pushed branch against its upstream and audits only unpushed commits.
export FALLOW_AUDIT_BASE="${FALLOW_AUDIT_BASE:-$base}"
# Resolved once, so the stamp names the commit the checks used even if the ref moves.
base_sha=$(git rev-parse --verify --quiet "${base}^{commit}" || true)

git_dir=$(git rev-parse --git-dir)
stamp_file="$git_dir/ci-verified-stamp"
tail_file="$git_dir/ci-verified-tail.log"
ci_capture=""
start_head=""
start_clean=""
ci_completed=0
ci_signaled=0

if [[ "$phase" == "all" ]]; then
  rm -f "$stamp_file" "$tail_file"
  start_head=$(git rev-parse HEAD 2>/dev/null || true)
  start_clean=$(git status --porcelain --untracked-files=all 2>/dev/null || echo "dirty")
  ci_capture=$(mktemp "${TMPDIR:-/tmp}/tscache-ci-capture.XXXXXX")

  write_stamp() {
    local rc=$?
    set +e
    # Restore stdout/stderr and give tee up to 2s to flush; kill tee if any
    # lingering child kept the FIFO open so exit never hangs.
    if [[ -n "${tee_pid:-}" ]]; then
      exec 1>&3 2>&4
      exec 3>&- 4>&-
      local w=0
      while kill -0 "$tee_pid" 2>/dev/null && (( w < 10 )); do
        sleep 0.2
        w=$((w + 1))
      done
      if kill -0 "$tee_pid" 2>/dev/null; then
        kill "$tee_pid" 2>/dev/null || true
      fi
      wait "$tee_pid" 2>/dev/null
    fi
    # A signal-terminated run (SIGTERM/SIGINT/SIGHUP) must NEVER write a stamp,
    # and a non-completed run must NEVER stamp exit=0 even if bash's $? was 0.
    if (( ci_signaled != 0 )); then
      rm -f "$stamp_file" "$tail_file" "$ci_capture"
      exit "$ci_signaled"
    fi
    if (( rc == 0 && ci_completed != 1 )); then
      rc=1
    fi
    local end_head end_clean tmp_stamp tmp_tail
    end_head=$(git rev-parse HEAD 2>/dev/null || true)
    end_clean=$(git status --porcelain --untracked-files=all 2>/dev/null || echo "dirty")
    if [[ -n "$start_head" && "$start_head" == "$end_head" && -z "$start_clean" && -z "$end_clean" ]]; then
      tmp_tail=$(mktemp "$git_dir/.ci-verified-tail.XXXXXX")
      tmp_stamp=$(mktemp "$git_dir/.ci-verified-stamp.XXXXXX")
      tail -n 30 "$ci_capture" >"$tmp_tail" 2>/dev/null || true
      printf 'head=%s\nbase=%s\nexit=%d\nfinished=%s\nnode=%s\nbun=%s\n' \
        "$end_head" "${base_sha:-$base}" "$rc" "$(date -u +%FT%TZ)" \
        "$(node -v 2>/dev/null || echo unknown)" \
        "$(bun -v 2>/dev/null || echo unknown)" >"$tmp_stamp"
      mv -f "$tmp_tail" "$tail_file"
      mv -f "$tmp_stamp" "$stamp_file"
    else
      rm -f "$stamp_file" "$tail_file"
    fi
    rm -f "$ci_capture"
    exit "$rc"
  }

  fifo=$(mktemp -u "${TMPDIR:-/tmp}/tscache-ci-fifo.XXXXXX")
  mkfifo "$fifo"
  exec 3>&1 4>&2
  tee "$ci_capture" <"$fifo" >&3 &
  tee_pid=$!
  exec >"$fifo" 2>&1
  rm -f "$fifo"
  trap 'ci_signaled=143; exit 143' TERM
  trap 'ci_signaled=130; exit 130' INT
  trap 'ci_signaled=129; exit 129' HUP
  trap write_stamp EXIT
fi

run_static() {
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
  local before nomktemp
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
  # commit; the type check, Biome, Knip and the tests below run on the
  # checked-out tree, not per commit.
  # `-m` includes merge diffs, so a secret added while resolving a merge is
  # scanned too. Skipped when HEAD is the base itself (a run on main): the
  # range holds no commits, and commitlint rejects an empty one.
  [ -n "$base_sha" ] || { echo "ci: unknown base $base" >&2; exit 1; }
  if [ "$base_sha" != "$(git rev-parse HEAD)" ]; then
    gitleaks git --log-opts="-m ${base_sha}..HEAD" --redact --no-banner .
    bunx commitlint --from "$base_sha" --to HEAD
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
  ./node_modules/.bin/biome ci .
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
}

run_orders() {
  # The persistence event-order tests at bound 5: every order of up to 5 events
  # across persister and hosted (packages/tscache/test/persist-orders.ts; user
  # decisions 135 and 173). Runs all six cases in parallel under Bun with the
  # lightweight deterministic timer driver sharing persist-orders.ts assertions.
  local orders_files=(
    packages/tscache/test/persister-event-orders.test.ts
    packages/tscache/test/persist-hosted-event-orders.test.ts
    packages/tscache/test/run-orders-fast.ts
  )
  for f in "${orders_files[@]}"; do
    [ -f "$f" ] || {
      echo "event-order file missing: $f" >&2
      exit 1
    }
  done
  TSCACHE_EVENT_ORDERS=5 bun scripts/event-orders-5.ts 5
}

run_e2e() {
  local rebuild="${1:-false}"
  # Standalone `ci.sh e2e` always rebuilds dist/ and the docs site from scratch
  # so a local run never tests stale artifacts and playwright.config.ts never
  # silently drops the `docs` project. Inside `all`, `run_static` just built both.
  if [[ "$rebuild" == "true" ]]; then
    rm -rf packages/tscache/dist
    bun run --filter @anishbenji/tscache build
    bun run --cwd site api
    bun run docs:build
  fi
  bunx playwright test --pass-with-no-tests
  # Performance (docs/benchmarking.md): the package entries' sizes against
  # their budgets, and every benchmark and end-to-end scenario once, its
  # result checked. The timings run in the separate bench job, which gates the
  # cases in packages/tscache/bench/gated.json and reports the rest.
  bun scripts/size.ts
  bun scripts/bench.ts smoke
  bun scripts/bench.ts e2e --smoke
}

case "$phase" in
  all)
    run_static
    run_orders
    run_e2e false
    ci_completed=1
    ;;
  static)
    run_static
    ;;
  orders)
    bun install --frozen-lockfile
    run_orders
    ;;
  e2e)
    bun install --frozen-lockfile
    run_e2e true
    ;;
esac
