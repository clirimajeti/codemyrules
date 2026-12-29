import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLoopConfig } from '../install.mjs';
import { readLoopConfig } from '../core/lib.mjs';
import { failureKey, formatTestFailures, isConfigChange, knownFailures, newFailures, noteCodeEdits, parseReport, runEntry, runFile, runnerArgs, runnerEntry, stopBatch, takeBatchResult, testTurn } from '../core/tests.mjs';
import { spawn } from 'node:child_process';
import { lintEdited, lintTurn } from '../core/loop.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-runner.mjs');

// Windows keeps a folder busy until a killed process that ran in it is gone; rmSync's maxRetries does not cover that in Node 22
// (EBUSY on the folder itself is thrown at once), so the retry is here
async function removeDir(dir) {
  const end = Date.now() + 10000;
  for (;;) {
    try { return fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e.code) || Date.now() > end) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function project(t, { vitest = true, jest = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  // first kill the batches a test started (Windows refuses to delete a folder a process runs in), then delete
  t.after(async () => {
    const state = path.join(dir, '.claude/codemyrules');
    for (const f of fs.existsSync(state) ? fs.readdirSync(state).filter((n) => /^test-batch-.*\.json$/.test(n)) : []) {
      let pid;
      try { pid = JSON.parse(fs.readFileSync(path.join(state, f), 'utf8')).pid; } catch { /* half written */ }
      if (!pid) continue;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      else try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
    }
    await removeDir(dir);
  });
  const put = (rel) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.copyFileSync(FAKE, path.join(dir, rel)); };
  if (vitest) put('node_modules/vitest/vitest.mjs');
  if (jest) put('node_modules/jest/bin/jest.js');
  return dir;
}

function scenario(dir, obj) {
  const file = path.join(dir, 'scenario.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  const log = path.join(dir, 'runner.log');
  process.env.FAKE_RUNNER_SCENARIO = file;
  process.env.FAKE_RUNNER_LOG = log;
  return log;
}

test('validateLoopConfig accepts tests and rejects bad entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  try {
    assert.deepEqual(validateLoopConfig({ tests: [{ runner: 'vitest', cwd: '.' }] }, dir), []);
    for (const bad of [{ runner: 'mocha', cwd: '.' }, { runner: 'vitest', cwd: '../x' }, { runner: 'vitest', cwd: '.', args: 'x' }, { runner: 'vitest', cwd: '.', budgetSec: 0 }]) {
      const errs = validateLoopConfig({ tests: [bad] }, dir);
      assert.equal(errs.length, 1, JSON.stringify(bad));
      assert.match(errs[0], /tests\[0\]/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('readLoopConfig returns the valid tests entries', (t) => {
  const dir = project(t, { vitest: false });
  assert.deepEqual(readLoopConfig(dir).tests, []);
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({ tests: [{ runner: 'jest', cwd: '.' }, { runner: 'mocha', cwd: '.' }] }));
  assert.deepEqual(readLoopConfig(dir).tests, [{ runner: 'jest', cwd: '.' }]);
});

test('runnerArgs builds the related, whole-suite and re-run commands', () => {
  const v = { runner: 'vitest', cwd: '.' };
  const j = { runner: 'jest', cwd: '.' };
  assert.deepEqual(runnerArgs(v, { files: ['src/a.ts'], outFile: '/t/o.json' }), ['related', 'src/a.ts', '--run', '--reporter=json', '--outputFile=/t/o.json']);
  assert.deepEqual(runnerArgs(j, { files: ['src/a.ts'], outFile: '/t/o.json' }), ['--findRelatedTests', 'src/a.ts', '--passWithNoTests', '--json', '--outputFile=/t/o.json']);
  assert.deepEqual(runnerArgs(v, { outFile: '/t/o.json' }).slice(0, 2), ['run', '--reporter=json']);
  const rerun = runnerArgs(v, { outFile: '/t/o.json', test: { file: 'src/a.test.ts', name: 'adds two' } });
  assert.ok(rerun.includes('src/a.test.ts'));
  assert.deepEqual(rerun.slice(rerun.indexOf('-t'), rerun.indexOf('-t') + 2), ['-t', '^adds two$']);
  const jrerun = runnerArgs(j, { outFile: '/t/o.json', test: { file: 'src/a.test.ts', name: 'adds two' } });
  assert.ok(jrerun.includes('--passWithNoTests') && jrerun.includes('src/a.test.ts'));
  assert.deepEqual(runnerArgs({ ...v, args: ['--bail'] }, { files: ['a.ts'], outFile: '/t/o.json' }).slice(-1), ['--bail']);
});

test('runEntry runs the runner found in node_modules and reads its report', (t) => {
  const dir = project(t);
  const log = scenario(dir, { report: { testResults: [{ name: 'x' }] } });
  const r = runEntry(dir, { runner: 'vitest', cwd: '.' }, { files: ['src/a.ts'] }, 10000);
  assert.equal(r.report.testResults.length, 1);
  assert.equal(r.timedOut, false);
  assert.equal(r.startError, null);
  assert.match(fs.readFileSync(log, 'utf8'), /related/);
});

test('runEntry stops a slow runner at the budget', (t) => {
  const dir = project(t);
  scenario(dir, { sleepMs: 5000 });
  const r = runEntry(dir, { runner: 'vitest', cwd: '.' }, { files: ['a.ts'] }, 500);
  assert.equal(r.timedOut, true);
  assert.ok(r.ms < 3000, `took ${r.ms}`);
});

test('runEntry reports a runner that exits non-zero without a report', (t) => {
  const dir = project(t);
  scenario(dir, { exit: 1, output: 'boom: config broken' });
  const r = runEntry(dir, { runner: 'vitest', cwd: '.' }, { files: ['a.ts'] }, 10000);
  assert.equal(r.report, null);
  assert.match(r.startError, /boom: config broken/);
});

test('runnerEntry is null when the runner is not installed', (t) => {
  const dir = project(t, { vitest: false });
  assert.equal(runnerEntry(dir, { runner: 'vitest', cwd: '.' }), null);
});

test('runnerEntry finds the runner above the entry cwd', (t) => {
  const dir = project(t);
  fs.mkdirSync(path.join(dir, 'packages/app'), { recursive: true });
  assert.equal(runnerEntry(dir, { runner: 'vitest', cwd: 'packages/app' }), path.join(dir, 'node_modules/vitest/vitest.mjs'));
});

test('runnerArgs escapes regex characters in a re-run test name', () => {
  const a = runnerArgs({ runner: 'jest', cwd: '.' }, { outFile: '/t/o.json', test: { file: 'a.test.ts', name: 'f(x) [1].y' } });
  assert.equal(a[a.indexOf('-t') + 1], '^f\\(x\\) \\[1\\]\\.y$');
});

test('readLoopConfig drops tests entries with bad args, budgetSec or a cwd outside the project', (t) => {
  const dir = project(t, { vitest: false });
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  const good = { runner: 'vitest', cwd: 'app', args: ['--bail'], budgetSec: 30 };
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({ tests: [good,
    { runner: 'vitest', cwd: '.', args: 'x' }, { runner: 'vitest', cwd: '.', budgetSec: 0 }, { runner: 'vitest', cwd: '.', budgetSec: '9' },
    { runner: 'vitest', cwd: '../x' }, { runner: 'vitest', cwd: '/tmp' }, { runner: 'vitest', cwd: 'a/../../x' }, { runner: 'vitest', cwd: '..foo' }] }));
  assert.deepEqual(readLoopConfig(dir).tests, [good, { runner: 'vitest', cwd: '..foo' }]);
});

const ENTRY = { runner: 'vitest', cwd: '.' };
const stack = (dir) => `Error: boom\n    at Object.<anonymous> (${dir}/node_modules/x/index.js:1:1)\n    at ${dir}/src/sum.test.ts:4:10`;

test('parseReport reads failed tests and load errors from both runners', () => {
  const dir = '/work/p';
  const report = { testResults: [
    { name: `${dir}/src/sum.test.ts`, status: 'failed', message: '', assertionResults: [
      { status: 'passed', fullName: 'sum ok', failureMessages: [] },
      { status: 'failed', fullName: 'sum adds two', failureMessages: [stack(dir), 'second'] }] },
    { name: `${dir}/src/broken.test.ts`, status: 'failed', message: 'Cannot find module x', assertionResults: [] },
  ] };
  const items = parseReport(dir, ENTRY, report);
  assert.equal(items.length, 2);
  assert.equal(items[0].file, 'src/sum.test.ts');
  assert.equal(items[0].name, 'sum adds two');
  assert.equal(items[0].at, 'src/sum.test.ts:4');
  assert.equal(items[0].cwd, '.');
  assert.match(items[0].message, /boom/);
  assert.equal(items[1].name, '');
  assert.equal(items[1].message, 'Cannot find module x');
  assert.equal(items[1].at, null);
});

// the code normalises both paths with plain string replacement, so this runs on POSIX too
test('parseReport normalises Windows paths', () => {
  const report = { testResults: [{ name: 'C:\\p\\src\\a.test.ts', status: 'failed', assertionResults: [
    { status: 'failed', fullName: 'a b', failureMessages: ['x\n    at C:\\p\\src\\a.test.ts:7:3'] }] }] };
  const [item] = parseReport('C:\\p', ENTRY, report);
  assert.equal(item.file, 'src/a.test.ts');
  assert.equal(item.at, 'src/a.test.ts:7');
});

function recordKnown(dir, commit, failures) {
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/known-test-failures.json'), JSON.stringify({ commit, failures }));
}
const fail = (name, file = 'src/a.test.ts') => ({ cwd: '.', file, name, message: 'm', at: null });

test('known failures are dropped, and a failure that passes on its re-run is flaky', (t) => {
  const dir = project(t);
  recordKnown(dir, 'abc', [{ cwd: '.', file: 'src/a.test.ts', name: 'old one' }]);
  assert.equal(knownFailures(dir).commit, 'abc');
  assert.ok(knownFailures(dir).set.has(failureKey({ cwd: '.', file: 'src/a.test.ts', name: 'old one' })));
  const log = scenario(dir, { report: { testResults: [{ name: 'x', assertionResults: [{ status: 'passed', fullName: 'flaky one' }] }] } });
  const r = newFailures(dir, ENTRY, [fail('old one'), fail('flaky one')], 10000);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.flaky, ['src/a.test.ts > flaky one']);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\^flaky one\$/);
});

test('a failure that fails again on its re-run stays', (t) => {
  const dir = project(t);
  scenario(dir, { report: { testResults: [{ name: 'x', assertionResults: [{ status: 'failed', fullName: 'real one' }] }] } });
  const r = newFailures(dir, ENTRY, [fail('real one')], 10000);
  assert.equal(r.failures.length, 1);
  assert.deepEqual(r.flaky, []);
});

test('knownMoved is true when the list was recorded at another commit', (t) => {
  const dir = project(t);
  recordKnown(dir, 'not-the-head', []);
  assert.equal(newFailures(dir, ENTRY, [], 1000).knownMoved, true);
  assert.equal(knownFailures(path.join(dir, 'none')).commit, null);
});

test('the report shows at most 10 failures and the command', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...fail(`t${i}`), message: 'l1\nl2\nl3\nl4\nl5\nl6', at: 'src/a.ts:3' }));
  const out = formatTestFailures(many, 'npx vitest run');
  assert.match(out, /^codemyrules: tests related to this turn's changes fail:/);
  assert.equal(out.split('\n').filter((l) => l.startsWith('src/a.test.ts > ')).length, 10);
  assert.match(out, /and 2 more/);
  assert.match(out, /npx vitest run/);
  assert.doesNotMatch(out, /l6/);
  assert.match(out, /src\/a\.ts:3/);
});

