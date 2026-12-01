# Step 155 — checklist §12 after step 144 (user decisions 131 A and 156 A1)

Branch: `chore/155-checklist-persist-section` · Reviewer: Codex (gpt-6.2-sol) · Rounds: 1 · Status: settled · Verdict after triage: merge

## Scope

Step 144 (#188) merged user decisions 131 A and 156 A1 into A§4.10.6 (Stopping; Durability of removals) and the N59 amendment of 2026-11-25. Its pre-review noted that `docs/review-checklist.md` §12 still stated the rule from before 131 A, and that the checklist, a protected path, needed its own `chore/` step; the user agreed on 2026-11-26 (`docs/reviews/step-144.md`, Pre-review 1, note on §12). The director folded the rewording of the "Quota and failures" item into this step on 2026-11-28 (option A of "checklist §12 'Quota and failures' item after steps 144 and 159").

This step changes four items of §12 and nothing else in the checklist (two from the brief, two from pre-review 1), re-measures the checklist in `docs/INDEX.md`, and adds this file. No source, test or configuration file changes.

- Changelog: none (internal).
- Merge: by the user only. `docs/review-checklist.md` is a protected path; the before-and-after text below is for the user's approval at merge.

Each sentence was checked against `main` at `78fed13b`: A§4.10.1 (When calls wait for the disk; What can outlive a removal), A§4.10.6 (The writer; Durability of removals; Failures, Stopping; `clearAll`), A§4.10.8 (Lazy loading) and `docs/decisions/N59-persistence-failures.md`.

## Changes to `docs/review-checklist.md` §12

### "Every removal" item (line 107)

Step 144 changed the N58 rule in A§4.10.6 (Durability of removals): `durable(id)` resolves after a stop once "its cleanup, if it has one, or the clear standing in for it, has settled". The item named only the cleanup, so for a cache stopped while a `clearAll` was pending it allowed an answer at the stop, before the clear that settles the removal. The edit adds the clear; it makes the check stricter, not weaker.

Before:

> its call answers only when it is durable, or after the cache stopped and its cleanup, when one runs, settled; additions are written behind, relaxed.

After:

> its call answers only when it is durable, or after the cache stopped and its cleanup, when one runs, or the clear standing in for it, settled; additions are written behind, relaxed.

The rest of the item is unchanged.

### "Quota and failures" item (line 110)

The item said a stop runs its cleanup only "when a store is open", and that every load stop keeps its records until a later removal. Under 131 A and 156 A1, a stop of a cache holding a removal not yet durable queues the cleanup at the stop, opening an existing store when none is open, and the removal's call waits for it within one deadline after the stop; a load stop defers its cleanup only when no removal is pending; and no stop while a `clearAll` is pending runs a cleanup, since the clear settles the removal (A§4.10.6, Stopping; N59 amendment of 2026-11-25). The edit states those rules, keeps every exception the item had, and names the stop that still has no cleanup until step 153 (user decision 157 B), as A§4.10.6 does. After pre-review 1, the pending-`clearAll` exception names only a cache holding a removal not yet durable, the branch A§4.10.6 (Stopping) exempts, and the step 153 note is in the future tense (pre-review 1, PR1-2 and PR1-3). After Codex round 1, the removal's wait names the release by `supersede()` (R1-2), the deferred cleanup also covers a running cache stopped by a store that fails to open, and the no-cleanup stop excludes a stop whose cleanup is deferred (R1-1).

Before:

> A stop drops dirty state and, when a store is open, runs one strict cleanup deletion with no retry, except the stops of a failed `clearAll`, of caches opened after it and `'superseded'` stops, which run none. A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out) keeps its records until its first later removal, which runs that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A).

After:

> A stop drops dirty state and runs one strict cleanup deletion with no retry when a store is open (a load stop below excepted), or when the cache holds a removal not yet durable (item 9 above), opening an existing store when none is open; that removal's call waits for the cleanup, within one deadline after the stop (user decisions 131 A and 156 A1), unless the worker is superseded first, which abandons a cleanup queued or still opening its store, issues no delete and releases its waiters (A§4.10.6, Superseding). The stops of a failed `clearAll` and of caches opened after it, `'superseded'` stops, and a stop, while a `clearAll` is pending, of a cache holding a removal not yet durable run none (A§4.10.6, During the barrier); the pending clear stands in for that cleanup and settles the removal. A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out), or a running cache stopped by a store that fails to open (A§4.10.6, Open), with no removal pending keeps its records until its first later removal, which runs that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A). Any other stop with no store open, no removal pending and nothing deferred, such as a flush that reached its deadline while the opening hung, has no cleanup, and a later removal of the cache waits for nothing (step 153 will defer a cleanup for this stop and update this sentence, user decision 157 B).

