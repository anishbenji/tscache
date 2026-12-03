# Step 170 — checklist §12 after step 153 (user decisions 157 B and 164 A)

Branch: `chore/170-checklist-step-153` · Reviewer: Codex · Rounds: 1 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected path)

## Scope

Step 153 (#205) merged user decisions 157 B and 164 A into A§4.10.6 (The writer; Stopping; Superseding; `clearAll`, Failure), properties (d), (n), (o) and (p), and the N59 amendment of 2026-11-26. `docs/review-checklist.md` §12 still described the behaviour before step 153: line 110 said a stop with no store open, no removal pending and nothing deferred has no cleanup, with a note that step 153 would update that sentence, and line 108 did not say that a failed clear still has its clear issued at a late opening. The checklist is a protected path, so step 153 proposed the wording (`docs/reviews/step-153.md`, Review checklist) and left the edit to this `chore/` step. The text here extends that initial proposal (`docs/reviews/step-153.md:228-230`) to cover step 153's later review rounds (R1-DC1, R2-1 and S3.1), which qualified the late clear's stand-in by a later `clearAll` job.

This step changes two items of §12 and nothing else in the checklist, re-measures the checklist in `docs/INDEX.md`, and adds this file. No source, test or configuration file changes.

- Changelog: none (internal).
- Merge: by the user only. `docs/review-checklist.md` is a protected path; the before-and-after text below is for the user's approval at merge.

Each sentence was checked against `main` at `d07e9560`: `packages/tscache/src/persist/persister.ts`, `docs/architecture.md` A§4.10.6 (The writer, `:2255`; Stopping, `:2284`; `clearAll`, Failure, `:2292`; Superseding, `:2295`; properties (d) `:2312`, (n) `:2323`, (o) `:2324`, (p) `:2325`), A§4.10.8 (`:2395`) and `docs/decisions/N59-persistence-failures.md` (amendment of 2026-11-26, `:25-27`).

## Changes to `docs/review-checklist.md` §12

### "Quota and failures" item (line 110)

Two changes. First, the placeholder sentence is replaced by the shipped 157 B rule: a stop that has a cleanup, with no store open and no removal pending, defers its cleanup as a load stop does, so its first later removal queues the strict cleanup and waits for it, and with no later removal it deletes nothing (A§4.10.6, Stopping, `docs/architecture.md:2284`; property (p), `:2325`). In the code, `#stop` queues a cleanup only when `cleanup === true` and a store is open, or when a removal is not yet durable, no `clearAll` is pending and `cleanup` is not `false`; otherwise it sets `cache.deferred = cleanup !== false` (`packages/tscache/src/persist/persister.ts:1011-1019`), and `#stoppedRemoval` queues the deferred cleanup at the first later removal, outside a `clearAll` barrier (`persister.ts:647-655`). After `supersede()`, `#stoppedRemoval` hands the removal to `#supersededRemoval` instead (`persister.ts:643-645`), which is property (o)'s deletion of its pages. "Nothing deferred" is dropped from the old catch-all: with 157 B every such stop that has a cleanup defers. The stops that have none, a failed `clearAll`'s, a cache's opened after it and a `'superseded'` stop, call `#stop` with `cleanup` `false` (`#clearFailed`, `persister.ts:1169`; `#supersedeOne`, `persister.ts:491` and `:503`; the stored failure at a later open, `persister.ts:305-309`), so `deferred` stays `false`, and the new sentence names them as excluded; the item's earlier sentence already says they run no cleanup.

The load-stop sentence now says the removal "queues" the cleanup (it was "runs"), as A§4.10.6 (Stopping) says, and that the wait is "within one deadline": the cleanup job is due at once with its deadline `timeoutMs` later (`#queueCleanup`, `persister.ts:1038-1041`).

Second, a new sentence states 164 A for a per-cache cleanup. A cleanup that expires while the store's opening is under way is recorded in `#owed` (`#expire`, `persister.ts:1364-1375`; only for a job that is not a flush and while `#opening` is set). When that opening resolves with a store, `#startOpening` sets the store and calls `#late` before its awaiters continue (`persister.ts:905-915`), and `#late` issues one strict `write` per owed cache through `#delete`, its failure caught and ignored (`persister.ts:935-969`). It issues none when `#superseded` is set at that moment (`persister.ts:947`), when `#closed` is set (the store is closed instead, `persister.ts:905`; `#closed` is set only after `close()` has drained, `persister.ts:545-561`), or when the owed list holds a failed `clearAll`, whose late clear covers every owed cleanup (`persister.ts:937-946`). An opening that rejects or finds no database never reaches `#late`, and `#owed` is reset either way (`persister.ts:919-922`). A§4.10.6 (Stopping, `docs/architecture.md:2284`) and property (d) (`:2312`) state the same rule.

Before:

> A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out), or a running cache stopped by a store that fails to open (A§4.10.6, Open), with no removal pending keeps its records until its first later removal, which runs that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A). Any other stop with no store open, no removal pending and nothing deferred, such as a flush that reached its deadline while the opening hung, has no cleanup, and a later removal of the cache waits for nothing (step 153 will defer a cleanup for this stop and update this sentence, user decision 157 B).

