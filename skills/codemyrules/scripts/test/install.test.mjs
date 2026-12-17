import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TURN_TIMEOUT_SEC } from '../core/lib.mjs';
import { PINNED_CLI_IN_HOOKS, codexHooks, copilotHooks, findExecutable, geminiHooks, hookEntries, mergeSettings, packageFiles, pinnedCli, runsOnWindows, treeHash, validateLoopConfig as validateOn } from '../install.mjs';

// validated as on Linux unless a test names the platform: on Windows the empty fake tools below would be script shims
const validateLoopConfig = (cfg, dir, opts = { platform: 'linux' }) => validateOn(cfg, dir, opts);

const INSTALL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'install.mjs');
const CLI = path.join(path.dirname(INSTALL), 'cli.mjs');
const HOOKS = hookEntries('/pkg/cli.mjs');

function tempRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const cfg = path.join(dir, '..', path.basename(dir) + '-loop.json');
  fs.writeFileSync(cfg, JSON.stringify({ linters: [], protect: [] }));
  t.after(() => fs.rmSync(cfg, { force: true }));
  return { dir, cfg, git };
}

// --cli copies this checkout into the project; without it the installer copies the global npm package
const run = (dir, cfg, ...extra) =>
  spawnSync('node', [INSTALL, dir, '--config', cfg, '--cli', CLI, ...extra], { encoding: 'utf8' });

test('mergeSettings keeps existing keys, adds hooks, is idempotent', () => {
  const existing = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] },
  };
  const once = mergeSettings(existing, HOOKS);
  assert.deepEqual(once.permissions, existing.permissions);
  assert.equal(once.hooks.Stop.length, 2);
  assert.equal(once.hooks.PreToolUse.length, 2);
  assert.equal(once.hooks.PostToolUse.length, 2);
  assert.deepEqual(mergeSettings(once, HOOKS), once);
  assert.equal(HOOKS.Stop[0].matcher, undefined);
});

// the end-of-turn check runs the linters and then the related tests (90 s budget by default)
test('install writes the 240 s end-of-turn timeouts', () => {
  assert.equal(TURN_TIMEOUT_SEC, 240);
  assert.equal(hookEntries('/pkg/cli.mjs').Stop[0].hooks[0].timeout, 240);
  assert.equal(geminiHooks('/pkg/cli.mjs', 'darwin').AfterAgent[0].hooks[0].timeout, 240000);
  assert.equal(codexHooks('/p').Stop[0].hooks[0].timeout, 240);
  assert.equal(JSON.parse(copilotHooks('/p')).hooks.agentStop[0].timeoutSec, 240);
});

test('each hook entry has an explicit timeout in seconds', () => {
  const t = (e) => HOOKS[e][0].hooks[0].timeout;
  assert.deepEqual([t('PreToolUse'), t('PostToolUse'), t('Stop')], [10, 30, 240]);
});

test('the shell guard runs before and after Bash and NotebookEdit', () => {
  for (const e of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
    const shell = HOOKS[e].find((x) => x.hooks[0].command.includes(' hook shell'));
    assert.equal(shell.matcher, 'Bash|NotebookEdit', e);
  }
});

test('dry run writes nothing', (t) => {
  const { dir, cfg } = tempRepo(t);
  const r = run(dir, cfg);
  assert.equal(r.status, 0);
  assert.throws(() => fs.readdirSync(path.join(dir, '.claude')), { code: 'ENOENT' });
});

test('--apply installs files, is idempotent, and leaves git clean', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  assert.equal(run(dir, cfg, '--apply').status, 0);
  assert.equal(run(dir, cfg, '--apply').status, 0);
  // the config, and the pinned copy of the package the hooks run
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude/codemyrules')).sort(), ['loop.json', 'pin.json', 'pkg']);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.local.json'), 'utf8'));
  assert.equal(s.hooks.Stop.length, 1);
  assert.match(s.hooks.PreToolUse[0].hooks[0].command, /^node "\$CLAUDE_PROJECT_DIR\/\.claude\/codemyrules\/pkg\/skills\/codemyrules\/scripts\/cli\.mjs" hook guard \|\| \{ echo .* >&2; exit 2; \}$/);
  const ex = fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8');
  assert.equal(ex.split('\n').filter((l) => l === '.claude/codemyrules/').length, 1);
  assert.equal(ex.split('\n').filter((l) => l === '.claude/settings.local.json').length, 1);
  assert.equal(git('status', '--porcelain').stdout, '');
});

test('non-repo dir exits 1', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = run(dir, path.join(dir, 'x.json'));
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(`codemyrules: ${dir} is not a git repository`), r.stderr);
});

test('a project in a subfolder of a repo installs, and git stays clean', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  const sub = path.join(dir, 'packages', 'web');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'b.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'sub');
  const r = run(sub, cfg, '--apply');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(sub, '.claude/codemyrules/loop.json')));
  assert.equal(git('status', '--porcelain').stdout, '');
});

const goodLinter = { name: 'eslint', format: 'eslint', command: ['node', 'node_modules/eslint/bin/eslint.js', '--format', 'json', '{files}'], extensions: ['.ts'], tier: 'full' };

