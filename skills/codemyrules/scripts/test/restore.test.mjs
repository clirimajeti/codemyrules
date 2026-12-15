import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { around, cli, git, hook, records, repo, write } from './undo-helpers.mjs';
import { projectKey, stateDir } from '../core/undo.mjs';

const POSIX = process.platform !== 'win32';
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const undoId = (out) => /This restore is undo record ([0-9a-f]{6})/.exec(out)?.[1];
// a record file written by hand, as a tampered or a second record would be
function putRecord(dir, record) {
  const cwd = fs.realpathSync.native(dir);
  const folder = stateDir(cwd);
  fs.mkdirSync(folder, { recursive: true });
  const time = Date.now();
  fs.writeFileSync(path.join(folder, `undo-${projectKey(cwd)}-${time}-${record.id}.json`),
    JSON.stringify({ v: 1, time: new Date(time).toISOString(), session: null, command: 'x', headBefore: null, headAfter: null, files: {}, ...record }));
}

test('restore brings back what git checkout . discarded, byte for byte', (t) => {
  const { dir } = repo(t);
  const bytes = Buffer.from([0, 1, 2, 13, 10, 255, 10]);
  fs.writeFileSync(path.join(dir, 'src/a.ts'), bytes);
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const plan = cli('restore', dir, r.id);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /^restore {4}src\/a\.ts$/m);
  assert.match(plan.stdout, /Dry run\. Run again with --apply to restore\./);
  assert.equal(read(dir, 'src/a.ts'), 'x();\n');
  const done = cli('restore', dir, r.id, '--discarded', '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'src/a.ts')), bytes);
  assert.match(done.stdout, /restored 1, deleted 0, skipped 0/);
  assert.match(done.stdout, /This restore is undo record [0-9a-f]{6}: restore that one to undo it\./);
});

test('the list shows the records, and no records says so', (t) => {
  const { dir } = repo(t);
  const none = cli('restore', dir);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.stdout.trim(), 'no undo records in the last 24 hours');
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const list = cli('restore', dir);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^id {6}age {5}files {2}discarded {2}command$/m);
  assert.match(list.stdout, new RegExp(`^${r.id}  0 min +1 +1 +git checkout \\.$`, 'm'));
});

test('--discarded leaves the other changes of the command alone', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout . && echo > src/b.ts', () => { git(dir, 'checkout', '.'); write(dir, 'src/b.ts', 'y(2);\n'); });
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--discarded', '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(read(dir, 'src/b.ts'), 'y(2);\n');
});

test('--file restores only that file', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  write(dir, 'src/b.ts', 'y(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--file', 'src/a.ts', '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(read(dir, 'src/b.ts'), 'y();\n');
  const unknown = cli('restore', dir, r.id, '--file', 'src/zz.ts');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout + unknown.stderr, /src\/zz\.ts/);
});

test('newer changes are skipped, --force restores them, and the restore can be undone', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  write(dir, 'src/a.ts', 'x(2);\n');
  const [r] = records(dir);
  const plan = cli('restore', dir, r.id);
  assert.match(plan.stdout, /^skip {7}src\/a\.ts {2}\(newer changes\)$/m);
  const refused = cli('restore', dir, r.id, '--apply');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /restored 0, deleted 0, skipped 1/);
  assert.equal(read(dir, 'src/a.ts'), 'x(2);\n');
  const forced = cli('restore', dir, r.id, '--force', '--apply');
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  const back = cli('restore', dir, undoId(forced.stdout), '--apply');
  assert.equal(back.status, 0, back.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(2);\n');
});

test('a file the command created is deleted, unless it changed since', (t) => {
  const { dir } = repo(t);
  around(dir, 'echo > src/n.ts', () => write(dir, 'src/n.ts', 'n();\n'));
  const [r] = records(dir);
  write(dir, 'src/n.ts', 'n(2);\n');
  assert.match(cli('restore', dir, r.id).stdout, /^skip {7}src\/n\.ts {2}\(newer changes\)$/m);
  write(dir, 'src/n.ts', 'n();\n');
  assert.match(cli('restore', dir, r.id).stdout, /^delete {5}src\/n\.ts$/m);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /restored 0, deleted 1, skipped 0/);
  assert.equal(fs.existsSync(path.join(dir, 'src/n.ts')), false);
  // the restore keeps the deleted content, so restoring the restore brings it back
  assert.equal(cli('restore', dir, undoId(done.stdout), '--apply').status, 0);
  assert.equal(read(dir, 'src/n.ts'), 'n();\n');
});

