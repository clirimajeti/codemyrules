---
name: codemyrules
description: Turn a project's decisions, coding patterns and agent-doc instructions into lint rules across its whole stack, slim the CLAUDE.md / AGENTS.md / instructions files those rules now cover, and set up a private, silent lint feedback loop for Claude Code. Routes JS/TS/Vue/Svelte to eslint-pattern-rules and Java, Kotlin, Python, Go, C#, PHP, Rust, Ruby and PowerShell to backend-pattern-rules, routes layers, module boundaries and cycles to archmyrules when the user asks for architecture, merges their candidates into one selection, and builds what the user picks. Use when the user wants to turn their decisions, patterns or agent docs into rules, slim or shrink CLAUDE.md or AGENTS.md, set up lint feedback for agents, or names codemyrules. Not for fixing existing lint errors or tuning an off-the-shelf linter config.
version: "0.12.0"
metadata:
  author: clirimajeti <clirimajeti@gmail.com>
  tags: [lint, agent-docs, claude-md, hooks, code-quality]
---

# codemyrules

Every prose rule in CLAUDE.md, AGENTS.md or an instructions file is read in every agent session, whether the task needs it or not, and the agent can still ignore it.
A lint rule costs nothing until it is broken, and then it says exactly what is wrong.
This skill turns a project's conventions into rules, slims the agent docs those rules now cover, and sets up a feedback loop so the agent meets the rules while it codes.

It is a manager over three skills and does not repeat their work:
- `eslint-pattern-rules`: JavaScript, TypeScript, Vue, Svelte, including Node backends.
- `backend-pattern-rules`: Java, Kotlin, Python, Go, C#, PHP, Rust, Ruby, PowerShell and other languages ast-grep parses.
- `archmyrules`: the architecture of TS/JS, Python, Java and Kotlin code (layers, module boundaries with public APIs, cycles between modules), confirmed in a model doc and enforced in the project's own architecture tools.

Invoke each with the Skill tool when it is installed.
Otherwise ask the user for the path to its `SKILL.md`, read it, and follow it from there, with its `references/` beside it.
The two pattern sub-skills have the same steps (1 detect, 2 pick, 3 design, 4 write, 5 verify, 6 agent-doc cleanup, 7 report), the same coverage labels and the same report shape.
archmyrules has its own steps; when codemyrules drives it, it stops at its hand-back (its "Hand-back to codemyrules" section) and continues with the picks.

Nothing is written to the project without the user's approval: no rule, config change, doc edit, hook or baseline.
The mode question below is that approval for everything automatic mode builds.
The sub-skills ask the same mode question; hand them the answer from step 0 so it is asked once.

## 0. Scope and mode

Before anything else, ask the scope, then the mode, each in its own single-select `AskUserQuestion` call: the mode call comes only after the scope is answered.

The scope, first call (header `Scope`):
- **Code patterns (Recommended)**: conventions in the code and the docs, through the two pattern sub-skills, as described in the rest of this file.
- **Architecture**: layers, module boundaries and cycles, through archmyrules only.
- **Both**: archmyrules first, then the two pattern sub-skills.

Skip the question only when the request says `--architecture` or `--patterns`, or explicitly asks for architecture rules or for code-pattern rules ("enforce our layers and module boundaries", "only code patterns, no architecture"); take that scope, and a request that asks for both is Both.
A request to turn agent docs or decisions into lint rules does not name a scope: ask.
With nobody to answer and no such word, use Code patterns.

The mode, second call (header `Mode`):
- **Automatic (Recommended)**: build every recommended candidate (step 3), install the feedback loop and write the baseline without asking.
  Ask only at the critical points: a change to an agent doc or decision record, a contradiction between doc and code, a `high` risk candidate, and a new dependency for an architecture rule.
- **Manual**: pick the rules yourself from one selection with the recommended ones marked, and approve each later step.

When the user already said which mode in the request, skip the question.
When the user said to go ahead with your recommendations, that is automatic, also when they are away; with the user present, archmyrules still asks its step 6 questions, because both modes confirm the architecture doc.
**Nobody to answer** means no one can reply: a headless or CI run, or a user who says they are away.
Then, with no mode word, use manual and build nothing that needs a pick.
In automatic mode with nobody to answer, build the recommended pattern candidates, but do none of the critical points: change no agent doc or decision record, resolve no contradiction, build no `high` risk candidate, and list each of them in the report with your recommended answer.
The one exception is archmyrules: it builds only its `status: 'rule'` proposals that need no new dependency and are not boundaries of guessed modules, keeps the model doc at `status: draft`, and lists the rest in the report; codemyrules does not override it.
When the scope question is skipped, ask only the mode; when both are skipped, ask nothing.

