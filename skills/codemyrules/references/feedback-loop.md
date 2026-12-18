# The feedback loop

A rule only helps an agent when the agent meets it while it codes, not days later in CI.
The loop runs the project's own lint setup in Claude Code hooks, with all its rules, not only the ones codemyrules wrote.
Every check is silent when clean, so a passing check costs no tokens.

Read the other loop files only when they apply:
- [`loop-harnesses.md`](loop-harnesses.md): pi, opencode, the GitHub Copilot CLI, the Gemini CLI and Codex; outside Claude Code, read the section for your harness.
- [`loop-stacks.md`](loop-stacks.md): detekt, PSScriptAnalyzer and the architecture formats; read it when the loop gets one of them.
- [`loop-tests.md`](loop-tests.md): the test runs at turn end; read it for a JS or TS project with vitest or jest.
- [`loop-operations.md`](loop-operations.md): undo records and restore, the weekly summary, the files, updates, the failure log, uninstall and status; read it when the user asks about one of them.

## The three tiers

| Tier | When | What runs | Cost |
|---|---|---|---|
| Fast | after every edit (`PostToolUse`, matcher `Edit\|Write\|MultiEdit`) and every shell command that changed files | the `fast` linters, on the edited or changed files only | milliseconds; one short line per failure |
| Full | at the end of each turn (`Stop`) | every linter in `loop.json`, both tiers, on the files the agent edited in this turn | one lint start per turn, not per edit |
| Safety net | CI | the project's own lint run, including slow JVM tools | none for the agent |

ast-grep and an ESLint daemon (`eslint_d`) answer in milliseconds, so they can run after every edit.
A cold ESLint start takes seconds, mostly Node startup and config loading, so plain ESLint runs once per turn.
A Gradle or Maven build never runs in a hook, so Gradle detekt and Error Prone stay in CI.
The detekt command-line tool starts without a build in one to two seconds, so it runs once per turn (see `loop-stacks.md`).

The fast check records each file it sees in `.claude/codemyrules/turn-<session>.txt`, and the end-of-turn check lints only those files, so uncommitted work from before the turn never blocks.
The end-of-turn check deletes that list when it lets the turn end.
Files changed through `Bash` or `NotebookEdit` (a formatter, `sed`, a code generator) are recorded by the shell guard below, so the end-of-turn check lints them too.
Credential files (`.env*`, `.envrc`, SSH keys, `*.pem` / `*.key`, `.aws/`, `.kube/`, `.netrc`, `.npmrc`, `*.tfvars`, the full list is `secret-patterns.json`) are never read, diffed or passed to a linter by any check.

## What blocks

- **Errors only.** Warnings never block.
- **On changed lines only.** A finding blocks only when its line was added or changed since the turn started, from the `git diff` hunks; an untracked file counts as changed throughout.
  The turn's first edit records the commit `HEAD` was at, and the diff is against that commit, so a commit inside the turn does not hide the turn's changes.
  Older hits elsewhere in the same file are ignored, so the agent never fixes unrelated legacy code.
- **At most 20 findings** reach the agent, plus `…and N more`, so one bad turn cannot flood its context.
  Each finding is one line: the first line of the linter's message, cut at 1000 characters.

A blocked check returns the findings to the agent with exit code 2, each as `file:line ruleId message`, followed by one instruction: fix them; when a case seems legitimate, ask the user and propose a change to the rule (an exclusion or a narrower pattern, plus a test case), not to the code; never add an ignore comment or change lint config on its own; with nobody to ask, finish the rest of the task and list them in the final report.
That instruction arrives only when a rule fails, so it needs no line in CLAUDE.md.

The end-of-turn check blocks once per turn.
When the turn ends again with findings left, it lets it end and shows the user what is still failing, so it never loops.
It counts a stop as its own retry only when Claude Code says a stop hook sent the turn back (`stop_hook_active`) and its own mark from the block is there.
So another Stop hook (a notes check, a test run) that sent the turn back first does not turn codemyrules' first block into a mere report.

The fast tier runs only installed binaries: a package runner such as `npx` resolves the package on every edit, so the installer refuses one there.
Each check diffs only the files it lints, not the whole repository.
A linter with a `cwd` in `loop.json` (one package of a monorepo) runs in that folder, on the edited files inside it only.

A linter that is missing, crashes or runs past the time budget never blocks: the hook prints one line, `codemyrules: <name> failed: <reason>`, and treats that linter as clean.
The budget is shared by all linters of one check, 10 seconds after an edit and 60 at the end of the turn, so several linters cannot add up; a linter that starts after the budget is used up is skipped with a note.
A linter past the budget is killed with `SIGKILL`, so one that ignores `SIGTERM` cannot keep the hook waiting.
Outside a git repository the hooks do nothing.
## The guard

