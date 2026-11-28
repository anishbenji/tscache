# Step 159 — one checklist line for statements of what can remain on disk

Branch: `chore/159-checklist-durability-statements` · Reviewer: none yet (one-line checklist addition) · Rounds: 0 · Status: open

## Scope

User decision 176 (2026-11-28, checklist line: yes): add one item to `docs/review-checklist.md` §12 Persistence, placed before its last item (the testing one). The decision authorizes this edit to a protected file; nothing else in the checklist changed. The line, verbatim:

> - [ ] What can remain on disk after a removal, a `clearAll` or a logout that answers without a committed deletion is stated once, in A§4.10.1 (What can outlive a removal). Every other passage (architecture, guides, release notes, decision records, TSDoc, comments) says only what the call does ("tries to delete", "queues", "waits at most …") and that records "can remain", and links to A§4.10.1. It never says that the records "stay" (except where no store was ever open), nor that nothing deletes them "until" or "only" by some event. Report a new case against A§4.10.1, not against each restatement (user decision 176, 2026-11-28).

The other §12 items are one line each, so the new item is one line too.

## Why

Step 144 drew a documentation finding in five Codex rounds running. Each was a passage outside A§4.10.1 that said what happens to stored records after a failure in one case and was false for another. The rule that ended the series is recorded in the director's step 144 check (`~/code/tscache-reports/reviews/step-144/check-5.md`, outside the repository, section 3, "The rule"): A§4.10.1 is the only statement, other passages say what the call does and that records can remain, and a reviewer reports a new case once, against A§4.10.1. This item puts that rule in front of every reviewer.

## Verification

In a fresh worktree after `bun install --frozen-lockfile` and `bun run build`:

- `bun run docs:check` passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bunx biome check docs/review-checklist.md docs/reviews/step-159.md`: no findings.
- `git diff --check`: clean.

The full `bun run ci` was not run: the change is one Markdown line in the checklist and this review file, with no code, test or configuration change. GitHub runs `ci` on the pull request.

## Codex

Not run yet.

## Never paths touched

`docs/review-checklist.md`, under user decision 176, one added item.

## Contract-test changes

None.

## Decision concerns

None.
