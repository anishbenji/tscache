#!/usr/bin/env bash
# Automated Codex review of the current step branch (docs/workflow.md).
#
#   scripts/codex-review.sh <NN>                         review (prompt C)
#   scripts/codex-review.sh <NN> --adversarial "<focus>" adversarial review (prompt D)
#   scripts/codex-review.sh <NN> --ci-only               run CI and write HEAD-bound stamp only
#   scripts/codex-review.sh <NN> --reuse-ci              reuse HEAD-bound CI stamp (exit 79 if stale/dirty)
#   scripts/codex-review.sh <NN> [...] --print-prompt    print the prompt only
#
# NN is the step number: two digits (07, 42), or three or more without a
# leading zero (102).
#
# Codex runs headless in a read-only sandbox, which cannot run `bun run ci`
# (installs and builds need to write), so CI runs here first and its result
# is handed to the reviewer. Splitting CI (`--ci-only` under the heavy-job
# lock) from Codex (`--reuse-ci` under the Codex lock only) prevents remote
# review waits from blocking other heavy jobs on the machine.
# Each run is a fresh Codex session; later rounds see earlier triage through
# docs/reviews/step-NN.md. Raw output lands in .reviews/step-NN/ (gitignored);
# the committed record is the triage file.
set -euo pipefail

usage() {
  echo "usage: $0 <NN> [--adversarial <focus>] [--ci-only|--reuse-ci] [--print-prompt]" >&2
  exit 2
}

[[ $# -ge 1 && $1 =~ ^([0-9]{2}|[1-9][0-9]{2,})$ ]] || usage
step=$1
shift
focus=""
print_only=false
ci_only=false
reuse_ci=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --adversarial) [[ $# -ge 2 ]] || usage; focus=$2; shift 2 ;;
    --print-prompt) print_only=true; shift ;;
    --ci-only) ci_only=true; shift ;;
    --reuse-ci) reuse_ci=true; shift ;;
    *) usage ;;
  esac
done
if $ci_only && $reuse_ci; then
  echo "cannot combine --ci-only and --reuse-ci" >&2
  exit 2
fi

root=$(git rev-parse --show-toplevel)
cd "$root"
branch=$(git branch --show-current)
[[ -n $branch && $branch != main ]] || { echo "check out the step branch first" >&2; exit 2; }