test('validateLoopConfig accepts a valid config and an empty one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    assert.deepEqual(validateLoopConfig({ linters: [goodLinter], protect: ['eslint.config.*'] }, dir), []);
    assert.deepEqual(validateLoopConfig({ linters: [], protect: [] }, dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('validateLoopConfig accepts the oxlint format', () => {
  const oxlint = { name: 'oxlint', format: 'oxlint', command: ['node', 'node_modules/oxlint/bin/oxlint', '--format', 'json', '{files}'], extensions: ['.ts'], tier: 'fast' };
  assert.deepEqual(validateLoopConfig({ linters: [oxlint], protect: [] }, os.tmpdir()), []);
});

test('validateLoopConfig takes PSScriptAnalyzer in the full tier only: pwsh needs seconds to start', () => {
  const psa = (tier) => ({ linters: [{ name: 'psscriptanalyzer', format: 'psscriptanalyzer', command: ['pwsh', '-NoProfile', '-File', 'psa.ps1', '{files}'], extensions: ['.ps1'], tier }], protect: [] });
  const errs = (tier) => validateLoopConfig(psa(tier), os.tmpdir()).filter((e) => !/is not installed/.test(e));
  assert.deepEqual(errs('full'), []);
  assert.match(errs('fast').join('\n'), /linters\[0\].*PowerShell.*full tier/);
  const withSettings = { linters: [{ ...psa('full').linters[0], command: ['pwsh', '-File', 'psa.ps1', '-Settings', 'nope.psd1', '{files}'] }], protect: [] };
  assert.match(validateLoopConfig(withSettings, os.tmpdir()).join('\n'), /linters\[0\].*"nope\.psd1" after -Settings do not exist/);
});

test('validateLoopConfig names every broken field', () => {
  const dir = os.tmpdir();
  const errs = validateLoopConfig({
    linters: [{ name: '', format: 'bogus', command: 'eslint {files}', extensions: ['ts'], tier: 'medium' }, { ...goodLinter, command: ['eslint'] }],
    protect: 'eslint.config.ts',
    linter: [],
  }, dir).join('\n');
  for (const want of [/linters\[0\]\.name/, /linters\[0\]\.format.*bogus/, /linters\[0\]\.command/, /linters\[0\]\.extensions/, /linters\[0\]\.tier.*medium/, /linters\[1\]\.command.*\{files\}/, /protect/, /unknown key.*linter/]) {
    assert.match(errs, want);
  }
});

test('validateLoopConfig refuses ast-grep without an sgconfig the command can find', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    const sg = { name: 'ast-grep', format: 'ast-grep', command: ['npx', 'ast-grep', 'scan', '--json=compact', '{files}'], extensions: ['.java'], tier: 'full' };
    assert.match(validateLoopConfig({ linters: [sg], protect: [] }, dir).join('\n'), /linters\[0\].*sgconfig\.yml/);
    const viaC = { ...sg, command: ['npx', 'ast-grep', 'scan', '-c', 'sgconfig.suggestions.yml', '{files}'] };
    assert.match(validateLoopConfig({ linters: [viaC], protect: [] }, dir).join('\n'), /linters\[0\].*sgconfig\.suggestions\.yml.*does not exist/);
    fs.writeFileSync(path.join(dir, 'sgconfig.suggestions.yml'), 'ruleDirs: [rules, suggestions]\n');
    assert.deepEqual(validateLoopConfig({ linters: [viaC], protect: [] }, dir), []);
    fs.writeFileSync(path.join(dir, 'sgconfig.yml'), 'ruleDirs: [rules]\n');
    assert.deepEqual(validateLoopConfig({ linters: [sg], protect: [] }, dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('validateLoopConfig refuses a package runner in the fast tier, where it would resolve the package on every edit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    fs.writeFileSync(path.join(dir, 'sgconfig.yml'), 'ruleDirs: [rules]\n');
    const sg = (command, tier = 'fast') => ({ linters: [{ name: 'ast-grep', format: 'ast-grep', command, extensions: ['.kt'], tier }], protect: [] });
    for (const runner of [['npx', '-y', '-p', '@ast-grep/cli@0.39.0', 'ast-grep'], ['npm', 'exec', '--', 'ast-grep'], ['pnpm', 'dlx', '@ast-grep/cli'], ['yarn', 'dlx', '@ast-grep/cli'], ['bunx', '@ast-grep/cli']]) {
      const errs = validateLoopConfig(sg([...runner, 'scan', '--json=compact', '{files}']), dir).filter((e) => !/is not installed/.test(e));
      assert.match(errs.join('\n'), /linters\[0\].*runs through .* on every edit.*full tier/, runner.join(' '));
      assert.deepEqual(validateLoopConfig(sg([...runner, 'scan', '--json=compact', '{files}'], 'full'), dir).filter((e) => !/is not installed/.test(e)), [], runner.join(' '));
    }
    fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/.bin/ast-grep'), '');
    assert.deepEqual(validateLoopConfig(sg(['node_modules/.bin/ast-grep', 'scan', '--json=compact', '{files}']), dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('validateLoopConfig refuses a -c or --config path that does not exist, for any linter', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    const es = { name: 'eslint', format: 'eslint', command: ['node', 'node_modules/eslint/bin/eslint.js', '--config', 'eslint.config.suggestions.mjs', '--format', 'json', '{files}'], extensions: ['.ts'], tier: 'full' };
    assert.match(validateLoopConfig({ linters: [es], protect: [] }, dir).join('\n'), /linters\[0\].*eslint\.config\.suggestions\.mjs.*does not exist/);
    fs.writeFileSync(path.join(dir, 'eslint.config.suggestions.mjs'), 'export default [];\n');
    assert.deepEqual(validateLoopConfig({ linters: [es], protect: [] }, dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an invalid or unreadable config exits 1 and writes nothing, even with --apply', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.writeFileSync(cfg, JSON.stringify({ linters: [{ ...goodLinter, tier: 'medium' }], protect: [] }));
  let r = run(dir, cfg, '--apply');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /codemyrules: invalid loop config/);
  assert.match(r.stderr, /tier/);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  fs.writeFileSync(cfg, '{ not json');
  r = run(dir, cfg, '--apply');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /codemyrules: could not read loop config/);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
});

test('validateLoopConfig refuses a command whose tool is not installed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    const ruff = { name: 'ruff', format: 'ruff', command: ['cmr-no-such-tool', 'run', 'ruff', 'check', '{files}'], extensions: ['.py'], tier: 'full' };
    assert.match(validateLoopConfig({ linters: [ruff], protect: [] }, dir).join('\n'), /linters\[0\].*"cmr-no-such-tool" is not installed/);
    const local = { ...goodLinter, command: ['node_modules/.bin/eslint', '{files}'] };
    assert.match(validateLoopConfig({ linters: [local], protect: [] }, dir).join('\n'), /"node_modules\/\.bin\/eslint" is not installed/);
    fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/.bin/eslint'), '');
    assert.deepEqual(validateLoopConfig({ linters: [local], protect: [] }, dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('findExecutable looks a bare name up on PATH', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    fs.writeFileSync(path.join(dir, 'mytool'), '');
    assert.equal(findExecutable('mytool', os.tmpdir(), { PATH: dir }), true);
    assert.equal(findExecutable('mytool', os.tmpdir(), { PATH: os.tmpdir() }), false);
    assert.equal(findExecutable('node', dir), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('without --config and without an installed loop.json, the installer explains its usage', (t) => {
  const { dir } = tempRepo(t);
  const r = spawnSync('node', [INSTALL, dir], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});

test('SKILL.md and plugin.json carry the same version', () => {
  const root = path.join(path.dirname(INSTALL), '../../..');
  const plugin = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8')).version;
  const skill = /^version:\s*"?([^"\n]+)"?$/m.exec(fs.readFileSync(path.join(root, 'skills/codemyrules/SKILL.md'), 'utf8'))?.[1];
  assert.equal(skill, plugin);
});

test('every hook command the installer writes runs as written', (t) => {
  const { dir, cfg } = tempRepo(t);
  assert.equal(run(dir, cfg, '--apply').status, 0);
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.local.json'), 'utf8')).hooks;
  const cmd = (event, name) => hooks[event].flatMap((e) => e.hooks).find((h) => h.command.includes(` hook ${name}`)).command;
  // Claude Code runs hook commands through bash, also on Windows (Git Bash)
  const exec = (command, input) => spawnSync(command, { shell: process.platform === 'win32' ? 'bash' : true, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
  const ask = exec(cmd('PreToolUse', 'guard'), { tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'a.ts'), old_string: 'x', new_string: 'x // eslint-disable-line' } });
  assert.equal(ask.status, 0, ask.stderr);
  assert.equal(JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision, 'ask');
  for (const [event, name, input] of [
    ['PostToolUse', 'edited', { tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'a.txt') } }],
    ['Stop', 'turn', {}],
    ['PreToolUse', 'shell', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'i' }],
    ['PostToolUse', 'shell', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'i' }],
  ]) {
    const r = exec(cmd(event, name), input);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.equal(r.stdout, '', name);
  }
});

test('installing over a copy-based install removes the copies and their hook entries, keeps the user\'s own hooks', (t) => {
  const { dir, cfg } = tempRepo(t);
  const state = path.join(dir, '.claude/codemyrules');
  fs.mkdirSync(path.join(state, 'core'), { recursive: true });
  for (const f of ['lib.mjs', 'secret-patterns.json', 'guard.mjs', 'shell-guard.mjs', 'lint-edited.mjs', 'lint-turn.mjs', 'core/lib.mjs', 'core/checks.mjs']) fs.writeFileSync(path.join(state, f), 'old');
  fs.writeFileSync(path.join(state, 'failures.log'), '{"ruleId":"r"}\n');
  const old = (script) => ({ hooks: [{ type: 'command', command: `node "$CLAUDE_PROJECT_DIR/.claude/codemyrules/${script}"`, timeout: 10 }] });
  fs.writeFileSync(path.join(dir, '.claude/settings.local.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Edit|Write|MultiEdit', ...old('guard.mjs') }, { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }],
    PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', ...old('lint-edited.mjs') }],
    Stop: [old('lint-turn.mjs')],
  } }));
  const dry = run(dir, cfg);
  assert.match(dry.stdout, /^delete .*guard\.mjs$/m);
  assert.ok(fs.existsSync(path.join(state, 'guard.mjs')));
  assert.equal(run(dir, cfg, '--apply').status, 0);
  assert.deepEqual(fs.readdirSync(state).sort(), ['failures.log', 'loop.json', 'pin.json', 'pkg']);
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.local.json'), 'utf8')).hooks;
  const commands = Object.values(hooks).flat().flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(commands.includes('echo mine'));
  assert.ok(!commands.some((c) => c.includes('.claude/codemyrules/') && !c.includes(PINNED_CLI_IN_HOOKS)), commands.join('\n'));
  assert.equal(commands.filter((c) => c.includes(' hook guard')).length, 1);
});

// a throwaway global npm prefix laid out the way `npm install -g` does it, on PATH ahead of nothing else
function npmPrefix(t) {
  const prefix = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-npm-')));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const win = process.platform === 'win32';
  const bin = win ? prefix : path.join(prefix, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const cli = path.join(prefix, win ? 'node_modules' : 'lib/node_modules', 'codemyrules/skills/codemyrules/scripts/cli.mjs');
  // the real PATH minus any directory with a real codemyrules on it
  const rest = (process.env.PATH ?? '').split(path.delimiter).filter((d) => !['codemyrules', 'codemyrules.cmd'].some((f) => fs.existsSync(path.join(d, f))));
  const env = { ...process.env, PATH: [bin, ...rest].join(path.delimiter) };
  const install = () => {
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, '');
    if (win) fs.writeFileSync(path.join(bin, 'codemyrules.cmd'), '');
    else fs.symlinkSync(cli, path.join(bin, 'codemyrules'));
  };
  return { env, cli, install };
}

test('without --cli the installer pins the global npm package, and without one it says how to get it', (t) => {
  const { dir, cfg } = tempRepo(t);
  const { env, cli, install } = npmPrefix(t);
  const r = spawnSync(process.execPath, [INSTALL, dir, '--config', cfg, '--apply'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /npm install -g codemyrules/);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  install();
  const ok = spawnSync(process.execPath, [INSTALL, dir, '--config', cfg, '--apply'], { encoding: 'utf8', env });
  assert.equal(ok.status, 0, ok.stderr);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.local.json'), 'utf8'));
  assert.equal(s.hooks.Stop[0].hooks[0].command, `node "${PINNED_CLI_IN_HOOKS}" hook turn`);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/codemyrules/pkg/skills/codemyrules/scripts/cli.mjs'), 'utf8'), fs.readFileSync(cli, 'utf8'));
});

test('a package without the adapter of a requested harness is refused, so no hook runs a missing file', (t) => {
  const { dir, cfg } = tempRepo(t);
  const pkg = fakePackage(t, '0.8.0');
  fs.rmSync(path.join(path.dirname(pkg.cli), 'copilot.mjs'));
  const r = spawnSync('node', [INSTALL, dir, '--config', cfg, '--cli', pkg.cli, '--harness', 'claude,copilot', '--apply'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /codemyrules 0\.8\.0.*has no copilot support; nothing written\. Update it: npm install -g codemyrules@latest/);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  assert.equal(spawnSync('node', [INSTALL, dir, '--config', cfg, '--cli', pkg.cli, '--harness', 'pi', '--apply'], { encoding: 'utf8' }).status, 0);
  // status names the pi extension, and no Claude Code hooks line for a project without them
  const s = spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout;
  assert.match(s, /^pi: /m);
  assert.doesNotMatch(s, /^hooks:/m);
});

// a package checkout to pin, so a test can change it like a new release
function fakePackage(t, version) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-pkg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.resolve(path.dirname(INSTALL), '../../..');
  for (const f of packageFiles(src)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(root, f));
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }));
  return { root, cli: path.join(root, 'skills/codemyrules/scripts/cli.mjs') };
}

test('a new release reaches a project only when it is installed again there, and the plan names the version change', (t) => {
  const { dir, cfg } = tempRepo(t);
  const pkg = fakePackage(t, '1.0.0');
  const install = (...extra) => spawnSync('node', [INSTALL, dir, '--config', cfg, '--cli', pkg.cli, ...extra], { encoding: 'utf8' });
  assert.equal(install('--apply').status, 0);
  const pinned = path.join(dir, '.claude/codemyrules/pkg');
  const pin = JSON.parse(fs.readFileSync(path.join(dir, '.claude/codemyrules/pin.json'), 'utf8'));
  assert.deepEqual(pin, { version: '1.0.0', sha256: treeHash(pkg.root) });
  // the tests stay out of the copy
  assert.ok(!packageFiles(pinned).some((f) => f.includes('/test/')));
  assert.match(install().stdout, /nothing to change/);

  // a release: the project still runs 1.0.0 until it is installed again
  fs.writeFileSync(path.join(pkg.root, 'package.json'), JSON.stringify({ version: '1.1.0' }));
  fs.appendFileSync(path.join(pkg.root, 'skills/codemyrules/scripts/guard.mjs'), '\n// 1.1.0\n');
  assert.doesNotMatch(fs.readFileSync(path.join(pinned, 'skills/codemyrules/scripts/guard.mjs'), 'utf8'), /1\.1\.0/);
  assert.match(install().stdout, /update .*pkg\n  codemyrules 1\.0\.0 -> 1\.1\.0 \(sha256 [0-9a-f]{64}\)/);
  assert.equal(install('--apply').status, 0);
  assert.match(fs.readFileSync(path.join(pinned, 'skills/codemyrules/scripts/guard.mjs'), 'utf8'), /1\.1\.0/);

  // a changed copy is restored
  fs.writeFileSync(path.join(pinned, 'skills/codemyrules/scripts/core/lib.mjs'), 'tampered');
  assert.match(install().stdout, /update .*pkg/);
});

test('validateLoopConfig checks a linter cwd and resolves its command and config from there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    fs.mkdirSync(path.join(dir, 'apps/web/node_modules/.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'apps/web/node_modules/.bin/eslint'), '');
    fs.writeFileSync(path.join(dir, 'apps/web/eslint.config.mjs'), '');
    const web = { ...goodLinter, cwd: 'apps/web', command: ['node_modules/.bin/eslint', '-c', 'eslint.config.mjs', '--format', 'json', '{files}'] };
    assert.deepEqual(validateLoopConfig({ linters: [web], protect: [] }, dir), []);
    const errs = (l) => validateLoopConfig({ linters: [{ ...web, ...l }], protect: [] }, dir).join('\n');
    assert.match(errs({ cwd: 'apps/nope' }), /linters\[0\]\.cwd "apps\/nope" is not a folder in the project/);
    assert.match(errs({ cwd: '../elsewhere' }), /linters\[0\]\.cwd .* in the project/);
    assert.match(errs({ cwd: 3 }), /linters\[0\]\.cwd must be a path/);
    // without the cwd, the same command and config are looked up from the root, where they do not exist
    const { cwd, ...rootLinter } = web;
    assert.match(validateLoopConfig({ linters: [rootLinter], protect: [] }, dir).join('\n'), /is not installed/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--harness pi writes the pi extension instead of hooks; reinstall keeps it, status shows it, uninstall removes it', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'pi', '--apply').status, 0);
  const ext = path.join(dir, '.pi/extensions/codemyrules.js');
  const target = /from '(.+)'/.exec(fs.readFileSync(ext, 'utf8'))[1];
  assert.ok(fs.existsSync(path.resolve(path.dirname(ext), target)), `the extension loads ${target}`);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.local.json')));
  assert.equal(git('status', '--porcelain').stdout, '');
  // a reinstall without --harness keeps pi and adds no Claude Code hooks
  const re = spawnSync('node', [INSTALL, dir, '--cli', CLI, '--harness', 'pi,claude'], { encoding: 'utf8' });
  assert.match(re.stdout, /settings\.local\.json/);
  assert.equal(spawnSync('node', [INSTALL, dir, '--cli', CLI], { encoding: 'utf8' }).stdout.trim(), 'nothing to change');
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /pi: \.pi\/extensions\/codemyrules\.js\n/);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(ext));
});