test('re-runs share one deadline and the rest stay failures', (t) => {
  const dir = project(t);
  const log = scenario(dir, { sleepMs: 5000 });
  const started = Date.now();
  const r = newFailures(dir, ENTRY, [fail('a'), fail('b'), fail('c')], 600);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}`);
  assert.equal(r.failures.length, 3);
  assert.deepEqual(r.flaky, []);
  assert.ok(fs.readFileSync(log, 'utf8').trim().split('\n').length <= 2);
});

test('a re-run that matched no test does not make a failure flaky', (t) => {
  const dir = project(t);
  scenario(dir, { report: { testResults: [] } });
  const r = newFailures(dir, ENTRY, [fail('gone')], 10000);
  assert.equal(r.failures.length, 1);
  assert.deepEqual(r.flaky, []);
});

test('knownMoved is false when there is no known list', (t) => {
  assert.equal(newFailures(project(t), ENTRY, [], 1000).knownMoved, false);
});

// testTurn: the end-of-turn run over every tests entry
function withTests(dir, tests) {
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({ tests }));
  for (const e of tests) fs.mkdirSync(path.join(dir, e.cwd), { recursive: true });
}
const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

test('every entry gets the changed file', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: 'packages/shared' }, { runner: 'vitest', cwd: 'apps/web' }]);
  const log = scenario(dir, { report: { testResults: [] } });
  const r = testTurn(dir, ['packages/shared/x.ts', 'README.md'], [], 10000);
  assert.deepEqual(r, { failures: [], notes: [], text: null });
  const runs = calls(log);
  assert.equal(runs.length, 2);
  for (const args of runs) {
    assert.equal(args[0], 'related');
    assert.deepEqual(args.filter((a) => a.endsWith('x.ts')), [path.join(dir, 'packages/shared/x.ts')]);
    assert.ok(!args.some((a) => a.endsWith('README.md')));
  }
});

test('a config change or a deleted file runs the whole suite', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { report: { testResults: [] } });
  testTurn(dir, ['src/a.ts', 'vitest.config.ts'], [], 10000);
  testTurn(dir, ['src/a.ts'], ['src/old.ts'], 10000);
  testTurn(dir, [], ['src/old.ts'], 10000);
  testTurn(dir, ['package.json'], [], 10000);
  testTurn(dir, ['src/a.ts'], ['notes.md'], 10000);
  assert.deepEqual(calls(log).map((a) => a[0]), ['run', 'run', 'run', 'run', 'related']);
});

test('no tests key, or no JS/TS file in the turn: the runner never starts', (t) => {
  const dir = project(t);
  const log = scenario(dir, { report: { testResults: [] } });
  assert.deepEqual(testTurn(dir, ['src/a.ts'], ['src/b.ts'], 10000), { failures: [], notes: [], text: null });
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  assert.deepEqual(testTurn(dir, ['README.md', 'app.py'], ['old.md'], 10000), { failures: [], notes: [], text: null });
  assert.deepEqual(calls(log), []);
});

test('testTurn reports new failures with the command that runs them', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  scenario(dir, { report: { testResults: [{ name: `${dir}/src/sum.test.ts`, status: 'failed', assertionResults: [{ status: 'failed', fullName: 'sum adds two', failureMessages: ['expected 3'] }] }] } });
  const r = testTurn(dir, ['src/sum.ts'], [], 10000);
  assert.equal(r.failures.length, 1);
  assert.match(r.text, /^codemyrules: tests related to this turn's changes fail:/);
  assert.match(r.text, /src\/sum\.test\.ts > sum adds two/);
  assert.match(r.text, /Run them all: npx vitest related src\/sum\.ts --run$/);
});

test('testTurn gives a note for a slow runner and for a runner that cannot start', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }, { runner: 'jest', cwd: 'web' }]);
  scenario(dir, { sleepMs: 5000 });
  const started = Date.now();
  const r = testTurn(dir, ['src/a.ts'], [], 500);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}`);
  assert.equal(r.text, null);
  assert.equal(r.notes.length, 2);
  assert.match(r.notes[0], /^codemyrules: the test run stopped after \d+ s; run it yourself: npx vitest related src\/a\.ts --run$/);
  assert.match(r.notes[1], /^codemyrules: the test run stopped after \d+ s; run it yourself: cd web && npx jest --findRelatedTests \.\.\/src\/a\.ts --passWithNoTests$/);
  scenario(dir, { exit: 1, output: 'boom: config broken' });
  const broken = testTurn(dir, ['src/a.ts'], [], 10000);
  assert.match(broken.notes[0], /vitest.*boom: config broken/s);
  assert.match(broken.notes[1], /jest is not installed/);
});