test('files that changed with HEAD are skipped, and restore works after moving HEAD back', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/b.ts', 'y(2);\n');
  git(dir, 'commit', '-q', '-am', 'two');
  const headBefore = git(dir, 'rev-parse', 'HEAD').trim();
  const headAfter = git(dir, 'rev-parse', 'HEAD~1').trim();
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git reset --hard HEAD~1', () => git(dir, 'reset', '-q', '--hard', 'HEAD~1'));
  const [r] = records(dir);
  const plan = cli('restore', dir, r.id);
  assert.match(plan.stdout, new RegExp(`^skip {7}src/b\\.ts {2}\\(changed with HEAD; git checkout ${headBefore.slice(0, 7)} -- src/b\\.ts\\)$`, 'm'));
  assert.match(plan.stdout, new RegExp(`HEAD was ${headBefore.slice(0, 7)} before that command and is ${headAfter.slice(0, 7)} now\\. Restore brings back file content on top of the current HEAD\\. To move HEAD back first, see git reflog\\.`));
  git(dir, 'reset', '-q', '--hard', headBefore);
  const done = cli('restore', dir, r.id, '--discarded', '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(read(dir, 'src/b.ts'), 'y(2);\n');
});

test('content git holds now is overwritten without --force', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  // a staged version is safe to overwrite: git still has it
  write(dir, 'src/a.ts', 'x(3);\n');
  git(dir, 'add', 'src/a.ts');
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
});

test('a pruned object is content gone', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const id = r.files['src/a.ts'].before;
  const loose = path.join(dir, '.git', 'objects', id.slice(0, 2), id.slice(2));
  fs.chmodSync(loose, 0o644);
  fs.rmSync(loose);
  const plan = cli('restore', dir, r.id);
  assert.match(plan.stdout, /^skip {7}src\/a\.ts {2}\(content gone\)$/m);
  assert.equal(cli('restore', dir, r.id, '--apply').status, 1);
  assert.equal(read(dir, 'src/a.ts'), 'x();\n');
});

test('a prefix shorter than 4 characters is a usage error, and an ambiguous one lists the matches', (t) => {
  const { dir } = repo(t);
  assert.equal(cli('restore', dir, 'ab1').status, 2);
  assert.equal(cli('restore').status, 2);
  putRecord(dir, { id: 'ab12cd', command: 'one' });
  putRecord(dir, { id: 'ab12ef', command: 'two' });
  const r = cli('restore', dir, 'ab12');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^ab12cd .* one$/m);
  assert.match(r.stdout, /^ab12ef .* two$/m);
  const none = cli('restore', dir, 'ffff');
  assert.equal(none.status, 1);
  assert.match(none.stdout + none.stderr, /no undo record matches ffff/);
});

test('a tampered record cannot write outside the project, into .git or to a credential file', (t) => {
  const { root, dir } = repo(t, { sub: 'app' });
  write(dir, 'x.txt', 'evil\n');
  const blob = git(dir, 'hash-object', '-w', 'x.txt').trim();
  fs.rmSync(path.join(dir, 'x.txt'));
  const files = Object.fromEntries(['../outside.txt', '.git/hooks/pre-commit', '../.git/hooks/pre-commit', '.env', path.join(root, 'abs.txt')]
    .map((f) => [f, { before: blob, after: null }]));
  putRecord(dir, { id: 'deadbe', files });
  const plan = cli('restore', dir, 'deadbe');
  assert.match(plan.stdout, /^skip {7}\.\.\/outside\.txt {2}\(not in the project\)$/m);
  assert.match(plan.stdout, /^skip {7}\.git\/hooks\/pre-commit {2}\(not in the project\)$/m);
  assert.match(plan.stdout, /^skip {7}\.\.\/\.git\/hooks\/pre-commit {2}\(not in the project\)$/m);
  assert.match(plan.stdout, /^skip {7}\.env {2}\(credential file\)$/m);
  assert.match(plan.stdout, /abs\.txt {2}\(not in the project\)$/m);
  const done = cli('restore', dir, 'deadbe', '--force', '--apply');
  assert.equal(done.status, 1);
  for (const f of ['outside.txt', 'abs.txt', '.git/hooks/pre-commit', 'app/.git/hooks/pre-commit', 'app/.env']) assert.equal(fs.existsSync(path.join(root, f)), false, f);
});

