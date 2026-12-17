import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readRecords } from '../core/undo.mjs';

const SCRIPTS = path.join(import.meta.dirname, '..');

// the parsed shell-*.json snapshot a pre-hook left in <dir>/.git/codemyrules
export function snapshot(dir) {
  const folder = path.join(dir, '.git', 'codemyrules');
  const names = fs.readdirSync(folder).filter((f) => /^shell-.*\.json$/.test(f));
  if (names.length !== 1) throw new Error(`expected one snapshot, found ${names.length}`);
  return JSON.parse(fs.readFileSync(path.join(folder, names[0]), 'utf8'));
}

// git with a fixed identity; asserts exit 0 and returns stdout
export function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

export const write = (dir, file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};

// a repository with committed src/a.ts, src/b.ts and eslint.config.mjs, and a git-excluded setup folder;
// with sub, the project is the folder root/<sub>, and nothing of it is at the repository root
export function repo(t, { sub = '' } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-undo-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = sub ? path.join(root, sub) : root;
  git(root, 'init', '-q');
  // Windows CI sets core.autocrlf=true in the system config: switch it off, so blob ids do not depend on the machine
  git(root, 'config', 'core.autocrlf', 'false');
  write(dir, 'src/a.ts', 'x();\n');
  write(dir, 'src/b.ts', 'y();\n');
  write(dir, 'eslint.config.mjs', 'export default [];\n');
  write(dir, '.claude/codemyrules/loop.json', JSON.stringify({ protect: ['eslint.config.mjs'] }));
  // as install.mjs writes it: info/exclude is anchored at the repository root
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), `${sub ? `${sub}/` : ''}.claude/codemyrules/\n`);
  git(dir, 'add', 'src', 'eslint.config.mjs');
  git(dir, 'commit', '-q', '-m', 'init');
  return { root, dir };
}

// one shell-guard.mjs call for the project dir, session s1
export const hook = (dir, event, command, id = 'tu_1') => spawnSync('node', [path.join(SCRIPTS, 'shell-guard.mjs')], {
  encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  input: JSON.stringify({ hook_event_name: event, tool_name: 'Bash', tool_use_id: id, session_id: 's1', tool_input: { command } }),
});

// PreToolUse, change() as the stand-in for what the command did, PostToolUse; the parsed stdout, or null when empty
export function around(dir, command, change, id = 'tu_1') {
  const pre = hook(dir, 'PreToolUse', command, id);
  assert.equal(pre.status, 0, pre.stderr);
  assert.equal(pre.stdout, '');
  change();
  const post = hook(dir, 'PostToolUse', command, id);
  assert.equal(post.status, 0, post.stderr);
  return post.stdout ? JSON.parse(post.stdout) : null;
}

export const records = (dir) => readRecords(fs.realpathSync.native(dir));

export function cli(...args) {
  const r = spawnSync('node', [path.join(SCRIPTS, 'cli.mjs'), ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
