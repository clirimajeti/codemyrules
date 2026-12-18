# The feedback loop: detekt, PSScriptAnalyzer and architecture formats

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

### The `loop.json` entries

Use the detekt command-line tool, never the Gradle task, in the full tier with `"format": "sarif"`.
It takes the files as one element, `"{files-joined}"` for detekt 2 (joined with the path separator) or `"{files-comma}"` for detekt 1, and writes SARIF only to a file: `"--report", "sarif:{report}"`.
Pass the same `--config` files, `--build-upon-default-config` and `--baseline` the project's Gradle build passes.
When the project has its own detekt rules (`detektPlugins`), start the tool with `java @<args file>` from a small Gradle task that writes the class path (below), so the loop runs the project's own detekt version and rules; the plan then includes that task and the one-time command, and `build/` must be ignored by git.

```json
{ "name": "detekt", "format": "sarif", "command": ["java", "@build/detekt-loop/detekt.args", "--config", "config/detekt.yml", "--build-upon-default-config", "--input", "{files-joined}", "--report", "sarif:{report}"], "extensions": [".kt"], "tier": "full", "exclude": ["billing/**"] },
{ "name": "detekt-billing", "format": "sarif", "command": ["java", "@../build/detekt-loop/detekt.args", "--config", "../config/detekt.yml", "--config", "detekt-billing.yml", "--build-upon-default-config", "--baseline", "detekt-baseline.xml", "--input", "{files-joined}", "--report", "sarif:{report}"], "extensions": [".kt"], "tier": "full", "cwd": "billing" }
```

**Modules with their own detekt config**: when a module's Gradle build passes its own config or baseline (`detekt { config.setFrom(...) }`, `baseline = file(...)`), give it its own entry with `"cwd"` set to the module and the configs in the build's order (a later `--config` overrides an earlier one key by key), and add the module's path to the general entry's `"exclude"`, so no file is checked twice, as `detekt-billing` above.
Add `**/detekt-baseline.xml` and `detekt*.yml` to `protect`.

### How it runs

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
## PSScriptAnalyzer

Always the full tier, through the wrapper the package ships, with `-Settings` naming the settings file the loop runs; `pwsh` 7 only, Windows PowerShell 5.1 cannot run the wrapper.
The wrapper path is the pinned one, relative to the folder the linter runs in:

```json
{ "name": "psscriptanalyzer", "format": "psscriptanalyzer", "command": ["pwsh", "-NoProfile", "-NonInteractive", "-File", ".claude/codemyrules/pkg/skills/codemyrules/scripts/core/psscriptanalyzer.ps1", "-Settings", "PSScriptAnalyzerSettings.suggestions.psd1", "{files}"], "extensions": [".ps1", ".psm1"], "tier": "full" }
```

Every finding blocks, whatever its severity, so the settings file the loop runs lists in `IncludeRules` only the rules the project enforces.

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

### The `loop.json` entries

Add each loop entry archmyrules handed over in its hand-back.
- `dependency-cruiser` runs with `"{files}"` like any file-scope linter, in the fast or the full tier.
- `import-linter` and `junit` have `"scope": "project"`, no `"{files}"`, and the `full` tier only; a `junit` entry also has `"report"`, a glob for the JUnit XML files the test run writes.
- JVM tests get an entry only when one timed run takes under 30 seconds; otherwise they stay in CI, and the report says so with the time measured.
- ESLint-based rules (eslint-plugin-boundaries, `import/no-restricted-paths`, Nx) run in the project's `eslint` entry: when the loop already has one for that config, add nothing.

**`protect`**: the model doc at the path from archmyrules' hand-back (not always `docs/architecture.md`), every file that holds a rule or test archmyrules wrote (`.dependency-cruiser*`, `**/ArchitectureTest.*`, `**/archunit.properties`, the ESLint config), and every baseline file: the dependency-cruiser known-violations file, the ArchUnit `FreezingArchRule` store folder (such as `src/test/resources/archunit_store/**`), and `eslint-suppressions.json`.
Protect a standalone `.importlinter` file as a whole; never all of `setup.cfg` or `pyproject.toml`: the guard already asks for edits to their import-linter sections (`[importlinter]`, `[importlinter:contract:<name>]`, `[tool.importlinter]`).