test('--harness opencode writes the opencode plugin; reinstall keeps it, status shows it, uninstall removes it', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'opencode', '--apply').status, 0);
  const plugin = path.join(dir, '.opencode/plugins/codemyrules.js');
  const target = /from '(.+)'/.exec(fs.readFileSync(plugin, 'utf8'))[1];
  assert.ok(fs.existsSync(path.resolve(path.dirname(plugin), target)), `the plugin loads ${target}`);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.local.json')));
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(spawnSync('node', [INSTALL, dir, '--cli', CLI], { encoding: 'utf8' }).stdout.trim(), 'nothing to change');
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /opencode: \.opencode\/plugins\/codemyrules\.js\n/);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(plugin));
});

test('--harness copilot writes the Copilot hooks file; reinstall keeps it, status shows it, uninstall removes it', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'copilot', '--apply').status, 0);
  const file = path.join(dir, '.github/hooks/codemyrules.json');
  const { version, hooks } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(version, 1);
  assert.deepEqual(Object.keys(hooks), ['preToolUse', 'postToolUse', 'postToolUseFailure', 'agentStop']);
  for (const [event, [h]] of Object.entries(hooks)) {
    assert.equal(h.cwd, dir);
    const [, cli, ev] = /^node "(.+)" hook copilot (\w+)$/.exec(h.command);
    assert.equal(ev, event);
    assert.ok(fs.existsSync(path.join(path.dirname(cli), 'copilot.mjs')), `the hooks run ${cli}`);
  }
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.local.json')));
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(spawnSync('node', [INSTALL, dir, '--cli', CLI], { encoding: 'utf8' }).stdout.trim(), 'nothing to change');
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /copilot: \.github\/hooks\/codemyrules\.json\n/);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, '.github/hooks')), 'uninstall leaves no empty .github/hooks behind');
});