test('runEntry stops the runner and the processes it started', { skip: process.platform === 'win32' && 'POSIX process groups only' }, async (t) => {
  const dir = project(t);
  const pidFile = path.join(dir, 'child.pid');
  scenario(dir, { sleepMs: 5000, childPidFile: pidFile });
  const r = runEntry(dir, { runner: 'vitest', cwd: '.' }, { files: ['a.ts'] }, 1000);
  assert.equal(r.timedOut, true);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

// the background batch: a related run every 5 code edits, its result handed to the next edit or shell hook
const batchState = (dir, session) => { try { return JSON.parse(fs.readFileSync(path.join(dir, `.claude/codemyrules/test-batch-${session}.json`), 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fn();
}
const complete = (dir, session) => { try { return JSON.parse(fs.readFileSync(runFile(dir, session), 'utf8')).complete; } catch { return false; } };

test('the 5th code edit starts one batch, and its failures reach the next edit once', async (t) => {
  // as given: a symlink (macOS /var) or a short name (Windows RUNNER~1) in the project path must not drop the edits
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { report: { testResults: [{ name: `${dir}/src/sum.test.ts`, status: 'failed', assertionResults: [{ status: 'failed', fullName: 'sum adds two', failureMessages: ['expected 3'] }] }] } });
  for (let i = 0; i < 4; i++) {
    assert.equal(lintEdited(dir, 's1', `src/f${i}.ts`).testContext, null);
    assert.equal(batchState(dir, 's1').pid, undefined);
  }
  lintEdited(dir, 's1', 'src/f4.ts');
  const state = batchState(dir, 's1');
  assert.deepEqual(state, { files: [], count: 0, pid: state.pid, started: state.started });
  assert.ok(Number.isInteger(state.pid) && state.started <= Date.now());
  assert.ok(await until(() => complete(dir, 's1')), 'the batch wrote no result');
  const related = calls(log)[0];
  assert.equal(related[0], 'related');
  assert.deepEqual(related.filter((a) => a.endsWith('.ts')), [0, 1, 2, 3, 4].map((i) => path.join(dir, `src/f${i}.ts`)));
  const r = lintEdited(dir, 's1', 'README.md');
  assert.match(r.testContext, /^codemyrules: tests related to your recent changes fail:\nsrc\/sum\.test\.ts > sum adds two/);
  assert.deepEqual(r.findings, []);
  assert.equal(lintEdited(dir, 's1', 'README.md').testContext, null);
  assert.equal(takeBatchResult(dir, 's1'), null);
});

test('non-code edits do not count', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  scenario(dir, { report: { testResults: [] } });
  for (let i = 0; i < 5; i++) noteCodeEdits(dir, 's1', ['README.md', 'app.py', '.env.ts']);
  assert.equal(batchState(dir, 's1'), null);
  for (let i = 0; i < 4; i++) noteCodeEdits(dir, 's1', ['src/a.ts', 'README.md']);
  assert.deepEqual(batchState(dir, 's1'), { files: ['src/a.ts'], count: 4 });
  // no tests key: nothing is counted
  const other = project(t);
  for (let i = 0; i < 5; i++) noteCodeEdits(other, 's1', ['src/a.ts']);
  assert.equal(batchState(other, 's1'), null);
});

test('a running batch is not started twice', async (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { sleepMs: 2000, report: { testResults: [] } });
  for (let i = 0; i < 5; i++) noteCodeEdits(dir, 's1', ['src/a.ts']);
  const { pid } = batchState(dir, 's1');
  assert.ok(alive(pid));
  for (let i = 0; i < 5; i++) noteCodeEdits(dir, 's1', ['src/b.ts']);
  assert.deepEqual(batchState(dir, 's1'), { files: ['src/b.ts'], count: 5, pid, started: batchState(dir, 's1').started });
  assert.ok(await until(() => complete(dir, 's1')), 'the batch wrote no result');
  assert.equal(calls(log).length, 1);
  assert.equal(takeBatchResult(dir, 's1'), null);
  // done: the next code edit starts the next batch, with the files noted meanwhile
  noteCodeEdits(dir, 's1', ['src/c.ts']);
  assert.notEqual(batchState(dir, 's1').pid, pid);
  assert.ok(await until(() => calls(log).length === 2));
  assert.deepEqual(calls(log)[1].filter((a) => a.endsWith('.ts')), [path.join(dir, 'src/b.ts'), path.join(dir, 'src/c.ts')]);
});

test('lintTurn stops a running batch', async (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const worker = path.join(dir, 'worker.pid');
  scenario(dir, { sleepMs: 10000, childPidFile: worker });
  for (let i = 0; i < 5; i++) noteCodeEdits(dir, 's1', ['src/a.ts']);
  const { pid } = batchState(dir, 's1');
  assert.ok(await until(() => fs.existsSync(worker) && fs.readFileSync(worker, 'utf8')), 'the runner did not start');
  lintTurn(dir, 's1', false);
  assert.ok(await until(() => !alive(pid), 3000), 'the batch still runs');
  assert.ok(await until(() => !alive(Number(fs.readFileSync(worker, 'utf8'))), 3000), 'the runner worker still runs');
  assert.equal(fs.existsSync(runFile(dir, 's1')), false);
  assert.equal(batchState(dir, 's1'), null);
});

test('a batch that died without a result is stale: its pid is never killed, and the next edit starts a new batch', async (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { report: { testResults: [] } });
  // an unrelated process in a group of its own now holds the dead batch's pid
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ } });
  const old = Date.now() - 400 * 1000;
  const state = { files: ['src/a.ts'], count: 4, pid: other.pid, started: old };
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/test-batch-s1.json'), JSON.stringify(state));
  fs.writeFileSync(runFile(dir, 's1'), JSON.stringify({ files: ['src/z.ts'], started: old }));
  fs.utimesSync(runFile(dir, 's1'), new Date(old), new Date(old));
  stopBatch(dir, 's1');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(alive(other.pid), 'stopBatch killed a stale pid');
  // a young run file whose start time is not the state's is not this batch either
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/test-batch-s1.json'), JSON.stringify({ ...state, started: Date.now() - 1000 }));
  fs.writeFileSync(runFile(dir, 's1'), JSON.stringify({ files: ['src/z.ts'], started: old }));
  noteCodeEdits(dir, 's1', ['src/b.ts']);
  assert.notEqual(batchState(dir, 's1').pid, other.pid);
  assert.ok(await until(() => complete(dir, 's1')), 'no new batch ran');
  assert.deepEqual(calls(log)[0].filter((a) => a.endsWith('.ts')), [path.join(dir, 'src/a.ts'), path.join(dir, 'src/b.ts')]);
  assert.ok(alive(other.pid));
});

