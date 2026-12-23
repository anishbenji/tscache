# Step 191 — fewer tests for the repository's own scripts

Branch: `chore/191-trim-tool-tests` · Reviewer: GPT-6.2 Sol (high) · Rounds: 0 · Status: in review · Verdict after triage: pending

## Scope

- Removes tests of the repository's own tools: the push-email check, the changelog script, the two documentation checks, the demo's helpers and launcher, and one Vite flag of the examples. About 2,900 lines.
- Only test files change. None of them is a contract test, and nothing the package ships is tested by them.
- The user approved the list on 2026-12-23, after the audit of all 244 test files (step 190 removes the rest of that list).
- Changelog: none; nothing a user of the package sees.

## Why

These scripts run on this repository's own files, by its own maintainers, and a failure stops a commit or a build with a message. The tests removed here are for inputs that nobody has written in those files, for helpers that exist only in the test file, or repeat another test of the same script. The ordinary cases, and the failures each script exists to catch, stay tested.

## What was removed

| File                                                         | Lines | Removed                                                                                                                                                                                           | Stays                                                                                                                                                                 |
| ------------------------------------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/check-push-email.test.ts`                           |   742 | Unusual but harmless encodings and names; the test file's own helpers (the package-runner pattern, the hook-dump reader, the guard of `runPreCommit`); pre-commit paths that `bun run ci` repeats | Every refusal of a private address in a commit, a pushed tag and a merged signed tag; replace refs; the large history of step 189; the approved list of hook commands |
| `scripts/changelog.test.ts`                                  |   770 | Heading shapes, setext headings, footnotes, link definitions and fences that `CHANGELOG.md` does not use                                                                                          | Tag forms, moving the entries, an empty or missing section, a version already present, a failing git-cliff, the atomic write                                          |
| `site/scripts/check-doc-anchors.test.ts`                     |   362 | Which line a message names for include forms the site does not use; page counts in the success message; guards against a scanner the TypeScript compiler replaced                                 | Every kind of wrong anchor, and what declares a name                                                                                                                  |
| `site/scripts/check-mermaid.test.ts`                         |   327 | Shapes of a raw `<Mermaid>` tag, bare CR line endings, a caller that already has a window                                                                                                         | Broken diagrams, includes, dynamic routes, symbolic links, the run under Bun                                                                                          |
| `e2e/demo/launcher.spec.ts`                                  |   599 | The spec's test of its own clean-up, a test of other tests, and races between the recorder and another process at one moment                                                                      | A port in use, SIGTERM, a failed build, an interrupted recorder, a recorder stopped while it converts                                                                 |
| `e2e/examples/preview-lock.spec.ts`                          |   106 | The file: it guards one Vite flag, and without the flag the run stops with a message that names the cause                                                                                         | —                                                                                                                                                                     |
| `scripts/demo/lines.test.ts`, `scripts/demo/request.test.ts` |    21 | Two repeats and one notice inside another line                                                                                                                                                    | The rest                                                                                                                                                              |

## How each repeat was shown

For each test removed as a repeat, the script was broken in the one place it guards: the removed test and the one that stays both failed, and both passed on the unbroken script. The two launcher claims ran on GitHub.

Six removals in `check-push-email.test.ts` were withdrawn: the guard in the file's `runPreCommit` fails first whatever is broken, so those breaks showed nothing. The approved list of hook commands was marked for removal as a second copy of `lefthook.yml`; it stays, because that guard uses it.

## Decision concerns

None.
