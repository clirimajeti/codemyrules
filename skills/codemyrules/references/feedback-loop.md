# The feedback loop

A rule only helps an agent when the agent meets it while it codes, not days later in CI.
The loop runs the project's own lint setup in Claude Code hooks, with all its rules, not only the ones codemyrules wrote.
Every check is silent when clean, so a passing check costs no tokens.

## The three tiers

| Tier | When | What runs | Cost |
|---|---|---|---|
| Fast | after every edit (`PostToolUse`, matcher `Edit\|Write\|MultiEdit`) and every shell command that changed files | the `fast` linters, on the edited or changed files only | milliseconds; one short line per failure |
| Full | at the end of each turn (`Stop`) | every linter in `loop.json`, both tiers, on the files the agent edited in this turn | one lint start per turn, not per edit |
| Safety net | CI | the project's own lint run, including slow JVM tools | none for the agent |

ast-grep and an ESLint daemon (`eslint_d`) answer in milliseconds, so they can run after every edit.
A cold ESLint start takes seconds, mostly Node startup and config loading, so plain ESLint runs once per turn.
A Gradle or Maven build never runs in a hook, so Gradle detekt and Error Prone stay in CI.
The detekt command-line tool starts without a build in one to two seconds, so it runs once per turn (see "detekt" below).

The fast check records each file it sees in `.claude/codemyrules/turn-<session>.txt`, and the end-of-turn check lints only those files, so uncommitted work from before the turn never blocks.
The end-of-turn check deletes that list when it lets the turn end.
Files changed through `Bash` or `NotebookEdit` (a formatter, `sed`, a code generator) are recorded by the shell guard below, so the end-of-turn check lints them too.
Credential files (`.env*`, `.envrc`, SSH keys, `*.pem` / `*.key`, `.aws/`, `.kube/`, `.netrc`, `.npmrc`, `*.tfvars`, the full list is `secret-patterns.json`) are never read, diffed or passed to a linter by any check.

## detekt

The loop runs the detekt command-line tool on the edited Kotlin files, with `"format": "sarif"`.
Every SARIF result blocks except level `note` or `none`: detekt fails the build on any issue, and detekt 2 leaves the level out.

| | detekt 1.x | detekt 2.x |
|---|---|---|
| files in `--input` | `"{files-comma}"` | `"{files-joined}"` (`:`, `;` on Windows) |
| main class | `io.gitlab.arturbosch.detekt.cli.Main` | `dev.detekt.cli.Main` |
| paths in the SARIF report | `file://` URIs | relative to the folder it ran in |

Both write SARIF only to a file, so the command has `"--report", "sarif:{report}"`.
Both take several configs, a later one overriding an earlier one key by key: a repeated `--config` in detekt 2, one `--config a.yml,b.yml` in detekt 1.
`--includes` and `--excludes` do nothing when detekt gets single files (detekt 1), so the loop's own `"exclude"` and `"cwd"` decide which files an entry gets.

Two ways to start it:

- **The released tool**, when the project has no detekt rules of its own: `detekt-cli` from the detekt release zip, Homebrew, Scoop or SDKMAN, in the version the build uses, as the first element of `command`.
- **The project's own detekt and rules**, when the build adds `detektPlugins`: a Gradle task writes a Java argument file with the class path of the `detekt` configuration (the tool) and the `detektPlugins` jars, and the loop runs `java @<file>`.
  Each developer runs the task once, and again after a detekt version change; the installer refuses the config while the file is missing.
  The `java` on `PATH` must be new enough for the project's rule jars.

```kotlin
// in a build file that applies the detekt plugin; writes build/detekt-loop/detekt.args in the root project
tasks.register("detektLoopArgs") {
    val tool: FileCollection = configurations["detekt"]
    val plugins: FileCollection = configurations["detektPlugins"]
    val out = rootProject.layout.buildDirectory.file("detekt-loop/detekt.args")
    inputs.files(tool, plugins)
    outputs.file(out)
    doLast {
        // forward slashes: a backslash is an escape character inside quotes in a Java argument file
        fun cp(files: FileCollection) = files.joinToString(File.pathSeparator) { it.invariantSeparatorsPath }
        val pluginArg = if (plugins.isEmpty) "" else "--plugins \"${cp(plugins)}\"\n"
        out.get().asFile.writeText("-cp \"${cp(tool)}\"\ndev.detekt.cli.Main\n$pluginArg")
    }
}
```

