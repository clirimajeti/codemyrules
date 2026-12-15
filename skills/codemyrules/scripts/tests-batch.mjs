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
let files = [];
let text = null;
try {
  ({ files } = JSON.parse(fs.readFileSync(file, 'utf8')));
  ({ text } = testTurn(cwd, files, [], BUDGET_MS));
} catch { /* no result: nothing to tell the agent */ }
writeAtomic(file, { files, complete: true, text });
// workers a timed-out runner left behind are in this group too
if (process.platform !== 'win32') try { process.kill(-process.pid, 'SIGKILL'); } catch { /* not a group leader */ }
