# 5: Changelog

Row 5 of the decision table in `docs/architecture.md` §7 (the open decisions of starter §9, user-confirmed 2026-06-11). The text below is that row, moved here unchanged in step 73. Decisions are locked (`AGENTS.md`); the architecture section lists every decision with a one-line summary.

## Resolution

git-cliff

## Amendment, 2026-11-30

Step 165, on the user's request of 2026-11-30; proposed here and approved by the user's merge of
this pull request: git-cliff stays the changelog tool, with a narrower role. The entries under
`## [Unreleased]` in `CHANGELOG.md` are written by hand, in plain language, by each pull request
that changes something a user can see, rather than derived from commit subjects (the user's
request). At a release, `bun run changelog --tag vX.Y.Z` (`scripts/changelog.ts`) has git-cliff
render only the `## [X.Y.Z] - YYYY-MM-DD` heading and moves the hand-written entries under it; that
git-cliff renders the heading only is the step's own proposal (`docs/reviews/step-165.md`,
Decisions taken, item 1). The rule is in `docs/releasing.md`, The changelog.
