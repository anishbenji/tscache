# Step 193 — Tinka for local design boards

Branch: `chore/193-tinka` · Reviewer: GPT-6.2 Sol (high) · Rounds: 0 · Status: in review · Verdict after triage: pending

## Scope

- Installs [Tinka](https://github.com/bladnman/tinka) 1.26, a local canvas for design boards, at the user's request (2026-12-29). No product code changes.
- Git holds `TINKA.md`, `tinka/setup.mjs`, `tinka/project.json`, `tinka/.gitignore` and `tinka/pinned.sha256`. The app, this machine's config and the boards are ignored. The boards link to private files and this repository is public (user decision, 2026-12-29).
- `tinka/setup.mjs` is Tinka's own file, unchanged. Tinka rewrites it, and the marked blocks in `AGENTS.md` and `TINKA.md`, on its own updates, so a change belongs outside them.
- Biome and Fallow skip `tinka/` for that reason. Biome does not format `AGENTS.md`: Tinka compares its block there byte for byte on every start and would undo the formatting. Biome has no range suppression for Markdown.
- Changelog: none; nothing a user of the package sees.

## Security

An automated review of the first commit found that `tinka/setup.mjs` downloads and runs the newest release, checked only against a checksum from that same release. Accepted: `TINKA.md` now installs one pinned release against a checksum kept in this repository. Tested on a clean clone: the pinned release installs, and a changed checksum is refused before anything is unpacked. Limit: nothing stops a person from running plain `setup.mjs`. No CI job, hook or package script runs it.