## 1. Detect the stacks

The project is the current working directory, unless the user names another folder.
Do not look for it elsewhere: a copy of the same repository in another folder is not the project.

Look these up rather than asking:
- **JS/TS**: `package.json`, `tsconfig.json`, `.vue`, `.svelte`, `.ts`, `.js` sources, and where they live (`frontend/`, `apps/web/`, the root).
  Note its linter: ESLint (`eslint.config.*`, `.eslintrc*`), oxlint (`.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.ts`, `oxlint` in the lint script), or Biome (`biome.json`, `biome.jsonc`).
  ESLint or oxlint goes to `eslint-pattern-rules`, which takes the ESLint path whenever the project runs ESLint at all.
  Biome is not supported yet: build nothing for that stack and say so in the report.
- **Other backend languages**: `pom.xml`, `build.gradle(.kts)`, `pyproject.toml`, `go.mod`, `*.csproj`, `composer.json`, `Cargo.toml`, `Gemfile`, and PowerShell sources (`.ps1`, `.psm1`, a `PSScriptAnalyzerSettings.psd1`).
  Goes to `backend-pattern-rules`.
- **Generated code**: generator markers such as `.yo-rc.json`, `.jhipster/`, `.openapi-generator/`, `@Generated`, or `DO NOT EDIT` headers.
  Note which source folders a generator owns: a rule still guards new code there, but existing hits are fixed in the generator's template or blueprint, and hand edits are lost on the next run.
- **Shared context, detected once here**: agent docs (always loaded or on demand), decision records, and the CI steps that run lint.
  Hand them to every sub-skill in step 2 instead of letting each detect them again.