test('without --harness a first install picks Copilot from .github/copilot-instructions.md', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(path.join(dir, '.github/copilot-instructions.md'), 'x');
  const r = run(dir, cfg, '--apply');
  assert.match(r.stdout, /harness: copilot \(found \.github\/copilot-instructions\.md/);
  assert.ok(fs.existsSync(path.join(dir, '.github/hooks/codemyrules.json')));
});

test('an unknown harness exits 2 and writes nothing', (t) => {
  const { dir, cfg } = tempRepo(t);
  const r = run(dir, cfg, '--harness', 'cursor', '--apply');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown harness cursor/);
  assert.ok(!fs.existsSync(path.join(dir, '.claude')));
});

test('without --harness a first install picks the harness the project has a folder for', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.opencode'));
  const r = run(dir, cfg, '--apply');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /harness: opencode \(found \.opencode/);
  assert.ok(fs.existsSync(path.join(dir, '.opencode/plugins/codemyrules.js')));
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.local.json')));
});

test('without --harness a first install defaults to Claude Code and says so', (t) => {
  const { dir, cfg } = tempRepo(t);
  const r = run(dir, cfg, '--apply');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /harness: claude \(no harness folder found/);
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.local.json')));
});

test('without --harness a first install in a project set up for two harnesses exits 2 and writes nothing', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), '{}');
  fs.mkdirSync(path.join(dir, '.pi'));
  const r = run(dir, cfg, '--apply');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /setup for claude and pi; name the harness/);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/codemyrules')));
  assert.ok(!fs.existsSync(path.join(dir, '.pi/extensions')));
});

