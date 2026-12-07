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

test('parseDependencyCruiser: rule comment as message, severity, no line', () => {
  const f = parseDependencyCruiser(JSON.parse(fx('depcruise-output.json')));
  assert.deepEqual(f[0], { file: 'src/orders/api.ts', line: 0, ruleId: 'no-billing-internals', message: 'Orders may use billing only through src/billing/index.ts.', severity: 'error' });
  assert.deepEqual(f.map((x) => x.severity), ['error', 'warning', 'error']);
  assert.ok(f.every((x) => x.line === 0));
  assert.equal(f[1].message, 'imports src/db/client.ts');
  assert.equal(f[2].message, 'No import cycles.');
});

test('parseDependencyCruiser: no violations or no rule set', () => {
  assert.deepEqual(parseDependencyCruiser({ summary: { violations: [] } }), []);
  const f = parseDependencyCruiser({ summary: { violations: [{ from: 'a.ts', to: 'b.ts', rule: { name: 'r', severity: 'error' } }] } });
  assert.equal(f[0].message, 'imports b.ts');
});

test('parseImportLinter: layers, independence and forbidden output, one finding per importing module', () => {
  const f = parseImportLinter(fx('import-linter-output.txt'));
  const L = 'Layered architecture', I = 'Subpackages are independent', F = 'Forbidden: web must not import db';
  assert.deepEqual(f.map((x) => [x.file, x.line, x.ruleId]), [
    ['myproject/low/a.py', 12, L],
    ['myproject/low/e.py', 5, L], ['myproject/mid.py', 2, L],
    ['myproject/low/g.py', 4, L], ['myproject/low/h.py', 8, L], ['myproject/low/i.py', 1, L], ['myproject/mid.py', 3, L],
    ['myproject/one/x.py', 0, I], ['myproject/one/p.py', 7, I], ['myproject/shared.py', 20, I],
    ['myproject/web/views.py', 40, F], ['myproject/web/api.py', 3, F], ['myproject/core.py', 11, F],
  ]);
  assert.ok(f.every((x) => x.severity === 'error'));
  assert.match(f[0].message, /myproject\.high\.b/);
});

test('parseImportLinter: undeclared-module bullets and prose are not edges', () => {
  const t = 'Broken contracts\n----------------\n\nLayers\n------\n\nThe following modules are not listed as layers:\n\n- myproject.stray\n\n(Since this contract is marked as exhaustive, every child must be declared.)\n';
  assert.deepEqual(parseImportLinter(t), []);
});

