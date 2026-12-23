# Step 187 — faster puts and loads

Branch: `feat/187-fast-puts` · Reviewer: GPT-6.2 Sol (high) · Rounds: 7 · Status: settled · Verdict after triage: merge

## Scope

- Segments copy, clear and count in blocks of slots instead of one slot at a time (architecture §4.2, §4.3).
- A page put again over the bars it already stored is written in place.
- A load from IndexedDB gives its structured clones up, so a full page's columns become the segment without a copy (§4.10.5).
- What is read and reported does not change. Two things do: a payload writes every `NaN` with one bit pattern (§4.2), and a page put again keeps its spare capacity, so a memory budget may evict differently (§4.3). A column of 16 values or more that already has its field's dtype is stored straight from the caller's array, unless that is in shared memory (§4.3).
- Changelog: one `Changed` entry.

## For the approver: three size budgets go up

Set by the rule in `docs/benchmarking.md` during the review; `bun run size` measures them. The code has grown by about 0.3 kB since, inside the new budgets.

| Entry        | Size before | Size now | Budget before | Budget now |
| ------------ | ----------: | -------: | ------------: | ---------: |
| `index:lazy` |    18.83 kB | 20.19 kB |      19,504 B |   20,960 B |
| `worker`     |    21.72 kB | 23.15 kB |      22,608 B |   24,000 B |
| `engine`     |    15.39 kB | 16.82 kB |      16,016 B |   17,392 B |

## Measured against `main`

All of it on `420ac834`, the code after round 5 (Apple Silicon, 2026-12-23). The fix of round 6 changes only how a put with a range compares its ends.

`bun scripts/bench.ts compare --base f0c56bbb --runtime bun,chromium --rounds 16` (head/base, lower is faster):

| Case                                   | Bun                    | Chromium               |
| -------------------------------------- | ---------------------- | ---------------------- |
| `put-page`                             | 460 → 19.7 µs (0.043)  | 197 → 39.3 µs (0.204)  |
| `put-page-budget`                      | 457 → 19.9 µs (0.044)  | 183 → 37.6 µs (0.202)  |
| `fill-month`                           | 4.12 → 0.46 ms (0.113) | 2.06 → 0.95 ms (0.459) |
| `snapshot-roundtrip`                   | 7.25 → 1.10 ms (0.147) | 3.87 → 1.86 ms (0.475) |
| `calendar-hydrate-page`                | 1.09 → 0.25 ms (0.229) | 0.72 → 0.22 ms (0.302) |
| `calendar-put-year-warm`               | 11.6 → 7.7 µs (0.662)  | 17.7 → 12.2 µs (0.692) |
| `append-bars` (32,768 puts of one bar) | 30.7 → 30.1 ms (0.987) | 80.1 → 77.4 ms (0.967) |
| `put-live-bar`                         | 1.5 → 1.4 µs (0.970)   | 3.9 → 4.0 µs (0.997)   |
| A/A control                            | 1.003                  | 0.995                  |

No case is slower. In a separate timer, a put of one bar from plain arrays instead of typed ones took 1 to 4 % longer in Bun.

By size, with 1-minute bars and five `f64` fields (a throwaway timer with one process per size, not the benchmark above). "One go" is one put of the whole range into an empty cache, "day by day" one put per 1,440 bars:

| Bars stored         | Bun, one go      | Bun, day by day  | Node, one go     | Node, day by day |
| ------------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| 1,440 (a day)       | 0.061 → 0.008 ms | 0.064 → 0.008 ms | 0.065 → 0.014 ms | 0.072 → 0.015 ms |
| 43,200 (a month)    | 2.11 → 0.15 ms   | 2.15 → 0.32 ms   | 1.86 → 0.21 ms   | 2.12 → 0.44 ms   |
| 525,600 (a year)    | 27.0 → 1.7 ms    | 29.5 → 4.7 ms    | 25.2 → 2.4 ms    | 29.4 → 6.3 ms    |
| 2,628,000 (5 years) | 136 → 8.5 ms     | 150 → 23.1 ms    | 126 → 12.4 ms    | 147 → 32.2 ms    |

