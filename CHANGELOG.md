# Changelog

All notable changes to codemyrules.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- On Windows, an edit is no longer left out of the count for the background test run when two hooks use the lock file at the same time.
  Before, the hook also said that the background test run failed.

## [0.12.1] - 2026-12-29

### Changed

- The skill reads less text when it sets up the feedback loop: `references/feedback-loop.md` keeps the tiers, what blocks and the guard, and the rest is in four files that the agent reads only when they apply (`loop-harnesses.md`, `loop-stacks.md`, `loop-tests.md`, `loop-operations.md`).
  In our Claude Code eval the loop setup cost about 19% less with the same score (two runs per version).
- When you say not to set up the loop, the skill reads none of the loop references.
- The skill description and the note under the lint findings are shorter, with the same instructions.

### Fixed

- A `protect` pattern over `.claude/codemyrules/**` no longer makes the shell guard report the hooks' own state files as a setup change after every command.
  Install again in each project to get the fix: `codemyrules install <project-dir> --apply`.

## [0.12.0] - 2026-12-17

### Added

- Undo net: when a shell command changes the content of a file, codemyrules keeps an undo record in `.git/codemyrules/` for 24 hours.
  When the command discards uncommitted changes (`git checkout .`, `git reset --hard`, `git stash`, `git clean`, `rm`), you get a notice with the record id and the restore command.
  In opencode and GitHub Copilot CLI the notice goes through the agent.
- `codemyrules restore <project-dir>` lists the undo records, and `codemyrules restore <project-dir> <id>` shows what a restore does.
  Only `--apply` changes files; `--discarded` and `--file` select files, and `--force` overwrites newer changes.
  Each restore keeps its own undo record first, so you can undo it.
- When a command deleted the pinned copy of codemyrules, its snapshot is listed as unfinished and you can restore from it.
- Test loop for JS and TS projects with vitest or jest: the end of a turn runs the tests that relate to the changed files, after the linters.
  New failures go back to the agent in one block with the lint findings; known failures and flaky tests never block.
- A background test run starts every 5 code edits and gives its failures to the agent as context only.
- `codemyrules tests detect <project-dir>` finds the test runners, and `--apply` writes them to `loop.json` and records the tests that fail today.
  `codemyrules tests record <project-dir>` records them again.

### Changed

- `install` writes a timeout of 240 seconds for the end-of-turn hook (before: 120), so that the linters and the tests fit in it.
  Install again in each project to get it: `codemyrules install <project-dir> --apply`.

### Fixed

- The shell guard now checks a project in a subfolder of a repository; before, it skipped it.
- An edit is no longer dropped when the project path holds a symbolic link or a Windows short name.

### Known issues

- An undo record does not hold files that git ignores (except the codemyrules setup and the protected files), credential files, or content that was only staged.
- A headless pi run (`pi -p`) has no UI, so the notice about discarded changes reaches nobody; the undo record is still kept.

## [0.11.0] - 2026-12-11

### Added

- Weekly report: `codemyrules report [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]` shows the findings of the window next to the window before it, the top rules, the turns sent back and how many the retry fixed, and the changes the guard stopped, by kind.
  With a baseline it adds the numbers since the baseline and the advice.
  `measure report` is the same command.
- A weekly line at session start, shown to the user only, at most once in 7 days: in Claude Code and Gemini CLI as a `SessionStart` message, in pi as a notice.
  `"weeklySummary": false` in `loop.json` turns it off.
- The failure log also records the retry result of a sent-back turn (`retry-pass`, `retry-fail`) and each change the guard stopped (`ask`, by kind).
- detekt in the loop: the `sarif` format, the `{files-joined}` and `{files-comma}` placeholders for tools that take one list of files, and `{report}` for tools that write their report to a file.
  The docs show the detekt 1.x and 2.x commands and a Gradle task that writes the `java` argument file.
- A linter entry can have an `exclude` list, so a module with its own config gets its own entry and the root entry skips it.
- Codex: `--harness codex` merges the lint loop into `.codex/hooks.json` (edits through `apply_patch` and the shell, and the end-of-turn check).
  Codex gets no guard, because a Codex hook cannot ask the user.

### Changed

