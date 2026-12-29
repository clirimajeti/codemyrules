# The feedback loop in other harnesses

Read the section for the harness you are running in, and put its "Say in the report" line in the report.

## pi

**Say in the report**: the guard asks through pi's confirm dialog, and pi loads the extension only in a trusted project.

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

**Say in the report**: the guard asks through opencode's permission prompt, and `--auto` approves it.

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

**Say in the report**: the guard asks through Copilot's permission prompt, and in autopilot mode Copilot refuses a flagged edit.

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

**Say in the report**: the guard asks through Gemini's approval prompt; a headless `gemini -p` run refuses a flagged edit but then hangs because of a Gemini bug, so headless runs need a timeout; project hooks run only in a trusted folder; the installer refuses a `.gemini/settings.json` that git tracks.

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

**Say in the report**: the loop has the lint feedback only and no guard, because a Codex hook cannot ask the user; Codex runs project hooks only in a trusted project after the user trusts them in `/hooks`; the installer refuses a `.codex/hooks.json` that git tracks.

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