test('parallel hooks at the 5th edit start one batch', async (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { sleepMs: 1500, report: { testResults: [] } });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/test-batch-s1.json'), JSON.stringify({ files: ['src/a.ts'], count: 4 }));
  const mod = new URL('../core/tests.mjs', import.meta.url).href;
  const at = Date.now() + 1500;
  const hooks = Array.from({ length: 6 }, (_, i) => new Promise((resolve) => {
    const code = `const m = await import(${JSON.stringify(mod)}); while (Date.now() < ${at}); m.noteCodeEdits(${JSON.stringify(dir)}, 's1', ['src/p${i}.ts']);`;
    spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).on('exit', resolve);
  }));
  await Promise.all(hooks);
  assert.ok(await until(() => complete(dir, 's1')), 'no batch ran');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(calls(log).length, 1);
  const state = batchState(dir, 's1');
  assert.equal(state.count, 5);
  assert.equal(state.files.length, 5);
});

test('a lock file that Windows is still deleting (EPERM) is tried again, and a lasting EPERM is reported', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const open = fs.openSync;
  let refusals = 2;
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    if (String(file).endsWith('.lock') && refusals-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM' });
    return open(file, ...rest);
  });
  noteCodeEdits(dir, 's1', ['src/a.ts']);
  assert.equal(batchState(dir, 's1').count, 1);
  refusals = Infinity;
  assert.throws(() => noteCodeEdits(dir, 's1', ['src/b.ts']), { code: 'EPERM' });
});

