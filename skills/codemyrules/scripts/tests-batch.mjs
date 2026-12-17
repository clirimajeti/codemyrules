#!/usr/bin/env node
// The background batch, started detached by noteCodeEdits (core/tests.mjs): node tests-batch.mjs <cwd> <session>.
// Runs the tests related to the files in test-run-<session>.json and writes the new failures back to it.
import fs from 'node:fs';
import { runFile, runners, testTurn, writeAtomic } from './core/tests.mjs';

const BUDGET_MS = 300000;
const [cwd, session] = process.argv.slice(2);
const file = runFile(cwd, session);
// the runners stay in this process's group, so stopBatch kills them with it
runners.ownGroup = false;
let input = { files: [] };
let text = null;
try {
  input = JSON.parse(fs.readFileSync(file, 'utf8'));
  ({ text } = testTurn(cwd, input.files, [], BUDGET_MS, 'your recent changes'));
} catch { /* no result: nothing to tell the agent */ }
// on Windows a reader holding the file open makes the rename fail: one retry, then the result is dropped
for (let i = 0; i < 2; i++) {
  try { writeAtomic(file, { ...input, complete: true, text }); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
}
// workers a timed-out runner left behind are in this group too
if (process.platform !== 'win32') try { process.kill(-process.pid, 'SIGKILL'); } catch { /* not a group leader */ }
