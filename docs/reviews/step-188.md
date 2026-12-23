# Step 188 — a far-off bar in a put

Branch: `fix/188-far-off-bar` · Reviewer: GPT-6.2 Sol (high) · Rounds: 0 · Status: in review · Verdict after triage: pending

## Scope

- A `put` without a `range` no longer covers a hole of 2^23 (8,388,608) slots or more between two of its points. Everything else about it is as before: the points it stores, the span it reports, its watermark.
- Changelog: one `Fixed` entry.

## For the approver: this amends a locked decision

N3 said that such a put covers its whole span. The amendment, with the options that were rejected, is in `docs/decisions/N3-put-authority-range.md`; it was taken under the standing grant of 2026-11-28 (decision #188 of the director's log). The review checklist's line on N3 follows it.

## Measured on `64c41da0` and here

One put of two bars, the second stamped in microseconds instead of milliseconds:

| Bars     | Page records before                           | Now |
| -------- | --------------------------------------------- | --: |
| 1 minute | 897,337 (about 500 MB)                        |   2 |
| 1 second | none: Node with a 2 GB heap ran out of memory |   2 |

Not changed: a range that the caller names, or a fetch asks for, is covered whole. From 1970 at one second that is about 54,000 page records.

## Contract-test changes

None. Codex wrote `vast-hole-contract.test.ts` from the architecture change, in a clone without the implementation: 9 of its 17 tests failed there, and all pass here. Its notes:

- Two sentences of §4.5 were too broad (a version clear or a watermark of the same put does act on the hole; `write` is clipped as before). Corrected.
- With `segmentSlotCap: 1`, a hole one slot below the limit still makes 8,388,609 page records. Accepted: the limit is in slots so that what a cache knows does not depend on its layout (N3's amendment), and at the default of 32,768 it is 256 records.

## Decision concerns

None so far.
