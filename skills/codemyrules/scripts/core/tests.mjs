import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR, headCommit, isSecretFile, readLoopConfig } from './lib.mjs';

export const CODE_EXT = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'];

const CONFIG_RE = /^(?:vitest\.config\..+|vitest\.workspace\..+|jest\.config\..+|package\.json|tsconfig[^/]*\.json)$/;

// a runner config, a package.json or a tsconfig: a change there can affect every test
export const isConfigChange = (file) => CONFIG_RE.test(String(file).split(/[\\/]/).pop());

const ENTRIES = { vitest: ['node_modules', 'vitest', 'vitest.mjs'], jest: ['node_modules', 'jest', 'bin', 'jest.js'] };

// the runner's JS entry, searched from the entry's cwd up to the project root; null when not installed
export function runnerEntry(cwd, entry) {
  const parts = ENTRIES[entry.runner];
  if (!parts) return null;
  const root = path.resolve(cwd);
  let dir = path.resolve(root, entry.cwd ?? '.');
  for (;;) {
    const candidate = path.join(dir, ...parts);
    if (fs.existsSync(candidate)) return candidate;
    if (dir === root || path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

// the arguments after the runner's JS entry: related files, the whole suite (files null), or one test (test)
// -t is a regular expression matched against the full test name (suite names and test name joined by spaces)
const exactName = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

export function runnerArgs(entry, { files = null, outFile, test = null }) {
  const vitest = entry.runner === 'vitest';
  const out = `--outputFile=${outFile}`;
  let args;
  if (test) {
    args = vitest ? ['run', test.file, '-t', exactName(test.name), '--reporter=json', out] : [test.file, '-t', exactName(test.name), '--passWithNoTests', '--json', out];
  } else if (files) {
    args = vitest ? ['related', ...files, '--run', '--reporter=json', out] : ['--findRelatedTests', ...files, '--passWithNoTests', '--json', out];
  } else {
    args = vitest ? ['run', '--reporter=json', out] : ['--passWithNoTests', '--json', out];
  }
  return [...args, ...(entry.args ?? [])];
}

// ownGroup: each runner leads a process group of its own (POSIX). The background batch turns it off, so its runners stay
// in the batch's group and stopBatch kills them with it.
export const runners = { ownGroup: process.platform !== 'win32' };

// runs one entry; report is the parsed JSON report or null, startError the runner's last output when it died without one
export function runEntry(cwd, entry, opts, budgetMs) {
  const started = Date.now();
  const js = runnerEntry(cwd, entry);
  if (!js) return { report: null, timedOut: false, startError: `${entry.runner} is not installed`, ms: 0 };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  const outFile = path.join(tmp, 'report.json');
  try {
    // on POSIX the runner leads a process group of its own: a timeout kills only the runner, so the group is killed after it,
    // with the workers the runner started (on Windows they can outlive a timeout)
    const group = runners.ownGroup;
    const r = spawnSync(process.execPath, [js, ...runnerArgs(entry, { ...opts, outFile })], {
      cwd: path.resolve(cwd, entry.cwd ?? '.'), encoding: 'utf8', timeout: budgetMs, maxBuffer: 64 * 1024 * 1024, detached: group,
    });
    if (group && r.pid) try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    const ms = Date.now() - started;
    const timedOut = r.error?.code === 'ETIMEDOUT';
    let report = null;
    if (!timedOut) { try { report = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { /* none written */ } }
    let startError = null;
    if (!timedOut && !report && (r.status !== 0 || r.error)) {
      startError = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-20).join('\n') || String(r.error?.message ?? `exit ${r.status}`);
    }
    return { report, timedOut, startError, ms };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const slashed = (p) => String(p).replace(/\\/g, '/').replace(/^file:\/\//, '').replace(/\/+$/, '');

// project-relative path with /, or null when the path is outside the project
function inside(root, p) {
  const r = slashed(root);
  const f = slashed(p);
  return f.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? f.slice(r.length + 1) : null;
}

// the first file:line of a stack that is in the project and not in node_modules
function stackLocation(root, text) {
  for (const m of String(text).matchAll(/((?:[A-Za-z]:)?[^\s()<>'"]+?):(\d+):\d+/g)) {
    const rel = inside(root, m[1]);
    if (rel && !/(^|\/)node_modules\//.test(rel)) return `${rel}:${m[2]}`;
  }
  return null;
}

// one item per failed test, and one per test file that failed without a failed test (a load error)
export function parseReport(cwd, entry, report) {
  const items = [];
  for (const file of report?.testResults ?? []) {
    const rel = inside(cwd, file.name) ?? slashed(file.name);
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed');
    for (const a of failed) {
      const messages = a.failureMessages ?? [];
      items.push({ cwd: entry.cwd ?? '.', file: rel, name: a.fullName ?? a.title ?? '', message: messages.join('\n'), at: stackLocation(cwd, messages.join('\n')) });
    }
    if (!failed.length && file.status === 'failed') {
      items.push({ cwd: entry.cwd ?? '.', file: rel, name: '', message: file.message ?? '', at: stackLocation(cwd, file.message ?? '') });
    }
  }
  return items;
}

export const failureKey = ({ cwd, file, name }) => JSON.stringify([cwd ?? '.', file, name]);

export const KNOWN_FILE = `${CONFIG_DIR}/known-test-failures.json`;

export function knownFailures(cwd) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, KNOWN_FILE), 'utf8'));
    const list = Array.isArray(raw.failures) ? raw.failures.filter((f) => f && typeof f.file === 'string' && typeof f.name === 'string') : [];
    return { commit: typeof raw.commit === 'string' ? raw.commit : null, set: new Set(list.map(failureKey)) };
  } catch {
    return { commit: null, set: new Set() };
  }
}

// drops known failures; a failure that passes when run alone again is flaky
export function newFailures(cwd, entry, failures, budgetMs) {
  const known = knownFailures(cwd);
  const kept = [];
  const flaky = [];
  const deadline = Date.now() + budgetMs;
  for (const f of failures.filter((x) => !known.set.has(failureKey(x)))) {
    const left = deadline - Date.now();
    if (!f.name || left <= 0) { kept.push(f); continue; }
    const file = path.relative(path.resolve(cwd, entry.cwd ?? '.'), path.resolve(cwd, f.file)).split(path.sep).join('/');
    const r = runEntry(cwd, entry, { test: { file, name: f.name } }, left);
    const again = r.report ? parseReport(cwd, entry, r.report) : null;
    const passed = (r.report?.testResults ?? []).some((file) => (file.assertionResults ?? []).some((a) => a.status === 'passed'));
    if (again && !again.length && passed) flaky.push(`${f.file} > ${f.name}`);
    else kept.push(f);
  }
  return { failures: kept, flaky, knownMoved: known.commit !== null && known.commit !== headCommit(cwd) };
}

export function formatTestFailures(failures, command) {
  const lines = ["codemyrules: tests related to this turn's changes fail:"];
  for (const f of failures.slice(0, 10)) {
    lines.push(f.name ? `${f.file} > ${f.name}` : f.file);
    for (const l of f.message.split('\n').slice(0, 5)) lines.push(`  ${l}`);
    if (f.at) lines.push(`  at ${f.at}`);
  }
  if (failures.length > 10) lines.push(`and ${failures.length - 10} more`);
  lines.push(`Run them all: ${command}`);
  return lines.join('\n');
}

export const isCode = (f) => CODE_EXT.includes(path.extname(f).toLowerCase()) && !isSecretFile(f);
const quote = (a) => (/^[\w./@:=+-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);

// the command a person or the agent runs for an entry: related to the files (project-relative), or the whole suite (files null)
export function entryCommand(cwd, entry, files) {
  const dir = path.resolve(cwd, entry.cwd ?? '.');
  const rel = (files ?? []).map((f) => path.relative(dir, path.resolve(cwd, f)).split(path.sep).join('/'));
  const vitest = entry.runner === 'vitest';
  const args = files
    ? (vitest ? ['related', ...rel, '--run'] : ['--findRelatedTests', ...rel, '--passWithNoTests'])
    : (vitest ? ['run'] : []);
  const run = ['npx', entry.runner, ...args, ...(entry.args ?? [])].map(quote).join(' ');
  return entry.cwd && path.normalize(entry.cwd) !== '.' ? `cd ${quote(entry.cwd)} && ${run}` : run;
}

// End of turn: every tests entry runs the tests related to the turn's JS/TS files, or its whole suite when the turn
// changed a runner config, a package.json or a tsconfig, or deleted a JS/TS file (the related modes cannot see those edges).
// files: the changed files that exist; deleted: the turn's files that are gone; budgetMs: one budget for all runs and re-runs.
// failures: the new, non-flaky ones; text: their report for the agent, or null; notes: timeouts, start errors, flaky tests.
export function testTurn(cwd, files, deleted, budgetMs) {
  const result = { failures: [], notes: [], text: null };
  const entries = readLoopConfig(cwd).tests;
  const code = files.filter(isCode);
  const whole = deleted.some(isCode) || [...files, ...deleted].some(isConfigChange);
  if (!entries.length || (!code.length && !whole)) return result;
  const started = Date.now();
  const deadline = started + budgetMs;
  const commands = [];
  let knownMoved = false;
  for (const entry of entries) {
    const command = entryCommand(cwd, entry, whole ? null : code);
    const stopped = () => `codemyrules: the test run stopped after ${Math.round((Date.now() - started) / 1000)} s; run it yourself: ${command}`;
    if (deadline - Date.now() <= 0) { result.notes.push(stopped()); continue; }
    const r = runEntry(cwd, entry, whole ? {} : { files: code.map((f) => path.resolve(cwd, f)) }, deadline - Date.now());
    if (r.timedOut) { result.notes.push(stopped()); continue; }
    if (r.startError) {
      result.notes.push(`codemyrules: ${entry.runner} in ${entry.cwd} could not run the tests:\n${r.startError.split('\n').slice(-5).join('\n')}`);
      continue;
    }
    const fresh = newFailures(cwd, entry, parseReport(cwd, entry, r.report), Math.max(0, deadline - Date.now()));
    if (fresh.flaky.length) result.notes.push(`codemyrules: these tests failed, then passed when run again (flaky): ${fresh.flaky.join(', ')}`);
    if (fresh.failures.length) {
      result.failures.push(...fresh.failures);
      commands.push(command);
      knownMoved ||= fresh.knownMoved;
    }
  }
  if (result.failures.length) {
    const command = commands.length > 1 ? commands.map((c) => `(${c})`).join('; ') : commands[0];
    // only with new failures: after a pull or a branch switch they can be failures of others that the known list misses
    const moved = knownMoved ? `\ncodemyrules: the known test failures were recorded at ${knownFailures(cwd).commit.slice(0, 7)}; record them again with: codemyrules tests record .` : '';
    result.text = formatTestFailures(result.failures, command) + moved;
  }
  return result;
}

// The background batch: every 5 code edits a related run starts detached from the hook (tests-batch.mjs), at most one per session.
// test-batch-<session>.json: { files, count, pid }, the code files and edits since the last batch and the batch's pid.
// test-run-<session>.json: { files } while the batch runs, then { files, complete: true, text }.
const BATCH_EDITS = 5;
const BATCH_SCRIPT = fileURLToPath(new URL('../tests-batch.mjs', import.meta.url));
const sessionFile = (cwd, sessionId, kind) => path.join(cwd, CONFIG_DIR, `${kind}-${String(sessionId || 'default').replace(/[^\w-]/g, '_')}.json`);
export const batchFile = (cwd, sessionId) => sessionFile(cwd, sessionId, 'test-batch');
export const runFile = (cwd, sessionId) => sessionFile(cwd, sessionId, 'test-run');
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// the pid of the batch that still runs, or null; a finished batch has written a complete result, so a reused pid is not taken for it
function runningBatch(cwd, sessionId) {
  const pid = readJson(batchFile(cwd, sessionId))?.pid;
  const run = readJson(runFile(cwd, sessionId));
  return Number.isInteger(pid) && run && !run.complete && alive(pid) ? pid : null;
}

// After an edit or a shell command: counts the code files; the 5th since the last batch starts the next one, unless one runs.
// ponytail: read-modify-write without a lock; two hooks at the same moment can lose a count or, rarely, start two batches
export function noteCodeEdits(cwd, sessionId, files) {
  const code = files.filter(isCode);
  if (!code.length) return;
  // an unreadable loop.json is reported by the linters' step
  try { if (!readLoopConfig(cwd).tests.length) return; } catch { return; }
  const file = batchFile(cwd, sessionId);
  const state = readJson(file) ?? {};
  const next = { files: [...new Set([...(state.files ?? []), ...code])], count: (state.count ?? 0) + code.length };
  if (state.pid) next.pid = state.pid;
  if (next.count >= BATCH_EDITS && !runningBatch(cwd, sessionId)) {
    writeAtomic(runFile(cwd, sessionId), { files: next.files });
    const child = spawn(process.execPath, [BATCH_SCRIPT, cwd, String(sessionId || 'default')], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* no batch: the end of the turn runs the tests anyway */ });
    child.unref();
    Object.assign(next, { files: [], count: 0, pid: child.pid });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next));
}

// a reader never sees a half-written file
export function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

// the failures of a finished batch, once: the result file is deleted; null when it has none or is not done
export function takeBatchResult(cwd, sessionId) {
  const file = runFile(cwd, sessionId);
  const run = readJson(file);
  if (!run?.complete) return null;
  fs.rmSync(file, { force: true });
  return typeof run.text === 'string' && run.text ? run.text : null;
}

// End of turn: the turn's own run covers every file, so a running batch, its result and the count are dropped
export function stopBatch(cwd, sessionId) {
  const pid = runningBatch(cwd, sessionId);
  if (pid) {
    // the batch leads a process group (detached) with its runners and their workers in it
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
  }
  for (const f of [runFile(cwd, sessionId), batchFile(cwd, sessionId)]) fs.rmSync(f, { force: true });
}
