# Step 177 — `decodeSnapshot` on unreadable input, and a clear-only loader that throws

Branch: `fix/177-decode-snapshot-and-clear-only` · Reviewer: Codex · Rounds: 2 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected path: `packages/tscache/src/snapshot.ts`)

## Scope

Items A3 and D7 of the walkthrough's list of possible bugs.

### A3 — `decodeSnapshot` let errors other than `TscacheError` through

- **Contract:** architecture §2.8 says `decodeSnapshot` throws `TscacheError` for any input that is not an encoded snapshot.
- **Cause:** the shape checks read the input directly. `Array.isArray` and property reads throw a native `TypeError` on a revoked proxy, at the root or nested, and a getter can throw any error. Nothing caught them, so the caller got the original error, including a getter's text.
- **Fix** (`packages/tscache/src/snapshot.ts`): the checks moved unchanged into `decodeEnvelope`, and `decodeSnapshot` calls it in a `try`. An error made by the module's own `fail` is rethrown as it is, so every existing message is unchanged. It is recognised by identity, in the module-private `WeakSet` `ownErrors`, and not by `instanceof`: that check runs a thrown proxy's `getPrototypeOf` trap, throws on a revoked proxy, and accepts a `TscacheError` the input made. Since round 1, the catch takes the error out of `ownErrors` as it rethrows it, so an error that has left its call is treated like any other. Anything else becomes `invalid encoded snapshot: a value could not be read`. The original error is neither quoted nor kept as `cause`, for the reason step 146 gave: an app that logs the error would log its data.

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

Before the fix, these 5 of the 71 tests in the two files failed; with it, all 71 passed.

Implementer tests, added after the pre-review passes (`177-neon-r1`, `177-pre-r1`, `177-sec-1`) and before round 1, in `snapshot-codec.test.ts`: `A3 replaces $name thrown by a getter with the fixed message and no cause`, for 5 thrown values: an `Error`, a revoked proxy, a proxy whose `getPrototypeOf` trap throws, a `TscacheError` of the input's own, and an object with `TscacheError`'s prototype. With the earlier `instanceof` check the last 4 failed; with `ownErrors`, all 76 tests in the two files passed.

Added with the round 1 fix, in the same file: `A3 replaces the error of a nested decodeSnapshot call, changed and rethrown by a getter, after $name`, for an inner call that ends in a failed check and one that ends in the fallback (an unreadable value). The getter puts a secret in the inner error's `message` and `cause` and throws it again. Before the fix both failed; with it, all 78 tests in the two files pass.

Mutants, each applied by hand, run against the two files and restored (78 pass again). The `snapshot.ts` ones were run again on the round 1 fix; the `clear-only.ts` ones were not, as that file has not changed since.

| Mutant                                                   | Failing tests                                              |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| `clear-only.ts`: call `this.#load()` directly            | 2: both D7                                                 |
| `clear-only.ts`: a failed import keeps its timer         | 2: the first D7 and the existing test for a failed import  |
| `snapshot.ts`: rethrow the original error                | 10: all A3                                                 |
| `snapshot.ts`: do not rethrow the module's own errors    | 10: the C07 message tests of step 146                      |
| `snapshot.ts`: `fail` does not add to `ownErrors`        | 10: the same C07 tests                                     |
| `snapshot.ts`: `instanceof TscacheError` for `ownErrors` | 6: the A3 implementer tests except the `Error` one         |
| `snapshot.ts`: put the original error in the message     | 8: the A3 contract getter test and the 7 implementer tests |
| `snapshot.ts`: keep the original error as `cause`        | 7: the A3 implementer tests                                |
| `snapshot.ts`: `ownErrors.has` for `ownErrors.delete`    | 1: the nested call that ends in a failed check             |
| `snapshot.ts`: make the fallback error with `fail`       | 1: the nested call that ends in the fallback               |

## Size

`bun run size`, before and after, brotli: `index` 6.56 → 6.58 kB (budget 6.81), `index (lazy)` 18.83 → 18.84 kB (19.05), `worker` 21.72 → 21.70 kB (22.08), `engine` 15.39 → 15.45 kB (15.64; 15.47 before the round 1 fix). The other entries are unchanged, and no budget was raised.

## Round 1 — reviewer verdict: merge after fixes

Head `723201df`: 0 P0, 1 P1, 0 P2, 0 nits.

| #    | Sev | Finding                                                                                          | Decision | Resolution                                                                                                           |
| ---- | --- | ------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | `decodeSnapshot` passes on an error from another call, with the text or `cause` a getter gave it | accepted | fixed in this commit: the catch uses `ownErrors.delete(error)`, and the fallback error is no longer made with `fail` |

`delete` alone left half of it open: `fail` also made the fallback error, which left the inner call still in `ownErrors`. This file had listed the finding as a known limit; that section is removed.

## Round 2 triage

Head `0b41d9cb`: Codex verified that R1-1 is fixed and had 0 code findings. It flagged only the merge conflict with `main` (`a24de127`) in `CHANGELOG.md` and `docs/INDEX.md`, resolved in the commit that merges `main`: the changelog keeps the entries of both sides, and the index has the re-measured sizes.

## Contract-test changes

None.

## Decision concerns

None.