A `PreToolUse` hook on `Edit|Write|MultiEdit` checks each edit before it happens.
It turns these into a permission prompt (`permissionDecision: "ask"`), so only the user can approve them:
- an edit that adds or changes a line with an ignore comment:
  - JS/TS: `eslint-disable`, `oxlint-disable`, an inline `/* eslint rule: "off" */`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `tslint:disable`, `biome-ignore`
  - JVM and C#: `@Suppress…` (also `@file:Suppress`), `[SuppressMessage(`, `#pragma warning disable`, `NOSONAR`
  - PowerShell: `[Diagnostics.CodeAnalysis.SuppressMessageAttribute(` and `[System.Diagnostics.CodeAnalysis.SuppressMessage(`
  - Python: `# noqa`, `# type: ignore`, `pylint: disable` and `skip-file`, `# pyright:`, `# mypy:`
  - Go, Rust, C/C++: `//nolint`, `//lint:ignore`, `NOLINT`, `#[allow(`, `#![allow(`
  - Ruby and PHP: `rubocop:disable` and `todo`, `@phpstan-ignore`, `@psalm-suppress`, `phpcs:ignore` and `disable`
  - ast-grep: `ast-grep-ignore`

  The whole lines an edit touches are compared, not only the replaced text, so replacing `no-console` with `no-console, no-eval` in an existing disable comment also asks.

  It compares the suppressions before and after the edit, so swapping one ignore comment for another, or adding a rule name to an existing one, also asks.
  An ignore comment on a line of its own counts together with the next line of code, so moving it onto other code also asks.
  Prose files (`.md`, `.mdx`, `.rst`, `.txt`, `.adoc`) are left out, so docs can name an ignore comment; a string literal in code that holds one still asks.
- an edit to the lint settings inside a shared build file: `eslintConfig` and `eslintIgnore` in `package.json`, and the `[tool.ruff]`, `[tool.mypy]`, `[tool.pylint]`, `[flake8]`, import-linter (`[importlinter]`, `[importlinter:contract:<name>]`, `[tool.importlinter]`) and similar sections in `pyproject.toml`, `setup.cfg` and `tox.ini`; any other edit to those files passes
- an edit to a path in `protect`: the lint configs, rule folders and baseline files; the path is taken as stored on disk, so `ESLint.Config.js` on a case-insensitive file system (macOS, Windows) is `eslint.config.js`
- an edit to `.claude/codemyrules/` itself, to `.claude/settings.local.json`, to `.pi/extensions/codemyrules.js`, to `.opencode/plugins/codemyrules.js` or to `.github/hooks/codemyrules.json`
- an edit to `.gemini/settings.json`: it is part of the protected setup in every codemyrules project, whatever harness is used, so an agent edit to it asks the user and a shell change to it sends the agent back

Everything else passes without output.
With nobody to approve, the edit does not happen.

### Changes through the shell

A command can change any file (`sed -i`, `echo >>`, `git apply`, a script), so a second hook, `codemyrules hook shell`, runs before and after each `Bash` and `NotebookEdit` call, also after one that fails (`PostToolUseFailure`): a failed command can still have changed files.
Before, it stores the content of every file that differs from `HEAD`, plus the codemyrules setup and the protected files that are plain paths or globs in the last path part (`rules/*.js`), in git's object store; after, it finds every file the call changed and checks it like an edit, including the protected paths.
So a protected file that git ignores is also caught; one matched only by a `**` pattern is not.
The snapshot itself is in the work tree's git folder (`.git/codemyrules/`), so a command that deletes `.claude/` cannot delete it.
It also records `HEAD`: when the command commits, the committed files are checked too.
The change has already happened, so it cannot ask first: it tells the agent to undo the change or ask the user (a `PostToolUse` block, or added context after a failed command), and shows the user the same list.
The files it changed are also recorded for the end-of-turn check, and the `fast` linters run on them at once, as after an edit.
Errors on the changed lines go back to the agent only, the same as after an edit, so an agent that edits through `sed`, a heredoc or a Python script gets the same feedback as one that uses the edit tool.
It reads only what can have changed: git's stat data finds the uncommitted files, and a file is hashed again only when its size or times moved, so a hook takes about 60 ms in a small repository and about 100 ms with 5,000 uncommitted files.
Credential files are never read.
When two commands run in parallel, each one may also report the other's changes.
A snapshot whose command never ran (the user denied it) and a turn list whose turn never ended are deleted once they are a day old.
A command that runs the codemyrules installer (a part of it starting with `codemyrules install` or `uninstall`, or `node …/install.mjs` for an `install.mjs` outside the project or in the pinned copy) may change the setup: those changes are shown to the user, and the agent is not sent back; every other file it changes is still checked.
A file counts as protected when it was protected before the command or after it, so rewriting `loop.json` and editing a lint config in one command still blocks.
CI, running the project's own lint setup, stays the safety net.

A command that changes file content also leaves an undo record for 24 hours; `loop-operations.md` describes it and `codemyrules restore`.

## Sharing with the team

The first install is private, so an experiment affects only the user who ran it.
Moving the loop to the shared `.claude/settings.json` and tracked scripts is a later, separate step, done only when the user asks and approves the exact change.
