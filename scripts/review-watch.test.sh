#!/usr/bin/env bash
# Regression cases for scripts/review-watch.sh, against stand-in review
# scripts in a scratch repository (step 14 round 8), and for the step
# numbers both review scripts accept (step 102) and the CI stamps that
# check-ci-stamp.sh and --reuse-ci accept (step 176). Run by scripts/ci.sh.
set -u
here=$(cd "$(dirname "$0")" && pwd)
fail=0
check() { # name expected actual
  if [[ $2 == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected $2, got $3"; fail=1; fi
}

# Every case writes scripts/codex-review.sh, so it must never run outside
# a fresh scratch repository: any setup failure stops here.
scratch=$(mktemp -d) || { echo "cannot create a scratch directory" >&2; exit 1; }
[[ -n $scratch && -d $scratch ]] || { echo "no scratch directory" >&2; exit 1; }
trap 'rm -rf "$scratch"' EXIT
cd "$scratch" || exit 1
# A git hook or `git rebase -x` exports GIT_DIR and friends; left set, they
# would point the git commands below at the caller's repository.
unset $(git rev-parse --local-env-vars)
git init -q || exit 1
[[ $(git rev-parse --show-toplevel) == "$(pwd -P)" ]] || { echo "git is not in the scratch directory" >&2; exit 1; }
mkdir scripts || exit 1
cp "$here/review-watch.sh" "$here/codex-review.sh" "$here/check-ci-stamp.sh" scripts/ || exit 1
# codex-review.sh refuses to run on main; an unborn branch is enough.
git symbolic-ref HEAD refs/heads/chore/100-scratch || exit 1
# A step number the scripts wrongly accept must not start CI or a Codex
# review (step 102): these stand-ins come first on PATH and fail loudly.
# Only `-v` answers: the stamp check compares versions (step 176).
mkdir stubs || exit 1
for tool in codex bun; do
  printf '#!/bin/sh\n[ "$*" = -v ] && echo 0.0.0-stub && exit 0\necho "review-watch.test.sh: %s must not run" >&2\nexit 97\n' "$tool" >"stubs/$tool"
  chmod +x "stubs/$tool" || exit 1
done
PATH="$scratch/stubs:$PATH"
# Step numbers have two or more digits: step 100 and later run, through
# the watchdog into the real review script; one digit, non-numbers and a
# zero-padded number above 99 (0102 would name .reviews/step-0102 and miss
# step-102's triage file) are usage errors. Every call passes
# --print-prompt, which starts neither CI nor Codex, so a wrongly accepted
# number only prints a prompt.
export REVIEW_POLL_SECONDS=1
scripts/review-watch.sh 100 --print-prompt >prompt.txt 2>/dev/null
check "three-digit step runs through the watchdog" 0 $?
/usr/bin/grep -q 'step 100 of' prompt.txt; check "prompt names step 100" 0 $?
[[ -d .reviews/step-100 ]]; check "watchdog watches .reviews/step-100" 0 $?
scripts/codex-review.sh 1234 --print-prompt >/dev/null 2>&1; check "four-digit step accepted" 0 $?
scripts/codex-review.sh 7 --print-prompt >/dev/null 2>&1; check "one-digit step rejected" 2 $?
scripts/review-watch.sh 7 --print-prompt >/dev/null 2>&1; check "watchdog rejects one digit" 2 $?
scripts/review-watch.sh 10x --print-prompt >/dev/null 2>&1; check "watchdog rejects a non-number" 2 $?
scripts/codex-review.sh 0102 --print-prompt >/dev/null 2>&1; check "zero-padded step rejected" 2 $?
scripts/review-watch.sh 0102 --print-prompt >/dev/null 2>&1
check "watchdog rejects a zero-padded step" 2 $?

# ── --ci-only and --reuse-ci (HEAD-bound stamp) ─────────────────────────
git config user.name test || exit 1
git config user.email test@users.noreply.github.com || exit 1
printf 'stubs/\nprompt.txt\n.reviews/\n' >.gitignore
git add .gitignore scripts/ || exit 1
# Plain `git merge-base` (without `--all`) prints the base with the newest committer
# date, so the step commit is pinned older than new_main below: dropping `--all` from
# check-ci-stamp.sh then always fails the case "a base sharing a step commit".
export GIT_COMMITTER_DATE='2020-01-01T00:00:00Z'
git commit -q -m "chore: seed scratch" || exit 1
# Two commits on main, so that a base can be older than the fork point.
git commit -q --allow-empty -m "chore: second main commit" || exit 1
# One commit ahead of main, as a step branch is: a stamp's base matters only
# when main..HEAD holds commits.
git branch main || exit 1
git commit -q --allow-empty -m "chore: step commit" || exit 1
unset GIT_COMMITTER_DATE
main_sha=$(git rev-parse main)
older_sha=$(git rev-parse main~1)
orphan_sha=$(git commit-tree -m "chore: unrelated root" 'HEAD^{tree}') || exit 1
head_sha=$(git rev-parse HEAD)
git_dir=$(git rev-parse --git-dir)
node_v=$(node -v 2>/dev/null || echo unknown)
bun_v=$(bun -v)
# A stamp as scripts/ci.sh writes it, valid unless an argument replaces a
# line (`base=...`) or drops it (`-base`), so each case has one defect.
write_stamp() {
  local line arg key
  for line in "head=$head_sha" "base=$main_sha" "exit=0" \
    "finished=2026-12-08T00:00:00Z" "node=$node_v" "bun=$bun_v"; do
    key=${line%%=*}
    for arg in "$@"; do
      case $arg in
        "$key="*) line=$arg ;;
        "-$key") line="" ;;
      esac
    done
    [[ -z $line ]] || printf '%s\n' "$line"
  done >"$git_dir/ci-verified-stamp"
}

