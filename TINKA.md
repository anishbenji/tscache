# Tinka in this project

This project's boards are in `design/boards`. **They are not committed:** this repository is public, and
the boards link to private files outside it, so `.gitignore` excludes the folder. Where the text below
says to commit `design/boards/`, do not. A fresh clone starts with no boards; that is expected.

**Run Tinka with Bun here.** Wherever the instructions below or the Tinka docs say `node`, use
`bun` instead, for example `bun tinka/app/cli.mjs start --config tinka/local/config.json`.

**Who uses boards.** Only an agent in conversation with the user, and the inbox only when the user asks
about board comments. Reviewers, headless sessions and delegated children leave Tinka alone; a code
review is never a reason to open the inbox (`AGENTS.md`, Tinka boards: limits).

## Install the pinned release

Use this in place of the install and update commands in Tinka's own text below. Plain
`tinka/setup.mjs` and `tinka/app/cli.mjs update` run whatever release is newest, checked only against a
checksum from that same release, so they would not notice a hijacked one. `tinka/pinned.sha256` names
the release this project uses and its checksum. From the project root, first keep
the local files out of git on every branch of this clone (`.gitignore` covers only branches that have it,
so switching to an older one would offer the boards to `git add`), then install:

```sh
exclude=$(git rev-parse --git-path info/exclude) && mkdir -p "$(dirname "$exclude")" &&
  for rule in /design/boards/ /tinka/app/ /tinka/local/ '/tinka/.app.*'; do
    grep -qxF "$rule" "$exclude" 2>/dev/null || printf '\n%s\n' "$rule" >> "$exclude"
  done
zip=$(awk '{print $2}' tinka/pinned.sha256) && v=${zip#tinka-} && d=$(mktemp -d) &&
  curl -fsSL -o "$d/$zip" "https://github.com/bladnman/tinka/releases/download/${v%.zip}/$zip" &&
  bun tinka/setup.mjs --zip "$d/$zip" --checksum tinka/pinned.sha256
```

To update Tinka, look at the new release first, then change `tinka/pinned.sha256` in a commit and run
the same commands. Leave the update policy at `notify`: `auto` would skip the pin.

<!-- tinka:start - managed by Tinka; changes between these markers are replaced -->
## Install or update Tinka

When `tinka/app/` is already present (for example, pre-installed in a new project
from a template without `tinka/local/`), start Tinka directly—first run creates
`tinka/local/config.json` and `design/boards/` automatically from
[tinka/project.json](tinka/project.json) without running `node tinka/setup.mjs`:

```sh
node tinka/app/cli.mjs start --config tinka/local/config.json
```

If `node` fails or prints nothing, use the full path of a v22+ one:
`find ~/.nvm /opt/homebrew/bin /usr/local/bin -path '*bin/node'`.

When `tinka/app/` is absent (such as a fresh Git clone where `tinka/app/` is
ignored), or to install or update Tinka from the project root with Node.js 22 or
newer, run:

```sh
node tinka/setup.mjs
node tinka/app/cli.mjs start --config tinka/local/config.json
```

`node tinka/setup.mjs` installs or updates Tinka to the latest release, verifies
its archive checksum, and prepares this machine's local config using relative
project paths from [tinka/project.json](tinka/project.json). Open the URL printed
by start. No global skill or registry is needed. For a local candidate build, pass
`--zip PATH --checksum PATH`.

`tinka/app/` and `tinka/local/` are not committed to Git. When `tinka/app/` is
absent on a new project with empty boards, that is normal and nothing was lost:
tell the user you are installing Tinka, not that it is missing. Say you are
restoring it only when the project clearly used Tinka before: its boards already
hold work (after cloning to another machine, say), or its app folder was removed.

## Open or return to this project's boards

From this project root, run this every time, even if an old URL still answers:

```sh
node tinka/app/cli.mjs start --config tinka/local/config.json
```

When `tinka/app/` is already present without `tinka/local/`, first run creates
`tinka/local/config.json` and `design/boards/` automatically from `tinka/project.json`.
Use the actual URL printed by start. A saved URL or port is not project identity:
another project may use it after this instance stops. When start says the address is
checked, no further check is needed; otherwise check that `URL/api/health` matches
this machine's canonical config path, boards root
and project label. Start reuses only this config's verified owned instance.
If it reports that the remembered port was occupied and selects a new URL, tell the
user the port changed, explain that something was using the old one, and share the
new URL. The chosen port is saved for next time. Never stop or reconfigure another
instance to free a port; a fixed-port collision needs a deliberate config choice.