- **An architecture model**: the first `.md` file git knows or would track (not ignored) with `<!-- archmyrules:model -->` alone on its line and, inside the block, a ```json fence that parses with `archmyrules: 1`; check `docs/architecture.md` first.
  A marker in prose or in a code span does not count.
  The model doc can be another file, such as `docs/architecture/model.md`, when the team owns its own `docs/architecture.md`.
- **A previous run**: `.claude/codemyrules/baseline.json`.
  When it exists, run `node <skill-dir>/scripts/measure.mjs report <project-dir>` now, for step 7, and `codemyrules status <project-dir>` to see whether the loop's hooks still run.
  Hooks that run copies from before the npm package, a CLI that is missing, or a package that is not pinned, are reinstalled in step 5 with the project's own `loop.json`.
  A pinned version older than the global package is not updated on its own: name both versions in step 5 and let the user decide.

Count with `rg -c` and `rg --files`, always with a path (with several `-g` globs the last matching one wins, so put exclusions like `-g '!*.spec.ts'` after the includes), and leave out vendored and generated folders (`node_modules/`, `dist/`, `build/`, `target/`).
A repository with both stacks: note each stack's root folder, so every candidate has one owner.

Route by the scope from step 0:
- **Code patterns**: each source root to its pattern sub-skill, as above.
  When a model exists, hand its path to the pattern sub-skills: archmyrules owns the layer, module-boundary and module-cycle rules, so they drop their layer, module-boundary and module-cycle candidates, and the report says so in one line.
- **Architecture**: archmyrules only, for every TS/JS, Python, Java and Kotlin source root; the pattern sub-skills do not run.
  A root in another language gets no architecture rules: say so in the report.
- **Both**: archmyrules as for Architecture, and each source root to its pattern sub-skill.

Done when every source root has its sub-skill, or the user knows which one has none.

## 2. Discover

**Architecture or Both**: run archmyrules first, its steps 1 to 6, with the mode and the shared context from step 1.
Its step 6 asks the user to confirm the model; then it stops before its own selection with its hand-back:
- the model doc's path and `status`; use this path wherever this file needs the model doc, never an assumed `docs/architecture.md`
- per rule: `id`, `kind`, `tool`, its violation count, `source` and `needsDependency` (the package and pinned version with the manifest it goes into, or `none`)
- the open questions, each with its recommended answer

A `source: 'existing'` rule is the team's: it is listed only so no other candidate repeats it, and it is never built or changed.
With a user present, the hand-back's `status` is `confirmed`.
If it is still `draft`, ask the user to confirm the model doc (archmyrules' step 6) before anything is built, in either scope.
On a repo whose model is already `status: confirmed`, archmyrules runs its drift check instead and hands back the new and changed rules in the same form.

**Code patterns or Both**: run each matched pattern sub-skill's step 1 and its discovery (its step 2, through `references/discovery.md`) up to and including the labelling, unchanged except that the shared context from step 1 here is reused, not detected again.
Stop before its selection dialog: step 3 here selects once for every sub-skill.
When the user named one convention, run only the sub-skill that owns its stack, and its step 2 as written.
In Both, hand them the model doc path from archmyrules' hand-back, so they drop their layer, module-boundary and module-cycle candidates; archmyrules owns those.

Keep from each pattern sub-skill, for steps 3 to 6:
- every candidate with its label, risk, flagged files, why-sentence and evidence
- the lint config files, rule folders and baseline files its step 1 found
- the lint tools the project runs and how (the command, a pinned version, a CI step)
- the agent docs and the lines that state each candidate's convention

Done when archmyrules has handed back, when the scope includes architecture, and each pattern sub-skill has labelled its candidates.

## 3. One selection

Merge every candidate from the pattern sub-skills into one list: project candidates, `built, not enabled`, `switched off` and general ones together, never split by family (no separate call for general, bug-prevention or style rules).
Order it by the sub-skills' rules: coverage (`documented, not enforced` and `built, not enabled` first), then always-loaded agent-doc lines before on-demand ones, then risk, then fewest flagged files; general and `switched off` candidates after the project ones.
An agent-doc rule the agent does not load today (a linked file, a folder doc outside where it works) is where a rule changes the most, and an always-loaded line is where deleting prose saves context in every session.

**Recommended** is every candidate whose risk is below `high`, except `switched off` ones (someone decided against them) and general ones with no hits and no tool the project already runs for them.
`covered` candidates appear only as notes, and `contradicted` ones only as their question.

Architecture rules from archmyrules' hand-back join the same selection, apart from the pattern candidates and ahead of them.
**Recommended** is every architecture rule in the hand-back that is not `existing`: the `rule` proposals and those the user said yes to in archmyrules' step 6; `existing` rules are not candidates.
A rule whose `needsDependency` is not `none` names the exact change (the package, its pinned version and the manifest it goes into): picking the rule approves that dependency, no dependency is added without that pick, and automatic mode asks about such a rule instead of building it.
archmyrules' step 6 already asked its questions: ask here only what its hand-back still lists as open, in the same call, ahead of the rules, each with its recommended answer first.
With a user present that is normally nothing but the dependency approvals, which are the rule options themselves.

**Automatic mode:**
- Build every recommended candidate without asking, and name each in one line with its reason ("low risk, 1 file").
- Ask in one `AskUserQuestion` call, and only when there is something to ask: each contradiction as a single-select ("update the doc to match the code" or "enforce the doc"), archmyrules' questions still open after its step 6, the architecture rules that need a new dependency as one multi-select ("These rules need a new dependency, which should I add?"), and the `high` risk candidates as one multi-select ("These rules are high risk, which should I build?").
  More than 4 questions: split them into consecutive calls of at most 4, in this order.
- Everything not recommended and not asked goes to the report as not built.

**Manual mode:**
- One `AskUserQuestion` call with every candidate, `multiSelect: true`, up to 4 options per question and 4 questions per call.
  Fill the questions in list order, architecture, frontend and backend in separate questions, each naming its side ("Which of these architecture rules should I build?", "Which of these frontend rules should I build?").
  Put `(Recommended)` at the end of each recommended option's label.
  Each option's description is the why-sentence plus the flagged files and the risk; a general rule also names its standard value; an architecture rule names its kind, tool, violation count and the dependency it needs.
- Contradictions are single-select questions in the same call, ahead of the rest.
- Past 16 options in one call, offer the recommended ones first and list the rest in the report.
- More than 4 questions (contradictions, open questions and rule questions together): split them into consecutive calls of at most 4, in the order above, and build nothing until the last one is answered.

Without the tool, list the candidates in chat, recommended ones marked, and ask for names.
In manual mode, build nothing until the user answers.

**Nobody to answer**: in manual mode build no pattern candidate, in automatic mode only the recommended ones (step 0), and in both only the architecture rules archmyrules' own rule allows: from `status: 'rule'` proposals, with `needsDependency: none`, and not boundaries of guessed modules.
Put every other candidate, every open question with its recommended answer, and every dependency not added in the report.

Done when every candidate is built, picked, not picked, asked, or a note.

## 4. Build

Hand the picked architecture rules, with the answers to archmyrules' open questions and the approved dependencies, back to archmyrules, and follow its steps 8 to 12 for them: build, verify, baseline, agent docs, and the hand-over of loop entries and protect paths for step 5.
Keep each built rule's file, tool, baseline file and baselined violations for steps 5 to 7.

Hand each picked pattern candidate to the sub-skill that owns its stack and follow that sub-skill's steps 3 to 6 for it: design, write, verify, agent-doc cleanup.
A `built, not enabled` or general candidate is a config change, as the sub-skill describes.
In automatic mode, answer the sub-skill's design questions with its recommended default, unless the answer changes a doc, and list each answer for step 7.
Note each rule's open hits on the real code from its verify step, and its layer (main config or suggestions layer), for steps 5 and 6.
A rule the existing code breaks goes into the sub-skill's suggestions layer at `error`, never into the main config at `warning`: at `warning` the loop would never show it, and these are the rules agents break by copying nearby code.

The agent-doc cleanup always asks, in both modes: it changes a doc.
In automatic mode, ask all doc edits from every picked candidate in one `AskUserQuestion` call after the builds, not one call per rule; archmyrules' step 11 questions (its pointer line and the agent-doc lines its rules cover) go into the same call.
In the agent-doc cleanup, when the user keeps a one-line pointer, propose where it goes in the same question: a `CLAUDE.md` in the folder the rule applies to, or an instructions file with an `applyTo` glob such as `.github/instructions/domain.instructions.md`, rather than the root doc.
Then the pointer loads only when the agent works in that folder.
Offer the root doc as the other option when the rule applies to the whole repo.

Done when every picked candidate is built and verified, or reported as not built with the reason.

## 5. Offer the feedback loop

The loop runs the project's lint setup in Claude Code hooks: a guard before each edit and around each shell command, a fast check after each edit (also one made through a shell command), and a full check at the end of each turn.
It is private (`.claude/settings.local.json` and `.git/info/exclude`) and silent when clean.
[`references/feedback-loop.md`](references/feedback-loop.md) explains it; read it before offering.
Offer it only when you are running in Claude Code, pi, opencode 2, the GitHub Copilot CLI, the Gemini CLI or Codex, and always pass the harness you are running in to the install command below: `--harness claude`, `--harness pi`, `--harness opencode`, `--harness copilot`, `--harness gemini` or `--harness codex`.
In pi, the guard asks through pi's confirm dialog, and pi loads the extension only in a trusted project, so say that in the report.
In opencode, the guard asks through opencode's permission prompt, and `--auto` approves it, so say that in the report.
In the Copilot CLI, the guard asks through Copilot's permission prompt, and in autopilot mode Copilot refuses a flagged edit, so say that in the report.
In the Gemini CLI, the guard asks through Gemini's approval prompt, a headless `gemini -p` run refuses a flagged edit but then hangs because of a Gemini bug (so headless runs need a timeout), project hooks run only in a trusted folder, and the installer refuses a `.gemini/settings.json` that git tracks, so say that in the report.
In Codex, the loop has the lint feedback only and no guard, because a Codex hook cannot ask the user; Codex runs project hooks only in a trusted project after the user trusts them in `/hooks`, and the installer refuses a `.codex/hooks.json` that git tracks, so say all of that in the report.
In any other harness, skip this step and the baseline, and say in the report that the feedback loop needs Claude Code, pi, opencode 2, the GitHub Copilot CLI, the Gemini CLI or Codex and is not available here.

Draft the config in a temporary file outside the project, as `loop.json`:

```json
{
  "linters": [
    { "name": "ast-grep", "format": "ast-grep", "command": ["node_modules/.bin/ast-grep", "scan", "-c", "sgconfig.suggestions.yml", "--json=compact", "{files}"], "extensions": [".kt", ".java"], "tier": "fast" },
    { "name": "eslint", "format": "eslint", "command": ["node_modules/.bin/eslint", "-c", "eslint.config.suggestions.mjs", "--format", "json", "{files}"], "extensions": [".ts", ".vue"], "tier": "full" },
    { "name": "ruff", "format": "ruff", "command": ["ruff", "check", "--output-format=json", "{files}"], "extensions": [".py"], "tier": "full" },
    { "name": "oxlint", "format": "oxlint", "command": ["node_modules/.bin/oxlint", "-c", ".oxlintrc.suggestions.json", "--format", "json", "{files}"], "extensions": [".ts", ".tsx"], "tier": "fast", "cwd": "frontend" },
    { "name": "detekt", "format": "sarif", "command": ["java", "@build/detekt-loop/detekt.args", "--config", "config/detekt.yml", "--build-upon-default-config", "--input", "{files-joined}", "--report", "sarif:{report}"], "extensions": [".kt"], "tier": "full", "exclude": ["billing/**"] },
    { "name": "detekt-billing", "format": "sarif", "command": ["java", "@../build/detekt-loop/detekt.args", "--config", "../config/detekt.yml", "--config", "detekt-billing.yml", "--build-upon-default-config", "--baseline", "detekt-baseline.xml", "--input", "{files-joined}", "--report", "sarif:{report}"], "extensions": [".kt"], "tier": "full", "cwd": "billing" },
    { "name": "psscriptanalyzer", "format": "psscriptanalyzer", "command": ["pwsh", "-NoProfile", "-NonInteractive", "-File", ".claude/codemyrules/pkg/skills/codemyrules/scripts/core/psscriptanalyzer.ps1", "-Settings", "PSScriptAnalyzerSettings.suggestions.psd1", "{files}"], "extensions": [".ps1", ".psm1"], "tier": "full" }
  ],
  "protect": ["**/eslint.config.*", "**/.eslintrc*", "**/.oxlintrc*", "**/oxlint.config.*", "sgconfig*.yml", "ast-grep/**", "eslint-rules/**", "**/oxlint-rules/**", "**/detekt-baseline.xml"]
}
```

- **Fast tier**: ast-grep only when the project has an `sgconfig.yml` (or the command passes `-c <path>` to one), run the way the project runs it; without one every scan fails, so leave ast-grep out, and the installer refuses such a config; ESLint only through `eslint_d` when the project has it (`["eslint_d", "--format", "json", "{files}"]`).
  oxlint qualifies as an installed binary (`node_modules/.bin/oxlint`, format `oxlint`).
  Only an installed binary: `node_modules/.bin/ast-grep` or `ast-grep` on `PATH`.
  A package runner (`npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `bunx`) resolves the package on every edit, about 0.4 s warm and seconds or a download cold, and a run past the time budget counts as clean, so the installer refuses one in the fast tier.