test('parseImportLinter: a line wrapped at 80 columns is joined', () => {
  const t = 'Broken contracts\n----------------\n\nC\n-\n\nx is not allowed to import y:\n\n- myproject.low.some_long_module_name -> myproject.high.another_long_module_name\n(l.12)\n\n-   myproject.web.views.extremely_long_module_name ->\nmyproject.db.models (l.3)\n';
  assert.deepEqual(parseImportLinter(t).map((x) => [x.file, x.line]), [['myproject/low/some_long_module_name.py', 12], ['myproject/web/views/extremely_long_module_name.py', 3]]);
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

test('parseJunit: absolute paths, also with spaces and Windows separators', () => {
  const x = (m) => `<testsuite><testcase name="t"><failure message="${m}"/></testcase></testsuite>`;
  assert.equal(parseJunit(x('bad C:\\Users\\Jo Doe\\proj\\src\\main\\kotlin\\com\\acme\\X.kt:3:1'))[0].file, 'com/acme/X.kt');
  assert.deepEqual(parseJunit(x('see /work/my proj/tools/Gen.kt:5')).map((f) => [f.file, f.line]), [['/work/my proj/tools/Gen.kt', 5]]);
});

test('parseJunit: a passing suite and a testsuites wrapper', () => {
  assert.deepEqual(parseJunit('<testsuite name="x"><testcase name="a" classname="b"/></testsuite>'), []);
  const wrapped = '<testsuites><testsuite><testcase name="t"><error message="boom (Foo.java:3)"/></testcase></testsuite></testsuites>';
  assert.deepEqual(parseJunit(wrapped).map((x) => [x.file, x.line, x.ruleId]), [['Foo.java', 3, 't']]);
});

test('parseLinterOutput reads import-linter and junit as text, dependency-cruiser as JSON', () => {
  const cwd = path.resolve('/repo');
  assert.equal(parseLinterOutput('import-linter', fx('import-linter-output.txt'), cwd).length, 13);
  assert.equal(parseLinterOutput('junit', fx('junit-archunit.xml'), cwd).length, 4);
  assert.equal(parseLinterOutput('dependency-cruiser', fx('depcruise-output.json'), cwd)[0].file, 'src/orders/api.ts');
  assert.throws(() => parseLinterOutput('dependency-cruiser', 'Error: no config', cwd), /Error: no config/);
});

test('validate: junit needs a relative report glob, other formats refuse report', () => {
  const ok = { format: 'junit', scope: 'project', tier: 'full', command: ['./gradlew', 'test'], report: 'build/test-results/test/TEST-*.xml' };
  assert.deepEqual(validate(ok, 'linters[0]'), []);
  assert.match(validate({ ...ok, report: undefined }, 'linters[0]').join(), /junit.*report/);
  assert.match(validate({ ...ok, report: '/abs/TEST-*.xml' }, 'linters[0]').join(), /relative/);
  assert.match(validate({ ...ok, report: 'build\\TEST-*.xml' }, 'linters[0]').join(), /\//);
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

test('runLinters: import-linter gets a wide terminal (COLUMNS=10000), other formats keep their env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-env-'));
  try {
    const dump = (name) => `require("fs").writeFileSync(${JSON.stringify(name)}, String(process.env.COLUMNS))`;
    const il = { name: 'il', format: 'import-linter', scope: 'project', tier: 'full', extensions: ['.py'], command: [process.execPath, '-e', `${dump('il.env')};console.log("Contracts: 1 kept, 0 broken.")`] };
    const ju = { name: 'ju', format: 'junit', scope: 'project', tier: 'full', extensions: ['.py'], report: 'none/*.xml', command: [process.execPath, '-e', dump('ju.env')] };
    runLinters(dir, [il, ju], ['a.py'], 20000);
    assert.equal(fs.readFileSync(path.join(dir, 'il.env'), 'utf8'), '10000');
    assert.equal(fs.readFileSync(path.join(dir, 'ju.env'), 'utf8'), String(process.env.COLUMNS));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runLinters junit: 2 s of slack on the mtime, and a note when the glob matches nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-slack-'));
  try {
    fs.mkdirSync(path.join(dir, 'r'));
    const xml = (n) => `<testsuite><testcase name="${n}"><failure message="x (Foo.java:1)"/></testcase></testsuite>`;
    const put = (n, ageMs) => { const f = path.join(dir, 'r', `TEST-${n}.xml`); fs.writeFileSync(f, xml(n)); const t = new Date(Date.now() - ageMs); fs.utimesSync(f, t, t); };
    put('recent', 1000);
    put('stale', 5000);
    const l = { name: 'ju', format: 'junit', scope: 'project', tier: 'full', extensions: ['.java'], report: 'r/TEST-*.xml', command: [process.execPath, '-e', '0'] };
    assert.deepEqual(runLinters(dir, [l], ['Foo.java'], 20000).project[0].findings.map((f) => f.ruleId), ['recent']);
    const r = runLinters(dir, [{ ...l, report: 'nowhere/TEST-*.xml' }], ['Foo.java'], 20000);
    assert.deepEqual(r.notes, ['codemyrules: ju: no file matches the report "nowhere/TEST-*.xml"; check the path in loop.json']);
    assert.deepEqual(r.project[0].findings, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runLinters junit: an absolute path in a finding is made relative to the project when it is inside', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-abs-'));
  try {
    fs.mkdirSync(path.join(dir, 'r'));
    // the unresolved temp path: a report can name the project by another form of its path (Windows `RUNNER~1`, macOS `/var`)
    const abs = path.join(dir, 'tools', 'Gen.kt');
    fs.writeFileSync(path.join(dir, 'r', 'TEST-a.xml'), `<testsuite><testcase name="t"><failure message="bad ${abs}:5"/></testcase></testsuite>`);
    const l = { name: 'ju', format: 'junit', scope: 'project', tier: 'full', extensions: ['.kt'], report: 'r/TEST-*.xml', command: [process.execPath, '-e', '0'] };
    assert.deepEqual(runLinters(dir, [l], ['tools/Gen.kt'], 20000).project[0].findings.map((f) => f.file), ['tools/Gen.kt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