test('codemyrules own .claude folder is no sign of Claude Code: install, uninstall, install works in a pi project', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.pi'));
  assert.match(run(dir, cfg, '--apply').stdout, /harness: pi \(found \.pi/);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, '.claude')), 'uninstall leaves no empty .claude behind');
  const again = run(dir, cfg, '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /harness: pi \(found \.pi/);
  // a setup folder left behind without the extension (a half-removed install) does not count either
  fs.rmSync(path.join(dir, '.pi/extensions/codemyrules.js'));
  assert.match(run(dir, cfg, '--apply').stdout, /harness: pi \(found \.pi/);
});

test('uninstall keeps a .claude folder that holds anything else', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude/CLAUDE.md'), 'x');
  assert.equal(run(dir, cfg, '--harness', 'pi', '--apply').status, 0);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(fs.existsSync(path.join(dir, '.claude/CLAUDE.md')));
});

test('geminiHooks: four events, ms timeouts, fail-closed BeforeTool for each shell', () => {
  const h = geminiHooks("/p/it's here/cli.mjs", 'darwin');
  assert.deepEqual(Object.keys(h), ['BeforeTool', 'AfterTool', 'AfterAgent', 'SessionStart']);
  assert.equal(h.BeforeTool[0].matcher, 'write_file|replace|run_shell_command');
  assert.equal(h.AfterTool[0].matcher, 'write_file|replace|run_shell_command');
  assert.equal(h.AfterAgent[0].matcher, undefined);
  assert.deepEqual([h.BeforeTool, h.AfterTool, h.AfterAgent].map((e) => e[0].hooks[0].timeout), [10000, 30000, 240000]);
  assert.equal(h.AfterTool[0].hooks[0].command, "node '/p/it'\\''s here/cli.mjs' hook gemini");
  assert.match(h.BeforeTool[0].hooks[0].command, / \|\| \{ echo .*exit 2; \}$/);
  const w = geminiHooks("C:\\p\\it's\\cli.mjs", 'win32');
  assert.match(w.AfterTool[0].hooks[0].command, /^node 'C:\\p\\it''s\\cli\.mjs' hook gemini$/);
  assert.match(w.BeforeTool[0].hooks[0].command, /; if \(\$LASTEXITCODE -ne 0\) \{ \[Console\]::Error\.WriteLine\(.*\); exit 2 \}$/);
});

