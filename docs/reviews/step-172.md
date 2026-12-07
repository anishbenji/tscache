# Step 172 — Update packages flagged by `bun audit`

Branch: `chore/172-bun-audit-updates` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 1 · Status: round 1 findings fixed · Verdict after triage: pending

## Scope

This step updates the packages `bun audit` flags on `main` at `ab0dfc72`.

Owner approval (2026-12-07): update the five flagged packages (`cross-spawn`, `dompurify`, `katex`, `minimatch` and `qs`) on a dedicated chore step, and park anything that needs a new dependency, an `overrides` entry or a major version bump of a direct dependency. Under that rule:

- `6d1200f0` updates `cross-spawn` and `dompurify` within their declared ranges.
- `7c5aa218` clears the `katex` advisory by pruning the orphaned `vitepress-plugin-mermaid/mermaid@11.17.2` lockfile entries, which held `katex@0.16.47`. It edits no `package.json` and adds no override.
- The remaining six moderate advisories (`minimatch` and `qs`) are [parked](#parked-advisories). The director recorded them as decision `#185` in `~/code/tscache-reports/pending-user-decisions.md`, outside this repository.

Only `bun.lock` changes. No `package.json` changes, and `packages/tscache/package.json` still has no `dependencies` or `optionalDependencies` field, so nothing a user of the published package installs is affected.

- Changelog: none (internal).
- One-mutant check: N/A, dependency-only chore.

## What changed

| Package       | Before                                          | After   | How                                           | Commit     |
| ------------- | ----------------------------------------------- | ------- | --------------------------------------------- | ---------- |
| `cross-spawn` | 7.0.6                                           | 7.1.2   | `bun audit fix` (7.1.1), then round 1 (7.1.2) | `6d1200f0` |
| `dompurify`   | 3.4.17                                          | 3.5.0   | `bun audit fix`, inside `mermaid`'s `^3.4.17` | `6d1200f0` |
| `katex`       | 0.18.11 installed; 0.16.47 in the lockfile only | 0.18.11 | unused lockfile entries removed (below)       | `7c5aa218` |

Both updated versions were more than three days old on 2026-12-07, the age `.github/dependabot.yml` asks of a minor or patch release.

### The `katex` entry

The bump to Mermaid 12 (`28433416`) left a nested `mermaid@11.17.2` in `bun.lock` under `vitepress-plugin-mermaid`, whose peer range is `10 || 11`. The flagged `katex@0.16.47` was below it. `bun audit` reads the lockfile, so it reported a copy that is never installed: in `node_modules`, the plugin links to `mermaid@12.4.0`, which uses `katex@0.18.11`, outside the advisory's range.

`bun audit fix` and a plain `bun install` both keep the nested entries. They were removed by deleting the `vitepress-plugin-mermaid/…` lines in a scratch copy and running `bun install --lockfile-only`, which accepted the result and also dropped `fastdom`, `strictdom` and `uuid`, used only by Mermaid 11. The change is 18 deleted lines and no added line.

Clean installs of the scratch copies, with and without the entries, both reported 629 packages, and the listings of `node_modules/.bun` were identical.

The removal may not be permanent. As `docs/reviews/step-139.md` records, Dependabot's lockfile gained the nested `mermaid@11.17.2` entry because `vitepress-plugin-mermaid@2.0.17` declares the peer `mermaid` as `10 || 11`, which excludes 12. `bun install --frozen-lockfile` keeps the pruned lockfile as it is, but a later full re-resolution (for example by Dependabot or `bun update`) can add those entries and `katex@0.16.47` back, and the advisory with them, until the plugin accepts Mermaid 12.

## Audit before and after

| Package       | Before             | After      |
| ------------- | ------------------ | ---------- |
| `cross-spawn` | 1 critical, 2 high | none       |
| `dompurify`   | 1 high, 1 moderate | none       |
| `katex`       | 1 low              | none       |
| `minimatch`   | 2 moderate         | 2 moderate |
| `qs`          | 4 moderate         | 4 moderate |

The six fixed advisories:

- `cross-spawn` 7.0.6 → 7.1.2:
  - GHSA-ghv9-86vm-4v8m: critical, command injection through batch files on Windows, affects `>=7.0.0 <7.1.0`.
  - GHSA-m6qr-m48x-3xhh: high, argument injection on Windows, affects `>=7.0.4 <7.1.0`.
  - GHSA-w3gc-668g-rf8f: high, command injection on Windows, affects `>=7.0.0 <7.1.1`.
- `dompurify` 3.4.17 → 3.5.0:
  - GHSA-qm7q-q8h9-jg8q: moderate, affects `<3.4.18`.
  - GHSA-hrxw-jjj6-2g2j: high, affects `<3.5.0`.
- `katex` 0.16.47, the orphaned lockfile entry, removed (the installed copy is 0.18.11):
  - GHSA-238p-pmpm-9mq7: low, affects `>=0.11.0 <0.18.2`. It can return with the entry ([above](#the-katex-entry)).

Last line of `bun audit` (Bun 1.4.5), before: `12 vulnerabilities (1 critical, 3 high, 7 moderate, 1 low)`.

Output after:

```text
minimatch@10.2.6
  @stryker-mutator/core > minimatch
  workspace:@tscache/site > typedoc > minimatch
  moderate: minimatch has potential denial of service via globparts amplification (>=7.0.0 <11.0.1) - https://github.com/advisories/GHSA-g3hv-75wg-m249
  moderate: minimatch: minimatch.escape() output matches more or less than the literal input (>=7.4.0 <=11.0.7) - https://github.com/advisories/GHSA-c859-jr93-m5j4

qs@6.15.1
  @stryker-mutator/core > typed-rest-client > qs
  moderate: qs array-limit bypass via bracket-key comma parsing (>=6.14.2 <=6.15.3) - https://github.com/advisories/GHSA-x5fp-wj9c-mxmx
  moderate: qs: Denial of Service via Attacker Controlled isBuffer (>=2.2.5 <6.16.0) - https://github.com/advisories/GHSA-4mjr-xmp4-gh2g
  moderate: qs has a remotely triggerable DoS: qs.stringify crashes with TypeError on null/undefined entries in comma-format arrays when encodeValuesOnly is set (>=6.11.1 <=6.15.1) - https://github.com/advisories/GHSA-q8mj-m7cp-5q26
  moderate: qs : qs.stringify with arrayFormat 'comma' throws an uncaught TypeError on array elements carrying a non-callable own toString (DoS) (>=6.7.0 <=6.16.0) - https://github.com/advisories/GHSA-6pq8-jhm2-2vcw

6 vulnerabilities (6 moderate)
```

## Parked advisories

All six need an `overrides` entry today. `@stryker-mutator/core` 10.1.1 and `typedoc` 0.28.20 are already npm's `latest`, so no update of a direct dependency, major or not, fixes them.

| Package and advisories                                                                          | Chain                                                                                       | Why it is blocked                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minimatch` 10.2.6: GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4                                    | `@stryker-mutator/core` 10.1.1 (`~10.2.4`); `@tscache/site` > `typedoc` 0.28.20 (`^10.2.5`) | Fixed from 11.0.1 (`GHSA-g3hv-75wg-m249`) and 11.0.8 (`GHSA-c859-jr93-m5j4`) respectively; both require 11.x, a major version outside both ranges; 10.2.6 is the last 10.x release |
| `qs` 6.15.1: GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g, GHSA-q8mj-m7cp-5q26, GHSA-6pq8-jhm2-2vcw | `@stryker-mutator/core` 10.1.1 > `typed-rest-client` 2.3.1 (`~2.3.0`) > `qs`                | `typed-rest-client` 2.3.1, the last 2.3.x, pins `qs` to exactly 6.15.1; 3.1.3 accepts `^6.16.1`, but Stryker does not accept 3.x                                                   |

Exposure, from reading the installed code:

- `minimatch`: Stryker and TypeDoc build matchers from glob patterns in this repository's own configuration. No pattern comes from an untrusted source.
- `qs`: `typed-rest-client` is imported by Stryker's `init` command and its dashboard reporter. This repository does not enable that reporter, and no CI job or hook runs Stryker (`stryker.config.json`).

Recommendation: wait for upstream releases. An override would force `minimatch` 11 on two tools that have not declared support for it.

## Verification

Each commit was checked on its own, after `bun run build` and `bun run --cwd site api`:

| Commit     | `bun run typecheck` | `bunx knip` |
| ---------- | ------------------- | ----------- |
| `6d1200f0` | exit 0              | exit 0      |
| `7c5aa218` | exit 0              | exit 0      |

On `7c5aa218`:

- `bun install --frozen-lockfile`: exit 0, no changes.
- `bun run ci`, through the heavy-job lock: exit 0. Vitest: 205 files and 4355 tests passed. Playwright: 238 passed. The run includes the Mermaid diagram check (`docs:check`) and the site build (`docs:build`), which use the updated `dompurify`.
- `scripts/check-ci-stamp.sh`: exit 0 for `7c5aa218`.
- `bunx git-cliff --version`, whose launcher uses `execa` and so `cross-spawn`: `git-cliff 2.14.2`, exit 0.

Not verified: a Stryker run (`bun run mutation`), which also uses `cross-spawn` through `execa`; and anything on Windows, the only platform the three `cross-spawn` advisories (listed [above](#audit-before-and-after)) affect.

## Pre-review (Claude), not the gate

- Pre-review 1 (Claude Fable 5.2), head `7d8e7844`: 0 P0, 0 P1, 2 P2 and 2 nits, all in this file and all fixed in the commit that adds this section:
  - P2: the owner's approval was not traceable. Scope now cites it, with its date and rule.
  - P2: the `katex` section did not say that the pruned entries can return. It now does, with a reference to step 139.
  - Nit: the fixed advisories were not listed by ID.
  - Nit: the `minimatch` row gave 11.0.8 as the fix for both advisories; one is fixed from 11.0.1.

## Security lane (Claude), run 1

- Claude Opus 5.5, head `7d8e7844`: `Verdict: no findings`. The report is in the director's reports folder, `reviews/step-172/security-1.md`.
- The lane could not compare the two new `sha512` integrity hashes with the registry. The director did: the `bun.lock` values match `npm view cross-spawn@7.1.1 dist.integrity` and `npm view dompurify@3.5.0 dist.integrity` verbatim. The 7.1.2 hash that replaced 7.1.1 in round 1 also matches the registry.

## Neon lanes C and D, not the gate

- Gemini 4 Neon, head `7d8e7844`: `No findings (merge)`.

## Round 1 (Codex, gpt-6.2-sol)

Head `1ac86298`: 0 P0, 1 P1 (regraded PARTLY, P2, by Claude Fable 5.2 in check 1), 1 P2. Both are fixed in the commit that adds this section.

- R1-1 (P1, regraded P2): `cross-spawn` 7.1.1 runs a Windows batch file found on `PATH` by its quoted name, so `%~dp0` is the wrong directory. `bun.lock` now has 7.1.2 (published 2026-11-29), whose only code change fixes this. No workflow here runs on Windows. With 7.1.2, `bun install --frozen-lockfile` and `bunx git-cliff --version` exit 0, and `bun audit` reports the same six advisories.
- R1-2 (P2): the fixed advisories lacked their lower bounds. They now match what `bun audit` prints on `ab0dfc72`; the two `dompurify` ranges have none and were already exact.

## Contract-test changes

None.

## Decision concerns

None raised by a reviewer yet. For the owner: whether to keep waiting on the six [parked advisories](#parked-advisories) or approve an `overrides` entry (decision `#185`).
