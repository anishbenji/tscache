# Step 193 — Tinka for local design boards

Branch: `chore/193-tinka` · Reviewer: GPT-6.2 Sol (high) · Rounds: 5 · Status: settled · Verdict after triage: merge

## Scope

- Installs [Tinka](https://github.com/bladnman/tinka) 1.26, a local canvas for design boards, at the user's request (2026-12-29). No product code changes.
- Git holds `TINKA.md`, `tinka/setup.mjs`, `tinka/project.json`, `tinka/.gitignore`, `tinka/pinned.sha256` and `scripts/install-tinka.sh` with its test. The app, this machine's config and the boards are ignored. The boards link to private files and this repository is public (user decision, 2026-12-29).
- `tinka/setup.mjs` is Tinka's own file, unchanged. Tinka rewrites it, and the marked blocks in `AGENTS.md` and `TINKA.md`, on its own updates, so a change belongs outside them.
- Biome and Fallow skip `tinka/` for that reason. Biome does not format `AGENTS.md`: Tinka compares its block there byte for byte on every start and would undo the formatting. Biome has no range suppression for Markdown.
- Changelog: none; nothing a user of the package sees.

## Security

An automated review of the first commit found that `tinka/setup.mjs` downloads and runs the newest release, checked only against a checksum from that same release. Accepted: `scripts/install-tinka.sh` installs one pinned release against a checksum kept in this repository. Tested on a clean clone: the pinned release installs, and a changed checksum is refused before anything is unpacked. Limit: nothing stops a person from running plain `setup.mjs`. No CI job, hook or package script runs it.

## Round 1 (`83283964`) — reviewer verdict: merge after fixes

| #    | Sev | Finding                                                | Decision | Resolution                                                                                                                                                                                                                                                                   |
| ---- | --- | ------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | P1  | Routine code reviews can trigger unrelated board edits | accepted | Confirmed by reading: the marked block of `TINKA.md` runs the inbox when "a review" is mentioned, and the one in `AGENTS.md` asks every agent to use boards unprompted. Fixed in 2fc4197a: limits above both blocks keep reviewers, headless sessions and children off Tinka |

## Round 2 (`634841b1`) — reviewer verdict: merge after fixes

R1-1 is confirmed fixed.

| #    | Sev | Finding                                                      | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | --- | ------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1  | A symlink can put private boards outside the Git ignore rule | rejected | Needs a person to replace `design/boards` with a symlink into a tracked folder by hand, which is choosing to track the boards. Checked: no code in `tinka/setup.mjs` or the installed app creates a symlink; the repository tracks none; `design` and `design/boards` are real directories; setup creates the folder with `mkdir` at the path in `tinka/project.json`, which the ignore rule covers; `git add -A -n` stages no board file |

## Round 3 (`8f7d75a5`) — reviewer verdict: merge after fixes

R1-1 is confirmed fixed, and the rejection of R2-1 stands.

| #    | Sev | Finding                                                                         | Decision | Resolution                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | --- | ------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P1  | Switching to an older branch exposes private boards and local config to staging | accepted | Reproduced in a clone: on `a935487b`, `git add -A -n` listed a board, the app and the local config. Fixed in 92eefbbd: the install steps in `TINKA.md` write the rules to the clone's own `info/exclude`, which holds on every branch and in every worktree. The same test, after an install and a reinstall in Bash and in zsh, now lists nothing; it also caught the `tinka/.app.*` backups, beyond the finding |

**Convergence.** R2-1 and R3-1 both concern how the boards stay out of git, so the approach changed instead of the rule being patched: the protection belongs to the clone, not to a branch. `.gitignore` stays for a clone where the install steps have not run yet.

## Round 4 (`e1918782`) — reviewer verdict: merge after fixes

R1-1 is confirmed fixed, and the rejection of R2-1 stands.

| #    | Sev | Finding                                                           | Decision | Resolution                                                                                                                                                                                                                                                                                                              |
| ---- | --- | ----------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4-1 | P1  | Tinka installation continues if Git cannot save the privacy rules | accepted | Realistic: a sandbox can make `.git` read-only. Fixed in f506632e: `scripts/install-tinka.sh` replaces the pasted steps and stops at the first failure. Its test fails when `set -e` is removed. In a clean clone the real install and a reinstall work, and a wrong checksum or a read-only exclude file leaves no app |

**Convergence.** The third finding in a row on the install steps, so the steps were redesigned, not patched: a tested script instead of commands to paste.

## Round 5 (`28bc5018`) — reviewer verdict: merge

R1-1, R3-1 and R4-1 are confirmed fixed, and the rejection of R2-1 stands. No P0 or P1: settled.

| #    | Sev | Finding                                                           | Decision | Resolution                                                                  |
| ---- | --- | ----------------------------------------------------------------- | -------- | --------------------------------------------------------------------------- |
| R5-1 | P3  | Installer test fails when the temporary directory contains spaces | accepted | Fixed in fab6595e; the test passes with `TMPDIR` set to a path with a space |

## Contract-test changes

None.

## Decision concerns

None.