All grow with the number of bars. Reads take the same time at every size.

A page reloaded over history saved in IndexedDB, to its first read (`reload-first-read` of the end-to-end bench, changed in a scratch clone to save more days and to check the values read):

| 1-minute bars saved | Chromium               |
| ------------------- | ---------------------- |
| 2 days              | 12.5 → 11.0 ms (0.880) |
| 30 days             | 18.0 → 13.7 ms (0.698) |
| 91 days             | 23.4 → 13.5 ms (0.574) |
| 365 days            | 50.9 → 20.8 ms (0.414) |

## Pre-review, not the gate

Before the first commit of the code (its base was the same `f0c56bbb`):

- A fresh Claude review: 3 P1, 2 P2, 3 P3.
- A security lane on the buffers a load gives up: 1 P2, 2 P3.

| #    | Sev | Finding                                                                                     | Decision | Resolution                                                                |
| ---- | --- | ------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------- |
| P1-1 | P1  | A load that kept its buffers marked every page for a needless rewrite                       | accepted | Fixed; `restore-owned.test.ts`                                            |
| P1-2 | P1  | Two segments of a snapshot naming one buffer shared it, so a write to one changed the other | accepted | One `taken` set per snapshot; a buffer is given up once                   |
| P1-3 | P1  | A put with a timestamp near 2^53 was half written before it threw                           | accepted | Rejected before anything is stored; `put-block-edges.test.ts`             |
| P2-1 | P2  | The error for one invalid batch differed from the bar-by-bar path's                         | accepted | Same error; tested                                                        |
| P2-2 | P2  | Missing tests for masks at word edges and for a put over a gap                              | accepted | Added                                                                     |
| P3-1 | P3  | A timestamp of exactly 2^53 was accepted in a run                                           | accepted | Rejected                                                                  |
| P3-2 | P3  | An overwrite in place keeps the segment's spare capacity                                    | accepted | Intended; documented in §4.3                                              |
| P3-3 | P3  | Stale comments and docs                                                                     | accepted | Corrected                                                                 |
| S-1  | P2  | Two segments of one stored page sharing a buffer                                            | accepted | As P1-2                                                                   |
| S-2  | P3  | A resizable buffer shrunk during a put stored wrong bytes                                   | accepted | The length is read again before a view; `length-mismatch`, nothing stored |
| S-3  | P3  | A buffer detached during a put threw a bare `TypeError`                                     | accepted | As S-2; `put-shrunk-buffer.test.ts`                                       |

A second fresh Claude review, on `81611cca` and `97aee276`: 0 P0, 1 P1 (tests only), 2 P3. It found no difference from `main` over tens of thousands of random histories, apart from NaN bit patterns in forged records.

| #   | Sev | Finding                                                                                                | Decision | Resolution                                                                                            |
| --- | --- | ------------------------------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------- |
| B-1 | P1  | Five guards of the block paths could be removed without a test failing                                 | accepted | Five tests in `put-block-edges` and `restore-owned`; each guard was removed in turn and a test failed |
| B-2 | P3  | What a getter writes into another column of a long batch during the put is stored; §4.3 did not say so | accepted | Stated in §4.3                                                                                        |
| B-3 | P3  | "Overwrite in place" was documented without its conditions                                             | accepted | Conditions added to §4.3                                                                              |

`bun run ci` also refused `SegmentStore.adopt` for its complexity; it is now two methods with the same behaviour.

## Round 1 — reviewer verdict: block

On `7cc66a9d`. Every finding was reproduced by a failing test first (`block-review.test.ts`), except the documentation one.