- **Full tier**: ESLint, ast-grep, Ruff, oxlint (only through a package runner) and PSScriptAnalyzer, each only when the project runs it; ast-grep here when the project runs it only through a package runner.
  Through `npx`, name the package `@ast-grep/cli` with `-p` and pin the version the project uses: `npx ast-grep` alone resolves an unrelated npm package.
  The end-of-turn check runs both tiers, so list each linter once, in the fastest tier it qualifies for.
- **PSScriptAnalyzer**: always the full tier, through the wrapper the package ships (the pinned path in the example, relative to the folder the linter runs in), with `-Settings` naming the settings file the loop runs; `pwsh` 7 only, Windows PowerShell 5.1 cannot run the wrapper.
  Every finding blocks, whatever its severity, so the settings file the loop runs lists in `IncludeRules` only the rules the project enforces.
- **detekt** (Kotlin projects that run detekt): the detekt command-line tool, never the Gradle task, in the full tier with `"format": "sarif"`, as [`references/feedback-loop.md`](references/feedback-loop.md) "detekt" describes.
  It takes the files as one element, `"{files-joined}"` for detekt 2 (joined with the path separator) or `"{files-comma}"` for detekt 1, and writes SARIF only to a file: `"--report", "sarif:{report}"`.
  Pass the same `--config` files, `--build-upon-default-config` and `--baseline` the project's Gradle build passes.
  When the project has its own detekt rules (`detektPlugins`), start the tool with `java @<args file>` from a small Gradle task that writes the class path, so the loop runs the project's own detekt version and rules; the plan then includes that task and the one-time command, and `build/` must be ignored by git.