const geminiCommands = (dir) => Object.values(JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8')).hooks).flat().flatMap((e) => e.hooks.map((h) => h.command));

test('--harness gemini merges into .gemini/settings.json; reinstall keeps it, status shows it, uninstall removes it', (t) => {
  const { dir, cfg, git } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'gemini', '--apply').status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'));
  assert.deepEqual(Object.keys(s.hooks), ['BeforeTool', 'AfterTool', 'AfterAgent', 'SessionStart']);
  for (const c of geminiCommands(dir)) assert.ok(c.startsWith(`node '${pinnedCli(dir)}' hook gemini`), c);
  assert.ok(fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8').split('\n').includes('.gemini/settings.json'));
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.local.json')));
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(spawnSync('node', [INSTALL, dir, '--cli', CLI], { encoding: 'utf8' }).stdout.trim(), 'nothing to change');
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /^gemini: \.gemini\/settings\.json, 4 entries$/m);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, '.gemini')), 'uninstall leaves no .gemini folder that held only our file');
});

test('gemini install keeps the user\'s settings', (t) => {
  const { dir, cfg } = tempRepo(t);
  const original = { model: { name: 'x' }, mcpServers: { a: { command: 'a' } }, hooks: { BeforeTool: [{ matcher: 'x', hooks: [{ type: 'command', command: 'mine' }] }] } };
  fs.mkdirSync(path.join(dir, '.gemini'));
  fs.writeFileSync(path.join(dir, '.gemini/settings.json'), JSON.stringify(original));
  assert.equal(run(dir, cfg, '--harness', 'gemini', '--apply').status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'));
  assert.deepEqual([s.model, s.mcpServers], [original.model, original.mcpServers]);
  assert.deepEqual(s.hooks.BeforeTool[0], original.hooks.BeforeTool[0]);
  assert.equal(geminiCommands(dir).length, 5);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8')), original);
});

test('gemini install refuses a tracked, commented or broken .gemini/settings.json and writes nothing', (t) => {
  for (const [content, tracked, why] of [
    ['{}', true, /\.gemini\/settings\.json is tracked by git/],
    ['{\n  // mine\n  "model": {}\n}', false, /has comments/],
    ['{', false, /is not valid JSON/],
  ]) {
    const { dir, cfg, git } = tempRepo(t);
    fs.mkdirSync(path.join(dir, '.gemini'));
    fs.writeFileSync(path.join(dir, '.gemini/settings.json'), content);
    if (tracked) git('add', '.gemini/settings.json');
    const r = run(dir, cfg, '--harness', 'gemini', '--apply');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
    assert.ok(!fs.existsSync(path.join(dir, '.claude/codemyrules')));
    assert.equal(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'), content);
  }
});

test('gemini hook commands run as written, also in a path with a space and a quote', { skip: process.platform === 'win32' && 'bash form' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "it's a dir");
  fs.mkdirSync(dir);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const cfg = path.join(root, 'loop.json');
  fs.writeFileSync(cfg, JSON.stringify({ linters: [], protect: [] }));
  assert.equal(run(dir, cfg, '--harness', 'gemini', '--apply').status, 0);
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8')).hooks;
  const exec = (event, input) => spawnSync(hooks[event][0].hooks[0].command, { shell: true, cwd: dir, input: JSON.stringify({ hook_event_name: event, cwd: dir, session_id: 's', ...input }), encoding: 'utf8' });
  const ask = exec('BeforeTool', { tool_name: 'replace', tool_input: { file_path: path.join(dir, 'a.ts'), old_string: 'x', new_string: 'x // eslint-disable-line' } });
  assert.equal(ask.status, 0, ask.stderr);
  assert.equal(JSON.parse(ask.stdout).decision, 'ask');
  for (const [event, input] of [['AfterTool', { tool_name: 'read_file', tool_input: {} }], ['AfterAgent', {}]]) {
    const r = exec(event, input);
    assert.equal(r.status, 0, `${event}: ${r.stderr}`);
    assert.equal(r.stdout, '', event);
  }
  fs.rmSync(path.join(dir, '.claude/codemyrules/pkg'), { recursive: true });
  const blocked = exec('BeforeTool', { tool_name: 'write_file', tool_input: { file_path: path.join(dir, 'b.ts'), content: '' } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /reinstall it: codemyrules install \. --apply/);
  // exit 1 is a non-blocking error in Gemini: a lint run that cannot start blocks nothing
  assert.equal(exec('AfterTool', { tool_name: 'read_file' }).status, 1);
  assert.equal(exec('AfterAgent', {}).status, 1);
});

test('without --harness a first install picks Gemini from GEMINI.md', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), 'x');
  const r = run(dir, cfg, '--apply');
  assert.match(r.stdout, /harness: gemini \(found GEMINI\.md/);
  assert.ok(fs.existsSync(path.join(dir, '.gemini/settings.json')));
});