test('a result that waits to be taken is not overwritten by the next batch, and is taken once', (t) => {
  const dir = project(t);
  withTests(dir, [{ runner: 'vitest', cwd: '.' }]);
  const log = scenario(dir, { report: { testResults: [] } });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/test-batch-s1.json'), JSON.stringify({ files: ['src/a.ts'], count: 4 }));
  fs.writeFileSync(runFile(dir, 's1'), JSON.stringify({ files: ['src/a.ts'], complete: true, text: 'failing' }));
  noteCodeEdits(dir, 's1', ['src/b.ts']);
  assert.equal(batchState(dir, 's1').pid, undefined);
  assert.equal(takeBatchResult(dir, 's1'), 'failing');
  assert.equal(takeBatchResult(dir, 's1'), null);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude/codemyrules')).filter((f) => f.startsWith('test-run')), []);
  assert.deepEqual(calls(log), []);
});

// ---- codemyrules tests detect | record ----
import { spawnSync } from 'node:child_process';
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');
const cmr = (args) => spawnSync(process.execPath, [CLI, 'tests', ...args], { encoding: 'utf8', env: process.env });
const write = (dir, rel, text = '') => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const pkg = (dev) => JSON.stringify({ devDependencies: dev });
const fakeRunner = (dir, rel) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.copyFileSync(FAKE, path.join(dir, rel)); };

