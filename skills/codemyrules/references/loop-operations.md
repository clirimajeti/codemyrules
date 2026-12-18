# The feedback loop: undo records, report, files and maintenance

## Undo records

When a command changes the content of a file, the shell guard keeps an undo record in `.git/codemyrules/`.
The record holds the content of each changed file before and after the command, as git objects.
When the command discards uncommitted changes (`git checkout .`, `git reset --hard`, `git stash`, `git clean`, `rm`), the user gets a notice with the record id and the restore command.
In Claude Code, pi, Gemini CLI and Codex, the notice goes to the user directly.
In opencode and GitHub Copilot CLI, the hook cannot show text to the user, so the notice goes to the agent, and the agent must tell the user.
The agent is told not to run restore itself.
`codemyrules restore` brings the content back (see [Restore](#restore)).
The undo record has these limits:
- Files that git ignores are not in a record, except the codemyrules setup and the protected files.
- Credential files are never read, so they are never in a record.
- The record keeps file content, not the staging area: content that was only staged and that the command discarded is not in it.
- A record is kept for 24 hours.
- Git removes the objects of a record after its grace period of about two weeks; an explicit `git gc --prune=now` removes them at once.
  Restore then shows "content gone".
- With line-ending conversion (`core.autocrlf`, `eol` in `.gitattributes`), a clean file can count as uncommitted.
  Then you can get a notice for a file that git still holds.
  Restore stays safe: it writes back the bytes that were on disk.
## Weekly summary

`codemyrules report [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]` shows the last 7 days (or the window given) next to the window of the same length before it: findings, the top 5 rules, the turns sent back and how many the retry fixed, and the changes the guard stopped, by kind.
With a baseline it adds the numbers since the baseline and the advice; "never fired" there looks at the last 30 days, or since the baseline when that is younger.
`measure report` is the same command.

At session start, at most once in 7 days and only after a week with something in the log, the loop shows the user one line, for example:

```
codemyrules this week: 14 findings (last week 22), 8 of 9 sent-back turns fixed, top rule no-new-options-api, 2 rules never fired since 2026-11-10. Details: codemyrules report
```

It goes to the user only, never into the agent's context: a `SessionStart` hook with a `systemMessage` in Claude Code and Gemini CLI, a notice at startup in pi (only with a UI).
opencode and Copilot CLI have no way to show a hook message to the user alone, and Codex is not wired up for it yet, so they get no line; `codemyrules report` works there too.
Any error means no line, and `"weeklySummary": false` in `loop.json` turns it off.

## Files

Everything lives in the project, private to the user who installed it:

| Path | What |
|---|---|
| `.claude/codemyrules/pkg/` | the pinned copy of the `codemyrules` npm package the hooks run (`codemyrules hook guard\|shell\|edited\|turn\|start`): their shared code and `secret-patterns.json`, the credential files they never touch |
| `.claude/codemyrules/pin.json` | the pinned version and the sha256 of the copy |
| `.claude/codemyrules/loop.json` | the linters per tier, the protected paths, and `"weeklySummary": false` to turn the weekly line off |
| `.claude/codemyrules/failures.log` | one JSON line per blocking finding: time, event (`edit` or `turn`), rule, file, line; and one per other event: `retry-pass` or `retry-fail` with the number of findings sent back, and `ask` with the kind of change the guard stopped (`suppression`, `settings`, `protected`, `shell`, `error`), never the message |
| `.claude/codemyrules/weekly.json` | when the weekly summary line was last shown |
| `.claude/codemyrules/baseline.json` | doc tokens, rules and open hits when the loop was installed |
| `.claude/codemyrules/turn-*.txt`, `turn-*.base`, `turn-*.retry`, `hash-cache.json` | runtime state: the files edited this turn, the commit the turn started from, the mark that the turn was sent back, and the hashes the shell guard reuses; left-overs older than a day are deleted |
| `.git/codemyrules/shell-*.json` | the snapshot around a shell command, outside the work tree; left-overs older than a day are deleted |
| `.claude/settings.local.json` | the seven hook entries |
| `.pi/extensions/codemyrules.js` | with `--harness pi`: the pi extension, a one-line re-export of the pinned `pi.mjs` |
| `.opencode/plugins/codemyrules.js` | with `--harness opencode`: the opencode plugin, a one-line re-export of the pinned `opencode.mjs` |
| `.github/hooks/codemyrules.json` | with `--harness copilot`: the Copilot CLI hooks, each running the pinned `copilot.mjs` |
| `.gemini/settings.json` | with `--harness gemini`: the Gemini CLI hooks, merged into the file, each running the pinned `gemini.mjs` |
| `.codex/hooks.json` | with `--harness codex`: the Codex hooks, merged into the file, each running the pinned `codex.mjs` |

`install.mjs` adds `.claude/codemyrules/` and `.claude/settings.local.json` to `.git/info/exclude`, so no tracked file changes.
It merges its seven entries into an existing `settings.local.json`, replacing any entries codemyrules wrote before and keeping everything else, so running it again is safe.
Each entry runs `node "$CLAUDE_PROJECT_DIR/.claude/codemyrules/pkg/skills/codemyrules/scripts/cli.mjs" hook <name>`, so the project folder can move.
Claude Code treats a hook that crashes as a non-blocking error and lets the tool call through.
So the guard and shell guard entries end with `|| { echo '...' >&2; exit 2; }`: when the pinned copy is missing or broken, the edit or command is blocked and the agent is told to ask for a reinstall.
The lint entries do not: a lint run that cannot start never blocks, and a blocked stop the agent cannot fix would never end.
The installer copies the package it finds through the `codemyrules` command on `PATH` (the global install) and refuses to install without it.
The copy sits in the setup folder, so the guard asks before any edit to it, and the shell guard catches a command that changes it.

## Updates

Updating is an explicit act per project: `npm update -g codemyrules` changes only the global package, and the project keeps running its pinned copy.
Run `codemyrules install <project-dir>` to see the change (`codemyrules 0.6.0 -> 0.7.0` and the new sha256), and add `--apply` to take it.
So a bad or compromised release never runs in a project on its own, inside a hook that sees every edit.
Versions 0.5 and 0.6 ran the global package directly; installing again pins a copy.
Versions before 0.5 copied the scripts into `.claude/codemyrules/`; installing again removes those copies and their hook entries and keeps `loop.json`, the failure log and the baseline.
`codemyrules install <project-dir> --apply` without `--config` reinstalls with the project's own `loop.json`.

## The failure log

`measure.mjs report` counts the log per rule and per event, and ends with advice drawn from it: a rule that keeps failing gets a pointer suggestion for the folder it fails in, a rule caught mostly at the end of the turn a suggestion to lint it in the fast tier, a rule that never failed the note that its doc line can likely go, and growth of the always-loaded docs is named.
Only errors block, so a rule left at `warning` is invisible to the loop.
Every built rule is therefore an `error`: with no open hits in the main config, with open hits in the suggestions layer, which the loop runs instead of the main config.
The loop only checks lines the agent changes, so the old hits never block, and CI keeps running the main config.
Those are the rules agents break most, by copying the nearby code that already breaks them, so leaving them out of the loop would waste it where it matters.
The loop is a safety net that should rarely fire.
When the agent already knows a design-shaping rule through a one-line pointer, it writes the right code first and the hooks stay silent; without the pointer, the same rule gets caught and reworked again and again, which costs more than the pointer line ever does.
A rule that keeps failing in the same way is a sign the agent needs to know it before it writes code: offer a one-line pointer for it in the folder it applies to.
A rule that never fails after its doc lines were removed has paid off.

## Uninstall

`codemyrules uninstall <project-dir>` shows what it removes, and with `--apply` removes it: `.claude/codemyrules/` (with the failure log and the baseline) and codemyrules' own entries in `.claude/settings.local.json`, keeping every other hook.
A `.claude/` folder that held nothing else is removed too.
When no other project uses it, `npm uninstall -g codemyrules` removes the package.
The two lines in `.git/info/exclude` are harmless and can stay or go.

## Status

`codemyrules status <project-dir>` shows what is installed: the package version, whether every hook entry runs a CLI that exists, the pinned version and whether the copy still matches its sha256, hooks that are not pinned, copies left from before the npm package, the linters, the protected paths and the failures of the last 7 days per rule.

## Restore

`codemyrules restore <project-dir>` lists the undo records of the last 24 hours, newest first: the id, the age, the number of files, the number of discarded files and the command.
`codemyrules restore <project-dir> <id>` shows what a restore of that record does.
The id can be the first 4 or more characters of the full id.
Run restore yourself, not through the agent.
These options select the files:
- `--discarded`: only the files with uncommitted changes that the command discarded.
- `--file <path>`: only this path, relative to the project folder; you can give it more than once.

The plan shows one line for each file:
- `restore`: restore writes the content from before the command.
- `delete`: the command created the file, and the file did not change after the command; restore deletes it.
- `unchanged`: the file has its content from before the command already; the plan only counts these files.
- `skip (newer changes)`: the file changed after the command, and git does not hold the new content (not in `HEAD`, not in the staging area).
  `--force` overwrites it.
  Content that git holds is safe to overwrite, so restore does not need `--force` for it.
- `skip (changed with HEAD)`: the command moved `HEAD`, and the file changed with it.
  The line shows the `git checkout` command that brings back the old content.
- `skip (came with HEAD)`: the command moved `HEAD`, and the file came with the new `HEAD`.
  When you move `HEAD` back, git removes the file.
- `skip (content gone)`: git does not have the content anymore.
- `skip (symbolic link; ...)`: restore does not write symbolic links; the line shows the `git checkout` command.
- `skip (not in the project)` and `skip (credential file)`: restore never writes outside the project folder, under a `.git` folder or to a credential file.
- `skip (path through a symbolic link)`: a folder in the path is a symbolic link to a place in the project; restore does not write through symbolic links.
- `failed`: with `--apply`, restore could not write or delete the file; the line gives the first line of the error.

A `restore` or `delete` line for a codemyrules setup file shows `(codemyrules setup)`, and for a protected file it shows `(protected)`.
A record is a file that anyone can edit, so make sure that you want to write these files before you use `--apply`.

When the command moved `HEAD`, the plan tells you.
Restore writes file content on top of the current `HEAD`.
To move `HEAD` back first, use `git reflog`.

Without `--apply`, restore changes nothing.
With `--apply`, it first keeps an undo record of the current content of each file that it writes or deletes.
Then it writes each file to a new temporary file in the same folder and renames it over the file.
The new file keeps the permissions of the file that it replaces, and gets the executable bit from the record (not on Windows).
A file that is not there gets the default permissions of your umask.
So a link at that path is replaced, not followed, and a failed write does not leave half a file.
Then it deletes the files that the command created.
The last line gives the id of that new record: restore it to undo the restore.
The exit code is 0 when all is done, 1 when restore skipped a file or could not write it, and 2 for a usage error.
A dry run is only a preview, so it exits 0 also when it shows skips.

### Unfinished snapshots

Sometimes the after-hook of a command does not run.
For example, the command deleted the pinned copy (`rm -rf .claude`), so the hook cannot start, or the session stopped.
Then the shell guard makes no undo record, but the snapshot from before the command stays in `.git/codemyrules/`.
In Claude Code, the before-hook makes the snapshot before the permission prompt.
So a command that the user denied or interrupted also leaves a snapshot.
The list shows such a snapshot with `unfinished` in place of the file counts.
An unfinished snapshot is from a command that was denied, interrupted, or whose after-hook did not run.
The list does not show a snapshot while its files did not change.
When one of its files changes later, the list shows the snapshot, also for a denied command.
A restore of an unfinished snapshot uses the content that the snapshot holds:
- `restore`: the file is gone, git holds the current content (in `HEAD` or in the staging area), or you give `--force`.
- `unchanged`: the file has the same size and times as in the snapshot, or the same content.
- `skip (changed since the snapshot)`: the file has other content that git does not hold; `--force` overwrites it.
- `skip (symbolic link)`: restore does not write symbolic links.

`--discarded` has no effect, because the snapshot does not know what the command discarded.
Restore does not delete the files that the command created, because the snapshot does not know them.
The path checks of a normal restore apply.
After a restore that wrote all the files of the snapshot, restore deletes the snapshot: the undo record of the restore takes its place.
When restore skipped a file, the snapshot stays, so you can restore it again with `--force`.

When a command deleted the pinned copy, run restore before you install again.
`codemyrules install <project-dir>` tells you about unfinished snapshots.
After `rm -rf .claude`, the reinstall finds no `loop.json` and stops; restore brings back `loop.json` and the pinned copy first.