test('a package without gemini.mjs is refused for --harness gemini', (t) => {
  const { dir, cfg } = tempRepo(t);
  const pkg = fakePackage(t, '0.8.0');
  fs.rmSync(path.join(path.dirname(pkg.cli), 'gemini.mjs'));
  const r = spawnSync('node', [INSTALL, dir, '--config', cfg, '--cli', pkg.cli, '--harness', 'gemini', '--apply'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has no gemini support; nothing written/);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  assert.equal(fs.existsSync(path.join(dir, '.gemini')), false);
});

test('a .gemini/settings.json with our hooks that no longer parses: status says so, uninstall refuses and keeps the pinned copy', (t) => {
  const { dir, cfg } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'gemini', '--apply').status, 0);
  const gp = path.join(dir, '.gemini/settings.json');
  const content = '// mine\n' + fs.readFileSync(gp, 'utf8');
  fs.writeFileSync(gp, content);
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /^gemini: \.gemini\/settings\.json has codemyrules hooks, but it cannot be parsed/m);
  for (const extra of [[], ['--apply']]) {
    const r = spawnSync('node', [CLI, 'uninstall', dir, ...extra], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /\.gemini\/settings\.json/);
    assert.match(r.stderr, /nothing (?:written|removed)/i);
  }
  assert.ok(fs.existsSync(path.join(dir, '.claude/codemyrules/pkg')));
  assert.equal(fs.readFileSync(gp, 'utf8'), content);
});

test('a .gemini folder of Gemini Code Assist on GitHub alone does not pick Gemini CLI', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.gemini'));
  fs.writeFileSync(path.join(dir, '.gemini/config.yaml'), 'x: 1\n');
  fs.writeFileSync(path.join(dir, '.gemini/styleguide.md'), 'x');
  const r = run(dir, cfg, '--apply');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /harness: claude \(no harness folder found/);
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.local.json')));
  assert.ok(!fs.existsSync(path.join(dir, '.gemini/settings.json')));
});

test('gemini install refuses a .gemini/settings.json that is not a JSON object', (t) => {
  for (const content of ['null', '[]', '"x"']) {
    const { dir, cfg } = tempRepo(t);
    fs.mkdirSync(path.join(dir, '.gemini'));
    fs.writeFileSync(path.join(dir, '.gemini/settings.json'), content);
    const r = run(dir, cfg, '--harness', 'gemini', '--apply');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /\.gemini\/settings\.json is not a JSON object/);
    assert.ok(!fs.existsSync(path.join(dir, '.claude/codemyrules')));
    assert.equal(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'), content);
  }
});

test('status names a gemini hook command it cannot read instead of printing undefined', (t) => {
  const { dir, cfg } = tempRepo(t);
  assert.equal(run(dir, cfg, '--harness', 'gemini', '--apply').status, 0);
  const gp = path.join(dir, '.gemini/settings.json');
  const s = JSON.parse(fs.readFileSync(gp, 'utf8'));
  // forward slashes, so the command still counts as codemyrules' own on Windows too
  s.hooks.AfterAgent[0].hooks[0].command = `bash -c "node ${pinnedCli(dir).replaceAll('\\', '/')} hook gemini"`;
  fs.writeFileSync(gp, JSON.stringify(s));
  const out = spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout;
  assert.doesNotMatch(out, /undefined/);
  assert.match(out, /^gemini: .*but they run an unreadable command, which is missing; reinstall$/m);
});