The item's other sentences (quota rejections, retries, the three writes with their own rules, `navigator.storage.persist()`) are unchanged.

"Item 9 above" is the "Every removal" item, counted as the item at line 99 counts ("item 10 below" is the `clearAll` item).

### "Load time and deadlines" item (line 109)

The step first left this item unchanged after checking only its removal bound. Pre-review 1 (PR1-1) found its `cache()` bound stale: it said `cache()` answers within `timeoutMs`, the chunk's import included, but since the N46 amendment of 2026-11-21 (user decision 83, reading (i)) `timeoutMs` bounds the store's opening and its read, and the restore follows: one synchronous call in proportion to the stored points and, for a calendar cache in a zone, at most one budget of offset lookups, about 1.5 s (`docs/decisions/N46-persist-load-time.md`; A§4.10.1, When calls wait for the disk; A§4.10.6, Open). The import shares the load's deadline (A§4.10.8, Lazy loading). A reviewer holding the old text could report a correct `cache()` that answers at about 6.5 s as a defect. The removal bound in the same item (at most two writer deadlines, the import first bounded by its own `timeoutMs`) matches A§4.10.1 and is unchanged. Codex round 1 (R1-3) added the N46 amendment's last sentence: the bound is for one load taken alone, and a cache opened with others also waits for the loads that run before its own.

Before:

> `cache()` answers within `timeoutMs` (5 s), the chunk's import included.

After:

> the chunk's import, the store's opening and the read share one `timeoutMs` (5 s), and the restore follows, so `cache()` answers within `timeoutMs` plus the time of the stored points plus, for a calendar cache in a zone, at most one lookup budget (about 1.5 s; N46 amendment of 2026-11-21, N113) for one load taken alone: loads are serialised and restores are synchronous, so a cache opened with others also waits for the loads that run before its own.

### "`persist/` builds on" item (line 100)

Since step 135 `persist/` also imports `random-id`, a leaf with no DOM, worker or timer reference, for the default clear ids of `persist/clear-posts.ts` (A§4.10 intro, dependency rule, `docs/architecture.md:1794`; `packages/tscache/src/persist/clear-posts.ts:13`). The item did not list it, so a reviewer would report that import as a layering violation (pre-review 1, PR1-4).

Before:

> `persist/` builds on `engine/`, `grid`, `coverage`, `segment/` and `types`

After:

> `persist/` builds on `engine/`, `grid`, `coverage`, `segment/`, `random-id` and `types`

### The brief's wording for the no-store stop

The step's brief proposed saying that a stop during a pending opening with no removal pending keeps its records until its first later removal. That is user decision 157 B, which step 153 implements and which is not on `main`: A§4.10.6 (Stopping) says such a stop has no cleanup and a later removal waits for nothing. The item states `main`'s rule and names step 153, which will update this sentence when it lands; the sentence itself now says so (PR1-3). Step 153's brief must name `docs/review-checklist.md` line 110, or a `chore/` step must follow it (security lane 1, decision concerns).

## `docs/INDEX.md`

`wc -c docs/review-checklist.md`: 19,547 bytes on `main`, 20,195 bytes after the first commit, 20,552 bytes after the pre-review fixes, 20,970 bytes after the Codex round 1 fixes. The row now reads 21.0 KB (was 19.5 KB on `main`; 1 KB = 1,000 bytes).

## Pre-review 1, security lane 1 and Neon review

On head `bb230d1b`: pre-review 1 (Fable 5.2) had 0 P0, 0 P1, 1 P2 and 4 P3s, verdict merge after fixes; security lane 1 (Opus 5.5) had no security findings and one nit (S1.1, the same as PR1-5); the Neon advisory review had verdict merge, with the same nit. All five findings are fixed in one commit:

- **PR1-1 (P2): the "Load time and deadlines" item's `cache()` bound was stale.** This file called the item accurate after checking only the removal bound. Fixed in line 109 to `main`'s N46 amendment of 2026-11-21 (above).
- **PR1-2 (P3): "stops while a `clearAll` is pending run none" was broader than A§4.10.6 (Stopping).** Stopping exempts a pending clear only for a cache holding a removal not yet durable; a store-open stop during the barrier would still have a cleanup, though none exists on `main` (During the barrier). The exception now names that branch and cites During the barrier, so it cannot pass a future store-open stop without a cleanup.
- **PR1-3 (P3): the step 153 note read as present behaviour.** Now "(step 153 will defer a cleanup for this stop and update this sentence, user decision 157 B)".
- **PR1-4 (P3): line 100 omitted `random-id`.** Added (above). The other stale item the pre-review named, line 106's overlap examples without N140's two keys within one deploy, is only an incomplete example list and is left for the next checklist step.
- **PR1-5 / S1.1 (P3): wrong line for the item-counting convention.** "Line 97" is the §12 heading; the item that says "item 10 below" is at line 99. Fixed.

