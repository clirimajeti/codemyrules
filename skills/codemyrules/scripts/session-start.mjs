#!/usr/bin/env node
// Claude Code adapter, SessionStart: the weekly summary line, as a systemMessage, which the user sees and the agent does not.
import { isMain, readHookInput } from './core/lib.mjs';
import { weeklyLine } from './measure.mjs';

// one hook call; returns the exit code (always 0: the line must never disturb a session)
export async function main(input) {
  const line = weeklyLine(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  if (line) console.log(JSON.stringify({ systemMessage: line }));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(await readHookInput());
