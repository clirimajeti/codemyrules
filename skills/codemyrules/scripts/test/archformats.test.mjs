// Architecture formats in the loop: parsers on sample outputs, the junit report glob, project-scope runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORMATS, parseDependencyCruiser, parseImportLinter, parseJunit, globFiles, validate } from '../core/archformats.mjs';
import { parseLinterOutput, runLinters } from '../core/lib.mjs';

const fx = (n) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/archformats/${n}`, import.meta.url)), 'utf8');

test('FORMATS lists the three architecture formats', () => {
  assert.deepEqual(FORMATS, ['dependency-cruiser', 'import-linter', 'junit']);
});

test('parseDependencyCruiser: rule comment as message, severity, line when present', () => {
  const f = parseDependencyCruiser(JSON.parse(fx('depcruise-output.json')));
  assert.deepEqual(f[0], { file: 'src/orders/api.ts', line: 0, ruleId: 'no-billing-internals', message: 'Orders may use billing only through src/billing/index.ts.', severity: 'error' });
  assert.deepEqual(f.map((x) => x.severity), ['error', 'warning', 'error', 'error']);
  assert.equal(f[1].message, 'imports src/db/client.ts');
  assert.equal(f[2].message, 'No import cycles.');
  assert.equal(f[3].line, 7);
});

test('parseDependencyCruiser: no violations or no rule set', () => {
  assert.deepEqual(parseDependencyCruiser({ summary: { violations: [] } }), []);
  const f = parseDependencyCruiser({ summary: { violations: [{ from: 'a.ts', to: 'b.ts', rule: { name: 'r', severity: 'error' } }] } });
  assert.equal(f[0].message, 'imports b.ts');
});

test('parseImportLinter: one finding per import edge under a broken contract', () => {
  const f = parseImportLinter(fx('import-linter-output.txt'));
  assert.deepEqual(f.map((x) => [x.file, x.line, x.ruleId]), [
    ['myproject/low/a.py', 12, 'Layered architecture'],
    ['myproject/low/c.py', 3, 'Layered architecture'],
    ['myproject/low/e.py', 5, 'Layered architecture'],
    ['myproject/mid.py', 2, 'Layered architecture'],
    ['myproject/web/views.py', 40, 'Forbidden: web must not import db'],
  ]);
  assert.ok(f.every((x) => x.severity === 'error'));
  assert.match(f[0].message, /myproject\.high\.b/);
});

test('parseImportLinter: all contracts kept is clean', () => {
  assert.deepEqual(parseImportLinter('Contracts\n---------\n\nA KEPT\n\nContracts: 1 kept, 0 broken.\n'), []);
});

test('parseJunit: references in failure messages, with a package path when the message names the class', () => {
  const f = parseJunit(fx('junit-archunit.xml'));
  assert.deepEqual(f.map((x) => [x.file, x.line, x.ruleId, x.severity]), [
    ['com/acme/web/OrderController.java', 27, 'webMustNotUseDb', 'error'],
    ['com/acme/web/Page.kt', 9, 'webMustNotUseDb', 'error'],
    ['com/acme/domain/Order.kt', 14, 'konsistRule', 'error'],
    ['', 0, 'noReference', 'error'],
  ]);
  assert.match(f[0].message, /OrderController\.list\(\)> calls method <com\.acme\.db\.OrderRepo\.findAll\(\)>/);
  assert.equal(f[3].message, 'expected: <1> but was: <2>');
});

test('parseJunit: a passing suite and a testsuites wrapper', () => {
  assert.deepEqual(parseJunit('<testsuite name="x"><testcase name="a" classname="b"/></testsuite>'), []);
  const wrapped = '<testsuites><testsuite><testcase name="t"><error message="boom (Foo.java:3)"/></testcase></testsuite></testsuites>';
  assert.deepEqual(parseJunit(wrapped).map((x) => [x.file, x.line, x.ruleId]), [['Foo.java', 3, 't']]);
});

test('parseLinterOutput reads import-linter and junit as text, dependency-cruiser as JSON', () => {
  const cwd = path.resolve('/repo');
  assert.equal(parseLinterOutput('import-linter', fx('import-linter-output.txt'), cwd).length, 5);
  assert.equal(parseLinterOutput('junit', fx('junit-archunit.xml'), cwd).length, 4);
  assert.equal(parseLinterOutput('dependency-cruiser', fx('depcruise-output.json'), cwd)[0].file, 'src/orders/api.ts');
  assert.throws(() => parseLinterOutput('dependency-cruiser', 'Error: no config', cwd), /Error: no config/);
});

test('validate: junit needs a relative report glob, other formats refuse report', () => {
  const ok = { format: 'junit', scope: 'project', tier: 'full', command: ['./gradlew', 'test'], report: 'build/test-results/test/TEST-*.xml' };
  assert.deepEqual(validate(ok, 'linters[0]'), []);
  assert.match(validate({ ...ok, report: undefined }, 'linters[0]').join(), /junit.*report/);
  assert.match(validate({ ...ok, report: '/abs/TEST-*.xml' }, 'linters[0]').join(), /relative/);
  assert.match(validate({ ...ok, report: '../x/TEST-*.xml' }, 'linters[0]').join(), /\.\./);
  assert.match(validate({ format: 'import-linter', scope: 'project', tier: 'full', report: 'a.xml' }, 'linters[0]').join(), /report.*only.*junit/);
});

test('globFiles: one * per path segment, no dependency', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-glob-'));
  try {
    fs.mkdirSync(path.join(dir, 'build/test-results/test'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'mod-a/target/surefire-reports'), { recursive: true });
    for (const f of ['build/test-results/test/TEST-a.xml', 'build/test-results/test/TEST-b.xml', 'build/test-results/test/other.xml', 'mod-a/target/surefire-reports/TEST-c.xml']) fs.writeFileSync(path.join(dir, f), '');
    assert.deepEqual(globFiles(dir, 'build/test-results/test/TEST-*.xml').map((f) => path.relative(dir, f).split(path.sep).join('/')).sort(),
      ['build/test-results/test/TEST-a.xml', 'build/test-results/test/TEST-b.xml']);
    assert.equal(globFiles(dir, '*/target/surefire-reports/TEST-*.xml').length, 1);
    assert.deepEqual(globFiles(dir, 'nope/TEST-*.xml'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// a stand-in test command: writes one fresh report and one that is older than the run, and exits 1 as failing tests do
const FAKE_TESTS = `
const fs = require('node:fs');
fs.mkdirSync('reports', { recursive: true });
fs.writeFileSync('reports/TEST-new.xml', '<testsuite><testcase name="newRule"><failure message="bad (Foo.java:4)"/></testcase></testsuite>');
console.log('<testsuite><testcase name="stdoutIgnored"><failure message="x (Bar.java:1)"/></testcase></testsuite>');
process.exit(1);
`;

test('runLinters junit: reads fresh report files after the command, ignores stdout and older reports, exit 1 is normal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-junit-'));
  try {
    fs.mkdirSync(path.join(dir, 'reports'));
    fs.writeFileSync(path.join(dir, 'reports/TEST-old.xml'), '<testsuite><testcase name="stale"><failure message="old (Old.java:1)"/></testcase></testsuite>');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(path.join(dir, 'reports/TEST-old.xml'), past, past);
    const l = { name: 'arch-tests', format: 'junit', scope: 'project', tier: 'full', extensions: ['.java'], command: [process.execPath, '-e', FAKE_TESTS], report: 'reports/TEST-*.xml' };
    const r = runLinters(dir, [l], ['src/Foo.java'], 20000);
    assert.deepEqual(r.notes, []);
    assert.deepEqual(r.project.map((p) => p.findings.map((f) => [f.file, f.line, f.ruleId])), [[['Foo.java', 4, 'newRule']]]);
    assert.deepEqual(r.findings, []);
    // no edited file with the linter's extensions: not run at all
    assert.deepEqual(runLinters(dir, [l], ['src/a.ts'], 20000), { findings: [], notes: [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runLinters project scope: a failed run with no findings is noted, and the command runs once for many files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-proj-'));
  try {
    const l = { name: 'il', format: 'import-linter', scope: 'project', tier: 'full', extensions: ['.py'], command: [process.execPath, '-e', 'console.error("Could not read config");process.exit(2)'] };
    const r = runLinters(dir, [l], ['a.py', 'b.py'], 20000);
    assert.deepEqual(r.notes, ['codemyrules: il failed: Could not read config']);
    const counter = { ...l, command: [process.execPath, '-e', 'require("fs").appendFileSync("runs","x");console.log("Contracts: 1 kept, 0 broken.")'] };
    const r2 = runLinters(dir, [counter], ['a.py', 'b.py'], 20000);
    assert.equal(fs.readFileSync(path.join(dir, 'runs'), 'utf8'), 'x');
    assert.deepEqual(r2.project, [{ extensions: ['.py'], findings: [] }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
