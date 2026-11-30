# 5: Changelog

Row 5 of the decision table in `docs/architecture.md` §7 (the open decisions of starter §9, user-confirmed 2026-06-11). The text below is that row, moved here unchanged in step 73. Decisions are locked (`AGENTS.md`); the architecture section lists every decision with a one-line summary.

## Resolution

git-cliff

## Amendment, 2026-11-30

User decision of 2026-11-30 (step 165), for the user's approval at merge: git-cliff stays the
changelog tool, with a narrower role. The entries under `## [Unreleased]` in `CHANGELOG.md` are
written by hand, in plain language, by each pull request that changes something a user can see,
rather than derived from commit subjects. At a release, `bun run changelog --tag vX.Y.Z`
(`scripts/changelog.ts`) has git-cliff render only the `## [X.Y.Z] - YYYY-MM-DD` heading and moves
the hand-written entries under it. The rule is in `docs/releasing.md`, The changelog.
