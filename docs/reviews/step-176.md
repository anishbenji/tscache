# Step 176 — Check the base and runtime versions of a reused CI stamp

Branch: `chore/176-ci-stamp-base-check` · Reviewer: Codex (`gpt-6.2-sol`) · Rounds: 0 · Status: awaiting round 1 · Verdict after triage: pending · Merge: by the user only (protected path: `scripts/codex-review.sh`)

## Scope

`scripts/ci.sh` records `head`, `base`, `exit`, `finished`, `node` and `bun` in `ci-verified-stamp`. Before this step, `scripts/check-ci-stamp.sh` (the pre-push skip) never read `base`, and `scripts/codex-review.sh --reuse-ci` read only `head` and `exit`.

`CI_BASE=HEAD bun run ci` on a step branch skips gitleaks and commitlint over the branch's commits, because the base equals `HEAD` (`run_static` in `scripts/ci.sh`). If the rest passes, it stamps `exit=0`. Both readers accepted that stamp, so the reviewer was told "PASS ... verified clean HEAD" although no commit on the branch had been scanned. `--reuse-ci` also accepted a stamp made under another Node or Bun version.

- `scripts/check-ci-stamp.sh` is now the only validator. It also checks `base`, and prints the reason for a rejection on stderr.
- `scripts/codex-review.sh --reuse-ci` calls it with `--any-exit` instead of parsing the stamp. A stamp it rejects still exits 79. A matching stamp of a failed run is still handed to the reviewer as FAIL; the pre-push check still requires `exit=0`.
- `scripts/ci.sh` and `lefthook.yml` are unchanged.
- Changelog: none (internal).

## How the base is checked

The stamp's `base` must be a full commit id, and `git merge-base --all <base> HEAD` must equal `git merge-base --all refs/heads/main HEAD`.

- **Merge bases, not the base itself:** `main` moving on does not change which commits the branch adds, so it does not invalidate a stamp.
- **`--all`:** with several merge bases, `git merge-base` prints only one, so a base that already contains a step commit could look equal to `main`.
- **Always the local `main`, never `$CI_BASE`:** a `CI_BASE` still exported from the narrower run would otherwise approve that run's stamp. Without a local `main` the stamp is rejected.
- **Equality:** a base older than the fork point is rejected too, although it scans more. The cost is one more run of the checks.

## Tests

The cases are in `scripts/review-watch.test.sh`, which `scripts/ci.sh` already runs. Its scratch branch is now one commit ahead of a local `main`, and its stamps have every line `ci.sh` writes, so each rejected stamp has one defect. No existing assertion changed. The `bun` and `codex` stand-ins now answer `-v`, and still exit 97 for anything else.

- **Before the fix:** 16 of the 54 cases failed, among them `base=HEAD` for both readers.
- **After the fix:** all 58 pass; a carriage return in `base` (both readers), the output of `--any-exit` and an unknown option were added after the fix.
- `scripts/check-push-email.test.ts`, which has its own `check-ci-stamp.sh` case, passes unchanged (137 tests).

Mutants of `scripts/check-ci-stamp.sh`, each restored afterwards:

| Mutant                                               | Failing cases                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| Drop `"$got" == "$want"` from the merge-base check   | `base` is `HEAD` (both readers); base sharing a step commit       |
| Drop `--all` from both `git merge-base` calls        | base sharing a step commit                                        |
| Replace the Node version comparison with a true test | Node version differs (both readers) and is missing (both readers) |

## Limits

- The stamp does not record `FALLOW_AUDIT_BASE`, so a run that narrows only Fallow's audit is not detected.
- The check catches a narrower run reused by accident. It does not authenticate the stamp; writing one by hand is forbidden by `AGENTS.md` (Process).

## Contract-test changes

None.

## Decision concerns

None.
