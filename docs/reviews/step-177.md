# Step 177 — `decodeSnapshot` on unreadable input, and a clear-only loader that throws

Branch: `fix/177-decode-snapshot-and-clear-only` · Reviewer: Codex · Rounds: 0 · Status: awaiting round 1 · Verdict after triage: pending · Merge: by the user only (protected path: `packages/tscache/src/snapshot.ts`)

## Scope

Items A3 and D7 of the walkthrough's list of possible bugs.

### A3 — `decodeSnapshot` let errors other than `TscacheError` through

- **Contract:** architecture §2.8 says `decodeSnapshot` throws `TscacheError` for any input that is not an encoded snapshot.
- **Cause:** the shape checks read the input directly. `Array.isArray` and property reads throw a native `TypeError` on a revoked proxy, at the root or nested, and a getter can throw any error. Nothing caught them, so the caller got the original error, including a getter's text.
- **Fix** (`packages/tscache/src/snapshot.ts`): the checks moved unchanged into `decodeEnvelope`, and `decodeSnapshot` calls it in a `try`. A `TscacheError` is rethrown as it is, so every existing message is unchanged. Anything else becomes `invalid encoded snapshot: a value could not be read`. The original error is neither quoted nor kept as `cause`, for the reason step 146 gave: an app that logs the error would log its data.

### D7 — a loader that throws made the clear-only `clearAll` reject

- **Contract:** architecture §4.10.7 and §4.10.8: a failed import ends the disk clear, `clearAll` still answers, the clear is posted again at its settling, and a listener error of the memory clear is rethrown then.
- **Cause:** `clearAll` called `this.#load()` inside a `Promise` executor, after starting the import timer. A synchronous throw rejected that promise before the handlers for a failed import were attached. The timer stayed, the second post was skipped, and the loader's error replaced a listener error.
- **Fix** (`packages/tscache/src/persist/clear-only.ts`): the loader is called inside its own promise, so a throw becomes a rejection and takes the existing failed-import path. The loader is still called within the `clearAll` call.
- **Reach:** both hostings pass `() => import("../persist/lazy")`, and a native `import()` rejects rather than throws. The fix matters only where a build replaces `import()` with code that can throw; no such build was reproduced here.

`CHANGELOG.md` has one entry for each under `## [Unreleased]`, Fixed, and `docs/INDEX.md` its re-measured size. The architecture already states both contracts, so it is unchanged.

## Tests

Contract tests, written by Codex before the fix:

- `packages/tscache/test/persist-clear-only.test.ts`
  - `D7 resolves clearAll, posts at settlement, and clears the import timer when the loader throws synchronously`
  - `D7 preserves the cacheCleared listener error when the loader throws synchronously`
- `packages/tscache/test/snapshot-codec.test.ts`
  - `A3 throws TscacheError for a revoked non-callable proxy`
  - `A3 throws TscacheError for a revoked proxy in coverage`
  - `A3 throws TscacheError without exposing a throwing getter's message`

No other tests were added. Before the fix, these 5 of the 71 tests in the two files failed; with it, all 71 pass.

Mutants, each applied by hand, run against the two files and restored (71 pass again):

| Mutant                                               | Failing tests                                             |
| ---------------------------------------------------- | --------------------------------------------------------- |
| `clear-only.ts`: call `this.#load()` directly        | 2: both D7                                                |
| `clear-only.ts`: a failed import keeps its timer     | 2: the first D7 and the existing test for a failed import |
| `snapshot.ts`: rethrow the original error            | 3: all A3                                                 |
| `snapshot.ts`: do not rethrow a `TscacheError` as is | 10: the C07 message tests of step 146                     |
| `snapshot.ts`: put the original error in the message | 1: the A3 getter test                                     |

## Size

`bun run size`, before and after, brotli: `index` 6.56 → 6.57 kB (budget 6.81), `index (lazy)` 18.83 → 18.84 kB (19.05), `worker` 21.72 → 21.70 kB (22.08), `engine` 15.39 → 15.40 kB (15.64). The other entries are unchanged, and no budget was raised.

## Known limits

Both need a getter or proxy trap written to do this, so neither is handled:

- One that throws a `TscacheError` itself has that error passed on, with its text.
- One that throws a revoked proxy makes the `instanceof` check throw a native `TypeError`, which reaches the caller.

## Contract-test changes

None.

## Decision concerns

None.