test('a folder that became a link to outside the project is not written through', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-elsewhere-'));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  fs.rmSync(path.join(dir, 'src'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(dir, 'src'));
  const done = cli('restore', dir, r.id, '--force', '--apply');
  assert.match(done.stdout, /^skip {7}src\/a\.ts {2}\(not in the project\)$/m);
  assert.equal(done.status, 1);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('a file that is a symbolic link now is skipped', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  fs.rmSync(path.join(dir, 'src/a.ts'));
  fs.symlinkSync('b.ts', path.join(dir, 'src/a.ts'));
  const plan = cli('restore', dir, r.id);
  assert.match(plan.stdout, /^skip {7}src\/a\.ts {2}\(symbolic link; git checkout [0-9a-f]{7} -- src\/a\.ts brings it back if git tracked it\)$/m);
  assert.equal(cli('restore', dir, r.id, '--force', '--apply').status, 1);
  assert.equal(read(dir, 'src/b.ts'), 'y();\n');
});

test('names with spaces, non-ASCII letters and glob characters come back', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a b[1].ts', 'a();\n');
  write(dir, 'src/ü.ts', 'u();\n');
  git(dir, 'add', 'src');
  git(dir, 'commit', '-q', '-m', 'names');
  write(dir, 'src/a b[1].ts', 'a(1);\n');
  write(dir, 'src/ü.ts', 'u(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(read(dir, 'src/a b[1].ts'), 'a(1);\n');
  assert.equal(read(dir, 'src/ü.ts'), 'u(1);\n');
});

test('a dirty CRLF file comes back with CRLF, also in a project inside a repository subfolder', (t) => {
  const { dir } = repo(t, { sub: 'apps/web' });
  write(dir, '.gitattributes', '*.txt text eol=crlf\n');
  write(dir, 'w.txt', 'a\r\nb\r\n');
  write(dir, 'v.txt', 'p\r\nq\r\n');
  git(dir, 'add', '.gitattributes', 'w.txt', 'v.txt');
  git(dir, 'commit', '-q', '-m', 'crlf');
  // the index holds LF; a fresh checkout writes CRLF
  fs.rmSync(path.join(dir, 'v.txt'));
  git(dir, 'checkout', '--', 'v.txt');
  write(dir, 'w.txt', 'a\r\nc\r\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'w.txt')), Buffer.from('a\r\nc\r\n'));
  // a file clean before the command ('head') comes back through the checkout filters: CRLF again
  around(dir, 'echo > v.txt', () => write(dir, 'v.txt', 'z\n'), 'tu_2');
  const v = records(dir).find((x) => x.command === 'echo > v.txt');
  assert.equal(v.files['v.txt'].before, 'head');
  const back = cli('restore', dir, v.id, '--apply');
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'v.txt')), Buffer.from('p\r\nq\r\n'));
  assert.equal(fs.existsSync(path.join(path.dirname(path.dirname(dir)), '.claude')), false);
});

test('the executable bit comes back', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'run.sh', '#!/bin/sh\necho hi\n');
  fs.chmodSync(path.join(dir, 'run.sh'), 0o755);
  around(dir, 'rm run.sh', () => fs.rmSync(path.join(dir, 'run.sh')));
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(fs.statSync(path.join(dir, 'run.sh')).mode & 0o777, 0o755);
  assert.equal(read(dir, 'run.sh'), '#!/bin/sh\necho hi\n');
});

test('restore keeps the mode of the file it replaces, and a new file gets the umask', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  fs.chmodSync(path.join(dir, 'src/a.ts'), 0o600);
  const [r] = records(dir);
  const done = cli('restore', dir, r.id, '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(fs.statSync(path.join(dir, 'src/a.ts')).mode & 0o777, 0o600);
  // a group-writable file keeps its group bits
  write(dir, 'src/b.ts', 'y(1);\n');
  around(dir, 'git checkout src/b.ts', () => git(dir, 'checkout', 'src/b.ts'), 'tu_2');
  fs.chmodSync(path.join(dir, 'src/b.ts'), 0o664);
  const rb = records(dir).find((x) => x.command === 'git checkout src/b.ts');
  assert.equal(cli('restore', dir, rb.id, '--apply').status, 0);
  assert.equal(fs.statSync(path.join(dir, 'src/b.ts')).mode & 0o777, 0o664);
  // a file that is gone comes back with the umask applied
  write(dir, 'src/c.ts', 'z();\n');
  around(dir, 'rm src/c.ts', () => fs.rmSync(path.join(dir, 'src/c.ts')), 'tu_3');
  const rc = records(dir).find((x) => x.command === 'rm src/c.ts');
  assert.equal(cli('restore', dir, rc.id, '--apply').status, 0);
  assert.equal(fs.statSync(path.join(dir, 'src/c.ts')).mode & 0o777, 0o666 & ~process.umask());
});

