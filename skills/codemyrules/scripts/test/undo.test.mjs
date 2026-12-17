import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { around, git, hook, records, repo, write } from './undo-helpers.mjs';
import { undoNotice } from '../core/undo.mjs';

const POSIX = process.platform !== 'win32';
const byCommand = (dir, command) => records(dir).find((r) => r.command === command);
const blob = (dir, f) => git(dir, 'hash-object', f).trim();

test('git checkout . on uncommitted work keeps a record that marks it discarded', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  assert.equal(r.command, 'git checkout .');
  assert.match(r.id, /^[0-9a-f]{6}$/);
  assert.deepEqual(Object.keys(r.files), ['src/a.ts']);
  assert.equal(r.files['src/a.ts'].discarded, true);
  assert.equal(git(dir, 'cat-file', 'blob', r.files['src/a.ts'].before), 'x(1);\n');
  assert.equal(r.files['src/a.ts'].after, git(dir, 'rev-parse', 'HEAD:src/a.ts').trim());
});

test('the record holds the session, both heads and its version', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const [r] = records(dir);
  const head = git(dir, 'rev-parse', 'HEAD').trim();
  assert.equal(r.v, 1);
  assert.equal(r.session, 's1');
  assert.equal(r.headBefore, head);
  assert.equal(r.headAfter, head);
  assert.ok(!Number.isNaN(Date.parse(r.time)));
  assert.equal(path.basename(r.file), `undo-${path.basename(r.file).split('-')[1]}-${Date.parse(r.time)}-${r.id}.json`);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git/codemyrules')).filter((f) => f.startsWith('shell-')), []);
});

test('a command that changes nothing, and git commit, keep no record', (t) => {
  const { dir } = repo(t);
  around(dir, 'ls', () => {});
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git commit -q -am x', () => git(dir, 'commit', '-q', '-am', 'x'));
  assert.deepEqual(records(dir), []);
});

test('sed on a clean tracked file keeps a record without a discard', (t) => {
  const { dir } = repo(t);
  around(dir, 'sed -i s/y/y2/ src/b.ts', () => write(dir, 'src/b.ts', 'y(2);\n'));
  const [r] = records(dir);
  assert.deepEqual(r.files['src/b.ts'], { before: 'head', after: blob(dir, 'src/b.ts') });
});

test('git checkout . on a file with staged and unstaged changes marks it discarded', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  git(dir, 'add', 'src/a.ts');
  write(dir, 'src/a.ts', 'x(2);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  const e = records(dir)[0].files['src/a.ts'];
  assert.equal(e.discarded, true);
  assert.equal(git(dir, 'cat-file', 'blob', e.before), 'x(2);\n');
});

test('git stash, git clean -fd and mv keep the right entries', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  write(dir, 'src/n.ts', 'n();\n');
  around(dir, 'git stash -q', () => git(dir, 'stash', '-q'));
  assert.equal(byCommand(dir, 'git stash -q').files['src/a.ts'].discarded, true);
  around(dir, 'git clean -fdq', () => git(dir, 'clean', '-fdq'));
  assert.equal(byCommand(dir, 'git clean -fdq').files['src/n.ts'].discarded, true);
  around(dir, 'mv src/b.ts src/c.ts', () => fs.renameSync(path.join(dir, 'src/b.ts'), path.join(dir, 'src/c.ts')));
  const mv = byCommand(dir, 'mv src/b.ts src/c.ts');
  assert.deepEqual(mv.files['src/b.ts'], { before: 'head', after: null });
  assert.deepEqual(mv.files['src/c.ts'], { before: null, after: blob(dir, 'src/c.ts') });
});

test('a deleted setup file that git ignores is discarded', (t) => {
  const { dir } = repo(t);
  around(dir, 'rm .claude/codemyrules/loop.json', () => fs.rmSync(path.join(dir, '.claude/codemyrules/loop.json')));
  assert.equal(records(dir)[0].files['.claude/codemyrules/loop.json'].discarded, true);
});

test('a rewritten setup file that git ignores is not discarded', (t) => {
  const { dir } = repo(t);
  around(dir, 'echo {} > loop.json', () => write(dir, '.claude/codemyrules/loop.json', '{}'));
  const e = records(dir)[0].files['.claude/codemyrules/loop.json'];
  assert.ok(e);
  assert.equal(e.discarded, undefined);
});

test('setup files the installer deletes are not discarded', (t) => {
  const { dir } = repo(t);
  around(dir, 'codemyrules uninstall . --apply', () => fs.rmSync(path.join(dir, '.claude/codemyrules/loop.json')));
  const e = records(dir)[0].files['.claude/codemyrules/loop.json'];
  assert.ok(e);
  assert.equal(e.discarded, undefined);
});

