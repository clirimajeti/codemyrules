import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CODE_EXT = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'];

const CONFIG_RE = /^(?:vitest\.config\..+|vitest\.workspace\..+|jest\.config\..+|package\.json|tsconfig[^/]*\.json)$/;

// a runner config, a package.json or a tsconfig: a change there can affect every test
export const isConfigChange = (file) => CONFIG_RE.test(String(file).split(/[\\/]/).pop());

const ENTRIES = { vitest: ['node_modules', 'vitest', 'vitest.mjs'], jest: ['node_modules', 'jest', 'bin', 'jest.js'] };

// the runner's JS entry, searched from the entry's cwd up to the project root; null when not installed
export function runnerEntry(cwd, entry) {
  const parts = ENTRIES[entry.runner];
  if (!parts) return null;
  const root = path.resolve(cwd);
  let dir = path.resolve(root, entry.cwd ?? '.');
  for (;;) {
    const candidate = path.join(dir, ...parts);
    if (fs.existsSync(candidate)) return candidate;
    if (dir === root || path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

// the arguments after the runner's JS entry: related files, the whole suite (files null), or one test (test)
// -t is a regular expression matched against the full test name (suite names and test name joined by spaces)
const exactName = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

export function runnerArgs(entry, { files = null, outFile, test = null }) {
  const vitest = entry.runner === 'vitest';
  const out = `--outputFile=${outFile}`;
  let args;
  if (test) {
    args = vitest ? ['run', test.file, '-t', exactName(test.name), '--reporter=json', out] : [test.file, '-t', exactName(test.name), '--passWithNoTests', '--json', out];
  } else if (files) {
    args = vitest ? ['related', ...files, '--run', '--reporter=json', out] : ['--findRelatedTests', ...files, '--passWithNoTests', '--json', out];
  } else {
    args = vitest ? ['run', '--reporter=json', out] : ['--passWithNoTests', '--json', out];
  }
  return [...args, ...(entry.args ?? [])];
}

// runs one entry; report is the parsed JSON report or null, startError the runner's last output when it died without one
export function runEntry(cwd, entry, opts, budgetMs) {
  const started = Date.now();
  const js = runnerEntry(cwd, entry);
  if (!js) return { report: null, timedOut: false, startError: `${entry.runner} is not installed`, ms: 0 };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tests-'));
  const outFile = path.join(tmp, 'report.json');
  try {
    const r = spawnSync(process.execPath, [js, ...runnerArgs(entry, { ...opts, outFile })], {
      cwd: path.resolve(cwd, entry.cwd ?? '.'), encoding: 'utf8', timeout: budgetMs, maxBuffer: 64 * 1024 * 1024,
    });
    const ms = Date.now() - started;
    const timedOut = r.error?.code === 'ETIMEDOUT';
    let report = null;
    if (!timedOut) { try { report = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { /* none written */ } }
    let startError = null;
    if (!timedOut && !report && (r.status !== 0 || r.error)) {
      startError = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-20).join('\n') || String(r.error?.message ?? `exit ${r.status}`);
    }
    return { report, timedOut, startError, ms };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