test('detect finds one entry per package and a root entry for projects configs', (t) => {
  const dir = project(t, { vitest: false });
  write(dir, 'packages/a/package.json', pkg({ vitest: '1' }));
  write(dir, 'packages/b/package.json', pkg({ jest: '29' }));
  write(dir, 'packages/c/package.json', '{}');
  write(dir, 'packages/c/vitest.config.ts', 'export default {}');
  write(dir, 'node_modules/x/package.json', pkg({ vitest: '1' }));
  fakeRunner(dir, 'node_modules/vitest/vitest.mjs');
  fakeRunner(dir, 'node_modules/jest/bin/jest.js');
  const r = cmr(['detect', dir]);
  assert.equal(r.status, 0, r.stderr);
  for (const cwd of ['packages/a', 'packages/b', 'packages/c']) assert.ok(r.stdout.includes(`"cwd": "${cwd}"`), r.stdout);
  assert.ok(!r.stdout.includes('node_modules/x'));
  assert.ok(r.stdout.includes('"runner": "jest"'));

  const mono = project(t);
  write(mono, 'package.json', pkg({ vitest: '1' }));
  write(mono, 'vitest.workspace.ts', 'export default ["packages/*"]');
  write(mono, 'packages/a/package.json', pkg({ vitest: '1' }));
  const m = cmr(['detect', mono]);
  assert.equal(m.status, 0, m.stderr);
  assert.equal((m.stdout.match(/"cwd"/g) ?? []).length, 1, m.stdout);
  assert.ok(m.stdout.includes('"cwd": "."'));
});

