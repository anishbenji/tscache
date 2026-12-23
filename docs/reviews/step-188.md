# Step 188 — a far-off bar in a put

Branch: `fix/188-far-off-bar` · Reviewer: GPT-6.2 Sol (high) · Rounds: 2 · Status: settled · Verdict after triage: merge

## Scope

- A `put` without a `range` no longer touches a hole of 2^23 (8,388,608) slots or more between two of its points: it covers, reports and, when its write fails, withdraws the runs around the hole, and leaves the hole as it was (architecture §4.5, "A vast hole").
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

## Pre-review, not the gate

A fresh Claude check of the first form (`a267ebf7`) compared 507,540 random sequences with `main` (3.3 million operations, 281,508 puts with a vast hole):

| #    | Sev | Finding                                                                                                                                                                              | Decision | Resolution                                                                                                  |
| ---- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------- |
| P1-1 | P2  | The hole was not covered, but still reported as written, so it left the evicted index: with a memory budget, a view of an evicted page inside it did not hear a later removal (N104) | accepted | Redesigned: a put does nothing to the hole. A view of bars inside it now keeps them, where `main` blanks it |
| P1-2 | P3  | The documents promised more than a limit gives: a wrong timestamp with a smaller hole is still confirmed                                                                             | accepted | N3 states which wrong units are caught; the changelog and the guides name the limit                         |
| P1-3 | P3  | The limit was explained for 1-minute and 1-second bars only; at 1 ms it is 2.3 hours                                                                                                 | accepted | Stated                                                                                                      |
| P1-4 | P3  | A wrong count here, a split argument in §4.5 and an outdated sentence in `site/how-it-works/data-model.md`                                                                           | accepted | Corrected                                                                                                   |

The same session then checked the redesign (`61b0d4b2`) against `main` given one put per run: 377,144 sequences (1.4 million puts, 210,308 with a vast hole), 336,253 more through an `Engine` with a memory budget, and 733,323 writes made to fail. State, records and events agree, and no P0 to P2 was found.

| #    | Sev  | Finding                                                                                                                                                          | Decision | Resolution                                        |
| ---- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------- |
| P2-1 | P3   | An overlap warning (`warnOnOverlapDiff`) still spans the hole, where N3 said "as if each had been put on its own"                                                | accepted | As on `main`; N3 names the exception              |
| P2-2 | P3   | `site/concepts/coverage.md` gave a reason that does not fit a 1 ms grid                                                                                          | accepted | Reworded                                          |
| P2-3 | P3   | `site/concepts/events.md` and a comment still described `written` as the whole span                                                                              | accepted | Corrected                                         |
| P2-4 | note | Each run sends its own `write`, and the persister's `addRange` copies its list each time: 1 s for one persisted put of 30,000 points with a vast hole after each | accepted | First left alone, then fixed after round 1 (R1-2) |

## Round 1 (`9ab5b7be`): merge after fixes

| #    | Sev | Finding                                                                                                                                  | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | --- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | No test that a failed put with two runs deletes the stored pages of both, and keeps a page inside the hole                               | accepted | `persister-vast-hole.test.ts`: the pages on disk, the strict plan, and what a reopened cache knows. It fails when either run's removal is not reported, and when the hole is withdrawn too. The code was right                                                                                                                                                                                                                                                                            |
| R1-2 | P2  | P2-4 again: `addRange` copies the persister's page list for every run, also where `main` marks one range (an older watermark on the put) | accepted | `addRange` is deleted; the persister uses the engine's `includeRange`, which finds the place by binary search and has a test that counts its reads. Building the page records had the same fault, older than this branch: it searched the dirty ranges from the front for every run. It now moves forward through them, with a test that counts the reads. For 30,000 points with a vast hole after each, the persisted put takes 29 ms (was 1 s) and its page records 54 ms (was 637 ms) |
| R1-3 | P3  | The API description in §2.4 said the slots of a hole "stay unknown"; coverage that was there stays                                       | accepted | Says that the put leaves them as they were                                                                                                                                                                                                                                                                                                                                                                                                                                                |

A fresh Claude check of the fixes (`08046302`) found `includeRange` equal to `addRange` in 62.4 million operations, no list reached from two places, and no P0 to P2. Its three P3 points are in the commit after it: the test also names the exact pages the failed put deletes, the cost above includes the page records, and the scan of the dirty ranges is linear (equal to the old one in 689,610 random comparisons).

## Round 2 (`5ace6888`): merge after fixes, no P0 or P1

| #    | Sev | Finding                                                                                                                              | Decision | Resolution                                                                                                                                                                                                                                                                                                          |
| ---- | --- | ------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P2  | A put with 30,000 runs in front of 30,000 dirty pages already queued shifts those entries for every run                              | rejected | Not realistic, and cheap: 462 ms measured for exactly that put, 74 ms without the queue. It needs 30,000 points at least 8,388,608 slots apart (8 years on a 1 ms grid, 8,000 years at one second), a watermark on the put older than the cache's, and 30,000 separate pages changed after them within one debounce |
| R2-2 | P2  | The same with 30,000 separate covered ranges after the batch, in `CoverageIndex.add`                                                 | rejected | As R2-1: 417 ms, against 50 ms without them. The same points in one put each cost the same shifts on `main`                                                                                                                                                                                                         |
| R2-3 | P3  | `site/concepts/coverage.md` promised that one timestamp in the wrong unit cannot mark thousands of years; on a seven-day grid it can | accepted | Says that only a hole of the limit's size is left, and that a smaller one is claimed                                                                                                                                                                                                                                |
| R2-4 | P3  | §4.5 said that coverage inside the hole stays; under a memory budget the put's own evictions can remove it                           | accepted | Eviction is named beside the version clear and the watermark                                                                                                                                                                                                                                                        |

Settled: no P0 or P1, and what changed after the round is these two sentences.

## Contract-test changes

Codex wrote `vast-hole-contract.test.ts` from the architecture change, in a clone without the implementation. After P1-1 it changed the file itself, from the corrected text and still without the implementation: two tests that expected the whole span in `written` and `write` now expect the runs, and two are new (the evicted page, a write that fails). 13 of the 19 fail on `main`; all pass here. Its notes on the first form:

- Two sentences of §4.5 were too broad (a version clear or a watermark of the same put does act on the hole). Corrected.
- With `segmentSlotCap: 1`, a hole one slot below the limit still makes 8,388,609 page records. Accepted: the limit is in slots so that what a cache knows does not depend on its layout (N3's amendment), and at the default of 32,768 it makes 257.

## Decision concerns

None in either round.