| #    | Sev | Finding                                                                     | Decision | Resolution                                                                                                       |
| ---- | --- | --------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| R1-1 | P0  | A second scan let a timestamp that was misaligned on its first read pass    | accepted | fixed in e6827928: the extra scan is gone, `slotsOf` reads each timestamp once and the order is checked on slots |
| R1-2 | P0  | Hydration called the payload buffer's own `slice()`, which can return zeros | accepted | fixed in e6827928: copied through typed arrays                                                                   |
| R1-3 | P1  | A payload's `NaN` bits depended on how the bars were batched (N15)          | accepted | fixed in e6827928: `transferPayload` writes one form of `NaN`; §4.2                                              |
| R1-4 | P1  | Taking over a page looked at every segment for each coverage part           | accepted | fixed in e6827928: binary search, as the copying path                                                            |
| R1-5 | P2  | The text on overwriting in place left out its effect on eviction            | accepted | §4.3 and the changelog                                                                                           |

A fresh Claude check of `e6827928` confirmed the five and found, fixed in the next commit:

| #   | Sev | Finding                                                                                                              | Decision | Resolution                                       |
| --- | --- | -------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------ |
| C-1 | P1  | The range check read the timestamps again, so a put it should have rejected could withdraw coverage (also on `main`) | accepted | Checked on the converted slots; tested both ways |
| C-2 | P3  | A mask with a `length` of its own made hydration throw a bare `RangeError`                                           | accepted | Copied by index, as it is checked; tested        |
| C-3 | P3  | §4.3 gave a factor for the kept capacity that was too low                                                            | accepted | The factor is gone                               |
| C-4 | P3  | This file's scope was out of date                                                                                    | accepted | Corrected above                                  |

## Round 2 — reviewer verdict: block

