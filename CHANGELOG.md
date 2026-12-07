# Changelog

All notable changes to codemyrules.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