test('validateLoopConfig: project scope needs no {files} and the full tier; import-linter and junit are project scope', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    const node = process.execPath;
    const il = { name: 'import-linter', format: 'import-linter', scope: 'project', command: [node, '-m', 'lint-imports'], extensions: ['.py'], tier: 'full' };
    const errs = (l) => validateLoopConfig({ linters: [l], protect: [] }, dir).join('\n');
    assert.equal(errs(il), '');
    assert.match(errs({ ...il, command: [node, '{files}'] }), /linters\[0\].*scope "project".*\{files\}/);
    assert.match(errs({ ...il, tier: 'fast' }), /linters\[0\].*scope "project".*full tier/);
    assert.match(errs({ ...il, scope: undefined }), /linters\[0\].*import-linter.*scope "project"/);
    assert.match(errs({ ...il, scope: 'repo' }), /linters\[0\]\.scope is "repo"/);
    const junit = { name: 'arch-tests', format: 'junit', scope: 'project', command: [node, 'test'], extensions: ['.java'], tier: 'full', report: 'build/test-results/test/TEST-*.xml' };
    assert.equal(errs(junit), '');
    assert.match(errs({ ...junit, report: undefined }), /junit.*report/);
    assert.match(errs({ ...junit, report: '../x/TEST-*.xml' }), /\.\./);
    const dc = { name: 'depcruise', format: 'dependency-cruiser', command: [node, 'depcruise', '--output-type', 'json', '{files}'], extensions: ['.ts'], tier: 'fast' };
    assert.equal(errs(dc), '');
    assert.match(errs({ ...dc, report: 'x.xml' }), /report.*only.*junit/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('validateLoopConfig: joined file placeholders, exclude, and a java argument file that must exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    const detekt = (extra = {}, command = ['java', '@build/detekt.args', '--input', '{files-joined}', '--report', 'sarif:{report}']) => ({ linters: [{ name: 'detekt', format: 'sarif', command, extensions: ['.kt'], tier: 'full', ...extra }], protect: [] });
    assert.match(validateLoopConfig(detekt(), dir).join('\n'), /the argument file "build\/detekt.args" does not exist/);
    fs.mkdirSync(path.join(dir, 'build'));
    fs.writeFileSync(path.join(dir, 'build/detekt.args'), '-cp x\nMain\n');
    assert.deepEqual(validateLoopConfig(detekt(), dir), []);
    assert.deepEqual(validateLoopConfig(detekt({ exclude: ['mod/**'] }, ['java', '@build/detekt.args', '--input', '{files-comma}']), dir), []);
    assert.match(validateLoopConfig(detekt({ exclude: 'mod/**' }), dir).join('\n'), /exclude must be a list/);
    assert.match(validateLoopConfig(detekt({}, ['java', '@build/detekt.args', '--input', 'src']), dir).join('\n'), /must contain the element "\{files\}"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--harness codex merges into .codex/hooks.json: lint loop only; reinstall keeps it, status shows it, uninstall removes it, a tracked file is refused', (t) => {
  const { dir, cfg } = tempRepo(t);
  fs.mkdirSync(path.join(dir, '.codex'));
  const mine = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
  fs.writeFileSync(path.join(dir, '.codex/hooks.json'), JSON.stringify(mine));
  assert.equal(run(dir, cfg, '--harness', 'codex', '--apply').status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.codex/hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(s.hooks), ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop']);
  assert.equal(s.hooks.PreToolUse[0].matcher, '^Bash$');
  assert.equal(s.hooks.PostToolUse[0].matcher, '^(apply_patch|Bash)$');
  // Codex warns about additionalContextLimit on an event that cannot return additionalContext
  assert.deepEqual(Object.entries(s.hooks).filter(([, e]) => e.at(-1).hooks[0].additionalContextLimit === 0).map(([k]) => k), ['PostToolUse']);
  const cmd = s.hooks.Stop[0].hooks[0].command;
  assert.equal(cmd, `node "${pinnedCli(dir)}" hook codex "${dir}"`);
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).stdout, '');
  // reinstall without --harness keeps codex and changes nothing
  assert.match(run(dir, cfg).stdout, /nothing to change/);
  assert.match(spawnSync('node', [CLI, 'status', dir], { encoding: 'utf8' }).stdout, /^codex: \.codex\/hooks\.json, 3 entries$/m);
  assert.equal(spawnSync('node', [CLI, 'uninstall', dir, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.codex/hooks.json'), 'utf8')), mine);
  // a hooks file the team shares through git is refused
  spawnSync('git', ['add', '-f', '.codex/hooks.json'], { cwd: dir });
  const r = run(dir, cfg, '--harness', 'codex', '--apply');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\.codex\/hooks\.json is tracked by git/);
});

test('on Windows a script shim is refused: Node starts only .exe and .com files without a shell', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules/eslint/bin'), { recursive: true });
    for (const f of ['node_modules/.bin/eslint', 'node_modules/.bin/eslint.cmd', 'node_modules/eslint/bin/eslint.js']) fs.writeFileSync(path.join(dir, f), '');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    for (const f of ['node', 'node.exe', 'ruff', 'ruff.cmd']) fs.writeFileSync(path.join(bin, f), '');
    const env = { PATH: bin };
    const cfg = (command) => ({ linters: [{ name: 'l', format: 'eslint', command: [...command, '{files}'], extensions: ['.ts'], tier: 'full' }], protect: [] });
    const win = (command) => validateLoopConfig(cfg(command), dir, { platform: 'win32', env });
    assert.match(win(['node_modules/.bin/eslint']).join('\n'), /script shim .*\["node", "node_modules\/eslint\/bin\/eslint\.js"/);
    assert.match(win(['ruff']).join('\n'), /script shim/);
    assert.deepEqual(win(['node', 'node_modules/eslint/bin/eslint.js']), []);
    // elsewhere the shim runs
    assert.deepEqual(validateLoopConfig(cfg(['node_modules/.bin/eslint']), dir, { platform: 'darwin', env }), []);
    assert.equal(runsOnWindows('C:\\tools\\ruff.exe', dir, env), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