- **Modules with their own detekt config**: when a module's Gradle build passes its own config or baseline (`detekt { config.setFrom(...) }`, `baseline = file(...)`), give it its own entry with `"cwd"` set to the module and the configs in the build's order (a later `--config` overrides an earlier one key by key), and add the module's path to the general entry's `"exclude"`, so no file is checked twice.
- **Never**: a Gradle or Maven build (Gradle detekt, Error Prone); those stay in CI.
  The one exception is archmyrules' JVM architecture tests (ArchUnit, Konsist), when one timed run takes under 30 seconds (below).
- **Architecture**: add each loop entry archmyrules handed over in step 4, as [`references/feedback-loop.md`](references/feedback-loop.md) "Architecture formats and project scope" describes.
  `dependency-cruiser` runs with `"{files}"` like any file-scope linter, in the fast or the full tier.
  `import-linter` and `junit` have `"scope": "project"`, no `"{files}"`, and the `full` tier only; a `junit` entry also has `"report"`, a glob for the JUnit XML files the test run writes.
  JVM tests get an entry only when one timed run takes under 30 seconds; otherwise they stay in CI, and the report says so with the time measured.
  ESLint-based rules (eslint-plugin-boundaries, `import/no-restricted-paths`, Nx) run in the project's `eslint` entry: when the loop already has one for that config, add nothing.
