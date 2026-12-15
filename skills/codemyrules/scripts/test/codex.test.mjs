import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { patchFiles } from '../codex.mjs';
import { snapshot } from './undo-helpers.mjs';

const CLI = path.join(import.meta.dirname, '..', 'cli.mjs');
const fixture = path.join(import.meta.dirname, 'fixtures', 'fake-eslint.mjs');
const content = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

// a repo with the loop (fake linter: an error on line 2 of every file); hooks run as .codex/hooks.json runs them,
// from a session folder that is not the project root
function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-codex-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.claude/codemyrules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/codemyrules/loop.json'), JSON.stringify({
    linters: [{ name: 'fake', extensions: ['.ts'], format: 'eslint', tier: 'fast', command: ['node', fixture, '{files}'] }],
    protect: ['eslint.config.js'],
  }));
  fs.writeFileSync(path.join(dir, 'src/a.ts'), content(6));
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  const hook = (payload) => {
    const r = spawnSync('node', [CLI, 'hook', 'codex', dir], {
      cwd: path.join(dir, 'src'), encoding: 'utf8',
      input: JSON.stringify({ session_id: 's1', turn_id: 't1', cwd: path.join(dir, 'src'), model: 'm', permission_mode: 'default', transcript_path: null, ...payload }),
    });
    return { ...r, json: r.stdout.trim() ? JSON.parse(r.stdout) : null };
  };
  // an apply_patch as Codex runs it: the change on disk, then PostToolUse with the patch as tool_input.command
  const patch = (file, line) => {
    const p = path.join(dir, file);
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(`line ${line}\n`, 'changed\n'));
    const text = `*** Begin Patch\n*** Update File: ${path.relative(path.join(dir, 'src'), p)}\n@@\n-line ${line}\n+changed\n*** End Patch\n`;
    return hook({ hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_use_id: 'c1', tool_input: { command: text }, tool_response: 'Success' });
  };
  return { dir, hook, patch };
}

test('patchFiles reads added, updated and moved files from a patch, in either input form', () => {
  const text = '*** Begin Patch\n*** Add File: src/new.ts\n+x\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** Update File: src/old.ts\n*** Move to: src/moved.ts\n*** Delete File: src/gone.ts\n*** End Patch';
  assert.deepEqual(patchFiles({ command: text }), ['src/new.ts', 'src/a.ts', 'src/moved.ts']);
  assert.deepEqual(patchFiles({ command: ['apply_patch', text] }), ['src/new.ts', 'src/a.ts', 'src/moved.ts']);
  assert.deepEqual(patchFiles({}), []);
});

test('apply_patch on a flagged line gets the findings as additionalContext, a clean line gets nothing', (t) => {
  const { patch } = setup(t);
  assert.equal(patch('src/a.ts', 5).stdout, '');
  const r = patch('src/a.ts', 2);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(r.json.hookSpecificOutput.additionalContext, /^src\/a\.ts:2 fake\/rule bad/);
});

test('Stop sends the agent back once with the turn findings, then tells the user', (t) => {
  const { hook, patch } = setup(t);
  patch('src/a.ts', 2);
  const first = hook({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' });
  assert.equal(first.json.decision, 'block');
  assert.match(first.json.reason, /src\/a\.ts:2 fake\/rule bad/);
  const second = hook({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'done' });
  assert.match(second.json.systemMessage, /^codemyrules: still failing after one retry:/);
  // a clean turn prints an empty JSON object: Stop output must be JSON
  assert.deepEqual(hook({ hook_event_name: 'Stop', stop_hook_active: false }).json, {});
});

test('a shell command that breaks a rule gets the findings; no guard: a protected file is not reported', (t) => {
  const { dir, hook } = setup(t);
  const cmd = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'sed -i' } };
  assert.equal(hook(cmd).stdout, '');
  fs.writeFileSync(path.join(dir, 'src/a.ts'), content(6).replace('line 2\n', 'changed\n'));
  fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
  const r = hook({ ...cmd, hook_event_name: 'PostToolUse', tool_response: '' });
  assert.match(r.json.hookSpecificOutput.additionalContext, /^src\/a\.ts:2 fake\/rule bad$/m);
  assert.doesNotMatch(r.stdout, /eslint\.config\.js|undo/);
});

test('the shell snapshot keeps the command', (t) => {
  const { dir, hook } = setup(t);
  const cmd = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'sed -i' } };
  assert.equal(hook(cmd).stdout, '');
  const s = snapshot(dir);
  assert.equal(s.command, 'sed -i');
  assert.equal(s.session, 's1');
});

test('a command that discards uncommitted work tells the user how to restore', (t) => {
  const { dir, hook } = setup(t);
  const cmd = { tool_name: 'Bash', tool_use_id: 'b9', tool_input: { command: 'git checkout .' } };
  fs.appendFileSync(path.join(dir, 'src/a.ts'), 'more();\n');
  assert.equal(hook({ hook_event_name: 'PreToolUse', ...cmd }).status, 0);
  spawnSync('git', ['checkout', '.'], { cwd: dir });
  const post = hook({ hook_event_name: 'PostToolUse', ...cmd, tool_response: '' });
  assert.match(post.json.systemMessage, /To get them back: codemyrules restore \. [0-9a-f]{6} --discarded --apply/);
});

// a finished background batch, as tests-batch.mjs leaves it
const BATCH_TEXT = "codemyrules: tests related to this turn's changes fail:\nsrc/sum.test.ts > sum adds two";
const finishedBatch = (dir, session) => fs.writeFileSync(path.join(dir, `.claude/codemyrules/test-run-${session}.json`), JSON.stringify({ files: ['src/a.ts'], complete: true, text: BATCH_TEXT }));

test('a finished batch with a failure reaches the agent as context', (t) => {
  const { dir, patch } = setup(t);
  finishedBatch(dir, 's1');
  const r = patch('src/a.ts', 5);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: BATCH_TEXT } });
});