Security lane 1 also noted, as pre-existing and outside this diff, that the "Every removal" item does not mention the removal answered at once when `supersede()` drops a cleanup queued before it; the checklist is stricter than the code there, so it cannot pass a weakening. Its decision concern, that step 153 must edit line 110, is recorded above (The brief's wording for the no-store stop).

## Codex round 1

On head `59402f7c`: Codex (gpt-6.2-sol) had 3 P2 findings, verdict merge after fixes; the finding check (Fable 5.2) found 2 valid and 1 partly valid. Security lane 2 (Opus 5.5, `155-sec-2`) had no findings, and the Neon advisory review `155-neon-r1b` had verdict merge. All three findings are fixed in one commit.

| Finding                                                                                                                                                                                  | Severity | Triage                      | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1: a store that fails to open also stops running caches (A§4.10.6, Open), whose cleanup is deferred, but line 110's catch-all said such a cache's later removal waits for nothing     | P2       | Valid                       | Line 110: the deferred-cleanup sentence adds "or a running cache stopped by a store that fails to open (A§4.10.6, Open)", and the catch-all reads "no store open, no removal pending and nothing deferred", as A§4.10.6 (Stopping) does                                                                                                                                                                                                                                                                       |
| R1-2: `supersede()` abandons a cleanup queued or still opening its store and releases its waiters (A§4.10.6, Superseding), but line 110's new wait clause had no exception               | P2       | Partly valid: line 110 only | Line 110: "unless the worker is superseded first, which abandons a cleanup queued or still opening its store, issues no delete and releases its waiters (A§4.10.6, Superseding)". Line 107 is unchanged: that half was triaged before this round as pre-existing and stricter than the code (security lane 1, above), and its "when one runs" fits a dropped cleanup. The wait clause in line 110 is new in this step and states a wait the code does not keep after `supersede()`, so it needs the qualifier |
| R1-3: line 109's `cache()` bound omitted that loads are serialised, so a cache opened with others also waits for the loads before its own (`docs/decisions/N46-persist-load-time.md:11`) | P2       | Valid                       | Line 109: "for one load taken alone: loads are serialised and restores are synchronous, so a cache opened with others also waits for the loads that run before its own"                                                                                                                                                                                                                                                                                                                                       |
| `155-sec-2`: security lane 2                                                                                                                                                             | —        | 0 findings                  | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `155-neon-r1b`: Neon advisory review                                                                                                                                                     | —        | Verdict merge               | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Verification

On head `3d75e486` (`main` at `78fed13b` plus this step's commit), after `bun run build` (the site's type check reads the package's types from `dist/`):

- `bun run docs:check`: passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bun scripts/test-clocks.ts`: 247 files clean.
- `bunx biome check` and `bunx prettier --check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock: exit 0. Vitest 197 files and 4,102 tests passed (plus 2 files and 6 tests in the second run), Playwright 232 passed, and the bench smoke was `ok`.
- `git merge-tree --write-tree origin/main HEAD`: exit 0, no conflicts.

After the review fixes, on head `5c9eedc7` (`main` at `78fed13b` plus this step's three commits), after `bun run build`:

- `bun run docs:check`: passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bun scripts/test-clocks.ts`: 247 files clean.
- `bunx biome check` and `bunx prettier --check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock: exit 0. Vitest 197 files and 4,102 tests passed (plus 2 files and 6 tests in the second run), Playwright 232 passed, and the bench smoke was `ok`.
- `git merge-tree --write-tree origin/main HEAD`: exit 0, no conflicts.

After the Codex round 1 fixes, on head `8253be91` (`main` at `78fed13b` plus this step's four commits), after `bun run build`:

- `bun run docs:check`: passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bun scripts/test-clocks.ts`: 247 files clean.
- `bunx biome check` and `bunx prettier --check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock: exit 0. Vitest 197 files and 4,102 tests passed (plus 2 files and 6 tests in the second run), Playwright 232 passed, and the bench smoke was `ok`.
- `git merge-tree --write-tree origin/main HEAD`: exit 0, no conflicts.
