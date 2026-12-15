import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'lint-turn.mjs');
const fixture = path.join(here, 'fixtures', 'fake-eslint.mjs');
const content = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

function setup(command = ['node', fixture, '{files}']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  const sh = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  sh('init', '-q');
  sh('config', 'user.email', 't@example.com');
  sh('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'),
    JSON.stringify({ linters: [{ name: 'fake', extensions: ['.ts'], format: 'eslint', command }] }));
  for (const f of ['a.ts', 'b.ts', 'my file.ts']) fs.writeFileSync(path.join(dir, 'src', f), content(6));
  sh('add', '-A');
  sh('commit', '-q', '-m', 'init');
  return dir;
}

const turnFile = (dir, session = 'default') => path.join(dir, `.claude/codemyrules/turn-${session}.txt`);
// change line n of src/f, and record it as edited this turn unless `track` is false
const edit = (dir, f, n, track = true) => {
  const p = path.join(dir, 'src', f);
  const l = fs.readFileSync(p, 'utf8').split('\n');
  l[n - 1] = 'changed';
  fs.writeFileSync(p, l.join('\n'));
  if (track) fs.appendFileSync(turnFile(dir), `src/${f}\n`);
};

const run = (dir, input) => spawnSync('node', [script], {
  input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
});

function withRepo(command, fn) {
  const dir = setup(command);
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('blocks on an error on a changed line', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 2);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /src\/a\.ts:2/);
  assert.match(r.stderr, /Fix these before you finish/);
}));

test('ignores an error on an unchanged line', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 5);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, '');
}));

test('lets the turn end after one block with a systemMessage, logged once', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 2);
  assert.equal(run(dir, { stop_hook_active: false }).status, 2);
  const r = run(dir, { stop_hook_active: true });
  assert.equal(r.status, 0);
  const msg = JSON.parse(r.stdout).systemMessage;
  assert.ok(msg.startsWith('codemyrules: still failing after one retry:'));
  assert.match(msg, /src\/a\.ts:2/);
  assert.doesNotMatch(msg, /Fix these before you finish/);
  const rows = fs.readFileSync(path.join(dir, '.claude/codemyrules/failures.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((x) => x.event), ['turn', 'retry-fail']);
  assert.equal(rows[1].count, 1);
  assert.equal(fs.existsSync(turnFile(dir)), false);
}));

test('a retry that passes is logged with the number of findings sent back', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 2);
  assert.equal(run(dir, { stop_hook_active: false }).status, 2);
  fs.writeFileSync(path.join(dir, 'src/a.ts'), content(6)); // the fix: line 2 is back as committed
  assert.equal(run(dir, { stop_hook_active: true }).status, 0);
  const rows = fs.readFileSync(path.join(dir, '.claude/codemyrules/failures.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((x) => [x.event, x.count]), [['turn', undefined], ['retry-pass', 1]]);
}));

test('a pre-existing error in a file not edited this turn does not block', () => withRepo(undefined, (dir) => {
  edit(dir, 'b.ts', 2, false);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, '');
  edit(dir, 'a.ts', 2);
  const r2 = run(dir, { stop_hook_active: false });
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /src\/a\.ts:2/);
  assert.doesNotMatch(r2.stderr, /src\/b\.ts/);
}));

test('the set is per session and cleared after a pass', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 5, false);
  fs.writeFileSync(turnFile(dir, 's-1'), 'src/a.ts\n');
  const r = run(dir, { session_id: 's-1', stop_hook_active: false });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, '');
  assert.equal(fs.existsSync(turnFile(dir, 's-1')), false);
}));

test('skips deleted files and handles spaces', () => withRepo(undefined, (dir) => {
  fs.rmSync(path.join(dir, 'src', 'b.ts'));
  edit(dir, 'my file.ts', 2);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /src\/my file\.ts:2/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'fake-argv.json'), 'utf8')), ['src/my file.ts']);
}));

test('does not block when the linter is missing', () => withRepo(['nope-cmd', '{files}'], (dir) => {
  edit(dir, 'a.ts', 2);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /codemyrules: fake failed:/);
}));

test('writes the failure log', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 2);
  run(dir, { stop_hook_active: false });
  const log = fs.readFileSync(path.join(dir, '.claude/codemyrules/failures.log'), 'utf8').trim().split('\n');
  assert.equal(log.length, 1);
  assert.match(log[0], /"event":"turn"/);
}));