test('detect skips a package whose runner is not installed, and says so', (t) => {
  const dir = project(t, { vitest: false });
  write(dir, 'web/package.json', pkg({ vitest: '1' }));
  const r = cmr(['detect', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /skipped.*not installed.*web/s);
  assert.ok(!r.stdout.includes('"cwd": "web"'));
});

test('detect --apply writes tests and records known failures', (t) => {
  const dir = project(t);
  write(dir, 'package.json', pkg({ vitest: '1' }));
  write(dir, '.claude/codemyrules/loop.json', JSON.stringify({ linters: [] }));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=n', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  scenario(dir, { report: { testResults: [{ name: path.join(dir, 'a.test.ts'), status: 'failed', assertionResults: [{ status: 'failed', fullName: 'adds', failureMessages: ['boom'] }] }] } });
  const r = cmr(['detect', dir, '--apply']);
  delete process.env.FAKE_RUNNER_SCENARIO; delete process.env.FAKE_RUNNER_LOG;
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const loop = JSON.parse(fs.readFileSync(path.join(dir, '.claude/codemyrules/loop.json'), 'utf8'));
  assert.deepEqual(loop.tests, [{ runner: 'vitest', cwd: '.' }]);
  assert.deepEqual(loop.linters, []);
  const known = JSON.parse(fs.readFileSync(path.join(dir, '.claude/codemyrules/known-test-failures.json'), 'utf8'));
  assert.deepEqual(known, { commit: head, failures: [{ cwd: '.', file: 'a.test.ts', name: 'adds' }] });
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude/codemyrules')).filter((f) => f.endsWith('.tmp')), []);
});

test('tests record exits 1 without a loop.json tests entry, 2 on bad usage', (t) => {
  const dir = project(t);
  assert.equal(cmr(['record', dir]).status, 1);
  assert.equal(cmr(['nope', dir]).status, 2);
  assert.equal(cmr(['detect']).status, 2);
});

test('detect --apply keeps hand-set options, entries it did not find, and a list when nothing is found', (t) => {
  const dir = project(t);
  write(dir, 'package.json', pkg({ vitest: '1' }));
  const loop = path.join(dir, '.claude/codemyrules/loop.json');
  fs.mkdirSync(path.join(dir, 'old'));
  fakeRunner(dir, 'node_modules/jest/bin/jest.js');
  const old = [{ runner: 'vitest', cwd: '.', args: ['--bail'], budgetSec: 30 }, { runner: 'jest', cwd: 'old' }];
  write(dir, '.claude/codemyrules/loop.json', JSON.stringify({ tests: old }));
  scenario(dir, { report: { testResults: [] } });
  const r = cmr(['detect', dir, '--apply']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(loop, 'utf8')).tests, old);
  assert.match(r.stdout, /kept.*old/);
  assert.ok(fs.readFileSync(loop, 'utf8').endsWith('}\n'));
  const empty = project(t, { vitest: false });
  fs.mkdirSync(path.join(empty, 'old'));
  write(empty, '.claude/codemyrules/loop.json', JSON.stringify({ tests: old }));
  assert.equal(cmr(['detect', empty, '--apply']).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(empty, '.claude/codemyrules/loop.json'), 'utf8')).tests, old);
  write(empty, '.claude/codemyrules/loop.json', '{bad');
  write(empty, 'package.json', pkg({ vitest: '1' }));
  fakeRunner(empty, 'node_modules/vitest/vitest.mjs');
  const bad = cmr(['detect', empty, '--apply']);
  assert.equal(bad.status, 1);
  assert.ok(!bad.stderr.includes('    at '));
  delete process.env.FAKE_RUNNER_SCENARIO; delete process.env.FAKE_RUNNER_LOG;
});

// review fixes

test('a re-run names the test by its suite and test titles, joined by spaces (jest) or " > " (vitest)', () => {
  const a = runnerArgs(ENTRY, { outFile: '/t/o.json', test: { file: 'a.test.ts', name: 'sum adds (two)', titles: ['sum', 'adds (two)'] } });
  const pattern = a[a.indexOf('-t') + 1];
  assert.equal(pattern, '^(?:sum adds \\(two\\)|sum > adds \\(two\\))$');
  for (const full of ['sum adds (two)', 'sum > adds (two)']) assert.match(full, new RegExp(pattern));
  assert.doesNotMatch('sum adds (two) more', new RegExp(pattern));
});

test('parseReport keeps the suite and test titles, and the re-run uses them', (t) => {
  const items = parseReport('/w', ENTRY, { testResults: [{ name: '/w/a.test.ts', assertionResults: [
    { status: 'failed', fullName: 'sum adds', ancestorTitles: ['sum'], title: 'adds', failureMessages: [] }] }] });
  assert.deepEqual(items[0].titles, ['sum', 'adds']);
  assert.equal(items[0].name, 'sum adds');
  const dir = project(t);
  const log = scenario(dir, { report: { testResults: [] } });
  newFailures(dir, ENTRY, [{ ...fail('sum adds'), titles: ['sum', 'adds'] }], 10000);
  assert.match(fs.readFileSync(log, 'utf8'), /sum > adds/);
});