For detekt 1, write `io.gitlab.arturbosch.detekt.cli.Main` and join the plugin jars with commas.
A module whose build passes its own config or baseline gets its own entry with `"cwd"` set to the module, its configs in the build's order and its `--baseline`; the general entry lists the module in `"exclude"`.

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

## Tests

The end-of-turn check runs the project's tests after the linters.
It does this only for the entries of `tests` in `loop.json`.
Each entry is `{ "runner": "vitest" | "jest", "cwd": "<folder>", "args": [...], "budgetSec": 90 }`.
`args` and `budgetSec` are optional.
`budgetSec` is at most 160.
Only JS and TS projects with vitest or jest are supported.
The runner runs through `node` and its JS file in `node_modules`, never through a `.cmd` shim.

**When tests run.**
The linters run first.
The findings of the linters and the failing tests arrive in one block.
Every changed code file goes to every entry: `vitest related <files> --run` or `jest --findRelatedTests <files>`.
Credential files never go to a runner.

**Whole suite.**
An entry runs its whole suite when the turn changed a runner config (`vitest.config.*`, `vitest.workspace.*`, `vite.config.*`, `jest.config.*`), a `package.json` or a `tsconfig*.json`.
Vitest reads the `test` block of `vite.config.*`, so a change there counts as a runner config change.
It also runs its whole suite when the turn deleted a code file that existed at the turn start.
Test setup files that a runner config names are not detected.
Detecting them would mean running the config.

**Known failures.**
Some tests fail before the agent starts.
`codemyrules tests record <project-dir>` runs the whole suite of each entry and writes the failing tests to `.claude/codemyrules/known-test-failures.json` with the commit `HEAD` was at.
The check does not report a failure that is in this list.
When `HEAD` moved after the list was written, the list can be old.
The check names this only in a block, together with the command that records the list again.

**Flaky tests.**
When an entry has at most 3 failing tests that are not known, each of them runs once more alone.
A test that passes on this re-run is flaky and is not reported to the agent.
When an entry has more than 3 such failures, they do not run again and all of them are reported.
The re-run finds the test by its suite and test names, joined with spaces (jest) or with ` > ` (vitest).

**Budget and timeout.**
All entries share one test budget.
The default is 90 seconds.
The largest `budgetSec` of all entries wins.
The budget is at most 160 seconds so that the linters, the tests and the re-runs fit in the 240 second hook timeout that `install` writes.
`install` and `tests detect --apply` refuse a `budgetSec` above 160.
When a hand-edited `loop.json` has a larger value, the hook uses 160 seconds and does not tell.
A runner that does not finish in time, or does not start, never blocks.
A runner past the budget is killed with `SIGKILL`, together with its process group, so one that ignores `SIGTERM` cannot keep the hook waiting.
For a runner past the budget, the hook prints one line with the command to run the tests yourself, and goes on.
For a runner that does not start, the hook prints a header line and the last 5 lines of the runner's output, and goes on.
These notes and the flaky tests go to the user, not to the agent.
On Windows, a runner can leave workers running after a timeout.
When Claude Code kills the hook itself (for example, the user interrupts the turn), a runner that the hook started can continue to run.

**Report.**
At most 10 failures reach the agent.
Each failure has the file, the test name, the first 5 lines of the message and the first project `file:line` of the stack.
Stack frame lines (`at ...`) are not in the 5 lines.
After that comes `and N more` when there are more, and the command that runs them all.

