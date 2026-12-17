#!/usr/bin/env node
// Claude Code adapter, PostToolUse on Edit|Write|MultiEdit: exit 2 hands errors on the changed lines back to Claude.
import fs from 'node:fs';
import { formatFindings, isMain, readHookInput } from './core/lib.mjs';
import { lintEdited } from './core/loop.mjs';

// one hook call; returns the exit code
export async function main(input) {
  // realpath: linters report resolved paths, so a symlinked project dir (macOS /var) would never match
  const cwd = fs.realpathSync.native(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  const filePath = input.tool_input?.file_path;
  if (!filePath) return 0;
  const { info, notes, findings, testContext } = lintEdited(cwd, input.session_id, filePath);
  if (testContext) {
    // failing tests of the background run go in as extra context, never as a block; stdout then holds only the JSON
    // with findings the linter notes go in the reason, as they reached Claude in stderr with exit 2
    process.stderr.write([...info, ...(findings.length ? [] : notes)].map((l) => `${l}\n`).join(''));
    const block = findings.length ? { decision: 'block', reason: [...notes, formatFindings(findings)].join('\n') } : {};
    console.log(JSON.stringify({ ...block, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: testContext } }));
    return 0;
  }
  for (const i of info) console.log(i);
  if (notes.length) process.stderr.write(notes.join('\n') + '\n');
  if (!findings.length) return 0;
  process.stderr.write(formatFindings(findings) + '\n');
  return 2;
}

if (isMain(import.meta.url)) process.exitCode = await main(await readHookInput());
