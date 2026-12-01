#!/usr/bin/env bash
# Exits 0 if and only if the current clean checkout matches a passing
# `scripts/ci.sh` stamp (`ci-verified-stamp` in the worktree's git dir),
# allowing lefthook's pre-push `checks` group to skip redundant re-runs.
# `push-email` always runs unconditionally.
set -euo pipefail

git_dir=$(git rev-parse --git-dir 2>/dev/null) || exit 1
stamp="$git_dir/ci-verified-stamp"
[[ -f "$stamp" && ! -L "$stamp" ]] || exit 1

dirty=$(git status --porcelain --untracked-files=all 2>/dev/null || echo "dirty")
[[ -z "$dirty" ]] || exit 1

cur_head=$(git rev-parse HEAD 2>/dev/null) || exit 1
cur_node=$(node -v 2>/dev/null || echo unknown)
cur_bun=$(bun -v 2>/dev/null || echo unknown)

s_head="" s_exit="" s_node="" s_bun=""
while IFS='=' read -r k v; do
  case "$k" in
    head) s_head=$v ;;
    exit) s_exit=$v ;;
    node) s_node=$v ;;
    bun)  s_bun=$v ;;
  esac
done <"$stamp"

[[ "$s_exit" == "0" ]] || exit 1
[[ -n "$s_head" && "$s_head" == "$cur_head" ]] || exit 1
[[ "$s_node" == "$cur_node" && "$s_bun" == "$cur_bun" ]] || exit 1

echo "pre-push: skipping redundant checks (clean HEAD ${cur_head:0:8} verified by scripts/ci.sh)" >&2
exit 0