**Background batch.**
At the 5th code edit since the last batch, the hook starts one related test run in the background.
Only one batch runs at a time for each session.
The result is written to `.claude/codemyrules/test-run-<session>.json`.
The agent gets the failures of a finished batch once, as context.
A batch never blocks.
A batch that still runs at the end of the turn is stopped, because the end-of-turn run covers its files.
The hook never stops a pid that it did not start.

**Setup.**
`codemyrules tests detect <project-dir>` finds each `package.json` outside `node_modules` that has `vitest` or `jest`, or has a `vitest.config.*` or `jest.config.*` next to it.
It makes one entry for each folder.
It makes one root entry when the root config has `projects` (vitest `test.projects`, a `vitest.workspace.*` file, or jest `projects`).
When the packages give entries, the root is an entry only when it has a runner config of its own.
A root that only has the runner as a hoisted dependency would run the tests of all packages without their configs.
It prints the entries and the folders it skipped because the runner is not in `node_modules`.
With `--apply` it runs `record` and then writes `tests` into the installed `loop.json`.
When `record` fails, `loop.json` stays unchanged.
Exit code 0 means done, 1 means a runner did not start or there is no `loop.json`, 2 means wrong usage.

**What it never does.**
It never blocks on a timeout, a start error, a known failure or a flaky test.
It never reads or runs a test setup file.
It never runs tests outside the entries of `loop.json`.

## Architecture formats and project scope

Three more `format` values read architecture checks, for the archmyrules sub-skill:
- `dependency-cruiser`: JSON from `depcruise --output-type json {files}`.
  The message is the violated rule's `comment` (the rule is found by name in `summary.ruleSetUsed.forbidden`), or `imports <target>` when it has none.
  It runs with `{files}` like any file-scope linter, in the fast or the full tier.
- `import-linter`: the text report of `lint-imports`.
  The loop runs it with `COLUMNS=10000`, so rich does not wrap long edges.
  It reads forbidden, layers and independence output.
  Each importing module of a broken contract is one finding, with the contract name as the rule and the dotted module as a path suffix (`a.b.c` is `a/b/c.py`, and also matches `a/b/c/__init__.py`).
