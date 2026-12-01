# Step 155 — checklist §12 after step 144 (user decisions 131 A and 156 A1)

Branch: `chore/155-checklist-persist-section` · Reviewer: none yet (the director schedules the review) · Rounds: 0 · Status: implemented · Verdict after triage: pending

## Scope

Step 144 (#188) merged user decisions 131 A and 156 A1 into A§4.10.6 (Stopping; Durability of removals) and the N59 amendment of 2026-11-25. Its pre-review noted that `docs/review-checklist.md` §12 still stated the rule from before 131 A, and that the checklist, a protected path, needed its own `chore/` step; the user agreed on 2026-11-26 (`docs/reviews/step-144.md`, Pre-review 1, note on §12). The director folded the rewording of the "Quota and failures" item into this step on 2026-11-28 (option A of "checklist §12 'Quota and failures' item after steps 144 and 159").

This step changes two items of §12 and nothing else in the checklist, re-measures the checklist in `docs/INDEX.md`, and adds this file. No source, test or configuration file changes.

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

The item said a stop runs its cleanup only "when a store is open", and that every load stop keeps its records until a later removal. Under 131 A and 156 A1, a stop of a cache holding a removal not yet durable queues the cleanup at the stop, opening an existing store when none is open, and the removal's call waits for it within one deadline after the stop; a load stop defers its cleanup only when no removal is pending; and no stop while a `clearAll` is pending runs a cleanup, since the clear settles the removal (A§4.10.6, Stopping; N59 amendment of 2026-11-25). The edit states those rules, keeps every exception the item had, and names the stop that still has no cleanup until step 153 (user decision 157 B), as A§4.10.6 does.

Before:

> A stop drops dirty state and, when a store is open, runs one strict cleanup deletion with no retry, except the stops of a failed `clearAll`, of caches opened after it and `'superseded'` stops, which run none. A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out) keeps its records until its first later removal, which runs that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A).

After:

> A stop drops dirty state and runs one strict cleanup deletion with no retry when a store is open (a load stop below excepted), or when the cache holds a removal not yet durable (item 9 above), opening an existing store when none is open; that removal's call waits for the cleanup, within one deadline after the stop (user decisions 131 A and 156 A1). The stops of a failed `clearAll` and of caches opened after it, `'superseded'` stops, and stops while a `clearAll` is pending run none; a pending clear stands in for the cleanup and settles the removal. A cache stopped by its load (the load's deadline, a rejected read, a store that fails to open, a persistence chunk that fails to import or times out) with no removal pending keeps its records until its first later removal, which runs that strict cleanup, opening an existing store when none is open; the removal's call, and every removal of the cache until the cleanup settles, waits for it, and a load stop with no later removal deletes nothing (user decisions 95 and 113 A). Any other stop with no store open and no removal pending, such as a flush that reached its deadline while the opening hung, has no cleanup, and a later removal of the cache waits for nothing (user decision 157 B defers that cleanup in step 153).

The item's other sentences (quota rejections, retries, the three writes with their own rules, `navigator.storage.persist()`) are unchanged.

"Item 9 above" is the "Every removal" item, counted as the item at line 97 counts ("item 10 below" is the `clearAll` item).

### Checked and left unchanged: "Load time and deadlines" item (line 109)

It says a removal's call waits at most two writer deadlines, and that a removal on a cache whose open waits for the persistence chunk first waits for the import, itself bounded by `timeoutMs`. That is the bound step 144 wrote into A§4.10.1 ("at most about 10 s, or up to about 15 s when it also waited for the persistence code to load") and the 14,999 ms its security lane measured. The item states the bound in deadlines, not seconds, so nothing in it is inaccurate.

### The brief's wording for the no-store stop

The step's brief proposed saying that a stop during a pending opening with no removal pending keeps its records until its first later removal. That is user decision 157 B, which step 153 implements and which is not on `main`: A§4.10.6 (Stopping) says such a stop has no cleanup and a later removal waits for nothing. The item states `main`'s rule and names step 153; step 153 updates this sentence when it lands.

## `docs/INDEX.md`

`wc -c docs/review-checklist.md`: 19,547 bytes before, 20,195 bytes after. The row now reads 20.2 KB (was 19.5 KB; 1 KB = 1,000 bytes).

## Verification

On head `3d75e486` (`main` at `78fed13b` plus this step's commit), after `bun run build` (the site's type check reads the package's types from `dist/`):

- `bun run docs:check`: passes (249 anchors in 42 pages resolve; 12 mermaid diagrams parse).
- `bun scripts/test-clocks.ts`: 247 files clean.
- `bunx biome check` and `bunx prettier --check` on the three changed files: no findings. `git diff --check`: clean.
- `bun run ci`, through the heavy-job lock: exit 0. Vitest 197 files and 4,102 tests passed (plus 2 files and 6 tests in the second run), Playwright 232 passed, and the bench smoke was `ok`.
- `git merge-tree --write-tree origin/main HEAD`: exit 0, no conflicts.