On `6bda5623`. R2-1 and R2-2 are the area of R1-1 again (a caller's value read twice), so it was redesigned rather than patched: `validateBatch` copies whatever may change under it and reads the ends of the range once, before any check. R2-3 likewise: the `consecutive` hint is gone, and each step derives it from slots it has checked. Each fix has a test in `block-review.test.ts` that failed first, except R2-3, whose input can no longer be written, and R2-5, which is settled in the documentation.

| #    | Sev | Finding                                                                                          | Decision             | Resolution                                                                                                                                                                                                                                                                    |
| ---- | --- | ------------------------------------------------------------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P0  | On a calendar grid in a zone a misaligned first read still passed (also on `main`)               | accepted             | The timestamps are copied, each read once, before any check; §4.3                                                                                                                                                                                                             |
| R2-2 | P0  | A range end that changes between reads let coverage be withdrawn (also on `main`)                | accepted             | Both ends are read once; §4.3 (since round 4 after the timestamps)                                                                                                                                                                                                            |
| R2-3 | P1  | A false `consecutive` hint wrote values at the wrong slots                                       | accepted             | The hint is removed from `Columns`; slots are always checked                                                                                                                                                                                                                  |
| R2-4 | P1  | A long column in shared memory could change between the warning scan and the copy                | accepted             | Only a column in an ordinary `ArrayBuffer` is viewed; §4.3. Superseded in round 3: none is                                                                                                                                                                                    |
| R2-5 | P1  | A stored page with another form of `NaN` loads with `rewrite: false` though a flush would differ | accepted, documented | §4.10.5 step 7 now excepts the bits of a `NaN`. The values are equal and any reader takes them, so nothing is lost by leaving the page; detecting it would scan every value of every load. `main` already did this in JavaScriptCore, where storing a `NaN` rewrites its bits |
| R2-6 | P1  | A load without a memory budget summed the bytes of the segments it took over                     | accepted             | Summed only when a total is kept                                                                                                                                                                                                                                              |

`slotsOf` now also stops at a timestamp that is not above its predecessor, which replaces a second pass over the batch.

A fresh Claude check of `87aeb29e` found, fixed in the next commit with tests that failed first:

| #   | Sev | Finding                                                                                                                     | Decision | Resolution                                                               |
| --- | --- | --------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| C-5 | P0  | A short column, or one of another dtype, that a getter shrank after the length check was stored with zeros (also on `main`) | accepted | The length of every typed array is read again before it is used          |
| C-6 | P1  | Copying the timestamps first let a long empty array take gigabytes before it was rejected (new in `87aeb29e`)               | accepted | Copied after the lengths are compared, up to the first that is no number |
| C-7 | P3  | A range that is not an object got a misleading message                                                                      | accepted | The message is `main`'s again                                            |
| C-8 | P3  | This file repeated a section, and §4.2 gave `owned` too narrow a type                                                       | accepted | Corrected                                                                |

## Round 3 — reviewer verdict: block

On `1fd32f52`. R3-2 is R2-4 again, the third finding about looking at the caller's array instead of copying it, so the cause is removed: every column is copied once on entry, as on `main`, and nothing in the engine reads the caller's memory after that. This costs part of the gain of a long put. Each accepted finding but R3-2, whose path no longer exists, has a test in `block-review.test.ts` that failed first.

| #    | Sev | Finding                                                                                    | Decision | Resolution                                                                                                                                                                         |
| ---- | --- | ------------------------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P0  | Two pages of one load that name the same buffer both kept it                               | accepted | The buffers already kept are remembered for the whole load, not per page                                                                                                           |
| R3-2 | P0  | Shared memory with a changed prototype was still viewed                                    | accepted | No column is viewed; `VIEW_FROM` and the checks around it are gone                                                                                                                 |
| R3-3 | P0  | A later timestamp's getter that throws hid the first invalid timestamp                     | accepted | On a fixed grid each timestamp is read in order, up to the first that fails. A calendar grid still read ahead; see R4-1                                                            |
| R3-4 | P1  | A sparse batch of length 2^32 - 1 allocates all its slots before it is rejected            | rejected | Read against `main`: `slotsOfTimestamps` there makes the same allocation (`new Float64Array(n)`) for the same batch, so this step does not change it. Nothing is stored either way |
| R3-5 | P1  | A payload buffer that claims a false `byteLength` made hydration throw a bare `RangeError` | accepted | Its size comes from the built-in getter, not from the property (see C-9)                                                                                                           |
| R3-6 | P3  | An empty column, detached by a getter, threw a bare `TypeError`                            | accepted | An empty column is not touched                                                                                                                                                     |

A fresh Claude check of `abc1deab` found, fixed in the next commit:

| #    | Sev | Finding                                                                                                          | Decision | Resolution                                                                                              |
| ---- | --- | ---------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| C-9  | P2  | The fix of R3-5 threw a bare `TypeError` for a detached payload buffer, which `main` refuses with `TscacheError` | accepted | The size comes from the built-in getter; tested, with shared memory that passes as an `ArrayBuffer` too |
| C-10 | P3  | This file pointed to a measurement that is not there                                                             | accepted | The reference is gone                                                                                   |

## Round 4 — reviewer verdict: block

On `62fc8aa3`. Every finding is accepted, and each but the last has a test in `block-review.test.ts` that failed first.

| #    | Sev | Finding                                                                                                                 | Decision | Resolution                                                                                                           |
| ---- | --- | ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| R4-1 | P0  | On a calendar grid a later timestamp's getter that throws hid the first invalid timestamp (on `main` only in a zone)    | accepted | What a getter throws is passed on only when every timestamp before it is valid, in UTC and in a zone                 |
| R4-2 | P1  | An end of the range whose getter throws hid the first invalid timestamp                                                 | accepted | The ends are read once, after the timestamps, in the order §4.3 gives the checks                                     |
| R4-3 | P1  | A payload buffer shrunk by a later field's getter made hydration throw a bare `RangeError` (`main` stores wrong values) | accepted | The sizes are checked again once every field is read. The mask, which had the same gap, is copied when it is checked |
| R4-4 | P3  | The round 3 text credited the table to the code after the copy fix                                                      | accepted | Removed; the table names its commit                                                                                  |

One test of round 2 changed with R4-2: `is not fooled by an end that rewrites the timestamps` expected the timestamps as that end had left them to be stored. They are now the ones read before it, so the put is rejected and changes nothing.

Each of the four rounds found another way in which data that throws or changes while it is read made this branch worse than `main`. So a fresh Claude check of `bfe12da2` enumerated them: every read of `put`, `hydrate` and the restore was numbered, and at each one the harness threw, changed the answer, changed, detached or resized the memory, or called the cache again, on both versions (about 2.6 million runs). It found no read where the branch is worse than `main` beyond what §4.3 documents, and three smaller points, fixed in the next commit:

| #    | Sev | Finding                                                                                             | Decision | Resolution                                                          |
| ---- | --- | --------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| C-11 | P2  | A mask that claims another length was accepted, so bars could turn into known gaps (also on `main`) | accepted | Measured by the built-in getter, as the buffers are; `TscacheError` |
| C-12 | P3  | A comment said that a resized buffer is not checked again                                           | accepted | Removed                                                             |
| C-13 | P3  | The message for a misaligned timestamp read it again, and could name a valid one                    | accepted | `slotsOf` returns the value it read                                 |

With C-11, the test of C-2 (`hydrates the bytes of a mask, whatever length it claims`) became `refuses a payload whose mask …`: §4.2 refuses a mask of the wrong length, and a false `length` no longer hides one.

## Round 5 — reviewer verdict: block

On `f1ed834a`. Every finding is accepted. The first, second and fourth have tests in `block-review.test.ts` that failed first; the third is settled by its type.

| #    | Sev | Finding                                                                                                                                                                                       | Decision | Resolution                                                                                        |
| ---- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| R5-1 | P0  | In a zone, a timestamp in a typed array was read by the look-ahead and again by the conversion, so a zone lookup (the test seam) or another agent could change it in between (also on `main`) | accepted | All are read once, into the output, and converted there                                           |
| R5-2 | P1  | The second size check of a payload's buffers used `instanceof`, which can run a proxy of the caller's that shrinks another buffer                                                             | accepted | It uses the built-in getter alone                                                                 |
| R5-3 | P1  | `validateSnapshot(..., true)` gave each payload a set of its own, so two could keep one buffer (no caller did this)                                                                           | accepted | Only `false` or a set shared by the whole load can be passed                                      |
| R5-4 | P1  | On a UTC calendar grid the timestamps after a bad one were still read                                                                                                                         | accepted | There is no look-ahead in UTC, so each is converted as it is read; §4.3 states what is read where |
| R5-5 | P2  | The changelog gave timings from before the columns were copied again                                                                                                                          | accepted | Measured again on the final code (above)                                                          |

A fresh Claude check of `36a60caa` (6,400 puts on zoned calendar grids against `main`, 2,532 of them longer than a table block, and 288 payloads with proxies) found one imprecise sentence in §4.3, corrected.

### What later rounds are judged by

The approver decided on 2026-12-23 that a finding may be rejected as unrealistic, but only when that is certain. A finding is rejected on that ground only if both hold, and its row says how each was checked:

- It needs an object made to misbehave during one synchronous call: a getter, proxy or altered prototype that throws, changes its answer or changes memory. Data from a server, a worker or IndexedDB cannot be one, since JSON and structured clones carry none of these.
- Nothing an application does by accident gives the same result. Reactive arrays (proxies that answer the same each time), shared memory, detached or resized buffers, damaged stored records and ordinary bad bars are realistic, and are fixed.

## After round 5 — the view is back, by a stricter rule

The approver asked on 2026-12-23 whether an optimization dropped in review could be had after all. Each was looked at again with what the rounds taught:

- **Viewing a long column instead of copying it (dropped in round 3): restored.** Of the findings against it, only shared memory (R2-4) can happen to an application. R3-2 showed that `instanceof` cannot tell shared memory; the `byteLength` getter of `ArrayBuffer` can, since it throws for it. What is left is a buffer that changes while the call runs, which only a getter of the batch can do: `assertIntact` checks the lengths after the last read, `meta` included, and before anything changes. After that no code of the application's runs before the values are in the segments. Each of the five findings has a guard in `put-views.test.ts` or `block-review.test.ts`, and each guard was removed once to see its test fail.
- **The `consecutive` hint (dropped in round 2): not restored.** It would save the second check of the slots' order, about 15 µs of a page of 32,768 in Bun and less in V8, for a value that nothing verifies.
- **New: runs of timestamps.** `slotsOf` now places each timestamp of a run by its distance from the run's first instead of from the one before, so no sum waits for the last. In V8 that takes a quarter of the time. The run is bounded so that every product and sum is an exact integer.
- **New: a float column of fewer than 16 values is stored by element.** The checks added in the rounds had made a put of one bar from typed arrays about 9 % slower in Bun: two calls of a built-in getter and one of `set` for each column. The loop needs none of them, and sees a resized array by a missing or an extra element.

A fresh Claude check of `ba6b3d9c` tried to break this: 512,706 puts with one action at each numbered read, 27,787 puts whose arrays were overwritten afterwards (4,880 with a forced failure), every kind of buffer, and 12 million timestamps against `main` and `BigInt`. It found:

| #    | Sev | Finding                                                                                                                                                | Decision              | Resolution                                                                                                                                                                                                                                                                  |
| ---- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-14 | P3  | A version clear can call the store opener between `assertIntact` and the copy, so an opener that writes to the put's own column changes what is stored | rejected: unrealistic | An application cannot pass an opener: `createServer(…, openStore)` is exported for tests, and both hostings use `lazyIdbStore`, which only starts an `import()`. Every other hook on the path was followed and reaches internal code only. The comment on `viewOf` names it |
| C-15 | P3  | The header of `batch.ts` said that its result keeps nothing of the input                                                                               | accepted              | Corrected                                                                                                                                                                                                                                                                   |

## Round 6

On `208df50f`. Verdict: merge after fixes. Codex found no reason to reopen a rejected finding.

| #    | Sev | Finding                                                                                                                                                               | Decision                           | Resolution                                                                                                                                                                                                                                                         |
| ---- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R6-1 | P1  | A viewed column over a resizable buffer that a getter of `meta` grows is stored, where §4.3 says `length-mismatch`                                                    | code: rejected; document: accepted | Run on `main` and here, for viewed and copied columns of 8 and 64 values: all four store the values that were checked, and nothing of the growth. A rejection would be a new rule for `put`. The sentence in §4.3 claimed too much and now says so; a test pins it |
| R6-2 | P1  | With a range, the check of its ends turned slots back into timestamps, on a zoned grid with new lookups: 816 instead of 408 for 100 daily bars whose range ends early | accepted                           | The range is compared by slot, and only the timestamp reported is converted. `calendar-put-cost-review.test.ts` counts the lookups                                                                                                                                 |

A fresh Claude check of `9c1d86e5` compared 1,788,560 batches with `main` on fixed and calendar grids, at both ends of the safe integers and of the years 1 to 9999 and around 26 large zone shifts: the same acceptance, offender and message in each. Two P3:

| #    | Sev | Finding                                                           | Decision | Resolution                                                                                                                                       |
| ---- | --- | ----------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| C-16 | P3  | The accepting case of the new test also passed before the fix     | accepted | Both cases now give the exact number of lookups                                                                                                  |
| C-17 | P3  | `offenderTimestamp` of a rejected `-0` is `0`, and `-0` on `main` | rejected | The two are equal by `===`, name the same instant and print the same message; the offender is read from its slot so that no getter can change it |

## Round 7 — reviewer verdict: merge

On `dedb51b7`. No P0 to P2, so the review is settled; both notes were triaged, and only documents changed after it.

| #    | Sev | Finding                                                                                           | Decision | Resolution                                                                                                                          |
| ---- | --- | ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| R7-1 | P3  | C-17 reopened: `offenderTimestamp` of a rejected `-0` is `+0`                                     | rejected | As C-17: the same instant, the same message, equal by `===`. No timestamp of an application is `-0` for a reason it could want back |
| R7-2 | P3  | The fill rule in §4.1 still said that an order error is found after every timestamp was converted | accepted | The conversion stops at the run with the offender, for all three errors                                                             |

## Contract-test changes

None. Codex wrote `fast-put-contract.test.ts` and `owned-load-contract.test.ts` from the architecture change, in a clone without the implementation. They found two faults in it: `adopt` failed on an empty segment, and accepted two pages.

## Decision concerns

None so far.
