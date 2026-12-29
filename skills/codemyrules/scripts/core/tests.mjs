import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR, headCommit, isSecretFile, readLoopConfig } from './lib.mjs';

export const CODE_EXT = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'];

const CONFIG_RE = /^(?:vitest\.config\..+|vite\.config\..+|vitest\.workspace\..+|jest\.config\..+|package\.json|tsconfig[^/]*\.json)$/;

// a runner config (vitest also reads the test block of a vite config), a package.json or a tsconfig: a change there can affect every test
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
// -t is a regular expression matched against the full test name: jest joins the suite and test titles with spaces,
// vitest with " > " (while its JSON fullName uses spaces), so with the titles both joins match
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactName = ({ name, titles }) => (Array.isArray(titles) && titles.length
  ? `^(?:${titles.map(escape).join(' ')}|${titles.map(escape).join(' > ')})$`
  : `^${escape(name)}$`);

export function runnerArgs(entry, { files = null, outFile, test = null }) {
  const vitest = entry.runner === 'vitest';
  const out = `--outputFile=${outFile}`;
  let args;
  if (test) {
    args = vitest ? ['run', test.file, '-t', exactName(test), '--reporter=json', out] : [test.file, '-t', exactName(test), '--passWithNoTests', '--json', out];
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
    // with the workers the runner started (on Windows they can outlive a timeout). SIGKILL: a runner that ignores SIGTERM
    // must not run past the budget.
    const group = runners.ownGroup;
    const r = spawnSync(process.execPath, [js, ...runnerArgs(entry, { ...opts, outFile })], {
      cwd: path.resolve(cwd, entry.cwd ?? '.'), encoding: 'utf8', timeout: budgetMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, detached: group,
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

// runners report real paths, so a project folder reached through a symlink (macOS /tmp) is also compared by its real path
const roots = (cwd) => { try { return [cwd, fs.realpathSync.native(cwd)]; } catch { return [cwd]; } };

// project-relative path with /, or null when the path is outside the project; root: the project folder or its roots
function inside(root, p) {
  const f = slashed(p);
  for (const r of [root].flat().map(slashed)) if (f.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return f.slice(r.length + 1);
  return null;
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
// titles: the suite titles and the test title, for the re-run's -t pattern
export function parseReport(cwd, entry, report) {
  const root = roots(cwd);
  const items = [];
  for (const file of report?.testResults ?? []) {
    const rel = inside(root, file.name) ?? slashed(file.name);
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed');
    for (const a of failed) {
      const messages = a.failureMessages ?? [];
      const titles = typeof a.title === 'string' ? [...(Array.isArray(a.ancestorTitles) ? a.ancestorTitles : []), a.title] : null;
      items.push({ cwd: entry.cwd ?? '.', file: rel, name: a.fullName ?? a.title ?? '', titles, message: messages.join('\n'), at: stackLocation(root, messages.join('\n')) });
    }
    if (!failed.length && file.status === 'failed') {
      items.push({ cwd: entry.cwd ?? '.', file: rel, name: '', message: file.message ?? '', at: stackLocation(root, file.message ?? '') });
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

// a re-run starts the runner once per failure, so only a few new failures are re-run; more are taken as real
const MAX_RERUNS = 3;

// drops known failures; a failure that passes when run alone again is flaky
export function newFailures(cwd, entry, failures, budgetMs) {
  const known = knownFailures(cwd);
  const kept = [];
  const flaky = [];
  const deadline = Date.now() + budgetMs;
  const fresh = failures.filter((x) => !known.set.has(failureKey(x)));
  for (const f of fresh) {
    const left = deadline - Date.now();
    if (!f.name || left <= 0 || fresh.length > MAX_RERUNS) { kept.push(f); continue; }
    const file = path.relative(path.resolve(cwd, entry.cwd ?? '.'), path.resolve(cwd, f.file)).split(path.sep).join('/');
    const r = runEntry(cwd, entry, { test: { file, name: f.name, titles: f.titles } }, left);
    const again = r.report ? parseReport(cwd, entry, r.report) : null;
    const passed = (r.report?.testResults ?? []).some((file) => (file.assertionResults ?? []).some((a) => a.status === 'passed'));
    if (again && !again.length && passed) flaky.push(`${f.file} > ${f.name}`);
    else kept.push(f);
  }
  return { failures: kept, flaky, knownMoved: known.commit !== null && known.commit !== headCommit(cwd) };
}

// what: the changes the tests are related to, as the header names them
export function formatTestFailures(failures, command, what = "this turn's changes") {
  const lines = [`codemyrules: tests related to ${what} fail:`];
  for (const f of failures.slice(0, 10)) {
    lines.push(f.name ? `${f.file} > ${f.name}` : f.file);
    // stack frames (mostly node_modules) are left out; the location has its own line
    for (const l of f.message.split('\n').filter((x) => !/^\s*at /.test(x)).slice(0, 5)) lines.push(`  ${l}`);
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
// what: the header's name for the changes (the background batch says "your recent changes")
export function testTurn(cwd, files, deleted, budgetMs, what = undefined) {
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
    result.text = formatTestFailures(result.failures, command, what) + moved;
  }
  return result;
}

// The background batch: every 5 code edits a related run starts detached from the hook (tests-batch.mjs), at most one per session.
// test-batch-<session>.json: { files, count, pid, started }, the code files and edits since the last batch, and the last batch.
// test-run-<session>.json: { files, started } while the batch runs, then { files, started, complete: true, text } until taken.
const BATCH_EDITS = 5;
// the batch's own budget is 300 s; a run file older than this belongs to a batch that died (a reboot, the OOM killer)
const BATCH_STALE_MS = 360 * 1000;
const LOCK_STALE_MS = 5000;
const BATCH_SCRIPT = fileURLToPath(new URL('../tests-batch.mjs', import.meta.url));
const sessionFile = (cwd, sessionId, kind) => path.join(cwd, CONFIG_DIR, `${kind}-${String(sessionId || 'default').replace(/[^\w-]/g, '_')}.json`);
export const batchFile = (cwd, sessionId) => sessionFile(cwd, sessionId, 'test-batch');
export const runFile = (cwd, sessionId) => sessionFile(cwd, sessionId, 'test-run');
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 'result': a finished batch's result waits to be taken; 'running': the batch runs (its pid); null: neither.
// A batch counts as running only while its run file is young and holds the start time the state holds, so the pid of a batch
// that died without a result is never taken for it after the system reused that pid (and never killed).
function batchStatus(cwd, sessionId) {
  const rf = runFile(cwd, sessionId);
  const run = readJson(rf);
  if (run?.complete) return { status: 'result' };
  const { pid, started } = readJson(batchFile(cwd, sessionId)) ?? {};
  const mtime = fs.statSync(rf, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const young = (t) => Date.now() - t < BATCH_STALE_MS;
  if (run && Number.isInteger(pid) && run.started === started && young(started) && young(mtime) && alive(pid)) return { status: 'running', pid };
  return { status: null };
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// runs fn while holding the session's lock file; a lock older than LOCK_STALE_MS was left by a crash.
// Returns false without running fn when the lock stays taken for a second (the count of this call is lost).
// Windows answers EPERM, not EEXIST, while another process is deleting the lock file: that is tried again too,
// and thrown only when it lasts, because then the folder is not writable.
function withLock(file, fn) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  let refused = null;
  for (let i = 0; i < 100; i++) {
    let fd;
    try { fd = fs.openSync(lock, 'wx'); } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      refused = e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true }); } catch { /* released meanwhile */ }
      pause(10);
      continue;
    }
    try { fn(); } finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
    return true;
  }
  if (refused.code === 'EPERM') throw refused;
  return false;
}

// After an edit or a shell command: counts the code files; the 5th since the last batch starts the next one,
// unless a batch runs or its result waits to be taken.
export function noteCodeEdits(cwd, sessionId, files) {
  const code = files.filter(isCode);
  if (!code.length) return;
  // an unreadable loop.json is reported by the linters' step
  try { if (!readLoopConfig(cwd).tests.length) return; } catch { return; }
  const file = batchFile(cwd, sessionId);
  withLock(file, () => {
    const state = readJson(file) ?? {};
    const next = { ...state, files: [...new Set([...(state.files ?? []), ...code])], count: (state.count ?? 0) + code.length };
    if (next.count >= BATCH_EDITS && !batchStatus(cwd, sessionId).status) {
      const started = Date.now();
      writeAtomic(runFile(cwd, sessionId), { files: next.files, started });
      const child = spawn(process.execPath, [BATCH_SCRIPT, cwd, String(sessionId || 'default')], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => { /* no batch: the end of the turn runs the tests anyway */ });
      child.unref();
      Object.assign(next, { files: [], count: 0, pid: child.pid, started });
    }
    writeAtomic(file, next);
  });
}

// a reader never sees a half-written file
export function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

// the failures of a finished batch, once: the hook that renames the result file away has it; null when none or not done
export function takeBatchResult(cwd, sessionId) {
  const file = runFile(cwd, sessionId);
  if (!readJson(file)?.complete) return null;
  const taken = `${file}.${process.pid}.${Date.now()}.taken`;
  try { fs.renameSync(file, taken); } catch { return null; }
  const run = readJson(taken);
  fs.rmSync(taken, { force: true });
  return run?.complete && typeof run.text === 'string' && run.text ? run.text : null;
}

// End of turn: the turn's own run covers every file, so a running batch, its result and the count are dropped
export function stopBatch(cwd, sessionId) {
  const { status, pid } = batchStatus(cwd, sessionId);
  if (status === 'running') {
    // the batch leads a process group (detached) with its runners and their workers in it
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
  }
  for (const f of [runFile(cwd, sessionId), batchFile(cwd, sessionId)]) fs.rmSync(f, { force: true });
}
