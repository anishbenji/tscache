# Step 191 — fewer tests for the repository's own scripts

Branch: `chore/191-trim-tool-tests` · Reviewer: GPT-6.2 Sol (high) · Rounds: 3 · Status: in review · Verdict after triage: pending

## Scope

- Removes tests of the repository's own tools: the push-email check, the changelog script, the two documentation checks, the demo's helpers and launcher, and one Vite flag of the examples. About 2,740 lines net.
- Only test files change. None of them is a contract test, and nothing the package ships is tested by them.
- The user approved the list on 2026-12-23, after the audit of all 244 test files (step 190 removes the rest of that list).
- Changelog: none; nothing a user of the package sees.

## Why

These scripts run on this repository's own files, by its own maintainers, and a failure stops a commit or a build with a message. The tests removed here are for inputs that nobody has written in those files, for helpers that exist only in the test file, or repeat another test of the same script. The ordinary cases, and the failures each script exists to catch, stay tested.

## What was removed

| File                                                         | Lines | Removed                                                                                                                                                                                           | Stays                                                                                                                                                                      |
| ------------------------------------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/check-push-email.test.ts`                           |   742 | Unusual but harmless encodings and names; the test file's own helpers (the package-runner pattern, the hook-dump reader, the guard of `runPreCommit`); pre-commit paths that `bun run ci` repeats | Every refusal of a private address in a commit, a pushed tag and a merged signed tag; replace refs; the large history of step 189; the approved list of hook commands      |
| `scripts/changelog.test.ts`                                  |   708 | All but one case each of heading shapes, setext headings, footnotes, link definitions and fences                                                                                                  | Tag forms, moving the entries, an empty or missing section, a version already present, each refusal that the release guide promises, a failing git-cliff, the atomic write |
| `site/scripts/check-doc-anchors.test.ts`                     |   362 | Which line a message names for include forms the site does not use; page counts in the success message; guards against a scanner the TypeScript compiler replaced                                 | Every kind of wrong anchor, and what declares a name                                                                                                                       |
| `site/scripts/check-mermaid.test.ts`                         |   323 | Shapes of a raw `<Mermaid>` tag, bare CR line endings, a caller that already has a window                                                                                                         | Broken diagrams, includes, dynamic routes, symbolic links, the run under Bun                                                                                               |
| `e2e/demo/launcher.spec.ts`                                  |   488 | The spec's test of its own clean-up, a test of other tests, and races between the recorder and another process at one moment                                                                      | A port in use (launcher and recorder), SIGTERM, a failed build, a recorder interrupted while it builds or records, or stopped while it converts                            |
| `e2e/examples/preview-lock.spec.ts`                          |   106 | The file: it guards one Vite flag, and without the flag the run stops with a message that names the cause                                                                                         | —                                                                                                                                                                          |
| `scripts/demo/lines.test.ts`, `scripts/demo/request.test.ts` |    13 | Two repeats and one notice inside another line                                                                                                                                                    | The rest                                                                                                                                                                   |

## How each repeat was shown

For each test removed as a repeat, the script was broken in the one place it guards: the removed test and the one that stays both failed, and both passed on the unbroken script. The two launcher claims ran on GitHub.

Six removals in `check-push-email.test.ts` were withdrawn: the guard in the file's `runPreCommit` fails first whatever is broken, so those breaks showed nothing. The approved list of hook commands was marked for removal as a second copy of `lefthook.yml`; it stays, because that guard uses it.

## Round 1 (`7e1e5221`): block

| #    | Sev | Finding                                                                                                                | Decision | Resolution                                                                                                                                                               |
| ---- | --- | ---------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1-1 | P0  | The branch holds the commits of step 189, which are not in `main`                                                      | accepted | It is stacked on step 189 (#225), as both change the same test file. Its pull request opens after #225 is merged; later rounds compare with step 189's last commit       |
| R1-2 | P1  | Nothing tests another process taking an app's port while the demo builds                                               | rejected | Needs another program to take one of these ports within the seconds of a build, on the machine of whoever records the demo. The cost is one `GET /` sent to that program |
| R1-3 | P1  | Nothing tests an app that exits while another app's readiness answer is held back                                      | rejected | Same tool, same one user: the launcher would print its address while it stops. The recording then fails, or is thrown away                                               |
| R1-4 | P1  | Nothing tests that the stopping notice is found right after a partial line                                             | accepted | The test is back, in `lines.test.ts`; an app that dies while it writes is ordinary                                                                                       |
| R1-5 | P1  | Nothing tests a stop at the moment the last conversion succeeds                                                        | rejected | The cost is a new set of the demo's media in the working tree, which `git restore` takes back. A stop during a conversion stays tested                                   |
| R1-6 | P1  | `docs/releasing.md` promises refusals that nothing tests: an empty task-list item, footnotes                           | accepted | One case for each thing that the document says is no entry, and for both forms of a footnote, in place of the dozens of shapes before                                    |
| R1-7 | P1  | `site/contributing.md` promises that `<component is="Mermaid">` inside `<ClientOnly>` is refused, and nothing tests it | accepted | One case in the table of hand-written tags                                                                                                                               |
| R1-8 | P2  | A preview command that loses `--bypass-lock` can go unnoticed                                                          | rejected | The preview that then fails names the lock and the flag, and starts again with the flag put back                                                                         |

## Round 2 (`908407d8`): merge after fixes

| #    | Sev | Finding                                                                                                                                                               | Decision | Resolution                                                                                                                                                                         |
| ---- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1 | P1  | Nothing tests that the recorder checks its ports before it builds                                                                                                     | accepted | Recording while `bun run demo` still runs is ordinary, and the builds would change what that demo serves. One test, with one app's port taken, is in place of the four before      |
| R2-2 | P1  | Nothing tests a stop at the moment the last conversion succeeds (R1-5 again), and `git restore` cannot bring back a recording that was not committed                  | rejected | True of `git restore`, but the recorder was started to replace these files, and what a stop in that moment leaves is the complete new set. A stop during a conversion stays tested |
| R2-3 | P1  | `docs/releasing.md` promises that a second formatted `Unreleased` heading, an underlined release heading and a bare carriage return are refused, and nothing tests it | accepted | One case for each. With each guard taken out of `changelog.ts`, only its own case fails                                                                                            |
| R2-4 | P3  | Nothing tests that a header with invalid UTF-8 is refused                                                                                                             | rejected | In the finding's example the address is an allowed noreply address, so letting the commit through publishes nothing private, which is what the check is for                        |

## Round 3 (`5d33d271`): merge after fixes

The commit ids of rounds 1 and 2 are from before the branch was moved onto the merged step 189.

| #    | Sev | Finding                                                                               | Decision | Resolution                                                                                                                                                                                   |
| ---- | --- | ------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1 | P1  | The new port test (R2-1) skips the builds, so it cannot show that none ran            | accepted | It now runs without `--reuse-builds`, with a stand-in for each build, and checks that none started                                                                                           |
| R3-2 | P1  | Nothing tests a conversion that succeeds after the stop (R1-5, R2-2)                  | accepted | Rejected twice for the cost of a test of its own. The test that stays now stops the last conversion instead of the first, and its stand-in for ffmpeg then succeeds, so one test covers both |
| R3-3 | P1  | Nothing tests a recorder interrupted while the demo builds                            | accepted | The builds take minutes, so Ctrl-C there is ordinary, and what it could leave running is a build of every app. The test is back                                                              |
| R3-4 | P1  | The underlined heading (R2-3) is tested on one line only; the guide's example has two | accepted | The case now uses the guide's shape                                                                                                                                                          |
| R3-5 | P1  | Nothing tests a version already present as `0&#46;2.0`                                | rejected | Nobody writes a full stop as an entity in a changelog, and this script writes the headings itself                                                                                            |
| R3-6 | P2  | Nothing tests the preview flag in the standard run (R1-8 again)                       | rejected | As in round 1: the preview that then fails names the lock and the flag                                                                                                                       |
| R3-7 | P2  | Nothing tests that an empty commit runs no check on unstaged files                    | rejected | The cost is a commit refused with the name of the file; nothing wrong gets in                                                                                                                |
| R3-8 | P3  | Nothing tests that a header with invalid UTF-8 is refused (R2-4 again)                | rejected | As in round 2: an allowed address publishes nothing private                                                                                                                                  |

## Decision concerns

None.
