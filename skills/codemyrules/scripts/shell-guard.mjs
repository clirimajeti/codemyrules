#!/usr/bin/env node
// Claude Code adapter, PreToolUse, PostToolUse and PostToolUseFailure on Bash|NotebookEdit: snapshot before,
// check every changed file after. A failed command can still have changed files, so failure is checked too.
// The change has already happened, so it cannot ask first: it tells the agent to undo it, and tells the user.
// The changed files also get the fast linters, as after an Edit, so a `sed -i` or a script gets the same feedback.
import fs from 'node:fs';
import { formatFindings, isMain, readHookInput } from './core/lib.mjs';
import { undoNotice } from './core/undo.mjs';
import { changeBlock, checkChanges, installerNotice, takeSnapshot } from './core/snapshot.mjs';

// one hook call; returns the exit code
export async function main(input) {
  const cwd = fs.realpathSync.native(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  if (input.hook_event_name === 'PreToolUse') {
    for (const n of takeSnapshot(cwd, input.tool_use_id, { command: input.tool_input?.command ?? input.tool_name, session: input.session_id })) console.log(n);
    return 0;
  }
  const r = checkChanges(cwd, input.tool_use_id, input.session_id, input.tool_input?.command);
  if (!r) return 0;
  const notice = [r.installed.length && installerNotice(r.installed), r.undo?.discarded.length && undoNotice(r.undo)].filter(Boolean).join('\n') || null;
  // stdout must hold only the JSON when there is JSON, else Claude Code drops it: the notes then go to the user in systemMessage
  const toUser = (...parts) => [...r.notes, ...parts].filter(Boolean).join('\n') || undefined;
  // failing tests of the background run go in as extra context, never as a block
  const context = (text) => (text ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text } } : {});
  if (r.reasons.length || r.findings.length) {
    const what = input.tool_name === 'NotebookEdit' ? 'notebook edit' : 'command';
    const block = r.reasons.length ? changeBlock(what, input.tool_name, r.reasons, r.discardReasons) : {};
    const toAgent = [block.toAgent, r.findings.length && formatFindings(r.findings)].filter(Boolean).join('\n');
    const systemMessage = toUser(block.toUser, notice);
    // after a failure the tool result is already an error, so the message goes in as extra context
    console.log(JSON.stringify(input.hook_event_name === 'PostToolUseFailure'
      ? { ...context([toAgent, r.testContext].filter(Boolean).join('\n')), systemMessage }
      : { decision: 'block', reason: toAgent, ...context(r.testContext), systemMessage }));
  } else if (notice || r.testContext) {
    console.log(JSON.stringify({ ...context(r.testContext), systemMessage: toUser(notice) }));
  } else {
    for (const n of r.notes) console.log(n);
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(await readHookInput());
