# Step 176 — Check the base and runtime versions of a reused CI stamp

Branch: `chore/176-ci-stamp-base-check` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 1 · Status: settled [p2-settled] · Verdict after triage: merge · Merge: by the user only (protected path: `scripts/codex-review.sh`)

## Scope

`scripts/ci.sh` records `head`, `base`, `exit`, `finished`, `node` and `bun` in `ci-verified-stamp`. Before this step, `scripts/check-ci-stamp.sh` (the pre-push skip) never read `base`, and `scripts/codex-review.sh --reuse-ci` read only `head` and `exit`.

`CI_BASE=HEAD bun run ci` on a step branch skips gitleaks and commitlint over the branch's commits, because the base equals `HEAD` (`run_static` in `scripts/ci.sh`). If the rest passes, it stamps `exit=0`. Both readers accepted that stamp, so the reviewer was told "PASS ... verified clean HEAD" although no commit on the branch had been scanned. `--reuse-ci` also accepted a stamp made under another Node or Bun version.

- `scripts/check-ci-stamp.sh` is now the only validator. It also checks `base`, and prints the reason for a rejection on stderr.
- `scripts/codex-review.sh --reuse-ci` calls it with `--any-exit` instead of parsing the stamp. A stamp it rejects still exits 79. A matching stamp of a failed run is still handed to the reviewer as FAIL; the pre-push check still requires `exit=0`.
- `scripts/ci.sh` resolves `CI_BASE` once, before the checks (R1-1). `lefthook.yml` is unchanged.
- Changelog: none (internal).

## How the base is checked

The stamp's `base` must be a full commit id, and `git merge-base --all <base> HEAD` must equal `git merge-base --all refs/heads/main HEAD`.

- **Merge bases, not the base itself:** local `main` advancing on commits unrelated to the branch does not invalidate a stamp; if a stale local `main` later catches up to a newer fork point, CI re-runs once.
- **`--all`:** with several merge bases, `git merge-base` prints only one, so a base that already contains a step commit could look equal to `main`.
- **Always the local `main`, never `$CI_BASE`:** a `CI_BASE` still exported from the narrower run would otherwise approve that run's stamp. Without a local `main` the stamp is rejected.
- **Equality:** a base older than the fork point is rejected too, although it scans more. The cost is one more run of the checks.

## Tests

The cases are in `scripts/review-watch.test.sh`, which `scripts/ci.sh` already runs. Its scratch branch is now one commit ahead of a local `main` that has two commits, and its stamps have every line `ci.sh` writes, so each rejected stamp has one defect. No existing assertion changed. The `bun` and `codex` stand-ins now answer `-v`, and still exit 97 for anything else.

- **Before the fix:** 16 of the 54 cases failed, among them `base=HEAD` for both readers.
- **After the fix:** all 58 pass; a carriage return in `base` (both readers), the output of `--any-exit` and an unknown option were added after the fix.
- **After the pre-review and security lane:** all 66 pass. Added for both readers: a base older than the fork point (`main~1`), a known commit unrelated to `HEAD`, and `exit=00`. Added for `check-ci-stamp.sh`: a base mismatch names `CI_BASE`, and a missing local `main` is reported as such. Against the scripts at `96ea95d0`, three of the eight fail: `exit=00` with `--reuse-ci`, and the two messages. The other five pass there; they cover behaviour that had no test.
- `scripts/check-push-email.test.ts`, which has its own `check-ci-stamp.sh` case, passes unchanged (137 tests).

Mutants of `scripts/check-ci-stamp.sh`, each run on a copy with the 66 cases:

| Mutant                                                 | Failing cases                                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Accept a merge base that is only an ancestor of `main` | base older than the fork point, `main~1` (both readers)                                                                           |
| Drop `"$got" == "$want"` from the merge-base check     | `base` is `HEAD` (both readers); base older than the fork point (both readers); the `CI_BASE` message; base sharing a step commit |
| Drop `--all` from both `git merge-base` calls          | base sharing a step commit                                                                                                        |
| Accept a base for which `git merge-base` fails         | base is an unknown commit (both readers); base unrelated to `HEAD` (both readers)                                                 |
| Restore the exit pattern `^[0-9]+$`                    | `exit=00` with `--reuse-ci` (the pre-push check compares with `"0"` and still rejects it)                                         |
| Replace the Node version comparison with a true test   | Node version differs (both readers) and is missing (both readers)                                                                 |

## Limits

- The stamp does not record `FALLOW_AUDIT_BASE`, so a run that narrows only Fallow's audit is not detected.
- The check catches a narrower run reused by accident. It does not authenticate the stamp; writing one by hand is forbidden by `AGENTS.md` (Process).

## Pre-review (Claude), not the gate

- Pre-review 1 (Claude Fable 5.2), head `96ea95d0`: 0 P0, 1 P1, 1 P2 and 4 nits, all fixed in the commit that adds this section:
  - PR1-1 (P1): no case used a base older than the fork point or a commit unrelated to `HEAD`, so a check that accepts any ancestor passed. Both are now in the case table.
  - PR1-2 (P2): a stamp made while the local `main` was stale is rejected once `main` catches up, which contradicted this file. The equality rule stays, so that a stale or unrelated base fails closed; the text under "How the base is checked" is corrected.
  - PR1-3 (nit): a base mismatch now names `CI_BASE`, and a missing local `main` has its own message.
  - PR1-4 (nit): `exit` must be written as `ci.sh` writes it, with no leading zero and at most three digits, and `codex-review.sh` compares it as a string.
  - PR1-5 (nit): the `check-ci-stamp.sh` call in the case loop no longer inherits the case table as stdin.
  - PR1-6 (nit): the test that needs `--all` relied on a committer date in 2030. The dates are now pinned in the past, with the reason.

## Security lane (Claude), run 1

- Claude Opus 5.5, head `96ea95d0`: 0 P0, 0 P1, 1 P2 and 1 nit. The report is in the director's reports folder, `reviews/step-176/security-1.md`.
  - S1.1 (P2): `--reuse-ci` now relies on `scripts/check-ci-stamp.sh`, which is not a protected path, so a later step could weaken it without touching one. The lane proposed adding it to `path-checks.md`, which the user owns. The director added it to `Notify extra paths:` in `director-state.md`: a merged change to it is reported to the user, but it does not block auto-merge.
  - S1.2 (nit): the two readers disagreed on `exit=00`. Fixed with PR1-4.

## Neon lanes C and D, not the gate

- Gemini 4 Neon, head `96ea95d0`: `No findings (merge)`.

## Round 1 triage

- Head `99cf5844`. Codex: 0 P0, 3 P1, verdict merge after fixes. Check: 0 valid, 3 partly (P2, P3, P2). Settled on round 1 (`[p2-settled]`).
  - R1-1 (Codex P1; check partly, P2: it needs a narrowed `CI_BASE` whose ref a concurrent actor moves mid-run, scoped out under Limits): fixed. `scripts/ci.sh` resolves `CI_BASE` once; gitleaks, commitlint and the stamp use that commit, and an unknown base fails.
  - R1-2 (Codex P1; check partly, P3: it needs a concurrent actor moving `HEAD` during the check, scoped out under Limits): fixed. `--any-exit` prints the exit code and the verified head, and `codex-review.sh` reports that head.
  - R1-3 (Codex P1; check partly, P2: a mutant-coverage gap, not untested behaviour): fixed. A criss-cross case with `main` at the sibling merge fails if `--all` is dropped from the `main` side only (67 cases).

## Contract-test changes

None.

## Decision concerns

None.
