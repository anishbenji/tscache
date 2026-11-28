# Step 159 — one checklist line for statements of what can remain on disk

Branch: `chore/159-checklist-durability-statements` · Reviewer: pre-review 1 (Claude Fable 5.2), not the gate · Rounds: 0 · Status: open · Verdict after triage: pending

## Scope

User decision 176 (2026-11-28, checklist line: yes) approved the rule as it was put to the user: outside A§4.10.1, a passage never says "stay", "until" or "only" about records after a failed or timed-out removal. It authorizes one item in `docs/review-checklist.md` §12 Persistence, placed before its last item (the testing one); nothing else in the checklist changed. The user approved the rule, not a sentence: the item's wording is the director's draft after pre-review 1 (below), for the user's read at merge. It adds one form the question did not name, a promised deletion ("deletes", or "runs" where the call only tries or queues; PR1-5), which is the user's to accept at merge.

The item is written for A§4.10.1 as step 144 leaves it. It names that section's bullet, "What can outlive a removal", which exists on `main` and on step 144's branch, so the order in which the two steps merge does not matter.

The other §12 items are one line each, so the new item is one line too.

## Why

Step 144 drew a documentation finding in five Codex rounds running. Most were passages outside A§4.10.1 that said what happens to stored records after a failure in one case and were false for another; one was A§4.10.1's own closed list. The rule proposed to end the series is recorded in the director's step 144 check (`~/code/tscache-reports/reviews/step-144/check-5.md`, outside the repository, section 3, "The rule"): A§4.10.1 is the only statement, other passages say what the call does and that records can remain, and a reviewer reports a new case once, against A§4.10.1. This item puts that rule in front of every reviewer.

## Verification

On the head after pre-review 1's fixes, with `origin/main` (`b4ca1ac6`) merged in, after `bun run build` (the site's type check reads the package's types from `dist/`):

- `bun run docs:check` passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bunx biome check docs/review-checklist.md docs/reviews/step-159.md`: no findings.
- `git diff --check`: clean.

The full `bun run ci` was not run: the change is one Markdown line in the checklist and this review file, with no code, test or configuration change. GitHub runs `ci` on the pull request.

## Codex

Not run yet.

## Never paths touched

`docs/review-checklist.md`, under user decision 176, one added item (reworded after pre-review 1 under the director's decision of 2026-11-28).

## Contract-test changes

None.

## Decision concerns

None.
