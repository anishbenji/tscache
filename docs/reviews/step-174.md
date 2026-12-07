# Step 174 — Scope the reference live feed to its worker generation

Branch: `fix/174-reference-feed-generation-scope` · Reviewer: Codex (gpt-6.2-sol) · Rounds: 3 · Status: settled [p2-settled] after Codex round 3 (0 P0, 0 valid P1) · Verdict after triage: merge

## Scope

Finding E9 of the code walkthrough: the reference clients' live feed assumed one SharedWorker per origin. Its Web Lock and `BroadcastChannel` were both named `tscache-reference:feed:<cache id>`, and a tab on a SharedWorker skips the batches it hears, because the holder's put already reached the cache they share. Since N125 and N126, tabs of an old and a new deploy run two SharedWorkers. A new-deploy tab then queued behind the old tabs, skipped batches that had gone into the other worker, and showed no live bars until the old tabs closed.

- `reference/shared/src/live.ts`: `feedScope` builds a scope from the worker URL and the fetcher module; `liveFeed` requires a `scope` and adds it to the lock's and the channel's name.
- `reference/shared/src/session.ts`: `startSession` requires `worker` (the two values `open` passes to `createClient`), so a client that forgets it does not compile. It computes the scope before it opens a client or adds a listener.
- `reference/vanilla`, `reference/react`, `reference/solid`: pass it. There is no Vue reference client.
- Documents: `reference/README.md`, `site/guides/live-feeds.md`, `site/how-it-works/live-feeds.md`, `CHANGELOG.md`, and the two sizes in `docs/INDEX.md` (`CHANGELOG.md` 65,037 bytes, `site/` 326,134 bytes).

Nothing under `packages/` changes.

## Design choices

- **The worker URL is resolved, the fetcher module is not.** The brief suggested resolving both. A browser finds a SharedWorker by its resolved URL and its name, and tscache puts the module into the name as the string it was given (N126, `generationKey` in `packages/tscache/src/client/hosting.ts`). Two spellings of one module therefore start two workers, a case E9 names; resolving them would give both one scope and keep the bug.
- **JSON as the encoding.** `JSON.stringify([url, module])` quotes both parts, so no two pairs give one string.
- **A worker URL that does not parse is kept as given.** `createClient` falls back to in-process for it, so `feedScope` must not throw and stop the page.
- **A missing or empty worker URL is not resolved.** An in-process client needs none. Resolved, the empty string is the page's own URL, query included, so `/?feed=ws` and `/?chart=uplot` would get two scopes.
- **Every hosting mode is scoped.** Tabs on a dedicated worker or in-process still share one feed within a deploy, and fill their own caches from the channel.

## Remaining limits

All are in `reference/README.md`, Limits.

- The worker's name also holds `LIB_VERSION`, which the package does not export. With an unhashed worker URL kept across a tscache upgrade and an unchanged fetcher URL, tabs of both versions share one scope but not one worker.
- While tabs of two feed scopes are open, the backend serves one feed for each.
- Tabs still running a deploy from before this change use the unscoped name, which no scoped name equals. The first deploy with it is therefore fixed only when the rollout starts a new worker. An app-code-only rollout joins the running worker, and until the old tabs close, the old and the new holder both put into its cache (R1-1).
- `feedScope` with an explicit `base`, or outside a DOM, encodes the worker URL's query as UTF-8, whatever the document's encoding (R1-2). `startSession` passes no `base`.

## Tests

Written before the fix, in `reference/shared/test/live.test.ts` and the new `session.test.ts`. Before the fix all nine failed: the three `liveFeed` tests timed out waiting for the second generation's holder, the five `feedScope` tests had no function to call, and the session test also needed `feedScope`.

Mutants of `8313dd66`, each applied alone and then restored:

| Mutant                                                          | Failing tests                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `live.ts`: `const name = scope === undefined ? feed : feed;`    | the three `liveFeed` generation tests (E9's included) and the session test |
| `live.ts`: `const channel = new BroadcastChannel(feed);`        | "passes no batch to another generation's tabs"                             |
| `session.ts`: `scope` left out of the `liveFeed` call           | "asks for the live feed of its page's worker generation"                   |
| `live.ts`: the scope as `${url}:${module}` in place of the JSON | "never joins two pairs whose parts run together the same"                  |

The pre-review fixes added two unit tests, an exact assertion in a third, and one browser test. Their mutants, applied and restored the same way:

| Mutant                                                             | Failing tests                                                                                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `live.ts`: the empty worker URL resolved like any other            | "is one scope for every page without a worker URL"                                                             |
| `live.ts`: `url = ""` in the `catch`                               | "keeps a worker URL that does not parse as given"                                                              |
| `session.ts`: the scope computed just before `startFeed`           | "leaves no client or listener behind when it cannot tell its scope"                                            |
| `live.ts`: the scope left out of the lock's and the channel's name | the browser test, on all three clients: one feed lock held where two are expected, the new deploy's tab queued |

**Two deploys in a browser.** `e2e/reference/clients.spec.ts`, "a tab of another deploy gets live bars while the first deploy's tab is open (step 174)", runs on each client. Both tabs are pages of one `BrowserContext`. For the second one only, Playwright adds a query to the fetcher URL in the built script, as a deploy that changed the fetcher would change that URL; no production code knows of the test. The test checks that the second tab fetched its own history (a worker of its own), that two feed locks are held, the first tab's among them, that the backend serves two streams, and that both tabs keep drawing. It varies the fetcher URL, not the worker URL: with a query on the worker's URL, the chunk the worker loads lazily would import the worker's script a second time. Scopes that differ in the worker URL are covered by the `feedScope` unit tests.

## Sweep

- **Sibling call sites.** `liveFeed` has one caller, `startSession`, and that has three, all updated. The other cross-tab names in `reference/shared` stay per origin on purpose: the credential refresh lock and the stored tokens (`auth.ts`) and the stored feed choice (`feed.ts`) belong to the user, not to a worker.
- **Boundary inputs.** No fetcher, an empty module, an empty or unparsable worker URL, `URL` objects, quotes, backslashes and separators.
- **Cancel, close, re-entrancy.** The scope is computed once per session, so switching the feed releases and requests the same lock; the teardown is unchanged.
- **Refusal paths.** Unchanged, apart from the unparsable URL above.
- **Documents.** `docs/roadmap.md` still says "one tab per browser", inside a dated user decision, and is left as written.

## Verification

| Command                                                                            | Result                                                     |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `bunx vitest run reference/shared/test`                                            | 8 files, 60 tests passed                                   |
| `bun run build`, then `tsc` on each of `reference/react`, `solid` and `vanilla`    | exit 0                                                     |
| `bun run typecheck`, `bun run check`, `bun run knip`, `bun scripts/test-clocks.ts` | exit 0                                                     |
| `bun run docs:check`                                                               | exit 0; 250 anchors in 43 pages resolve, 12 diagrams parse |

After the pre-review fixes, with `E2E_EXAMPLES` naming the three reference clients: `bunx playwright test e2e/reference --project=examples` passed 72 tests, and the new test passed 15 of 15 with `--repeat-each 5 --workers 1`. The build, `docs:check` and per-client `tsc` rows are from `8313dd66`; the full `bun run ci` repeats them on the branch's head, and its result is in the step's report.

## Pre-review (Claude), not the gate

- **Pre-review 1 (Claude Fable 5.2), head `8313dd66`:** 0 P0, 1 P1, 3 P2, all four fixed:
  - PR1-1 P1 (no multi-tab browser test of two generations side by side): added, see Two deploys in a browser.
  - PR1-2 P2 (`scope` was optional on `liveFeed`, so a copy of `live.ts` could leave it out and keep E9): required, and the unscoped name is gone. The three older `liveFeed` tests pass one, and `CHANGELOG.md` tells direct callers to.
  - PR1-3 P2 (an empty worker URL resolved to the page's URL, so in-process tabs with different queries got different scopes; a throw in `feedScope` would have left a connected client and its listeners): `workerUrl` is optional, missing or empty stays unresolved, and `startSession` computes the scope first.
  - PR1-4 P2 (the unparsable-URL test compared a value with itself): it asserts the exact scope.
- **Neon lanes C and D, head `8313dd66`:** no findings (merge).

## Security lane (Claude), run 1

run 1, head 8313dd66: P0 0, P1 0, P2 0

Claude Opus 5.5, `Verdict: no findings`. The raw output is kept locally, in the director's `reviews/step-174/security-1.md`. It read `8313dd66`, before the fixes above.

## Round 1 (Codex, gpt-6.2-sol)

Head `4fe1bc0d`: 0 P0, 2 P1, 1 P2. Verdict: merge after fixes.

**Finding check 1 (Claude Fable 5.2)**, the director's `reviews/step-174/check-1.md`: 2 valid, 1 partly, 0 invalid, 0 decision. It read the code and ran nothing.

Miss classes follow `review-settle.md` §3: the lane that should have caught the finding, and why.

| #    | Sev | Finding                                                       | Check       | Resolution                                                                                                                                                                                                                                                                                                                         | Miss class                                                                                                                                    | Commit                 |
| ---- | --- | ------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| R1-1 | P1  | The first scoped rollout can start two feeds into one worker  | valid       | Documented, no code change: `CHANGELOG.md` and `reference/README.md` (Limits) ask to ship the switch together with a new worker, and Remaining limits above no longer says the first deploy is always fixed                                                                                                                        | Lane D lens gap: the claim "the first deploy with it is fixed too" was not checked against an app-code-only deploy (`site/guides/workers.md`) | `48d7f8ed`             |
| R1-2 | P1  | Worker URL normalization can merge feeds for separate workers | partly (P3) | `feedScope` resolves the worker URL through an anchor element, which applies the document's encoding, unless it is given a `base` or there is no DOM. Its TSDoc and `reference/README.md` state the UTF-8 case                                                                                                                     | Lane C context gap: the diff was read without `constructorUrl` in `hosting.ts`, which records the document encoding (step 158)                | `6edcda5a`             |
| R1-3 | P2  | The live-feed guide omits the fixed-URL upgrade case          | valid       | `site/guides/live-feeds.md` says the worker's name includes the tscache version, and to put the version in a fixed worker URL's query. It and `site/how-it-works/live-feeds.md` now speak of a deploy that starts a new worker; the same wording is corrected in `CHANGELOG.md`, `reference/README.md` and the header of `live.ts` | Lane D context gap: the limit was in `reference/README.md`, and the guide was not compared with it                                            | `48d7f8ed`, `6edcda5a` |

**Why R1-1 has no bridge to the old lock.** Scoped holders could also queue on the unscoped lock, so that an old tab and a new one never both hold a feed. Every generation would then wait on that one lock, and a new worker's tabs would get no live bars until the old tabs closed, which is E9 again. A page cannot tell whether an old tab is on its own worker or on another, so it cannot take the old lock only where that is right.

**Test for R1-2**, as of `6edcda5a`; round 2 replaced its fake anchor (R2-2). "tells apart the workers of two document encodings" (`reference/shared/test/live.test.ts`) stubs `document.createElement` with an anchor whose `href` is encoded as `%E9`, then as `%C3%A9`. It expects each scope to hold its anchor's URL, and an explicit `base` to give `%C3%A9` whatever the anchor says. It does not run a browser in a second encoding. It failed before the fix, and again with one mutant of `6edcda5a`, the anchor branch bypassed (`if (false && typeof page?.createElement === "function")`): expected `build=%E9`, received `build=%C3%A9`, 1 failed and 60 passed. Restored, `bunx vitest run reference/shared/test` passed 8 files, 61 tests.

## Round 2 (Codex, gpt-6.2-sol)

Head `95146bfa`: 0 P0, 2 P1, 1 P2. Verdict: merge after fixes.

**Finding check 2 (Claude Fable 5.2)**, the director's `reviews/step-174/check-2.md`: 2 valid, 1 partly, 0 invalid, 0 decision. It read the code and ran nothing.

The lanes above read `8313dd66`. The anchor, its test and the walkthrough sentence of R2-3 came later, with the round 1 fixes, so each miss class names the lane whose lens covers the finding.

| #    | Sev | Finding                                                                 | Check       | Resolution                                                                                                                                                                                                                                                                                                                   | Miss class                                                                                                                                                                 | Commit     |
| ---- | --- | ----------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| R2-1 | P1  | Relative worker URLs can merge feeds across SVG pages                   | partly (P2) | `feedScope` makes the anchor with `createElementNS` in the XHTML namespace, as `constructorUrl` in `hosting.ts` does. Without `createElementNS`, or with a `base`, it still uses `new URL`. Partly, because the three reference clients are HTML pages: the case needs a copy of `feedScope` in an SVG or other XML document | Lane C context gap, the same as R1-2: the fix took the anchor from `constructorUrl` but not its namespace, which the comment there explains                                | `13dc4c3c` |
| R2-2 | P1  | The tests miss a worker-URL-only regression on the browser path         | valid       | The fake anchor resolves the URL assigned to it against the document's base and re-encodes the query. A new test takes two worker URLs and one fetcher module through the document path                                                                                                                                      | Lane A lens gap: the fake returned a fixed URL, so the test could not fail when the assignment was removed. Round 1's mutant bypassed the whole branch and did not show it | `13dc4c3c` |
| R2-3 | P2  | The live-feed walkthrough still overstates version-only rollout support | valid       | `site/how-it-works/live-feeds.md` ties the separate election to a changed worker URL or fetcher module. It says a tscache-only upgrade at a fixed worker URL changes neither, and links to the guide's "Many tabs, one feed"                                                                                                 | Lane D context gap, the same as R1-3: the round 1 fix put the limit in the guide, and the walkthrough was not compared with it                                             | `f55255ca` |

**Tests for R2-1 and R2-2**, all in `reference/shared/test/live.test.ts`. The fake is an XML document: `createElement` makes a plain element that echoes its `href`, and only `createElementNS` with the XHTML namespace makes an anchor that resolves. Before the fix, three tests failed against it (3 failed, 14 passed in that file):

- "tells apart the workers of two document encodings" (R1-2's test, on the new fake);
- "tells two worker URLs apart in a page" (`/w1.js` and `/w2.js`, one fetcher module, no `base`);
- "resolves a relative worker URL against an XML document's base" (`worker.js` under `/a/` and `/b/`).

One mutant of `13dc4c3c`: `anchor.href = url;` (`reference/shared/src/live.ts:111`) deleted. The same three tests failed, each with an empty URL in the scope (`["","/f.js"]`): 3 failed and 60 passed. Restored, `bunx vitest run reference/shared/test` passed 8 files, 63 tests. No browser test runs an SVG document.

**Convergence check** (`docs/workflow.md`, Review loop, step 7). Resolving the worker URL drew findings in rounds 1 and 2. The anchor is now made exactly as `constructorUrl` makes it, the form step 158's review arrived at, in place of a variant of it. The version-only upgrade also drew findings in both rounds (R1-3, R2-3), in documents only. The guide, the walkthrough, `reference/README.md` and the `feedScope` comment now all state that limit.

## Round 3 triage

Codex on `f2633c56`: 0 P0, 0 valid P1 after the check. Wording only, no runtime change. Settled (`[p2-settled]`).

- R3-1 (P1, partly, P3), a Trusted Types policy can rewrite the worker URL: limit documented in `live.ts` and `reference/README.md`.
- R3-2 (P1, invalid), a relative worker URL can change mid-open: changing `<base>` in a running page is not a rollout. The R3-1 sentence says the scope is resolved when the session starts.
- R3-3 (P2, partly, P3), a holder promised for every new worker: all four places now tie it to the feed scope.
- R3-4 (P2, valid, P3), a version query can load a Vite worker twice: the guide and the README now say path, or query where no chunk imports the worker file.

## Contract-test changes

None.

## Decision concerns

None.