test('a clean protected file the command changed is not discarded', (t) => {
  const { dir } = repo(t);
  around(dir, 'echo > eslint.config.mjs', () => write(dir, 'eslint.config.mjs', 'export default [{}];\n'));
  const e = records(dir)[0].files['eslint.config.mjs'];
  assert.ok(e);
  assert.equal(e.discarded, undefined);
});

test('git reset --hard HEAD~1 marks uncommitted work discarded and the commit\'s files withHead', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/b.ts', 'y(2);\n');
  git(dir, 'commit', '-q', '-am', 'b');
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git reset --hard HEAD~1', () => git(dir, 'reset', '-q', '--hard', 'HEAD~1'));
  const [r] = records(dir);
  assert.equal(r.files['src/a.ts'].discarded, true);
  assert.equal(r.files['src/b.ts'].before, 'head');
  assert.equal(r.files['src/b.ts'].withHead, true);
  assert.equal(r.files['src/b.ts'].discarded, undefined);
  assert.notEqual(r.headBefore, r.headAfter);
});

test('a checkout that creates 400 files with long names keeps one record', (t) => {
  const { dir } = repo(t);
  git(dir, 'checkout', '-q', '-b', 'big');
  for (let i = 0; i < 400; i++) write(dir, `src/generated/${i}-a-file-name-long-enough-that-four-hundred-of-them-pass-the-windows-command-line-limit.ts`, `g(${i});\n`);
  git(dir, 'add', 'src/generated');
  git(dir, 'commit', '-q', '-m', 'big');
  git(dir, 'checkout', '-q', '-');
  around(dir, 'git checkout -q big', () => git(dir, 'checkout', '-q', 'big'));
  const rs = records(dir);
  assert.equal(rs.length, 1);
  const entries = Object.values(rs[0].files);
  assert.equal(entries.length, 400);
  for (const e of entries) {
    assert.equal(e.before, null);
    assert.equal(e.withHead, true);
  }
});

test('in a project inside a repository subfolder the record uses project paths', (t) => {
  const { root, dir } = repo(t, { sub: 'apps/web' });
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
  write(dir, 'src/a.ts', 'x(1);\n');
  around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  assert.equal(records(dir)[0].files['src/a.ts'].discarded, true);
});

test('an executable file keeps its bit and a symbolic link keeps no content', { skip: !POSIX }, (t) => {
  const { dir } = repo(t);
  write(dir, 'run.sh', 'echo hi\n');
  fs.chmodSync(path.join(dir, 'run.sh'), 0o755);
  fs.symlinkSync('a.ts', path.join(dir, 'src/link.ts'));
  around(dir, 'rm run.sh src/link.ts', () => {
    fs.rmSync(path.join(dir, 'run.sh'));
    fs.rmSync(path.join(dir, 'src/link.ts'));
  });
  const [r] = records(dir);
  assert.equal(r.files['run.sh'].x, true);
  assert.deepEqual(r.files['src/link.ts'], { link: true });
});

test('two commands at once keep two records', (t) => {
  const { dir } = repo(t);
  for (const id of ['tu_1', 'tu_2']) assert.equal(hook(dir, 'PreToolUse', 'sed', id).status, 0);
  write(dir, 'src/b.ts', 'y(2);\n');
  for (const id of ['tu_1', 'tu_2']) assert.equal(hook(dir, 'PostToolUse', 'sed', id).status, 0);
  assert.equal(records(dir).length, 2);
});

test('a credential file is never in a record', (t) => {
  const { dir } = repo(t);
  write(dir, '.env', 'TOKEN=1\n');
  around(dir, 'rm .env; sed', () => {
    fs.rmSync(path.join(dir, '.env'));
    write(dir, 'src/b.ts', 'y(2);\n');
  });
  const rs = records(dir);
  assert.equal(rs.length, 1);
  for (const r of rs) assert.equal('.env' in r.files, false);
});

test('a record older than 24 hours is swept by the next snapshot', (t) => {
  const { dir } = repo(t);
  around(dir, 'sed', () => write(dir, 'src/b.ts', 'y(2);\n'));
  const [r] = records(dir);
  const old = (Date.now() - 25 * 3600 * 1000) / 1000;
  fs.utimesSync(r.file, old, old);
  around(dir, 'ls', () => {});
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git/codemyrules')).filter((f) => f.startsWith('undo-')), []);
});