- "Never fired" advice looks at the last 30 days, or since the baseline when that is younger.
- The installer refuses an `@` argument file of a `java` command that does not exist, and an `exclude` that is not a list of strings.
- On Windows the installer refuses a linter command that is a script shim (such as an npm `.cmd` file), which Node cannot start without a shell, and names the JavaScript entry to run through `node` instead.

### Fixed

- A linter failure note skips the JVM `WARNING:` lines and shows the first real error.

## [0.10.0] - 2026-12-07

### Added

- Architecture scope: codemyrules first asks the scope (code patterns, architecture or both), then the mode.
  The architecture scope runs the new sub-skill [archmyrules](https://github.com/clirimajeti/archmyrules), which infers the layers, module boundaries, isolated modules and cycles from the imports, confirms them in `docs/architecture.md` and enforces them in the tools the project already runs, with baselines.
- eslint-pattern-rules and backend-pattern-rules ask whether to hand a named architecture convention to archmyrules, and no longer build layer, boundary or cycle rules themselves.
- The loop reads the output of architecture tools: `dependency-cruiser`, `import-linter` (layers and independence) and `junit` reports from test-based tools such as ArchUnit and Konsist.
  A linter with `scope: project` runs on the whole project at the end of the turn, for tools that cannot check single files.
- `measure.mjs report` counts the architecture rules and their baselined violations, then and now.
- The plugin has an icon for the plugin directory, and the repository has a logo kit and a banner.
- `install.mjs` and `measure.mjs` accept `--opt=value` as well as `--opt value`.

### Fixed

- A JUnit report that names the project by another form of its path (a Windows 8.3 short name such as `RUNNER~1`, or macOS `/var` for `/private/var`) now gets its findings made relative to the project.

### Known issues

- archmyrules does not count isolation between sub-modules of one module (siblings that share only through `common`); it lists such doc statements in its report.
- A JVM architecture test that runs longer than 30 seconds gets no loop entry; it runs in CI only.

## [0.9.3] - 2026-11-30

### Added

- A shell command that changes files (`sed -i`, a heredoc, a Python script) now gets the `fast` linters at once, the same as an edit; before, those files were linted only at the end of the turn.
  The errors on the changed lines go to the agent only, in every harness (Claude Code, pi, opencode, Copilot CLI, Gemini CLI).
  When the same command also hits the guard, the agent gets one message with both.

### Known issues

- A background process that writes after the shell hook ran is not linted until a later command or edit finds the file.
- A command that changes many files shares the edit time budget (10 s) for its fast lint.

## [0.9.2] - 2026-11-23

### Added

- Gemini CLI support: `codemyrules install --harness gemini` merges `BeforeTool`, `AfterTool` and `AfterAgent` hooks into the project's `.gemini/settings.json` and git-excludes it; the hooks run the guard, the shell guard and both lint tiers.
- The guard asks through Gemini's approval prompt with the hook decision `ask`, also in YOLO mode; Gemini supports it but does not document it yet (google-gemini/gemini-cli#28046).
- The installer refuses a `.gemini/settings.json` that git tracks, that has comments or that is not a JSON object, and writes nothing; the hook commands hold the absolute path of the pinned copy, so a moved project needs a reinstall.
- The installer detects Gemini CLI projects from `GEMINI.md` or a `.gemini` folder that holds more than Gemini Code Assist files, and `status` and `uninstall` handle the Gemini hooks; `uninstall` refuses a settings file with our hooks that it cannot parse.
- `.gemini/settings.json` is part of the protected setup in every codemyrules project.

### Known issues

- In Gemini CLI 0.70, a headless `gemini -p` run refuses a flagged edit but then does not exit; any hook that asks causes this, so give headless runs a time limit.
- The Gemini fail-closed suffix for PowerShell is tested only as a string, not on Windows.

## [0.9.1] - 2026-11-14

### Added

- PowerShell support: codemyrules routes PowerShell sources to backend-pattern-rules, which turns standards into PSScriptAnalyzer rules (built-in rules in the settings first, else custom `Measure-*` rules with Pester tests).
- The loop reads PSScriptAnalyzer output (format `psscriptanalyzer`) through a pwsh 7 wrapper shipped in the package; it runs at the end of each turn only, every finding blocks, and the installer refuses a missing `-Settings` file.
- The guard counts `SuppressMessageAttribute` as a suppression, and the docs protect `PSScriptAnalyzerSettings*.psd1` and `PSScriptAnalyzerRules/**`.
- CI installs PSScriptAnalyzer and runs the PowerShell loop tests against the real tool.

## [0.9.0] - 2026-11-12

### Added

- oxlint frontends: codemyrules routes them to eslint-pattern-rules, which builds rules as oxlint JS plugins; the loop reads oxlint's JSON output (format `oxlint`), protects oxlint configs and counts `oxlint-disable` comments as suppressions.
- GitHub Copilot CLI support: `codemyrules install` writes project hooks to `.github/hooks/codemyrules.json` that run the guard, the shell guard and both lint tiers.
- The installer detects Copilot projects from `.github/hooks/` or `.github/copilot-instructions.md`, and `status` and `uninstall` handle the Copilot hooks.
- `npm publish` runs the tests first, and the README documents the release order: push, green CI, publish, tag.

### Fixed

- The hooks resolve the project folder and the linters' file paths to one form, so a project path spelled another way (an 8.3 short name such as `RUNNER~1` on Windows, another letter case on macOS) no longer makes edited files look outside the project and go unlinted.
- `install` refuses when the package it would pin has no adapter for a requested harness (for example an older global package and `--harness copilot`), instead of writing hooks that run a missing file.
- `status` no longer prints "hooks: 0 entries" for a project without Claude Code hooks.
- The README says the Copilot CLI runs repository hooks only in a trusted folder.
- The skill says the project is the current working directory, so a model does not search the home folder and work in another copy of the repository.
- The end-of-turn lint compares against the commit at the start of the turn, so an agent can no longer hide a change by committing it.
- An edit that changes part of a line is checked on the whole line.
- Shell snapshots moved into the git directory, out of the agent's working tree.
- Protected paths accept globs in the last segment, and paths are compared after resolving symlinks.
- The shell guard trusts only an installer outside the project or the pinned copy, rejects a `PATH=` prefix, and expands `~` in the installer path.
- The end-of-turn lint sends the same findings back only once, so a turn cannot loop.
- A hook that cannot run now blocks and tells the user to run `codemyrules install . --apply`, instead of failing silently.
- pi and opencode stay in installed mode once `loop.json` was seen.
- The shell guard skips the old-content read for files without a suppression.
- A finding sent back to the agent is one line of at most 1000 characters.
- codemyrules' own `.claude/codemyrules` folder no longer counts as a Claude Code marker.

## [0.8.0] - 2026-11-09

### Added

- pi support: a project extension in `.pi/extensions/` that runs the guard, the shell guard and the lint loop.
- opencode support: a v2 project plugin in `.opencode/plugins/` with the same features.
- On a first install, the installer detects the harness from the project (`--harness` to choose).
- README install steps for pi and opencode.

## [0.7.0] - 2026-11-07

### Added

- The hooks' package is pinned per project in `.claude/codemyrules/pkg/`.
- Discovery follows links through linked agent docs.
- Install from a repository subfolder.

### Fixed

- When the guard crashes, it asks instead of failing open.

## [0.6.0] - 2026-11-06

### Added

- `codemyrules status` and `codemyrules uninstall`.
- A linter working directory for monorepos.
- Evals.

### Changed

- Faster shell snapshots.

### Fixed

- Tests on Windows, and LF line endings everywhere.

## [0.5.0] - 2026-11-06

### Added

- The hooks ship as the `codemyrules` npm package.
- Failed shell commands are checked too.
- CI.

## [0.4.1] - 2026-11-06

### Changed

- The hooks are split into a harness-neutral core and a Claude Code adapter.

### Fixed

- Symlinked project paths.

## [0.4.0] - 2026-11-06

### Added

- The shell guard: catches lint suppressions and lint config changes made through shell commands.

### Fixed

- Hardening of the hooks after a review.

## Before 0.4.0 - 2026-11-04 to 2026-11-06

### Added

- The skill: turns a project's decisions, patterns and agent-doc instructions into lint rules through eslint-pattern-rules and backend-pattern-rules, slims the agent docs, and installs a lint feedback loop for Claude Code.
- The first question is automatic or manual mode, and all rules are selected in one turn.
- A How It Works flowchart in the README.

### Fixed

- Credential files are never read, diffed or linted.
- Only the linted files are diffed, and package runners stay out of the fast tier.