test('a file that came with HEAD gets a hint that works', (t) => {
  const { dir } = repo(t);
  const head = git(dir, 'rev-parse', 'HEAD').trim();
  putRecord(dir, { id: 'facade', headBefore: head, headAfter: head, files: { 'src/new.ts': { before: null, after: 'a'.repeat(40), withHead: true } } });
  const plan = cli('restore', dir, 'facade');
  assert.match(plan.stdout, /^skip {7}src\/new\.ts {2}\(came with HEAD; moving HEAD back removes it\)$/m);
  assert.doesNotMatch(plan.stdout, /git checkout [0-9a-f]+ -- src\/new\.ts/);
});

test('the plan marks codemyrules setup files and protected files', (t) => {
  const { dir } = repo(t);
  write(dir, 'x.txt', 'evil\n');
  const blob = git(dir, 'hash-object', '-w', 'x.txt').trim();
  fs.rmSync(path.join(dir, 'x.txt'));
  const files = Object.fromEntries(['.claude/settings.local.json', '.claude/codemyrules/loop.json', 'eslint.config.mjs', 'src/a.ts']
    .map((f) => [f, { before: blob, after: null }]));
  putRecord(dir, { id: 'b0a710', files });
  const plan = cli('restore', dir, 'b0a710', '--force');
  assert.match(plan.stdout, /^restore {4}\.claude\/settings\.local\.json {2}\(codemyrules setup\)$/m);
  assert.match(plan.stdout, /^restore {4}\.claude\/codemyrules\/loop\.json {2}\(codemyrules setup\)$/m);
  assert.match(plan.stdout, /^restore {4}eslint\.config\.mjs {2}\(protected\)$/m);
  assert.match(plan.stdout, /^restore {4}src\/a\.ts$/m);
});

test('on Windows a short name of .git is not in the project', { skip: POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'x.txt', 'evil\n');
  const blob = git(dir, 'hash-object', '-w', 'x.txt').trim();
  putRecord(dir, { id: '5a0e71', files: { 'GIT~1/hooks/pre-commit': { before: blob, after: null }, 'sub/git~2/config': { before: blob, after: null } } });
  const plan = cli('restore', dir, '5a0e71');
  assert.match(plan.stdout, /^skip {7}GIT~1\/hooks\/pre-commit {2}\(not in the project\)$/m);
  assert.match(plan.stdout, /^skip {7}sub\/git~2\/config {2}\(not in the project\)$/m);
});

test('a dangling link in the path stops the restore', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-gone-'));
  fs.rmSync(elsewhere, { recursive: true });
  fs.rmSync(path.join(dir, 'src'), { recursive: true });
  // a link to a folder outside the project that does not exist (yet)
  fs.symlinkSync(elsewhere, path.join(dir, 'src'));
  const plan = cli('restore', dir, r.id, '--force');
  assert.match(plan.stdout, /^skip {7}src\/a\.ts {2}\(not in the project\)$/m);
  // a link to a missing folder inside the project
  fs.rmSync(path.join(dir, 'src'));
  fs.symlinkSync('missing', path.join(dir, 'src'));
  const done = cli('restore', dir, r.id, '--force', '--apply');
  assert.match(done.stdout, /^skip {7}src\/a\.ts {2}\(path through a symbolic link\)$/m);
  assert.equal(done.status, 1);
  assert.equal(fs.existsSync(elsewhere), false);
  assert.equal(fs.existsSync(path.join(dir, 'missing')), false);
});

test('a hard link to a file outside is replaced, not written through', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-hard-')), 'keep.txt');
  t.after(() => fs.rmSync(path.dirname(outside), { recursive: true, force: true }));
  fs.writeFileSync(outside, 'keep\n');
  fs.rmSync(path.join(dir, 'src/a.ts'));
  fs.linkSync(outside, path.join(dir, 'src/a.ts'));
  const done = cli('restore', dir, r.id, '--force', '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep\n');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'src')).sort(), ['a.ts', 'b.ts']);
});