test('when the record cannot be written the note says so', { skip: !POSIX || process.getuid?.() === 0 }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  const state = path.join(dir, '.git/codemyrules');
  assert.equal(hook(dir, 'PreToolUse', 'sed').status, 0);
  fs.chmodSync(state, 0o555);
  // set back here, not in t.after: the hooks run in order, and repo's hook deletes the folder first
  let post;
  try {
    write(dir, 'src/a.ts', 'x(2);\n');
    post = hook(dir, 'PostToolUse', 'sed');
  } finally { fs.chmodSync(state, 0o755); }
  assert.equal(post.status, 0, post.stderr);
  assert.match(post.stdout, /could not keep an undo record/);
  // the snapshot stays: it still holds the content from before
  assert.equal(fs.readdirSync(state).filter((f) => f.startsWith('shell-')).length, 1);
});

test('under core.autocrlf a clean tracked file whose line endings changed keeps no record', (t) => {
  const { dir } = repo(t);
  git(dir, 'config', 'core.autocrlf', 'true');
  around(dir, 'unix2dos src/b.ts', () => write(dir, 'src/b.ts', 'y();\r\n'));
  assert.deepEqual(records(dir), []);
});

test('when the check fails before the record, the snapshot stays', { skip: !POSIX || process.getuid?.() === 0 }, (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  assert.equal(hook(dir, 'PreToolUse', 'sed').status, 0);
  const file = path.join(dir, 'src/a.ts');
  write(dir, 'src/a.ts', 'x(22);\n');
  // an unreadable file makes git hash-object fail, before the undo record is built
  fs.chmodSync(file, 0o000);
  let post;
  try { post = hook(dir, 'PostToolUse', 'sed'); } finally { fs.chmodSync(file, 0o644); }
  assert.equal(post.status, 0, post.stderr);
  assert.match(post.stdout, /shell guard skipped/);
  assert.equal(fs.readdirSync(path.join(dir, '.git/codemyrules')).filter((f) => f.startsWith('shell-')).length, 1);
});

test('the notice names up to three files and shows the pinned copy once', () => {
  const undo = { id: 'abc123', discarded: ['.claude/codemyrules/pkg/a.mjs', '.claude/codemyrules/pkg/b.mjs', 'src/a.ts', 'src/b.ts', 'src/c.ts'], headMoved: null };
  assert.equal(undoNotice(undo), 'codemyrules: the last command discarded uncommitted changes in 4 files: .claude/codemyrules/pkg/, src/a.ts, src/b.ts, and 1 more. To get them back: codemyrules restore . abc123 --discarded --apply (without --apply it only shows what it would do).');
  assert.match(undoNotice(undo, true), /Tell the user they can get them back with: codemyrules restore \. abc123 --discarded --apply .*Do not run it yourself\.$/);
  assert.match(undoNotice({ ...undo, headMoved: { from: 'a'.repeat(40), to: 'b'.repeat(40) } }), / HEAD also moved \(aaaaaaa to bbbbbbb\); git reflog shows how to move it back\.$/);
});

test('git checkout . tells the user how to restore', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  const out = around(dir, 'git checkout .', () => git(dir, 'checkout', '.'));
  assert.match(out.systemMessage, /^codemyrules: the last command discarded uncommitted changes in 1 file: src\/a\.ts\. To get them back: codemyrules restore \. [0-9a-f]{6} --discarded --apply/);
  assert.equal(out.decision, undefined);
});

test('a discarded protected file: the agent is told to leave it alone, not to undo', (t) => {
  const { dir } = repo(t);
  write(dir, 'eslint.config.mjs', 'export default [{}];\n');
  const out = around(dir, 'git checkout eslint.config.mjs', () => git(dir, 'checkout', 'eslint.config.mjs'));
  assert.match(out.reason, /Do not change these files again\. Tell the user, who can restore them\./);
  assert.doesNotMatch(out.reason, /Undo them now/);
  assert.match(out.systemMessage, /leave alone the files whose uncommitted changes Bash discarded/);
  assert.match(out.systemMessage, /codemyrules restore \. [0-9a-f]{6} --discarded --apply/);
});

test('a failed command that discarded work still tells the user', (t) => {
  const { dir } = repo(t);
  write(dir, 'src/a.ts', 'x(1);\n');
  const pre = hook(dir, 'PreToolUse', 'git checkout .');
  assert.equal(pre.status, 0, pre.stderr);
  git(dir, 'checkout', '.');
  const post = hook(dir, 'PostToolUseFailure', 'git checkout .');
  assert.equal(post.status, 0, post.stderr);
  assert.match(JSON.parse(post.stdout).systemMessage, /discarded uncommitted changes in 1 file: src\/a\.ts/);
});

test('a change without a discard prints nothing', (t) => {
  const { dir } = repo(t);
  assert.equal(around(dir, 'echo', () => write(dir, 'src/b.ts', 'z();\n')), null);
});
