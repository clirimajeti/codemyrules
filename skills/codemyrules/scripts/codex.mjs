// Codex adapter: the hooks in .codex/hooks.json run `codemyrules hook codex <project-dir>`; the event is hook_event_name in the payload.
// Lint loop only, no guard: a Codex PreToolUse hook can allow or deny, but not ask the user (decision 2026-11-06).
// PostToolUse on apply_patch: fast linters on the files the patch touched, findings added as additionalContext.
// PreToolUse, PostToolUse on Bash: the before/after snapshot, so files a command changed get the fast linters too.
// Stop: all linters on the turn's files; decision "block" sends the agent back once, with the findings as its next prompt.
// Stop must print JSON; notes for the user go in systemMessage.
import fs from 'node:fs';
import path from 'node:path';
import { formatFindings, isMain, readHookInput } from './core/lib.mjs';
import { lintEdited, lintTurn, stillFailing } from './core/loop.mjs';
import { checkChanges, takeSnapshot } from './core/snapshot.mjs';
import { undoNotice } from './core/undo.mjs';

export const PATCH_TOOL = 'apply_patch';
// the shell tools, as Codex names them to hooks
export const SHELL_TOOLS = ['Bash', 'shell', 'exec_command', 'local_shell'];

// The files an apply_patch touched, from its patch text: added, updated, and the target of a move.
// tool_input.command is the patch, or the argv ["apply_patch", "<patch>"].
export function patchFiles(toolInput) {
  const c = toolInput?.command ?? toolInput?.input ?? toolInput?.patch;
  const text = Array.isArray(c) ? c.find((a) => typeof a === 'string' && a.includes('*** Begin Patch')) ?? '' : String(c ?? '');
  const files = [];
  for (const m of text.matchAll(/^\*\*\* (Add File|Update File|Move to): (.+?)\s*$/gm)) {
    if (m[1] === 'Move to') files.pop(); // the old path of a move is gone
    files.push(m[2]);
  }
  return [...new Set(files)];
}

// one hook call; returns the exit code (always 0: Codex reads JSON on stdout)
export async function main(input, projectDir) {
  // the hooks file names the project root; the payload's cwd is wherever the session started
  const cwd = fs.realpathSync.native(projectDir ?? input.cwd ?? process.cwd());
  const session = input.session_id;
  const event = input.hook_event_name;
  const out = (o) => console.log(JSON.stringify(o));
  const say = (lines) => (lines.length ? { systemMessage: lines.join('\n') } : {});
  const context = (text, lines = []) => out({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text }, ...say(lines) });

  if (event === 'Stop') {
    const { action, findings, notes } = lintTurn(cwd, session, !!input.stop_hook_active);
    if (action === 'block') out({ decision: 'block', reason: [...notes, formatFindings(findings)].join('\n') });
    else out(say(action === 'report' ? [...notes, stillFailing(findings)] : notes));
    return 0;
  }

  if (SHELL_TOOLS.includes(input.tool_name)) {
    if (event === 'PreToolUse') { takeSnapshot(cwd, input.tool_use_id, { command: input.tool_input?.command, session }); return 0; }
    if (event !== 'PostToolUse') return 0;
    // no guard here, so only the lint findings of the changed files go back, not the guard's reasons
    const r = checkChanges(cwd, input.tool_use_id, session, input.tool_input?.command);
    const lines = r ? [...r.notes, ...(r.undo?.discarded.length ? [undoNotice(r.undo)] : [])] : [];
    if (r?.findings.length) context(formatFindings(r.findings), lines);
    else if (lines.length) out(say(lines));
    return 0;
  }

  if (input.tool_name !== PATCH_TOOL || event !== 'PostToolUse') return 0;
  const base = input.cwd ?? cwd;
  const findings = [];
  const lines = [];
  for (const f of patchFiles(input.tool_input)) {
    const abs = path.resolve(base, f);
    if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
    const r = lintEdited(cwd, session, abs);
    findings.push(...r.findings);
    lines.push(...r.info, ...r.notes);
  }
  if (findings.length) context(formatFindings(findings), lines);
  else if (lines.length) out(say(lines));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(await readHookInput(), process.argv[2]);