test('a record with a bad HEAD id and control characters prints safely', (t) => {
  const { dir } = repo(t);
  putRecord(dir, { id: 'c0ffee', command: 'echo \x1b[31mred', headBefore: '--evil', headAfter: 'zzz', files: { 'src/\x1b[2Jb.ts': { before: 'head', after: null, withHead: true } } });
  const list = cli('restore', dir);
  assert.equal(list.status, 0, list.stderr);
  assert.doesNotMatch(list.stdout, /\x1b/);
  const plan = cli('restore', dir, 'c0ffee');
  assert.equal(plan.status, 0, plan.stderr);
  assert.doesNotMatch(plan.stdout, /\x1b/);
  assert.match(plan.stdout, /changed with HEAD; git checkout HEAD -- src\/\?\[2Jb\.ts/);
  assert.doesNotMatch(plan.stdout, /evil/);
});

// the shell-*.json snapshots a pre-hook left for the project
const snapshots = (dir) => fs.readdirSync(stateDir(fs.realpathSync.native(dir))).filter((f) => /^shell-.*\.json$/.test(f));
const unfinishedId = (out) => /^([0-9a-f]{6}) .*unfinished/m.exec(out)?.[1];

test('a denied command is not listed while its files are unchanged', (t) => {
  const { dir } = repo(t);
  assert.equal(hook(dir, 'PreToolUse', 'rm x').status, 0);
  assert.equal(snapshots(dir).length, 1);
  const list = cli('restore', dir);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout.trim(), 'no undo records in the last 24 hours');
});

test('a snapshot whose after-hook did not run can be restored', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/n.ts', 'n();\n');
  assert.equal(hook(dir, 'PreToolUse', 'rm src/n.ts').status, 0);
  fs.rmSync(path.join(dir, 'src/n.ts'));
  const list = cli('restore', dir);
  assert.equal(list.status, 0, list.stderr);
  const id = unfinishedId(list.stdout);
  assert.ok(id, list.stdout);
  assert.match(list.stdout, new RegExp(`^${id}  0 min +unfinished {8}rm src/n\\.ts$`, 'm'));
  const plan = cli('restore', dir, id);
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.match(plan.stdout, /^restore {4}src\/n\.ts$/m);
  assert.equal(fs.existsSync(path.join(dir, 'src/n.ts')), false);
  const done = cli('restore', dir, id, '--apply');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /restored 1, deleted 0, skipped 0/);
  assert.equal(read(dir, 'src/n.ts'), 'n();\n');
  assert.deepEqual(snapshots(dir), []);
  // the restore's own record takes the snapshot's place
  const after = cli('restore', dir);
  assert.doesNotMatch(after.stdout, /unfinished/);
  assert.match(after.stdout, new RegExp(`codemyrules restore ${id}$`, 'm'));
});

test('in an unfinished snapshot a file that changed since is skipped, --force restores it', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/n.ts', 'n();\n');
  write(dir, 'src/a.ts', 'x(1);\n');
  assert.equal(hook(dir, 'PreToolUse', 'git checkout . && echo > src/n.ts').status, 0);
  git(dir, 'checkout', '.');
  write(dir, 'src/n.ts', 'n(2);\n');
  const id = unfinishedId(cli('restore', dir).stdout);
  assert.ok(id);
  const plan = cli('restore', dir, id);
  // src/a.ts holds what HEAD holds, so git keeps it: it is overwritten without --force
  assert.match(plan.stdout, /^restore {4}src\/a\.ts$/m);
  assert.match(plan.stdout, /^skip {7}src\/n\.ts {2}\(changed since the snapshot\)$/m);
  const refused = cli('restore', dir, id, '--apply');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /restored 1, deleted 0, skipped 1/);
  assert.equal(read(dir, 'src/a.ts'), 'x(1);\n');
  assert.equal(read(dir, 'src/n.ts'), 'n(2);\n');
  // a file skipped there keeps the snapshot, so --force can still reach it
  assert.equal(snapshots(dir).length, 1);
  const forced = cli('restore', dir, id, '--force', '--apply');
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  assert.match(forced.stdout, /restored 1, deleted 0, skipped 0/);
  assert.equal(read(dir, 'src/n.ts'), 'n();\n');
  assert.deepEqual(snapshots(dir), []);
  // and the forced restore can be undone
  assert.equal(cli('restore', dir, undoId(forced.stdout), '--apply').status, 0);
  assert.equal(read(dir, 'src/n.ts'), 'n(2);\n');
});
