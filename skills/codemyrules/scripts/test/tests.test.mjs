import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLoopConfig } from '../install.mjs';
import { readLoopConfig } from '../core/lib.mjs';
import { runEntry, runnerArgs, runnerEntry } from '../core/tests.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-runner.mjs');

function project(t, { vitest = true, jest = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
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