# Reject combining --ci-only and --reuse-ci.
scripts/codex-review.sh 100 --ci-only --reuse-ci >/dev/null 2>&1
check "rejects combining --ci-only and --reuse-ci" 2 $?

# Missing stamp -> exit 79.
scripts/codex-review.sh 100 --reuse-ci >/dev/null 2>&1
check "--reuse-ci exits 79 when stamp is missing" 79 $?

# Dirty tree (untracked file) -> exit 79 even with matching stamp.
write_stamp
echo "dirty" >untracked.txt
scripts/codex-review.sh 100 --reuse-ci >/dev/null 2>&1
check "--reuse-ci exits 79 when tree is dirty" 79 $?
rm -f untracked.txt

# Stale stamp (wrong HEAD) -> exit 79.
write_stamp head=0000000000000000000000000000000000000000
scripts/codex-review.sh 100 --reuse-ci >/dev/null 2>&1
check "--reuse-ci exits 79 when stamp HEAD is stale" 79 $?

# Any other line that does not match this checkout -> exit 79, for both
# readers of the stamp (step 176). `base=HEAD` is what `CI_BASE=HEAD bun run
# ci` records: a run that scanned none of the branch's commits.
unknown_sha=1111111111111111111111111111111111111111
cr=$'\r'
while IFS='|' read -r name defect; do
  write_stamp "$defect"
  scripts/codex-review.sh 100 --reuse-ci >/dev/null 2>&1 </dev/null
  check "--reuse-ci exits 79 when stamp $name" 79 $?
  bash scripts/check-ci-stamp.sh >/dev/null 2>&1 </dev/null
  check "check-ci-stamp rejects when stamp $name" 1 $?
done <<CASES
base is HEAD, narrower than main|base=$head_sha
base is older than the fork point|base=$older_sha
base is a commit unrelated to HEAD|base=$orphan_sha
base is missing|-base
base is empty|base=
base is a ref name, not a commit id|base=main
base is an unknown commit|base=$unknown_sha
base ends in a carriage return|base=$main_sha$cr
node version differs|node=v0.0.0
node version is missing|-node
bun version differs|bun=0.0.1
bun version is missing|-bun
exit is missing|-exit
exit is not a number|exit=ok
exit is zero-padded|exit=00
CASES

# A CI_BASE still exported makes every re-run write the same narrow stamp, so
# the rejection has to name it.
write_stamp "base=$head_sha"
reason=$(bash scripts/check-ci-stamp.sh 2>&1)
[[ $reason == *CI_BASE* ]]; check "a base mismatch names CI_BASE" 0 $?

# The pre-push check accepts only a pass; --reuse-ci also takes a FAIL (below).
write_stamp
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp accepts a matching PASS stamp" 0 $?
write_stamp exit=1
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp rejects a FAIL stamp" 1 $?
check "--any-exit prints a FAIL stamp's exit code and head" "1 $head_sha" "$(bash scripts/check-ci-stamp.sh --any-exit 2>/dev/null)"
bash scripts/check-ci-stamp.sh --any >/dev/null 2>&1
check "check-ci-stamp rejects an unknown option" 2 $?

# main moving on does not change which commits the branch adds.
write_stamp
tree=$(git rev-parse 'HEAD^{tree}')
new_main=$(GIT_COMMITTER_DATE='2020-01-02T00:00:00Z' git commit-tree -p main -m "chore: main moves" "$tree")
git update-ref refs/heads/main "$new_main" || exit 1
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp accepts a stamp after main advances" 0 $?

# With several merge bases, plain `git merge-base` prints only one: a base
# that shares main's tip and also holds the step commit would look equal to
# main, though the step commit was never scanned.
merged=$(git commit-tree -p "$head_sha" -p "$new_main" -m "chore: merge main" "$tree")
sibling=$(git commit-tree -p "$head_sha" -p "$new_main" -m "chore: sibling merge" "$tree")
git update-ref HEAD "$merged" || exit 1
write_stamp "head=$merged" "base=$new_main"
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp accepts a branch that merged main" 0 $?
write_stamp "head=$merged" "base=$sibling"
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp rejects a base sharing a step commit" 1 $?
git update-ref refs/heads/main "$sibling" || exit 1
write_stamp "head=$merged" "base=$sibling"
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp accepts a criss-cross main with two merge bases" 0 $?