test('a malformed loop.json prints a note and exits 0', () => {
  const dir = setup();
  try {
    fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), '{nope');
    edit(dir, 'a.ts', 2);
    const r = run(dir, { stop_hook_active: false });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^codemyrules: loop\.json could not be read \(.+\)\n$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// the project dir spelled another way (letter case on macOS, an 8.3 short name on Windows) still finds the edit
test('the end of the turn finds the edit when the project dir is spelled in another letter case', (t) => withRepo(undefined, (dir) => {
  const alias = path.join(path.dirname(dir), path.basename(dir).toUpperCase());
  if (!fs.existsSync(alias)) return t.skip('case-sensitive file system');
  edit(dir, 'a.ts', 2, false);
  const post = spawnSync('node', [path.join(here, '..', 'lint-edited.mjs')], {
    input: JSON.stringify({ session_id: 'alias', tool_name: 'Edit', tool_input: { file_path: path.join(alias, 'src/a.ts') } }),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: alias },
  });
  assert.equal(post.status, 0, post.stdout + post.stderr);
  const r = run(alias, { session_id: 'alias', stop_hook_active: false });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /^src\/a\.ts:2 fake\/rule bad/);
}));

test('an edit recorded by lint-edited is checked at the end of the turn', () => withRepo(undefined, (dir) => {
  edit(dir, 'a.ts', 2, false);
  const post = spawnSync('node', [path.join(here, '..', 'lint-edited.mjs')], {
    input: JSON.stringify({ session_id: 'chain', tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'src/a.ts') } }),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(post.status, 0, post.stdout + post.stderr);
  const r = run(dir, { session_id: 'chain', stop_hook_active: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^src\/a\.ts:2 fake\/rule bad/);
}));

// project-scope linters: a command with no {files}, run once; its findings block when they name an edited file
const REPORT = (ref) => `require('fs').mkdirSync('rep',{recursive:true});require('fs').writeFileSync('rep/TEST-a.xml','<testsuite><testcase name="arch"><failure message="${ref}"/></testcase></testsuite>');process.exit(1)`;
const projectLinter = (ref) => ({ name: 'arch', extensions: ['.kt'], format: 'junit', scope: 'project', tier: 'full', report: 'rep/TEST-*.xml',
  command: [process.execPath, '-e', REPORT(ref)] });
function withProject(ref, fn) {
  const dir = setup();
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({ linters: [projectLinter(ref)] }));
  for (const f of ['Foo.kt', 'Bar.kt']) fs.writeFileSync(path.join(dir, 'src', f), content(6));
  spawnSync('git', ['add', '-A'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'kt'], { cwd: dir });
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('project scope: a finding in an edited file blocks whatever its line', () => withProject('bad (Foo.kt:99)', (dir) => {
  edit(dir, 'Foo.kt', 2);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Foo\.kt:99 arch bad/);
}));

test('project scope: a finding that names an unedited file passes', () => withProject('bad (Bar.kt:99)', (dir) => {
  edit(dir, 'Foo.kt', 2);
  assert.equal(run(dir, { stop_hook_active: false }).status, 0);
}));

test('project scope: a finding without a file blocks once an edited file has the linter extension', () => withProject('no reference here', (dir) => {
  edit(dir, 'Foo.kt', 2);
  assert.equal(run(dir, { stop_hook_active: false }).status, 2);
}));

test('project scope: not run when no edited file has the linter extension', () => withProject('no reference here', (dir) => {
  edit(dir, 'a.ts', 2);
  assert.equal(run(dir, { stop_hook_active: false }).status, 0);
  assert.equal(fs.existsSync(path.join(dir, 'rep')), false);
}));