triage="docs/reviews/step-$step.md"
out_dir=".reviews/step-$step"
kind=$([[ -n $focus ]] && echo adversarial || echo round)
shopt -s nullglob
previous=("$out_dir/$kind"-*.md)
round=$((${#previous[@]} + 1))
out="$out_dir/$kind-$round.md"

if $ci_only; then
  mkdir -p "$out_dir"
  echo "running bun run ci (--ci-only) ..." >&2
  set +e
  bun run ci >"$out_dir/$kind-$round.ci.log" 2>&1
  ci_exit=$?
  set -e
  echo "ci-only finished (exit $ci_exit)" >&2
  exit "$ci_exit"
fi

ci_report="(not run: --print-prompt)"
if ! $print_only; then
  mkdir -p "$out_dir"
  if $reuse_ci; then
    git_dir=$(git rev-parse --git-dir)
    stamp="$git_dir/ci-verified-stamp"
    tail_log="$git_dir/ci-verified-tail.log"
    dirty=$(git status --porcelain --untracked-files=all)
    if [[ -n "$dirty" ]]; then
      echo "codex-review --reuse-ci: working tree is not clean; re-run CI" >&2
      exit 79
    fi
    if [[ ! -f "$stamp" || -L "$stamp" ]]; then
      echo "codex-review --reuse-ci: missing $stamp; run --ci-only first" >&2
      exit 79
    fi
    cur_head=$(git rev-parse HEAD)
    s_head="" s_exit=""
    while IFS='=' read -r k v; do
      case "$k" in
        head) s_head=$v ;;
        exit) s_exit=$v ;;
      esac
    done <"$stamp"
    if [[ -z "$s_head" || "$s_head" != "$cur_head" || ! "$s_exit" =~ ^[0-9]+$ ]]; then
      echo "codex-review --reuse-ci: stamp head ($s_head) does not match HEAD ($cur_head)" >&2
      exit 79
    fi
    ci_status=$([[ $s_exit -eq 0 ]] && echo PASS || echo FAIL)
    tail_text=""
    if [[ -f "$tail_log" && ! -L "$tail_log" ]]; then
      tail_text=$(tail -n 30 "$tail_log")
    fi
    ci_report="$ci_status (exit $s_exit, verified clean HEAD $cur_head). Last lines:
$tail_text"
  else
    echo "running bun run ci ..." >&2
    set +e
    bun run ci >"$out_dir/$kind-$round.ci.log" 2>&1
    ci_exit=$?
    set -e
    ci_status=$([[ $ci_exit -eq 0 ]] && echo PASS || echo FAIL)
    ci_report="$ci_status (exit $ci_exit). Last lines:
$(tail -n 30 "$out_dir/$kind-$round.ci.log")"
  fi
fi

history=""
if [[ -f $triage ]]; then
  history="This is $kind $round. Earlier rounds are triaged in $triage. Check that every accepted finding is actually fixed and re-raise it if not. Re-raise a rejected finding only if the rejection reason is wrong, and say why. Then report anything new."
fi

if [[ -n $focus ]]; then
  prompt="Adversarial read-only review. Do not edit, create, stage or commit anything.
Review \`git diff main...$branch\` and \`git log main..$branch\` — step $step of the commit plan in docs/history/starter-prompt.md §11.
Challenge the approach, not just the code: hidden assumptions, failure modes, and whether a simpler design within the locked decisions would be safer. Focus: $focus.
Locked decisions (docs/history/starter-prompt.md §3; docs/architecture.md §7–§8, one file each in docs/decisions/) are not findings. If you think one is wrong, put it under \"Decision concerns\".
$history
Use the output format in docs/review-checklist.md."
  effort=xhigh
else
  prompt="Read-only code review. Do not edit, create, stage or commit anything.
Review \`git diff main...$branch\` and \`git log main..$branch\` — step $step of the commit plan in docs/history/starter-prompt.md §11.
Check the diff against docs/review-checklist.md, docs/architecture.md and AGENTS.md.
$history
Report findings in the checklist's output format, most severe first, then the verdict. Only report issues tied to a line and a concrete failure scenario."
  effort=high
fi

if $reuse_ci; then
  sandbox_note="Your sandbox is read-only and cannot run \`bun run ci\`. The implementer ran it on the host immediately before this review on the exact clean HEAD; treat a FAIL as a finding. Do not run full test suites or heavy builds in this review session; inspect the code and diff directly."
else
  sandbox_note="Your sandbox is read-only and cannot run \`bun run ci\`. The implementer ran it on the host immediately before this review; treat a FAIL as a finding. You may run read-only checks yourself (\`bunx vitest run\`, \`bunx tsc -p packages/tscache\`)."
fi

prompt="$prompt

$sandbox_note
bun run ci: $ci_report"

if $print_only; then
  printf '%s\n' "$prompt"
  exit 0
fi

echo "codex $kind $round (effort $effort) → $out" >&2
# A model-capacity error is transient, not a review result: retry it.
for attempt in 1 2 3; do
  set +e
  codex exec -s read-only -C "$root" -c "model_reasoning_effort=\"$effort\"" \
    -o "$out" - <<<"$prompt" >"$out_dir/$kind-$round.log" 2>&1
  status=$?
  set -e
  grep -q 'at capacity' "$out_dir/$kind-$round.log" || break
  echo "model at capacity (attempt $attempt); retrying in 60s" >&2
  sleep 60
done
[[ $status -eq 0 ]] || { echo "codex exited $status; see $out_dir/$kind-$round.log" >&2; exit "$status"; }
grep -m1 '^session id:' "$out_dir/$kind-$round.log" >&2 || true
echo "$out"