- `junit`: the JUnit XML that a test run writes, for JVM architecture tests (ArchUnit, Konsist).
  The linter has `"report": "<glob relative to the linter's cwd>"`, for example `build/test-results/test/TEST-*.xml` or `target/surefire-reports/TEST-*.xml`.
  The command is the plain test command, with no shell and no `cat`.
  After it exits, the loop reads every file that matches the glob and is not older than the moment the command started; it ignores stdout.
  A non-zero exit is normal, since failing tests exit non-zero.
  One `*` per path segment is supported in the glob; absolute paths, `..` and `\` are refused.
  When no file matches the glob, the hook prints a note, so a wrong path is visible; report files up to 2 seconds older than the command start still count.
  Each source reference in a failure message (`(Foo.java:12)`, or an absolute `.../X.kt:12`) is one finding, with the package path and file name as path suffix and the test case name as rule; a failure without a reference is one finding for the whole project (`file` empty).

`import-linter` and `junit` linters have `"scope": "project"`.
A project-scope linter checks the whole project, so its command has no `{files}`, it must be in the `full` tier, and the installer refuses anything else.
The loop runs it once, at the end of the turn, when at least one edited file has one of its `extensions`.
The fast tier never runs project-scope linters.

Project-scope findings do not use changed lines.
A finding blocks when its file is an edited file, or an edited file path ends with `/<file>`, so a suffix such as `com/acme/Foo.java` matches `src/main/java/com/acme/Foo.java`.
A finding with no file blocks when an edited file has one of the linter's extensions.
A project-scope run that exits non-zero and finds nothing (a build error, a missing config) is not counted as clean: the hook prints one `codemyrules: <name> failed: <reason>` line instead.

JVM architecture tests belong in the full tier only when one filtered run takes less than 30 seconds, for example `./gradlew test --tests '*ArchitectureTest'`.
A slower run belongs in CI only.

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

## pi

`codemyrules install <project-dir> --harness pi` writes `.pi/extensions/codemyrules.js` instead of the Claude Code hooks; `--harness claude,pi` writes both.
A reinstall without `--harness` keeps the harnesses already installed.
A first install without `--harness` installs for the one harness the project has setup for (`.claude/`, `.pi/`, `.opencode/` or `opencode.json`, `.github/hooks/` or `.github/copilot-instructions.md`, `.gemini/` or `GEMINI.md`), Claude Code when it has none, and refuses when it has more than one.
The extension re-exports `pi.mjs` from the pinned copy and runs the same checks as the hooks:
- `tool_call` on `edit` and `write`: the guard; a flagged edit opens pi's confirm dialog, and a no blocks it.
  Without a UI (print or JSON mode) a flagged edit is refused, since nobody can be asked.
- `tool_call` and `tool_result` on `bash`: the shell guard; its message to undo the change is added to the tool result.
- `tool_result` on `edit` and `write`: the fast tier; findings are added to the tool result.
- `agent_before_settle`: the full tier; findings go back as a hidden message with one more turn, and after that one retry the user sees what is still failing.

pi loads a project extension only once the project is trusted (`/trust`, or `-a` for one run).
Once it has seen `loop.json`, the extension keeps checking until pi restarts, so a command that deletes `loop.json` cannot switch it off; the same holds for the opencode plugin.
The file is git-excluded and protected like the rest of the setup.

## opencode

`codemyrules install <project-dir> --harness opencode` writes `.opencode/plugins/codemyrules.js`, an opencode 2 plugin; harnesses combine as with pi (`--harness claude,opencode`).
The plugin re-exports `opencode.mjs` from the pinned copy and runs the same checks:
- the `evaluate` permission hook on `edit`, which opencode asks for before every `edit`, `write` and `patch`: the guard.
  A flagged edit becomes a permission question with the reason; with nobody to ask (`opencode run`), opencode refuses it.
  `patch` is checked from the diffs on the permission request.
- `execute.before` and `execute.after` on `shell`: the shell guard; its message to undo the change is added to the tool result.
- `execute.after` on the edit tools: the fast tier; findings are added to the tool result.
- the `experimental.idle` session hook: the full tier; findings go back once as a synthetic message, which starts one more turn.

opencode gives plugins no way to show the user a notice, so what pi and Claude Code show only the user (setup problems, what is still failing after the one retry) is not shown.
With `--auto`, opencode approves every question itself, the guard's included.
opencode 1.x plugins cannot ask the user, so the loop needs opencode 2.

## GitHub Copilot CLI

`codemyrules install <project-dir> --harness copilot` writes `.github/hooks/codemyrules.json`, Copilot CLI hooks in the camelCase format; harnesses combine as with pi (`--harness claude,copilot`).
Each hook runs `codemyrules hook copilot <event>` from the pinned copy, with the project root as its folder:
- `preToolUse` on `edit` and `create`: the guard; a flagged edit returns `permissionDecision: "ask"` with the reason, and Copilot asks the user.
  In autopilot mode and in the cloud agent, Copilot treats "ask" as "deny".
- `preToolUse`, `postToolUse` and `postToolUseFailure` on `bash` and `powershell`: the shell guard; its message to undo the change goes back as `additionalContext`.
- `postToolUse` on `edit` and `create`: the fast tier; findings go back as `additionalContext`.
- `agentStop`: the full tier; findings go back once with `decision: "block"`, which starts one more turn, and after that one retry the user sees what is still failing (stderr with exit code 2).

A hook that runs past its timeout lets the tool call through, so the guard fails open on a timeout (10 s).
The hooks file is git-excluded, so the cloud agent, which reads only committed hooks, does not run the loop.
Edits through other tools (for example `apply_patch`, if a model gets it) are not checked and not recorded for the end-of-turn check.

## Gemini CLI

`codemyrules install <project-dir> --harness gemini` merges the hooks into `.gemini/settings.json`; harnesses combine as with pi (`--harness claude,gemini`).
The file is git-excluded.
Each hook runs `codemyrules hook gemini` from the pinned copy; the event is `hook_event_name` in the payload.
The command holds the absolute path of the pinned copy, so a project that moves needs a reinstall.
- `BeforeTool` on `write_file` and `replace`: the guard; a flagged edit returns `decision: "ask"` with the reason, and Gemini asks the user, also in YOLO mode.
  The `ask` decision is undocumented in Gemini CLI (google-gemini/gemini-cli#28046); a headless `gemini -p` run refuses a flagged edit, but Gemini CLI 0.70 then hangs (a Gemini bug: any hook `ask` in headless mode does it), so headless runs need a timeout.
- `BeforeTool` and `AfterTool` on `run_shell_command`: the shell guard; its message to undo the change goes back to the agent.
- `AfterTool` on `write_file` and `replace`: the fast tier; findings go back as `additionalContext`.
- `AfterAgent`: the full tier; findings go back once with `decision: "deny"`, which starts one more turn, and after that one retry the user sees what is still failing.

The installer refuses a `.gemini/settings.json` that git tracks, that has comments, that is not valid JSON or that is not a JSON object, and writes nothing.
A `.gemini/` folder that holds only `config.yaml` and `styleguide.md` (Gemini Code Assist on GitHub) does not count as Gemini CLI setup for a first install.
When `.gemini/settings.json` holds codemyrules hooks but no longer parses (comments added by hand, say), `uninstall` refuses and removes nothing, so the hooks do not outlive the pinned copy they run; `status` reports it.
Gemini runs project hooks only in a trusted folder, and reads project settings only from the folder it starts in.
The `BeforeTool` commands fail closed (a `|| exit 2` suffix in bash, the same check in PowerShell); the PowerShell form is tested only as a string.
A hook that runs past its timeout is killed and counts as a non-blocking error with no output, so a timed-out `BeforeTool` hook lets the call through, as in Claude Code: the guard fails open on a timeout (10 s).
Edits through other tools are not checked.
Verified end to end with Gemini CLI 0.70.0 on macOS: the guard prompt (also in YOLO), the headless refusal, the shell guard, both lint tiers and the fail-closed suffix; not on Windows.

## Codex

`codemyrules install <project-dir> --harness codex` merges the hooks into `.codex/hooks.json`; harnesses combine as with pi (`--harness claude,codex`).
The file is git-excluded.
Each hook runs `codemyrules hook codex <project-dir>` from the pinned copy, by absolute path: Codex has no project folder variable and runs hooks in the folder the session started in, so a project that moves needs a reinstall.
Codex gets the lint loop only, no guard: a Codex `PreToolUse` hook can allow or deny a call but not ask the user, and codemyrules never denies without asking (see the decision on harnesses without ask).
- `PostToolUse` on `apply_patch`: the fast tier on every file the patch added, updated or moved; findings go back as `additionalContext`, with `additionalContextLimit: 0` (on this hook only) so Codex does not cut them at 2500 characters.
- `PreToolUse` and `PostToolUse` on `Bash`: the before/after snapshot, so files a command changed get the fast tier too; the guard's reasons are not reported.
- `Stop`: the full tier; findings go back once with `decision: "block"`, which Codex turns into one more prompt, and after that one retry the user sees what is still failing as a `systemMessage`.

Codex runs project hooks only in a trusted project, and only hooks the user reviewed and trusted (`/hooks`); a changed hook needs trust again.
The installer refuses a `.codex/hooks.json` that git tracks, has comments, is not valid JSON or is not a JSON object, as for Gemini.
CI is the safety net for ignore comments and lint config changes in Codex.

Verified end to end with Codex CLI 0.166.0 on macOS: the shell path and the `Stop` retry with a local model through Ollama, and the `apply_patch` path with a scripted model (Codex against a fake Responses endpoint); not on Windows.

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

## Sharing with the team

The first install is private, so an experiment affects only the user who ran it.
Moving the loop to the shared `.claude/settings.json` and tracked scripts is a later, separate step, done only when the user asks and approves the exact change.