# On main itself the range is empty for CI and for the check alike.
git update-ref refs/heads/main "$merged" || exit 1
write_stamp "head=$merged" "base=$merged"
bash scripts/check-ci-stamp.sh >/dev/null 2>&1
check "check-ci-stamp accepts main's own stamp" 0 $?

# Without a local main nothing shows what the stamp's run covered.
git update-ref -d refs/heads/main || exit 1
reason=$(bash scripts/check-ci-stamp.sh 2>&1)
check "check-ci-stamp rejects without a local main" 1 $?
[[ $reason == *"no local main ref"* ]]; check "the rejection names the missing main" 0 $?
git update-ref refs/heads/main "$main_sha" || exit 1
git update-ref HEAD "$head_sha" || exit 1

# Valid PASS stamp + clean tree -> runs codex without running bun, and omits vitest invite.
write_stamp
printf 'all green\n' >"$git_dir/ci-verified-tail.log"
cat >stubs/codex <<'STUB'
#!/bin/sh
# Capture stdin prompt and write -o output file.
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out=$2; shift 2; else shift; fi
done
cat >"$out.prompt"
printf 'Verdict: merge\n' >"$out"
exit 0
STUB
chmod +x stubs/codex
scripts/review-watch.sh 100 --reuse-ci >/dev/null 2>&1
check "--reuse-ci PASS runs codex without invoking bun" 0 $?
/usr/bin/grep -q "PASS (exit 0, verified clean HEAD $head_sha)" .reviews/step-100/round-1.md.prompt
check "--reuse-ci prompt includes verified PASS report" 0 $?
/usr/bin/grep -q "Do not run full test suites" .reviews/step-100/round-1.md.prompt
check "--reuse-ci prompt omits heavy vitest invite" 0 $?

# Valid FAIL stamp -> also reused (reports FAIL to Codex).
write_stamp exit=1
printf 'boom line\n' >"$git_dir/ci-verified-tail.log"
scripts/review-watch.sh 100 --reuse-ci >/dev/null 2>&1
check "--reuse-ci FAIL runs codex with FAIL report" 0 $?
/usr/bin/grep -q "FAIL (exit 1, verified clean HEAD $head_sha)" .reviews/step-100/round-2.md.prompt
check "--reuse-ci prompt includes FAIL report" 0 $?
/usr/bin/grep -q "boom line" .reviews/step-100/round-2.md.prompt
check "--reuse-ci prompt includes tail log" 0 $?

# --ci-only runs bun run ci and does not invoke codex or create round-*.md.
cat >stubs/bun <<'STUB'
#!/bin/sh
echo "ci ok"
exit 0
STUB
chmod +x stubs/bun
cat >stubs/codex <<'STUB'
#!/bin/sh
echo "codex must not run in --ci-only" >&2
exit 97
STUB
chmod +x stubs/codex
scripts/review-watch.sh 100 --ci-only >/dev/null 2>&1
check "--ci-only runs bun without invoking codex" 0 $?
[[ ! -f .reviews/step-100/round-3.md ]]
check "--ci-only does not create a round-*.md file" 0 $?
rm -f "$git_dir/ci-verified-stamp" "$git_dir/ci-verified-tail.log"

stand_in() { printf '#!/usr/bin/env bash\n%s\n' "$1" > scripts/codex-review.sh; chmod +x scripts/codex-review.sh; }
export REVIEW_POLL_SECONDS=1 REVIEW_SILENCE_SECONDS=3

# A silent review is killed and reported as 124.
stand_in 'sleep 60'
scripts/review-watch.sh 01 2>/dev/null; check "silent review times out" 124 $?

# A review that writes output and finishes keeps its own status.
stand_in 'mkdir -p .reviews/step-01; for i in 1 2 3 4 5; do echo x >> .reviews/step-01/r.log; sleep 1; done; exit 7'
scripts/review-watch.sh 01 2>/dev/null; check "busy review keeps its status" 7 $?

# A review that finishes silently within one poll is not a timeout.
stand_in 'sleep 0.5; exit 0'
REVIEW_SILENCE_SECONDS=1 scripts/review-watch.sh 01 2>/dev/null
check "quick silent review exits 0" 0 $?

# A timeout kills only its own review: another process named like a
# review's codex session survives.
bash -c 'exec -a "codex exec -s read-only stand-in" sleep 30' &
other=$!
stand_in 'sleep 60'
scripts/review-watch.sh 01 2>/dev/null
kill -0 "$other" 2>/dev/null; check "other sessions survive a timeout" 0 $?
kill "$other" 2>/dev/null

exit $fail