If a Tinka command says it runs inside a sandbox, or that a sandbox refused something,
run the command it names outside the sandbox: ask for permission with the plain
question it gives, or ask the person to run it in their own terminal. Never answer with
a foreground `serve` in the sandbox; it stops when your command or turn ends.

Always give the person the address start printed, with any returned `linkPath` added.
If you could not check it from inside the sandbox, say so; never leave it out.
If Tinka still runs inside the sandbox, say that the address can stop working, and
give the command too.

Before working on boards, read the installed app's
[quick reference](tinka/app/docs/QUICKREF.md); it covers starting Tinka, boards,
items, status, previews, drawing tools, pictures and comments. Open the
[agent guide](tinka/app/docs/AGENT.md) or [protocol](tinka/app/docs/PROTOCOL.md)
only for the tasks its last section names, and a board's `AGENTS.md` only if it
has one. This project's boards are in `design/boards/`; resource-root paths are
relative to `design/boards/.tinka`.
If `tinka/app/` is not installed here yet, run `node tinka/setup.mjs` to install or restore it, or use the board's portable instructions.
Preserve earlier rounds, stable IDs, assets and notes. Record actual project
requirements, such as which board is the accepted style guide, in project guidance.

### Tinkas vs. Tinka tools

Real work (images, HTML prototypes, PDFs, videos, long docs, links) is an item:
`item.create`. Short words go straight on the board. To think something through with
the user, follow "Thinking together on a board" in the quick reference. To add to a
board, [KINDS.md](tinka/app/docs/KINDS.md) says where things go.

## Give the link

Whenever you mention something that is on a board, give its Tinka link: the `link`
from the call that made it, or
`node tinka/app/cli.mjs link FILE_OR_TITLE --config tinka/local/config.json`.
It opens the work full size, and leaving it lands on its place on the board. For a
board, or words drawn on one, give the board's link. In chat, write the link under the
picture: `[Pricing A](link)`. When you brief a helper, ask for the Tinka link of
everything it makes or changes. If the user may be on another device, send the picture
and say the link opens on this computer:

```sh
node tinka/app/cli.mjs item shot ITEM_ID --config tinka/local/config.json --out /absolute/shot.png
node tinka/app/cli.mjs board overview BOARD_ID --config tinka/local/config.json --out /absolute/board.png
```

`item shot` saves one item's own content (`--width 390` for a phone-sized page);
`board overview` saves a whole board. Both print the link first and need Tinka running.
If a tool returns `linkPath` and `startCommand` without a full `link`, the change
was saved but the server could not be verified. Run that command, verify the actual
URL it prints as above, then append the relative `linkPath` (or each `linkPaths`
entry). Share that verified full link; do not substitute an old saved URL.

## Comments for you

People leave comments for you on the boards. When the user mentions notes,
comments, feedback or a review, or pastes a "Send to agent" line, run:

```sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
```

Work each thread: read it, use its `refs` to find what it points at, make the change,
then reply with what changed and mark it addressed (or ask a question). Never resolve
a person's comment; they resolve it. The quick reference has the exact calls.
Before finishing any Tinka task, check the inbox once. For live
pickup, run `inbox --watch` in the background: it returns when a comment arrives.

## What travels with Git

Commit `TINKA.md`, the project's `AGENTS.md` Tinka section, `tinka/project.json`,
`tinka/setup.mjs`, `tinka/.gitignore`, and all of `design/boards/`, including disk
notes. Browser-only view preferences are local. `tinka/app/` and `tinka/local/`
are ignored: setup installs the app and recreates config, logs and process state.
A dot folder is not automatically ignored by Git; verify the actual staged files.

Run the normal start command whenever returning to boards, including when the server
is already running. Tinka checks once a day for newer releases and returns the
verified URL. Default `notify` announces each new release once in the UI and CLI.
To update a running or installed copy at any time, run
`node tinka/app/cli.mjs update --config tinka/local/config.json` (or
`node tinka/setup.mjs`), `update later` (24h), `update check`, `update status`, or
`update policy notify|auto|off` with the same config. Choose `auto` only with the
owner's explicit consent; it installs compatible same-major releases before a
stopped start and pauses for major updates. Preferences stay in ignored
`tinka/local/updates.json`.

Do not copy version numbers or checksums into this file:
`tinka/app/INSTALLATION.json` records the local installation.
<!-- tinka:end -->