After:

> A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out), or a running cache stopped by a store that fails to open (A§4.10.6, Open), with no removal pending keeps its records until its first later removal, which queues that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, within one deadline, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A). Any other stop that has a cleanup (not a failed `clearAll`'s, nor that of a cache opened after it, nor a `'superseded'` stop), with no store open and no removal pending, such as an addition flush that reached its deadline while the store's opening hung, defers its cleanup the same way: its first later removal queues that cleanup and waits for it, and with no later removal it deletes nothing (user decision 157 B; A§4.10.6, Stopping; property (p)). A `clearAll` absorbs a deferred cleanup as item 10 above says, and after `supersede()` a later removal is a deletion of its own pages instead (property (o)), except in a worker whose persistence chunk failed to load, where a per-cache removal deletes nothing (A§4.10.8; A§4.10.1). A cleanup whose deadline passed while the store's opening was under way, queued or running, has issued no delete, and its call does not wait for one; when that opening resolves with a store, its deletion is issued then, once, before any other call on that store, with no retry and its failure ignored, unless `supersede()` came before the opening resolved, `close()` had settled, or a failed `clearAll`'s clear owed at that opening stands in for it (item 10 above); an opening that fails or finds no database deletes nothing, and records can remain (user decision 164 A; A§4.10.6, Stopping; property (d)).

The item's other sentences (quota rejections, retries, the three writes with their own rules, the stop rule of 131 A and 156 A1 with its `supersede()` exception, the stops that run no cleanup, `navigator.storage.persist()`) are unchanged.

### "`clearAll` reaches storage" item (line 108)

A new sentence states 164 A for a failed `clearAll`. A `clearAll` job that expires while the opening is under way is recorded in `#owed` as `undefined` (`persister.ts:1369-1375`). At the opening, `#late` issues one `store.clearAll()` through `#clearLate`, its rejection ignored (`persister.ts:937-955`), whether or not the worker is superseded; it is skipped once `close()` has settled, since `#late` is not called then (`persister.ts:905`). When a later `clearAll` job is the writer's running job, or its next job still inside its deadline, `#late` records it in `#lateClear` instead (`persister.ts:938-946`); that job's own attempt clears the `#lateClear` mark before it calls `store.clearAll()` (`persister.ts:1626-1629`), and if it expires first, `#expire` issues the late clear (`persister.ts:1378-1381`). The late clear stands in for the cleanups owed at the same opening: `#late` issues no per-cache write when the owed list holds a clear (`persister.ts:937-947`). A§4.10.6 (`clearAll`, Failure, `docs/architecture.md:2292`) and property (n) (`:2323`) state the same rule.

Before:

> A failed clear stops every tracked cache without a cleanup, and the persister persists nothing more: a cache opened later stops at once, reads nothing and has no cleanup (property (n)). In the dedicated-worker and in-process hostings

After:

> A failed clear stops every tracked cache without a cleanup, and the persister persists nothing more: a cache opened later stops at once, reads nothing and has no cleanup (property (n)). A failed clear whose job was still waiting for the store's opening at its deadline still has its clear issued when that opening resolves with a store: one `store.clearAll()`, with no retry and its failure ignored (when it fails, records can remain, A§4.10.1), without its call waiting for it, also after `supersede()` but not once `close()` has settled, standing in for the cleanups owed at that opening; a later `clearAll` job that is the writer's running job then, or its next job still inside its deadline, clears in its place, or issues that clear at its own deadline if it has called none (user decision 164 A; A§4.10.6, `clearAll`, Failure). In the dedicated-worker and in-process hostings

The rest of the item is unchanged.

### Items checked and left unchanged

The other items of §12 (lines 99-107, 109, 111 and 112) were read against `main` at `d07e9560`; none contradicts step 153:

- Line 107 ("Every removal"): a removal's call answers after the stop and "its cleanup, when one runs, or the clear standing in for it, settled". A cleanup whose deadline passes during a hung opening settles at that deadline, and the late deletion is not waited for (A§4.10.6, Stopping), so the sentence holds.
- Line 109 ("Load time and deadlines"): "a removal's call waits at most two deadlines" holds, since a late deletion is not waited for by its call and a 157 B deferred cleanup has one deadline of its own.
- Line 111 (What can outlive a removal): names A§4.10.1 as the one normative statement, which step 153 updated; no restatement in §12 claims more than it.
- Line 108, SharedWorker after a chunk failure: "(`ifExists`, strict, bounded by the deadline, its failure ignored)" describes the call's wait; A§4.10.8 (`docs/architecture.md:2395`) adds that a store whose opening resolves after the deadline still has the clear run then. That rule predates step 153 (step 132, security lane 3, S3.2) and the item does not deny it, so it is left as is.

## `docs/INDEX.md`

`wc -c docs/review-checklist.md`: 20,970 bytes on `main`, 22,683 bytes after this step. The row now reads 22.7 KB (was 21.0 KB; 1 KB = 1,000 bytes).

## Verification

On head `81e450d7` (`main` at `d07e9560` plus this step's two commits), after `bun install --frozen-lockfile` and `bun run build`:

- `bun run docs:check`: passes (249 anchors in 43 pages resolve; 12 mermaid diagrams in 43 pages parse).
- `bun scripts/test-clocks.ts`: 254 files clean.
- `bunx prettier --check` and `bunx biome check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock (`heavy-run.sh "170-build: ci"`): exit 0. Vitest 205 files and 4,355 tests passed, Playwright 238 passed, and the bench smoke was `ok`.
- `scripts/check-ci-stamp.sh`: exit 0 (stamp valid for `81e450d7`).

After the pre-review fixes (the commit that adds this text, on `3624b155`):

- `bun run docs:check`: passes (249 anchors in 43 pages resolve; 12 mermaid diagrams in 107 pages parse).
- `bunx prettier --check` and `bunx biome check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock (`heavy-run.sh "170-pre-r1-fixes: ci"`), and `scripts/check-ci-stamp.sh` run on this commit after it is made, so their results are in the step's report: recording them here would change the head the stamp names.

## Pre-review (Claude), not the gate

Fable 5.2 pre-review 1 on `3624b155`: no P0, no P1, 1 P2, 3 nits; all four accepted and fixed in the commit that adds this section. Neon review 1 on `3624b155`: no findings, verdict `merge`.

| #    | Sev | Finding                                                                                                                      | Decision | Resolution                                                                                                                                                             |
| ---- | --- | ---------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-1 | P2  | Line 110's 157 B catch-all ("Any other stop ... defers its cleanup") read literally covers stops that have no cleanup at all | accepted | The sentence now excludes a failed `clearAll`'s stop, a cache opened after it and a `'superseded'` stop; the Before/After quote and the explanation above say the same |
| PR-2 | nit | The explanation gave `#stop`'s removal condition without `cleanup !== false`                                                 | accepted | Added: a removal not yet durable queues a cleanup only when no `clearAll` is pending and `cleanup` is not `false` (`persister.ts:1011-1014`)                           |
| PR-3 | nit | Scope did not say that this text extends step 153's initial proposal                                                         | accepted | One sentence added: it extends `docs/reviews/step-153.md:228-230` to cover the later rounds R1-DC1, R2-1 and S3.1                                                      |
| PR-4 | nit | Three citations were off: `persister.ts:1626-1628`, `persister.ts:918-921`, and Superseding at `docs/architecture.md:2298`   | accepted | Now `:1626-1629` (includes the `store.clearAll()` call), `:919-922` (the `finally` block) and `:2295` (the Superseding heading)                                        |

## Finding check (Fable 5.2), round 1

Codex round 1 on `a17042c2`: 0 P0, 0 P1, 3 P2. Check: 2 valid, 1 partly, 0 invalid, 0 decision.

## Codex round 1

- R1-1 (P2, partly: nit): line 108 said a failed clear "still empties the store" at a late opening, though that `store.clearAll()` can fail. Accepted: it now "has its clear issued", and records can remain when it fails (A§4.10.1); Scope says the same.
- R1-2 (P2, valid): "after its call has answered" (lines 108 and 110) is not guaranteed, since the opening can resolve before the call's response is delivered. Accepted: line 108 says "without its call waiting for it", line 110 drops the clause, and the line 109 note above follows.
- R1-3 (P2, valid): line 110's supersede rule missed that after a chunk failure a per-cache removal deletes nothing. Accepted: the exception is appended (A§4.10.8; A§4.10.1). Line 107 has the same pre-existing omission; it is outside this step and left unchanged.
