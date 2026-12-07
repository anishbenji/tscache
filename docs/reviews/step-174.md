# Step 174 — Scope the reference live feed to its worker generation

Branch: `fix/174-reference-feed-generation-scope` · Reviewer: pending · Rounds: 0 · Status: awaiting round 1 · Verdict after triage: pending

## Scope

Finding E9 of the code walkthrough: the reference clients' live feed assumed one SharedWorker per origin. Its Web Lock and `BroadcastChannel` were both named `tscache-reference:feed:<cache id>`, and a tab on a SharedWorker skips the batches it hears, because the holder's put already reached the cache they share. Since N125 and N126, tabs of an old and a new deploy run two SharedWorkers. A new-deploy tab then queued behind the old tabs, skipped batches that had gone into the other worker, and showed no live bars until the old tabs closed.

- `reference/shared/src/live.ts`: `feedScope` builds a scope from the worker URL and the fetcher module; `liveFeed` takes an optional `scope` and adds it to the lock's and the channel's name. Without one the name is the old one.
- `reference/shared/src/session.ts`: `startSession` requires `worker` (the two values `open` passes to `createClient`), so a client that forgets it does not compile.
- `reference/vanilla`, `reference/react`, `reference/solid`: pass it. There is no Vue reference client.
- Documents: `reference/README.md`, `site/guides/live-feeds.md`, `site/how-it-works/live-feeds.md`, `CHANGELOG.md`, and the two sizes in `docs/INDEX.md` (`CHANGELOG.md` 64,646 bytes, `site/` 325,715 bytes).

Nothing under `packages/` changes.

## Design choices

- **The worker URL is resolved, the fetcher module is not.** The brief suggested resolving both. A browser finds a SharedWorker by its resolved URL and its name, and tscache puts the module into the name as the string it was given (N126, `generationKey` in `packages/tscache/src/client/hosting.ts`). Two spellings of one module therefore start two workers, a case E9 names; resolving them would give both one scope and keep the bug.
- **JSON as the encoding.** `JSON.stringify([url, module])` quotes both parts, so no two pairs give one string.
- **A worker URL that does not parse is kept as given.** `createClient` falls back to in-process for it, so `feedScope` must not throw and stop the page.
- **Every hosting mode is scoped.** Tabs on a dedicated worker or in-process still share one feed within a deploy, and fill their own caches from the channel.

## Remaining limits

Both are in `reference/README.md`, Limits.

- The worker's name also holds `LIB_VERSION`, which the package does not export. With an unhashed worker URL kept across a tscache upgrade and an unchanged fetcher URL, tabs of both versions share one scope but not one worker.
- While tabs of two deploys are open, the backend serves one feed for each.

Tabs still running a deploy from before this change use the unscoped name, which no scoped name equals, so the first deploy with it is fixed too.

## Tests

Written before the fix, in `reference/shared/test/live.test.ts` and the new `session.test.ts`. Before the fix all nine failed: the three `liveFeed` tests timed out waiting for the second generation's holder, the five `feedScope` tests had no function to call, and the session test also needed `feedScope`.

Mutants, each applied alone and then restored:

| Mutant                                                          | Failing tests                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `live.ts`: `const name = scope === undefined ? feed : feed;`    | the three `liveFeed` generation tests (E9's included) and the session test |
| `live.ts`: `const channel = new BroadcastChannel(feed);`        | "passes no batch to another generation's tabs"                             |
| `session.ts`: `scope` left out of the `liveFeed` call           | "asks for the live feed of its page's worker generation"                   |
| `live.ts`: the scope as `${url}:${module}` in place of the JSON | "never joins two pairs whose parts run together the same"                  |

Not tested in a browser: two deploys of a reference client side by side. `e2e/reference/clients.spec.ts` covers one deploy in several tabs.

## Sweep

- **Sibling call sites.** `liveFeed` has one caller, `startSession`, and that has three, all updated. The other cross-tab names in `reference/shared` stay per origin on purpose: the credential refresh lock and the stored tokens (`auth.ts`) and the stored feed choice (`feed.ts`) belong to the user, not to a worker.
- **Boundary inputs.** No fetcher, an empty module, an empty or unparsable worker URL, `URL` objects, quotes, backslashes and separators.
- **Cancel, close, re-entrancy.** The scope is computed once per session, so switching the feed releases and requests the same lock; the teardown is unchanged.
- **Refusal paths.** Unchanged, apart from the unparsable URL above.
- **Documents.** `docs/roadmap.md` still says "one tab per browser", inside a dated user decision, and is left as written.

## Verification

| Command                                                                            | Result                                                     |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `bunx vitest run reference/shared/test`                                            | 8 files, 58 tests passed                                   |
| `bun run build`, then `tsc` on each of `reference/react`, `solid` and `vanilla`    | exit 0                                                     |
| `bun run typecheck`, `bun run check`, `bun run knip`, `bun scripts/test-clocks.ts` | exit 0                                                     |
| `bun run docs:check`                                                               | exit 0; 250 anchors in 43 pages resolve, 12 diagrams parse |

The full `bun run ci` runs on the commit that adds this file; its result is in the step's report.

## Contract-test changes

None.

## Decision concerns

None.
