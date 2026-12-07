#!/usr/bin/env bash
# The one validator of the stamp `scripts/ci.sh` writes (`ci-verified-stamp`
# in the worktree's git dir), so its two readers cannot drift apart.
#
#   scripts/check-ci-stamp.sh             exit 0 only if CI passed on this exact
#                                         clean checkout; lefthook's pre-push
#                                         `checks` group then skips its re-runs
#                                         (`push-email` always runs)
#   scripts/check-ci-stamp.sh --any-exit  accept a failed run too, and print its
#                                         exit code and head; `codex-review.sh --reuse-ci`
#                                         reports a FAIL to the reviewer
#
# A stamp matches when the head, the Node and Bun versions and the range of
# commits CI scanned are those of this checkout. Anything else exits 1.
set -euo pipefail

any_exit=false
case "$#:${1:-}" in
  0:) ;;
  1:--any-exit) any_exit=true ;;
  *) echo "usage: $0 [--any-exit]" >&2; exit 2 ;;
esac

reject() {
  echo "check-ci-stamp: $1" >&2
  exit 1
}

git_dir=$(git rev-parse --git-dir 2>/dev/null) || reject "not a git checkout"
stamp="$git_dir/ci-verified-stamp"
[[ -f "$stamp" && ! -L "$stamp" ]] || reject "no CI stamp for this checkout"

dirty=$(git status --porcelain --untracked-files=all 2>/dev/null || echo "dirty")
[[ -z "$dirty" ]] || reject "working tree is not clean"

cur_head=$(git rev-parse HEAD 2>/dev/null) || reject "HEAD has no commit"
cur_node=$(node -v 2>/dev/null || echo unknown)
cur_bun=$(bun -v 2>/dev/null || echo unknown)

s_head="" s_base="" s_exit="" s_node="" s_bun=""
while IFS='=' read -r k v; do
  case "$k" in
    head) s_head=$v ;;
    base) s_base=$v ;;
    exit) s_exit=$v ;;
    node) s_node=$v ;;
    bun)  s_bun=$v ;;
  esac
done <"$stamp"

[[ "$s_exit" =~ ^(0|[1-9][0-9]{0,2})$ ]] || reject "stamp has no valid exit code"
$any_exit || [[ "$s_exit" == "0" ]] || reject "stamped CI run failed (exit $s_exit)"
[[ -n "$s_head" && "$s_head" == "$cur_head" ]] ||
  reject "stamp head ($s_head) does not match HEAD ($cur_head)"
[[ "$s_node" == "$cur_node" ]] || reject "stamp node ($s_node) is not the current $cur_node"
[[ "$s_bun" == "$cur_bun" ]] || reject "stamp bun ($s_bun) is not the current $cur_bun"

# CI runs gitleaks and commitlint over `base..HEAD`, so a run with a narrower
# base (`CI_BASE=HEAD`) passes without scanning the branch. Merge bases are
# compared, not the base itself: commits main gains that the branch lacks leave
# the range unchanged.
# `--all`, because with several merge bases git prints only one by default and
# two different ranges could look equal. Always against the local main, never
# $CI_BASE, which would let the caller vouch for its own narrower run.
# A full commit id only: a ref name would resolve to today's commit, not the
# one CI used.
[[ "$s_base" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || reject "stamp base ($s_base) is not a commit id"
git rev-parse --verify --quiet refs/heads/main >/dev/null || reject "no local main ref"
want=$(git merge-base --all refs/heads/main HEAD 2>/dev/null | sort) ||
  reject "no merge base between main and HEAD"
got=$(git merge-base --all "$s_base" HEAD 2>/dev/null | sort) ||
  reject "stamp base ($s_base) is unknown or unrelated to HEAD"
[[ -n "$want" && "$got" == "$want" ]] ||
  reject "base mismatch (check CI_BASE): CI scanned $s_base..HEAD, not main..HEAD"

if $any_exit; then
  printf '%s %s\n' "$s_exit" "$cur_head"
else
  echo "pre-push: skipping redundant checks (clean HEAD ${cur_head:0:8} verified by scripts/ci.sh)" >&2
fi