- **Suggestions layer**: when a sub-skill built one, the loop runs it instead of the main config (`-c eslint.config.suggestions.mjs`, `-c sgconfig.suggestions.yml`, `-c .oxlintrc.suggestions.json`, `-Settings PSScriptAnalyzerSettings.suggestions.psd1`, as in the example), so rules the existing code breaks still guard every changed line; without one, drop the `-c`.
- `command` is the project's own invocation with JSON output, and `"{files}"` (or `"{files-joined}"` / `"{files-comma}"`) is its own element, except in a project-scope entry, which has none.
  `{report}` inside an element is a temporary file the tool writes its report to; the loop reads that file instead of stdout.
  `"exclude"`: project-relative path patterns the entry skips.
  `extensions` are the file types that linter covers in this project.
- **Monorepos**: when a linter and its config live in one package (`apps/web/` with its own `node_modules` and `eslint.config.mjs`), add `"cwd": "apps/web"` and write `command` as it runs from there; list one entry per package that lints differently.
  The linter then starts in that folder and gets only the edited files inside it, so another package's files never reach the wrong config.
- `protect`: paths relative to the project root for every file that decides what counts as a violation: lint configs (`eslint.config.*` including the suggestions config, `.eslintrc*`, `.oxlintrc*`, `oxlint.config.*`, `sgconfig*.yml`, `detekt*.yml`, `ruff.toml`, `checkstyle.xml`, `.golangci.yml`, `**/PSScriptAnalyzerSettings*.psd1`), rule folders (`eslint-rules/**`, `oxlint-rules/**`, `ast-grep/**`, `PSScriptAnalyzerRules/**`, the project's own rule-set module), baseline files, and architecture tests (`*Arch*Test*`, `*TechnicalStructure*`).
  Leave out shared build files such as `package.json`, `pom.xml` or `pyproject.toml`, where an ask on every edit would be noise: the guard already asks for edits to the lint settings inside `package.json`, `pyproject.toml`, `setup.cfg` and `tox.ini`; mention in the report that lint settings inside other build files, such as plugin config in `pom.xml` or `build.gradle`, are not guarded.
  `.claude/codemyrules/` and `.claude/settings.local.json` are always guarded.
- **Architecture `protect`**: the model doc at the path from archmyrules' hand-back (not always `docs/architecture.md`), every file that holds a rule or test archmyrules wrote (`.dependency-cruiser*`, `**/ArchitectureTest.*`, `**/archunit.properties`, the ESLint config), and every baseline file: the dependency-cruiser known-violations file, the ArchUnit `FreezingArchRule` store folder (such as `src/test/resources/archunit_store/**`), and `eslint-suppressions.json`.
  Protect a standalone `.importlinter` file as a whole; never all of `setup.cfg` or `pyproject.toml`: the guard already asks for edits to their import-linter sections (`[importlinter]`, `[importlinter:contract:<name>]`, `[tool.importlinter]`), as for the other lint settings above.

The installer validates the config (formats, tiers, `command` as a list with `"{files}"` (or a joined form) or a project-scope entry without it, every `-c` or `--config` path existing, the `@` argument file of a `java` command existing, `exclude` as a list, the command's tool installed (on `PATH`, or a path in the project), on Windows a tool Node can start without a shell (an `.exe`, not an npm `.cmd` shim: run the tool's JavaScript entry through `node` instead), `protect` as a list) and refuses a broken one with a message per field, before it writes anything.
The installer copies the globally installed `codemyrules` npm package into `.claude/codemyrules/pkg/`, records its version and sha256 in `pin.json`, and the hooks run that copy, so an npm update reaches the project only when the installer runs there again.
Check it with `codemyrules --version`: when it is missing or older than this skill's `version`, the plan starts with `npm install --global codemyrules@<version>`, with `<version>` set to this skill's version, approved together with the loop, and run before the installer.
Run the installer as a dry run and show its plan:

```bash
node <skill-dir>/scripts/install.mjs <project-dir> --config=<tmp>/loop.json
```

In automatic mode, run the same command with `--apply` and put the plan in the report.
In manual mode, ask one `AskUserQuestion`: install the loop as planned, or skip it.
Show the hook config, the files it creates and the `.git/info/exclude` lines in the question or its `preview`.
On a yes, run the same command with `--apply`.
With nobody to answer, do not install, and put the plan in the report.

Done when the loop is installed or declined.

Tests: when the loop was installed in a JS or TS project, run `codemyrules tests detect .` in the project and show the entries and the skipped folders in the same question.
On a yes, run `codemyrules tests detect . --apply`.
It writes `tests` into `loop.json` and records the tests that fail today, so the loop does not report them.
Details: `references/feedback-loop.md`, section Tests.

## 6. Baseline

Only when the loop was installed: write the open hits per rule from step 4 to a temporary JSON file, `{"local/gen-no-direct-fetch": 4, "gen-no-clock-in-domain": 0}`, and run:

```bash
node <skill-dir>/scripts/measure.mjs baseline <project-dir> --rules=<tmp>/rules.json
```

Architecture rules stay out of this file: their violations are in the tools' own baselines, and `measure.mjs` reads the architecture rules, their baselined violations and the model's `status` from the model doc, which it finds by its marker as in step 1.
Rules are keyed by their linter rule id; when two picked conventions share one (two `no-restricted-syntax` entries), they are counted together, so say so in the report or build one of them as a named custom rule.
It records the agent-doc tokens (characters / 4), split into always-loaded docs (root `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, the files they import with `@path`, and the root Copilot, Cursor and Windsurf files) and on-demand docs (folder agent docs, plus the Markdown files any agent doc links to, and the files those link to in turn), plus the rules and their open hits, in `.claude/codemyrules/baseline.json`.
A later run of this skill compares against it.

Done when `baseline.json` exists, or the loop was not installed.

## 7. Report

Keep it short, architecture, frontend and backend apart:
- the scope, and why when it was not asked (named in the request, or Code patterns with nobody to answer)
- architecture, as archmyrules' step 13 lists it: the model doc's path and status, each rule with its tool, file and baselined violations, the baselines, the dependencies added and those not added, and what was not built; with nobody to answer, end it with archmyrules' open questions as a numbered list, each with its recommended answer
- in a Code patterns run on a repo with a model, one line: the pattern sub-skills left layer, module-boundary and module-cycle candidates to archmyrules' model
- the sub-skills' report items: each rule with its hit count, layer (main or suggestions) and a few hits, the config changes as short diffs, install commands, agent-doc lines deleted, shortened or kept with the doc tokens removed (always-loaded and on-demand apart), general rules not picked, conventions not built, and the scan logs
- where each kept pointer went
- the feedback loop: installed (the linters per tier and the protected paths) or not (the plan and how to install it later), and JVM architecture tests left to CI with their measured time
- the baseline: always-loaded and on-demand doc tokens, rule count, open hits; the always-loaded number is the context every session pays for, so report it as tokens per session rather than as a one-off saving
- on a re-run, the output of `codemyrules report --since 30d` (the window: findings, top rules, fix rate, guard stops; then since the baseline): always-loaded and on-demand doc tokens then and now, per rule its open hits at baseline and the failures logged since, the architecture rules and baselined violations then and now, and its advice lines

Pass the report's advice on as proposals, each with its numbers: a rule that keeps failing needs an up-front pointer, a rule caught mostly at the end of the turn belongs in the fast tier, and a doc line for a rule that never failed can likely go.
Present the benefit honestly: the doc tokens removed matter only for always-loaded lines; the larger effect is fewer fix rounds, which shows up in the failure log and in review, not in the character count.
Close with the sub-skills' step 7 round for any design questions answered on the user's behalf.