test('runEntry kills a runner that ignores SIGTERM at the budget', (t) => {
  const dir = project(t);
  scenario(dir, { sleepMs: 5000, ignoreTerm: true });
  const r = runEntry(dir, ENTRY, { files: ['a.ts'] }, 500);
  assert.equal(r.timedOut, true);
  assert.ok(r.ms < 2000, `took ${r.ms}`);
});

test('more than 3 new failures in an entry are all real: no re-run', (t) => {
  const dir = project(t);
  const log = scenario(dir, { report: { testResults: [{ name: 'x', assertionResults: [{ status: 'passed', fullName: 'a' }] }] } });
  const r = newFailures(dir, ENTRY, ['a', 'b', 'c', 'd'].map((n) => fail(n)), 10000);
  assert.equal(r.failures.length, 4);
  assert.deepEqual(r.flaky, []);
  assert.equal(fs.existsSync(log), false);
});

test('the report drops stack frame lines before it takes 5 lines of a message', () => {
  const message = 'AssertionError: expected 1 to be 2\n    at Object.<anonymous> (/p/node_modules/x/index.js:1:1)\n    at /p/node_modules/y.js:2:2\nl2\nl3\nl4\nl5\nl6';
  const out = formatTestFailures([{ ...fail('t'), message }], 'npx vitest run');
  assert.doesNotMatch(out, /node_modules/);
  assert.match(out, /expected 1 to be 2/);
  assert.match(out, /l5/);
  assert.doesNotMatch(out, /l6/);
});

test('a vite config change runs the whole suite', () => {
  assert.equal(isConfigChange('vite.config.ts'), true);
  assert.equal(isConfigChange('apps/web/vite.config.mjs'), true);
  assert.equal(isConfigChange('src/vite.ts'), false);
});

test('validateLoopConfig refuses a test budget above 160 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  try {
    assert.deepEqual(validateLoopConfig({ tests: [{ runner: 'vitest', cwd: '.', budgetSec: 160 }] }, dir), []);
    const errs = validateLoopConfig({ tests: [{ runner: 'vitest', cwd: '.', budgetSec: 161 }] }, dir);
    assert.equal(errs.length, 1);
    assert.match(errs[0], /budgetSec.*160 s/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('parseReport matches the real paths a runner reports in a symlinked project folder', { skip: process.platform === 'win32' && 'symlinks' }, (t) => {
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-real-')));
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  t.after(() => { fs.rmSync(link, { force: true }); fs.rmSync(real, { recursive: true, force: true }); });
  const [item] = parseReport(link, ENTRY, { testResults: [{ name: `${real}/src/a.test.ts`, assertionResults: [
    { status: 'failed', fullName: 'a', failureMessages: [`x\n    at ${real}/src/a.test.ts:3:1`] }] }] });
  assert.equal(item.file, 'src/a.test.ts');
  assert.equal(item.at, 'src/a.test.ts:3');
});

test('detect leaves out a monorepo root that only hoists the runner', (t) => {
  const dir = project(t);
  write(dir, 'package.json', pkg({ vitest: '1' }));
  write(dir, 'packages/a/package.json', pkg({ vitest: '1' }));
  write(dir, 'packages/b/package.json', pkg({ vitest: '1' }));
  const r = cmr(['detect', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('"cwd": "."'), r.stdout);
  for (const cwd of ['packages/a', 'packages/b']) assert.ok(r.stdout.includes(`"cwd": "${cwd}"`), r.stdout);
  // with a runner config of its own the root has tests of its own
  write(dir, 'vitest.config.ts', 'export default {}');
  assert.ok(cmr(['detect', dir]).stdout.includes('"cwd": "."'));
});

test('detect --apply leaves loop.json unchanged when record fails', (t) => {
  const dir = project(t);
  write(dir, 'package.json', pkg({ vitest: '1' }));
  const before = JSON.stringify({ linters: [] });
  write(dir, '.claude/codemyrules/loop.json', before);
  scenario(dir, { exit: 1, output: 'boom' });
  const r = cmr(['detect', dir, '--apply']);
  delete process.env.FAKE_RUNNER_SCENARIO; delete process.env.FAKE_RUNNER_LOG;
  assert.equal(r.status, 1, r.stdout);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/codemyrules/loop.json'), 'utf8'), before);
  assert.match(r.stderr, /loop\.json is unchanged/);
});