test('project scope: an import-linter module a.b also names a/b/__init__.py', () => {
  const dir = setup();
  const out = 'Broken contracts\n----------------\n\nC\n-\n\nx is not allowed to import y:\n\n- pkg.sub -> other (l.1)\n';
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({ linters: [{ name: 'il', extensions: ['.py'], format: 'import-linter', scope: 'project', tier: 'full',
    command: [process.execPath, '-e', `console.log(${JSON.stringify(out)});process.exit(1)`] }] }));
  fs.mkdirSync(path.join(dir, 'src/pkg/sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/pkg/sub/__init__.py'), content(6));
  spawnSync('git', ['add', '-A'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'py'], { cwd: dir });
  try {
    edit(dir, 'pkg/sub/__init__.py', 2);
    const r = run(dir, { stop_hook_active: false });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /pkg\/sub\.py:1 C imports other/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// related tests at the end of the turn, with the fake runner as vitest
const runner = path.join(here, 'fixtures', 'fake-runner.mjs');
function withTests(tests, report, fn, extra = {}) {
  const dir = setup();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-run-'));
  const loop = path.join(dir, '.claude/codemyrules/loop.json');
  fs.writeFileSync(loop, JSON.stringify({ ...JSON.parse(fs.readFileSync(loop, 'utf8')), tests }));
  fs.mkdirSync(path.join(dir, 'node_modules/vitest'), { recursive: true });
  fs.copyFileSync(runner, path.join(dir, 'node_modules/vitest/vitest.mjs'));
  const scenario = path.join(tmp, 'scenario.json');
  fs.writeFileSync(scenario, JSON.stringify({ report: report(dir), ...extra }));
  process.env.FAKE_RUNNER_SCENARIO = scenario;
  process.env.FAKE_RUNNER_LOG = path.join(tmp, 'runner.log');
  try { fn(dir, process.env.FAKE_RUNNER_LOG); } finally {
    delete process.env.FAKE_RUNNER_SCENARIO;
    delete process.env.FAKE_RUNNER_LOG;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const VITEST = [{ runner: 'vitest', cwd: '.' }];
const failing = (...names) => (dir) => ({ testResults: [{ name: `${dir}/src/sum.test.ts`, status: 'failed',
  assertionResults: names.map((n) => ({ status: 'failed', fullName: n, failureMessages: [`expected 3\n    at ${dir}/src/sum.test.ts:4:10`] })) }] });

test("a changed helper whose caller's test breaks blocks the turn", () => withTests(VITEST, failing('sum adds two'), (dir) => {
  edit(dir, 'a.ts', 5); // no lint finding on line 5
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /^codemyrules: tests related to this turn's changes fail:\nsrc\/sum\.test\.ts > sum adds two\n {2}expected 3\n/);
  assert.match(r.stderr, /at src\/sum\.test\.ts:4/);
  assert.doesNotMatch(r.stderr, /Fix these before you finish/);
  const again = run(dir, { stop_hook_active: true });
  assert.equal(again.status, 0);
  const msg = JSON.parse(again.stdout).systemMessage;
  assert.match(msg, /^codemyrules: still failing after one retry:\ncodemyrules: tests related/);
  assert.match(msg, /sum adds two/);
  const rows = fs.readFileSync(path.join(dir, '.claude/codemyrules/failures.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((x) => [x.event, x.count]), [['retry-fail', 1]]);
}));

test('lint findings come first, then the failing tests', () => withTests(VITEST, failing('sum adds two'), (dir) => {
  edit(dir, 'a.ts', 2);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^src\/a\.ts:2 fake\/rule bad\nFix these before you finish.*\ncodemyrules: tests related to this turn's changes fail:\nsrc\/sum\.test\.ts > sum adds two/s);
}));

test('a slow runner gives a note, and lint findings still block', () => withTests([{ runner: 'vitest', cwd: '.', budgetSec: 1 }], () => null, (dir) => {
  edit(dir, 'a.ts', 2);
  const started = Date.now();
  const r = run(dir, { stop_hook_active: false });
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started}`);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /src\/a\.ts:2 fake\/rule bad/);
  assert.match(r.stdout, /codemyrules: the test run stopped after 1 s; run it yourself: npx vitest related src\/a\.ts --run/);
}, { sleepMs: 8000 }));

test('a known failure does not block, and a moved HEAD names the record command', () => withTests(VITEST, failing('sum adds two', 'sum adds three'), (dir) => {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const known = (commit, names) => fs.writeFileSync(path.join(dir, '.claude/codemyrules/known-test-failures.json'),
    JSON.stringify({ commit, failures: names.map((name) => ({ cwd: '.', file: 'src/sum.test.ts', name })) }));
  known(head, ['sum adds two', 'sum adds three']);
  edit(dir, 'a.ts', 5);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  known('0123456789abcdef', ['sum adds two']);
  edit(dir, 'a.ts', 5);
  const moved = run(dir, { stop_hook_active: false });
  assert.equal(moved.status, 2);
  assert.match(moved.stderr, /sum adds three/);
  assert.doesNotMatch(moved.stderr, /sum adds two/);
  assert.match(moved.stderr, /codemyrules: the known test failures were recorded at 0123456; record them again with: codemyrules tests record \./);
}));

test('a deleted file is still run against the tests, not linted', () => withTests(VITEST, () => ({ testResults: [] }), (dir, log) => {
  fs.rmSync(path.join(dir, 'src/b.ts'));
  fs.appendFileSync(turnFile(dir), 'src/b.ts\n');
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(dir, 'fake-argv.json')), false);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)[0]), ['run']);
}));

test('a test budget above what the hook timeout leaves is cut to 160 s, with a note', () => withTests([{ runner: 'vitest', cwd: '.', budgetSec: 500 }], () => ({ testResults: [] }), (dir) => {
  edit(dir, 'a.ts', 5);
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /codemyrules: the test budget was cut to 160 s to fit the 240 s hook timeout/);
}));

test('a file created and deleted in the same turn does not run the whole suite', () => withTests(VITEST, () => ({ testResults: [] }), (dir, log) => {
  edit(dir, 'a.ts', 5);
  fs.writeFileSync(path.join(dir, 'src/tmp.ts'), 'x\n');
  fs.appendFileSync(turnFile(dir), 'src/tmp.ts\n');
  fs.rmSync(path.join(dir, 'src/tmp.ts'));
  assert.equal(run(dir, { stop_hook_active: false }).status, 0);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)[0]), ['related']);
}));

test('a turn that only deleted a non-code file does not read loop.json', () => withRepo(undefined, (dir) => {
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), '{nope');
  fs.appendFileSync(turnFile(dir), 'docs/gone.md\n');
  const r = run(dir, { stop_hook_active: false });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, '');
}));
