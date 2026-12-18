<h1 align="center"><img alt="codemyrules" src="assets/logo/png/banner.png" width="640" /></h1>
<p align="center">
  <a href="https://www.npmjs.com/package/codemyrules"><img alt="npm" src="https://img.shields.io/npm/v/codemyrules?style=flat-square" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <a href="https://agentskills.io"><img alt="Agent Skill" src="https://img.shields.io/badge/agent-skill-purple?style=flat-square" /></a>
  <a href="https://github.com/clirimajeti/agent-rules-bench"><img alt="Benchmark" src="https://img.shields.io/badge/evidence-agent--rules--bench-green?style=flat-square" /></a>
</p>

<h3 align="center">Turn the rules in your agent docs into lint rules that check every edit and cost no tokens until one breaks.</h3>

A rule in `CLAUDE.md` itself is usually followed: in our benchmark, the agent followed it in all 32 runs.
A rule buried in long docs, or in a doc that `CLAUDE.md` only links to, broke in 17 of 56 runs.
As a lint rule with the feedback loop, the same rules broke in 0 of 56 runs ([data](https://github.com/clirimajeti/agent-rules-bench/blob/main/studies/pooled.md)).
And every line you move from an always-loaded doc into a lint rule stops costing tokens in every session.
A lint rule costs nothing until it is broken, and then it says exactly what is wrong.

codemyrules finds the conventions your code and docs already state, writes them as lint rules, slims the agent docs those rules now cover, and lets the agent meet the rules while it codes.

- **Finds your rules** - majority patterns in your code, your decision records (ADRs), and the rules written as prose in your agent docs.
- **Whole stack** - ESLint or oxlint for JavaScript, TypeScript, Vue and Svelte (Biome not yet); ast-grep or your existing linter for Java, Kotlin, Python, Go, C#, PHP, Rust and Ruby; PSScriptAnalyzer for PowerShell.
- **Slimmer agent docs** - every doc line a new rule covers can be deleted, shortened to a pointer, or kept.
- **Silent feedback loop** - the agent sees a broken rule seconds after it writes the code, not days later in review; a passing check costs no tokens.
- **Tests** - for JS and TS projects with vitest or jest, the end of a turn runs the tests that relate to the changed files, after the linters.
  Known failures and flaky tests never block.
  A background run every 5 code edits reports as context only.
  Set it up with `codemyrules tests detect . --apply`, see [the test loop reference](skills/codemyrules/references/loop-tests.md).
- **A smaller model is enough** - in our benchmark, Haiku with rules broke no convention in 104 runs; Sonnet without rules broke one in 40 of 200 runs, at ten times the cost (exploratory, [details](#a-smaller-model-with-rules)).
- **Asks first** - no rule, config change, doc edit, hook or baseline is written without your yes.

## Quick Start

In Claude Code:

```bash
claude plugin marketplace add clirimajeti/codemyrules
claude plugin install codemyrules@codemyrules
```

This also installs the three sub-skills codemyrules drives, [`eslint-pattern-rules`](https://github.com/clirimajeti/eslint-pattern-rules), [`backend-pattern-rules`](https://github.com/clirimajeti/backend-pattern-rules) and [`archmyrules`](https://github.com/clirimajeti/archmyrules), as dependencies.

The feedback loop's hooks ship as the [`codemyrules`](https://www.npmjs.com/package/codemyrules) npm package.
The skill installs it when you set up the loop, or install it yourself:

```bash
npm install -g codemyrules
```

Then ask in your own words.
The skill is model-invoked, so there is no command to remember:

- "Turn our ADRs and AGENTS.md into lint rules."
- "Our CLAUDE.md is too long. Which of it could a linter enforce instead?"
- "Set up lint feedback for agents in this repo."

Not on Claude Code? Open the install section for your harness:

<details>
<summary><strong>Install for pi</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s -a pi; done
```

Then ask in your own words, as above.
The skill installs the feedback loop as a pi extension in `.pi/extensions/`.
pi loads it only in a trusted project: run `/trust` once, or start pi with `-a`.

</details>

<details>
<summary><strong>Install for opencode</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s -a opencode; done
```

Then ask in your own words, as above.
The skill installs the feedback loop as an opencode plugin in `.opencode/plugins/`; it needs opencode 2.

</details>

<details>
<summary><strong>Install for GitHub Copilot CLI</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s -a github-copilot; done
```

Then ask in your own words, as above.
The skill installs the feedback loop as Copilot CLI hooks in `.github/hooks/codemyrules.json`.
Copilot runs repository hooks only in a trusted folder: trust the project when Copilot asks, or add it to `trustedFolders` in `~/.copilot/config.json`.

</details>

<details>
<summary><strong>Install for Gemini CLI</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s -a gemini-cli; done
```

Then ask in your own words, as above.
The skill installs the feedback loop as Gemini CLI hooks in `.gemini/settings.json`.
Gemini runs project hooks only in a trusted folder: trust the project when Gemini asks.

</details>

<details>
<summary><strong>Install for Codex</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s -a codex; done
```

Then ask in your own words, as above.
The skill installs the feedback loop as Codex hooks in `.codex/hooks.json`, with the lint feedback only: Codex hooks cannot ask you, so there is no guard.
Codex runs project hooks only in a trusted project, after you trust them in `/hooks`.

</details>

<details>
<summary><strong>Install for Cursor and others</strong></summary>

Install the skill and its three sub-skills with one command:

```bash
for s in codemyrules eslint-pattern-rules backend-pattern-rules archmyrules; do npx skills add clirimajeti/$s; done
```

The rules and the doc cleanup work in every harness.
The feedback loop runs only in Claude Code, pi, opencode, the GitHub Copilot CLI, the Gemini CLI and Codex, see [Harness support](#harness-support).

</details>

<details>
<summary><strong>Install the feedback loop only (npm)</strong></summary>

The [`codemyrules`](https://www.npmjs.com/package/codemyrules) npm package holds the feedback loop's hooks and its CLI, without the skill.
The skill installs it for you when you set up the loop, but you can also install it yourself and set up the loop by hand:

```bash
npm install -g codemyrules
codemyrules install . --config loop.json           # dry run: shows the plan and the harness it picked
codemyrules install . --config loop.json --apply   # installs it
```

Without `--harness`, the installer picks the harness the project is set up for: `.claude/` gives Claude Code hooks, `.pi/` a pi extension, `.opencode/` or `opencode.json` an opencode plugin, `.github/hooks/` or `.github/copilot-instructions.md` Copilot CLI hooks, `.gemini/` or `GEMINI.md` Gemini CLI hooks, `.codex/` Codex hooks.
A `.claude/` folder that holds only codemyrules' own setup does not count.
With none of them it installs for Claude Code, and with more than one it asks you to choose: `--harness claude`, `pi`, `opencode`, `copilot`, `gemini`, `codex`, or a comma-separated list such as `claude,pi` for several.

`loop.json` names your linters per tier and the files the guard protects:

```json
{
  "linters": [
    { "name": "eslint", "format": "eslint", "tier": "full", "extensions": [".ts", ".tsx"],
      "command": ["node_modules/.bin/eslint", "--format", "json", "{files}"] }
  ],
  "protect": ["**/eslint.config.*", "eslint-rules/**"]
}
```

The installer checks the config and refuses a broken one before it writes anything.
Formats are `eslint`, `oxlint`, `ast-grep`, `ruff`, `psscriptanalyzer` (PowerShell 7, full tier only), and for architecture rules `dependency-cruiser`, `import-linter` and `junit` (the last two check the whole project, full tier only), and the tiers are `fast` (after every edit) and `full` (at the end of each turn); step 5 of [`SKILL.md`](skills/codemyrules/SKILL.md) has every option.
It needs Node 22 or later and Claude Code, pi, opencode 2, the GitHub Copilot CLI, the Gemini CLI or Codex.

</details>

<details>
<summary><strong>Install by hand</strong></summary>

Copy `skills/codemyrules/` into your agent's skills folder, for example `~/.claude/skills/codemyrules/`, next to the three sub-skills.
Copy all four: when a sub-skill is missing, the skill stops during the run and asks for the path to its `SKILL.md`.

</details>

## Example

A decision record says:

> We inject `java.time.Clock`. Production code calls `Instant.now(clock)`, never a bare `Instant.now()`.

codemyrules offers it as a candidate labelled `documented, not enforced`, and on your yes writes an ast-grep rule with tests:

```yaml
id: use-clock-injection
language: Kotlin
severity: error
message: $T.now() without a clock (ADR 0043). Use $T.now(clock) instead.
rule:
  pattern: $T.now()
constraints:
  T: { regex: '^(Instant|LocalDate|LocalDateTime|ZonedDateTime|OffsetDateTime)$' }
```

The agent-doc line that said the same thing becomes a one-line pointer in the folder's `CLAUDE.md`.
When the agent then writes `Instant.now()`, the feedback loop tells it within seconds:

```
src/main/kotlin/mail/MailSender.kt:42 use-clock-injection Instant.now() without a clock (ADR 0043). Use Instant.now(clock) instead.
```

To see everything one run writes to a repo, look at [`examples/shop-web`](examples/shop-web): a real run on the sample project, with the lint rules, the `CLAUDE.md` diff, the hook files and the report with token counts.

## Why Rules Instead of Prose

The defaults come from an experiment: 124 headless Claude Code sessions on two isolated copies of a real Kotlin/Spring backend.
It compared a rule written as prose with the same rule as a lint rule plus the feedback loop.
The tested rule was design-shaping (time through an injected `Clock`); a second, mechanical rule (lowercase log messages) was tested alongside.

| Setup | Runs left with the rule broken | Cost per task, including a review fix |
|---|---|---|
| Prose in a linked instructions file | most runs (Sonnet 8 of 8, Haiku 5 of 8) | baseline |
| Rule only, prose deleted | 0 | higher: the agent writes the wrong shape first and reworks it |
| Rule plus a one-line pointer in the folder's `CLAUDE.md` | 0 | about 22% lower, with a third fewer turns |
| Prose always loaded (root `AGENTS.md`), same batch as the row below | 0 of 12 | baseline for this comparison |
| Rule plus pointer, the rest of that prose kept | 0 of 12 | about the same (+6%, inside the spread) |

- The first draft with the rule costs more, because it writes the correct code; the saving comes from never needing a fix round.
- The mechanical rule was never broken, even with its prose deleted.
- Prose repeated the same break in every follow-up session, copying its own earlier code.
- Prose the agent always loads is followed too: there the rule adds a guarantee at no measurable cost, and every always-loaded line it lets you delete saves about $0.009 per 1,000 tokens per Sonnet session.
- So the token saving comes from slimmer always-loaded docs and from avoided fix rounds where prose is not seen, not from rules making a session cheaper by themselves.
- Limits: one module, two rules, 8-12 runs per setup with a wide spread, and an idealised review.

So codemyrules recommends: for a mechanical rule, the rule only; for a design-shaping rule, the rule plus a one-line pointer in the folder-level `CLAUDE.md`.

### A smaller model with rules

The benchmark also shows what rules do for a smaller model.
Pooled from seven studies after seeing the data: Haiku with lint rules and the feedback loop broke a convention in 0 of 104 runs, Sonnet without rules in 40 of 200 (20%), at about a tenth of the cost per run ($0.015 against $0.144).
These 600 runs come from the 792 Claude Code runs of the benchmark's Plans 1 to 5, on three open-source projects in TypeScript, Python and Java.
The table, the runs per study and the script that makes them are in [studies/models.md](https://github.com/clirimajeti/agent-rules-bench/blob/main/studies/models.md).
In all, the benchmark has 1,408 analysed runs on five projects; the [data at a glance](https://github.com/clirimajeti/agent-rules-bench#the-data-at-a-glance) lists them per study.
"Without rules" means no conventions, or the conventions as prose.

| Setup | Runs that broke a convention | Cost per run, including a review fix | Production code passes the original tests | The agent's own new tests pass too |
|---|---|---|---|---|
| Haiku with rules | 0 of 104 | $0.015 | 96% | 91% |
| Sonnet without rules | 40 of 200 (20%) | $0.144 | 98% | 98% |

- With rules, Haiku follows the team's conventions better than Sonnet without rules, for about one tenth of the cost.
- Rules do not prevent functional errors.
  Haiku's production code passed the original tests about as often as Sonnet's (96% against 98%), but the new tests that Haiku wrote failed more often (91% against 98%), with or without rules.
- In these studies, the agent could not run the tests.
- Haiku was slower: 54 seconds per run against 35 seconds.
- Limits: we grouped the runs after we saw the data, and we selected the tasks to test conventions.
  Thus, this result is exploratory.

The method, the harness to rerun it on your own repo, and related work are in [agent-rules-bench](https://github.com/clirimajeti/agent-rules-bench).

## How It Works

The [flowchart](#flowchart) at the end shows the same steps.

1. **Asks the scope**: code patterns (the default), architecture, or both, then automatic or manual.
   Say "architecture" or "patterns" in the request, or pass `--architecture` or `--patterns`, and it does not ask.
   **Detects your stacks** and maps each source root to its sub-skill.
2. **Discovers candidates** through each sub-skill: your code's majority patterns, your decision records, the rules written as prose in your agent docs, and well-known rules your linters have but you don't use yet.
   A doc line the code no longer follows is raised as a question: update the doc to match the code, or enforce the doc.
3. **Selects the rules** after one first question: automatic or manual.
   Automatic builds every recommended rule and asks only for doc changes, doc-vs-code contradictions and high-risk rules.
   Manual shows every candidate in one selection, recommended ones marked, and builds only what you pick.
4. **Builds each pick** through the sub-skill that owns its stack: design questions, the rule and its tests, verification on your real code.
   It first checks which tools the project already uses, and writes the rule there, in their style: ESLint, detekt, Ruff, PSScriptAnalyzer, or an existing ArchUnit or Konsist test class; ast-grep only when none of them fits.
   Then, for each line in your agent docs the new rule enforces, you choose to delete it, shorten it to a pointer, or keep it.
   A pointer you keep can move to a `CLAUDE.md` in the folder it applies to, so it loads only when the agent works there.
5. **Sets up the feedback loop**: automatic mode installs it, manual mode asks first after showing exactly what it installs.
6. **Records a baseline**: agent-doc tokens, rules and open hits, so a later run can show what changed.
7. **Reports** the rules, doc lines removed, the loop and the baseline, and on a re-run the before and after.

A rule your existing code already breaks goes into a suggestions layer (`eslint.config.suggestions.mjs`, `sgconfig.suggestions.yml`).
CI stays green, and the feedback loop still applies the rule to new code, so the agent stops copying the old pattern.

### What it reads

| Source | Where |
|---|---|
| Decision records | `docs/adr/`, `docs/decisions/`, `notes/decisions/`, `ADR-*.md`, `CONTRIBUTING` |
| Agent docs | `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.github/instructions/`, `.cursor/rules/`, `.cursorrules`, `.windsurfrules` |
| Docs linked from agent docs | `@file` imports and Markdown links to repo files, followed through linked files too (an `index.md` and the topic files it links) |
| Code | majority patterns, and code that goes around the project's own helpers |

## Architecture

Pick "Architecture" or "Both" at the scope question, and codemyrules runs [archmyrules](https://github.com/clirimajeti/archmyrules) first.
It reads the imports of your TypeScript, JavaScript, Python, Java and Kotlin code and proposes the layers, the module boundaries with their public APIs, and the rules against cycles that the code already follows.
You confirm them in one model doc, `docs/architecture.md` (or `docs/architecture/model.md` when your team already owns that file).
Then it writes each rule in a tool you already run, or one you approve: Nx, eslint-plugin-boundaries, `import/no-restricted-paths`, dependency-cruiser, import-linter, ArchUnit or Konsist.
Old violations go into each tool's own baseline, so CI stays green and only new violations fail.
In "Both", the pattern sub-skills leave layer, module-boundary and module-cycle rules to archmyrules.
The feedback loop runs the architecture checks too, and the guard asks before an edit to the model doc, a rule, a test or a baseline.
With nobody to answer, the model doc stays a draft, and only the clear rules that need no new dependency are built.

## The Feedback Loop

Three tiers, each silent when clean:

| Tier | When | What runs |
|---|---|---|
| Fast | after every edit, also one made through the shell (`sed`, a script) | ast-grep, oxlint, and ESLint through `eslint_d` when you have it, on the edited files |
| Full | at the end of each turn | all configured linters on the files the agent edited in this turn |
| Safety net | CI | your own lint run, including slow JVM tools like detekt |

- **Only new code blocks.**
  Only errors on lines changed since `HEAD` block, so the agent never fixes unrelated legacy code.
  The loop runs the suggestions layer, so rules the old code breaks still guard new code; warnings never block.
- **Rules cannot be quietly weakened.**
  A guard asks you before any edit that adds or moves an ignore comment or changes a lint config, rule file or baseline.
  A change made through `Bash` or `NotebookEdit` cannot be asked about first, so it is checked right after, and the agent is told to undo it or ask you.
- **Private.**
  The hooks go into `.claude/settings.local.json` (in pi, the extension into `.pi/extensions/codemyrules.js`; in opencode, the plugin into `.opencode/plugins/codemyrules.js`; in the Copilot CLI, the hooks into `.github/hooks/codemyrules.json`; in the Gemini CLI, the hooks into `.gemini/settings.json`; in Codex, the hooks into `.codex/hooks.json`), the config into `.claude/codemyrules/`, and all of them into `.git/info/exclude`.
  No tracked file changes.
  Sharing it with your team is a later, separate step.
- **Pinned per project.**
  The installer copies the globally installed [`codemyrules`](https://www.npmjs.com/package/codemyrules) npm package into `.claude/codemyrules/pkg/` and records its version and sha256 in `pin.json`, and the hooks run that copy.
  `npm update -g codemyrules` changes no project: a new release runs in a project only after `codemyrules install . --apply` there, whose dry run shows the version change first.
  A bad or compromised release therefore never reaches your projects on its own.

`codemyrules status .` shows what is installed and what failed lately; `codemyrules uninstall . --apply` removes it again (dry run without `--apply`).

When a shell command changes files, codemyrules keeps an undo record for 24 hours.
When the command discards uncommitted changes, you get a notice with the record id.
`codemyrules restore .` lists the records, and `codemyrules restore . <id>` shows what a restore does.
Add `--apply` to restore the files; add `--discarded` to restore only the discarded changes.
Restore never overwrites newer changes without `--force`, and it keeps an undo record of what it overwrites.
[`references/loop-operations.md`](skills/codemyrules/references/loop-operations.md) has the details.

## Harness Support

| | Rules and doc cleanup | Feedback loop |
|---|---|---|
| Claude Code | yes | yes, through hooks |
| [pi](https://github.com/earendil-works/pi-coding-agent) | yes | yes, through a project extension (`codemyrules install . --harness pi --apply`) |
| [opencode](https://opencode.ai) 2 | yes | yes, through a project plugin (`codemyrules install . --harness opencode --apply`) |
| [GitHub Copilot CLI](https://github.com/github/copilot-cli) | yes | yes, through project hooks (`codemyrules install . --harness copilot --apply`) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | yes | yes, through project hooks (`codemyrules install . --harness gemini --apply`) |
| [Codex](https://github.com/openai/codex) | yes | lint feedback only, no guard, through project hooks (`codemyrules install . --harness codex --apply`) |
| Cursor and others | yes | not yet |

In pi the guard asks through pi's own confirm dialog; in print or JSON mode, with nobody to ask, a flagged edit is refused.
pi loads project extensions only in a trusted project (`/trust`, or `-a` for one run).
In opencode the guard asks through opencode's own permission prompt; in `opencode run`, with nobody to ask, a flagged edit is refused, and `--auto` approves it like any other question.
In the Copilot CLI the guard asks through Copilot's own permission prompt; in autopilot mode and in the Copilot cloud agent, with nobody to ask, Copilot refuses a flagged edit.
The hooks file is git-excluded, so the Copilot cloud agent does not run the loop.
The Copilot CLI skips repository hooks in a folder that is not trusted, and then says so in a warning.
In the Gemini CLI the guard asks through Gemini's own approval prompt, also in YOLO mode.
Gemini documents no `ask` decision for hooks yet, so this relies on behavior that can change (google-gemini/gemini-cli#28046).
In `gemini -p`, with nobody to ask, Gemini refuses a flagged edit.
But Gemini CLI 0.70 then does not stop, because of a bug in Gemini, not in codemyrules: any hook that asks causes this.
So when you run `gemini -p` in a script or in CI, give it a time limit.
Gemini runs project hooks only in a trusted folder, and reads project settings only from the folder where you start it.
The hooks use the absolute path of the project, so after you move the project, run the install again.
The install stops if `.gemini/settings.json` is tracked by git, has comments or is not valid JSON.
We tested this support with Gemini CLI 0.70.0 on macOS.
We did not test it on Windows.
Codex hooks can allow or deny a tool call but not ask you, so Codex gets the lint feedback without the guard; CI stays the safety net there.
Codex runs project hooks only in a trusted project, after you trust them in `/hooks`.
Support for other harnesses is in progress.
If your harness has hooks or a plugin API and you want it supported, open an issue.

## What It Leaves Alone

- **Anything you have not approved**: no rule, config change, doc edit, hook or baseline is written without your yes; choosing automatic mode is that yes for the recommended rules, the loop and the baseline, never for a doc edit.
- **Build files and lockfiles**, as in the pattern sub-skills; archmyrules adds a dev or test dependency only after your yes, never in a run with nobody to answer.
- **Architecture rules your team wrote**: archmyrules records them and never edits or removes them.
- **Your agent docs**, except the lines you approve deleting, shortening or moving.

## Development

```
skills/codemyrules/
├── SKILL.md                    # the workflow
├── agents/openai.yaml          # Codex picker metadata
├── references/
│   ├── feedback-loop.md        # tiers, what blocks, the guard
│   ├── loop-harnesses.md       # pi, opencode, Copilot CLI, Gemini CLI, Codex
│   ├── loop-stacks.md          # detekt, PSScriptAnalyzer, architecture formats
│   ├── loop-tests.md           # test runs at turn end
│   └── loop-operations.md      # undo and restore, weekly report, files, updates, uninstall
└── scripts/
    ├── cli.mjs                 # the `codemyrules` command of the npm package: hooks, install, report, measure
    ├── install.mjs             # installs the loop in a project (dry run by default)
    ├── measure.mjs             # baseline, report and the weekly line
    ├── core/                   # harness-neutral: checks, snapshot, lint loop, git and linter helpers
    ├── guard.mjs               # Claude Code adapter: PreToolUse hook on edits
    ├── shell-guard.mjs         # Claude Code adapter: Pre- and PostToolUse hook on Bash and NotebookEdit
    ├── lint-edited.mjs         # Claude Code adapter: PostToolUse hook, fast tier
    ├── lint-turn.mjs           # Claude Code adapter: Stop hook, all tiers
    ├── session-start.mjs       # Claude Code adapter: SessionStart hook, the weekly summary line
    ├── pi.mjs                  # pi adapter: extension with the guard, shell guard and both tiers
    ├── opencode.mjs            # opencode adapter: plugin with the guard, shell guard and both tiers
    ├── copilot.mjs             # GitHub Copilot CLI adapter: hooks with the guard, shell guard and both tiers
    ├── gemini.mjs              # Gemini CLI adapter: hooks with the guard, shell guard and both tiers
    ├── codex.mjs               # Codex adapter: hooks with both tiers, no guard
    └── test/                   # node:test suites, and release-check.mjs
evals/                          # claude plugin eval cases for the skill
scripts/eval.sh                 # runs them, with the three sub-skill plugins staged next to it
```

Run the tests with `npm test`.
Before a release, `npm run release-check` packs the package, installs it into a throwaway npm prefix and drives a few headless Claude Code sessions (Haiku) against it in a throwaway repo; it needs `claude` logged in and takes about a minute.
To run the hooks from a working copy, run `npm link` in the repository root: the global `codemyrules` command then points at it, and a reinstall in a test project pins a copy of it (reinstall after each change).
`npm run eval` runs the skill's eval cases with `claude plugin eval` (pass `-- --runs 3` and the like through); it copies the three sibling sub-skill checkouts into `.eval-deps/` first, because an eval loads no other plugins.
A release bumps the version in `package.json`, `.claude-plugin/plugin.json` and `SKILL.md` (a test checks they match) and pushes that commit.
Once the test workflow is green on Linux, macOS and Windows, `npm publish` follows (it runs `npm test` first and stops when a test fails), and then the tag: `git tag v<version> && git push origin v<version>`.
For the minute between the push and the publish the skill names a version that npm does not have yet.

## Flowchart

```mermaid
flowchart TD
  A["Your agent docs, decisions<br/>and existing code patterns"] --> B["1-2. Find the rules"]
  B --> C{"Does the code<br/>follow the docs?"}
  C -- "no" --> D["You choose: fix the doc<br/>or enforce it"]
  C -- "yes" --> E
  D --> E["3. Automatic or you pick"]
  E --> F["4. Write each rule with tests, in the tools<br/>you already use (ESLint, detekt, ArchUnit, ...)"]
  F --> F2["Slim the agent docs"]
  F2 --> G["5. Feedback loop: the agent sees<br/>a broken rule while it codes"]
  G --> H["6-7. Baseline and report"]
```

## Related

- [eslint-pattern-rules](https://github.com/clirimajeti/eslint-pattern-rules) - the frontend sub-skill.
- [backend-pattern-rules](https://github.com/clirimajeti/backend-pattern-rules) - the backend sub-skill.
- [archmyrules](https://github.com/clirimajeti/archmyrules) - the architecture sub-skill.
- [agent-rules-bench](https://github.com/clirimajeti/agent-rules-bench) - the benchmark behind the defaults.

## License

[MIT](LICENSE)
