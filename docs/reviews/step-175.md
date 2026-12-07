# Step 175 — Export `HostingError` from the main entry

Branch: `fix/175-export-hosting-error` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 1 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected paths: `packages/tscache/src/entries/index.ts`, `docs/architecture.md`)

## Scope

`createClient` rejects with a `HostingError` when the fallback chain reaches the in-process hosting and its chunk cannot be loaded (`openInProcess` in `packages/tscache/src/client/hosting.ts`, rethrown by `connect` in `packages/tscache/src/client/client.ts`). The main entry did not export the class, so an application could only catch `TscacheError` or compare `error.name`. The user asked for this fix (item C5 of the walkthrough's list of possible bugs).

- `packages/tscache/src/entries/index.ts`: re-exports `HostingError` from `client/hosting.ts`. The class stays there: `errors.ts` is shared with the `./fetcher`, `./engine` and `./worker` entries, and none of them throws it.
- `packages/tscache/src/client/hosting.ts`: the class's TSDoc now says when a caller sees the error, since the API reference shows it. No behaviour changes.
- `docs/architecture.md` §2.6, `site/usage/errors.md`, `site/usage/client.md`, `site/guides/workers.md`, `site/how-it-works/startup.md` and the `connect` snippet in `site/snippets/errors.ts` name the class.
- `CHANGELOG.md`: one entry under `## [Unreleased]`, Added. `docs/INDEX.md`: three sizes re-measured.

`HostingError` was the only class extending `TscacheError` under `packages/tscache/src` that the main entry did not export. It is raised only in the page, so it needs no entry in the wire's error table (`packages/tscache/src/rpc/protocol.ts`).

## Tests

- `packages/tscache/test/client-lazy-hosting.test.ts`: two new cases, the in-process pin and an exhausted chain. Each takes `createClient` and the classes from `src/entries/index.ts`, fails the chunk load, and checks `instanceof HostingError`, `instanceof TscacheError` and `name`.
- `packages/tscache/test/errors.test.ts`: imports `HostingError` from the main entry instead of `client/hosting.ts`, and includes it in the subclass check. The comment that called it "Not exported" is removed.

Before the export, 4 of the 26 tests in the two files failed; with it, all 26 pass. Mutant: removing `export { HostingError } from "../client/hosting";` (`packages/tscache/src/entries/index.ts:13`) fails the same 4 tests; restored, 26 pass.

## Size

`bun run size`, without and with the export: `index` 6.55 kB → 6.56 kB brotli (budget 6.81 kB). Every other entry is unchanged and within budget.

## Contract-test changes

None removed or weakened. `errors.test.ts` changed as described under Tests.

## Internal settle (not the gate), head `b34210fd`

- **Pre-review (Claude Fable 5.2):** 0 P0, 0 P1, 2 nits, both fixed with round 1: the changelog entry left out `mode: 'in-process'` (the same as R1-2), and `site/how-it-works/startup.md` said "for example", although a failed chunk load is the only cause.
- **Security lane (Claude Opus 5.5):** no findings. **Gemini 4 Neon:** no findings.

## Round 1 — reviewer verdict: merge after fixes

Head `b34210fd`: 0 P0, 0 P1, 2 P2. Finding check (Claude Fable 5.2): 1 valid, 1 partly.

| #    | Sev | Finding                                                                     | Decision              | Resolution                                                                                   |
| ---- | --- | --------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| R1-1 | P2  | The TSDoc says each step is reported, but none is if `createClient` rejects | accepted, partly (P3) | fixed in this commit: `modeFallback` is reported once `createClient` resolves (`hosting.ts`) |
| R1-2 | P2  | The changelog entry leaves out the `mode: 'in-process'` pin                 | accepted              | fixed in this commit: the entry names both ways to reach the in-process hosting              |

## Decision concerns

None.
