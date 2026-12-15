// codemyrules tests detect|record: set up the test loop.
// detect finds the runners of a project and with --apply writes them to loop.json; record notes the tests that fail today.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, headCommit, readLoopConfig, splitOptions } from './core/lib.mjs';
import { validateLoopConfig } from './install.mjs';
import { KNOWN_FILE, parseReport, runEntry, runnerEntry, writeAtomic } from './core/tests.mjs';

const USAGE = 'usage: codemyrules tests detect <project-dir> [--apply]\n       codemyrules tests record <project-dir>';
const RECORD_BUDGET_MS = 600 * 1000;
const SKIP_DIRS = new Set(['node_modules', '.git']);

function packages(root) {
  const found = [];
  const walk = (dir) => {
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (names.some((n) => n.isFile() && n.name === 'package.json')) found.push(dir);
    for (const n of names) if (n.isDirectory() && !SKIP_DIRS.has(n.name) && !n.name.startsWith('.')) walk(path.join(dir, n.name));
  };
  walk(root);
  return found;
}

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// the runner of one folder, or null; whether its config lists projects (the folder then covers its subfolders);
// configured: it has a runner config (a file or the jest key of package.json), not only the runner as a dependency
function inspect(dir) {
  const files = fs.readdirSync(dir);
  const config = (re) => files.filter((f) => re.test(f));
  let pkg = {};
  try { pkg = JSON.parse(read(path.join(dir, 'package.json'))); } catch { /* unreadable: no dependencies */ }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const vitestConfigs = config(/^vitest\.config\./);
  const workspaces = config(/^vitest\.workspace\./);
  const jestConfigs = config(/^jest\.config\./);
  const runner = deps.vitest || vitestConfigs.length || workspaces.length ? 'vitest' : deps.jest || jestConfigs.length || pkg.jest ? 'jest' : null;
  const projects = workspaces.length > 0
    || vitestConfigs.some((f) => /\bprojects\s*:/.test(read(path.join(dir, f))))
    || (runner === 'jest' && (Array.isArray(pkg.jest?.projects) || jestConfigs.some((f) => /\bprojects\s*:/.test(read(path.join(dir, f))))));
  return { runner, projects, configured: vitestConfigs.length + workspaces.length + jestConfigs.length > 0 || !!pkg.jest };
}

// A monorepo root that only has the runner as a (hoisted) dependency is no entry when its packages give entries:
// it would run every package's tests without their configs.
export function detect(root) {
  const entries = [];
  const skipped = [];
  let covered = null;
  let bareRoot = false;
  for (const dir of packages(root)) {
    if (covered !== null && dir.startsWith(covered + path.sep)) continue;
    const { runner, projects, configured } = inspect(dir);
    if (!runner) continue;
    const cwd = path.relative(root, dir).split(path.sep).join('/') || '.';
    const entry = { runner, cwd };
    if (!runnerEntry(root, entry)) { skipped.push(`${cwd} (${runner})`); continue; }
    entries.push(entry);
    if (projects) covered = dir;
    else if (cwd === '.' && !configured) bareRoot = true;
  }
  if (bareRoot && entries.length > 1) entries.shift();
  return { entries, skipped };
}

// whole suite of each entry; null when a runner failed to start or ran out of time (nothing is written then)
export function record(root, entries) {
  const failures = [];
  for (const entry of entries) {
    const r = runEntry(root, entry, {}, RECORD_BUDGET_MS);
    if (r.timedOut || !r.report) {
      console.error(`codemyrules: ${entry.runner} in ${entry.cwd} ${r.timedOut ? 'did not finish in 600 s' : r.startError ? `failed to start: ${r.startError}` : 'wrote no report'}`);
      return null;
    }
    const found = parseReport(root, entry, r.report);
    console.log(`${entry.cwd}: ${found.length} failing in ${(r.ms / 1000).toFixed(1)} s`);
    failures.push(...found.map(({ cwd, file, name }) => ({ cwd, file, name })));
  }
  writeAtomic(path.join(root, KNOWN_FILE), { commit: headCommit(root), failures });
  console.log(`recorded ${failures.length} known failures in ${KNOWN_FILE}`);
  return failures;
}

export function main(argv) {
  const [sub, dir, ...rest] = splitOptions(argv);
  const apply = rest.includes('--apply');
  if (!['detect', 'record'].includes(sub) || !dir || dir.startsWith('--') || rest.some((a) => a !== '--apply') || (apply && sub !== 'detect')) {
    console.error(USAGE);
    return 2;
  }
  const root = path.resolve(dir);
  const loopFile = path.join(root, CONFIG_DIR, 'loop.json');
  if (sub === 'record') {
    const entries = readLoopConfig(root).tests;
    if (!entries.length) { console.error(`codemyrules: no tests entry in ${CONFIG_DIR}/loop.json; run: codemyrules tests detect ${dir} --apply`); return 1; }
    return record(root, entries) ? 0 : 1;
  }
  const { entries, skipped } = detect(root);
  console.log(entries.length ? `tests entries:\n${JSON.stringify(entries, null, 2)}` : 'no test runner found');
  if (skipped.length) console.log(`skipped, the runner is not installed in node_modules: ${skipped.join(', ')}`);
  if (!apply) return 0;
  if (!fs.existsSync(loopFile)) { console.error(`codemyrules: no ${CONFIG_DIR}/loop.json; run codemyrules install first`); return 1; }
  if (!entries.length) { console.log('nothing found: loop.json is unchanged'); return 0; }
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(loopFile, 'utf8')); } catch (e) { console.error(`codemyrules: ${CONFIG_DIR}/loop.json cannot be read: ${e.message.split('\n')[0]}`); return 1; }
  const old = Array.isArray(cfg.tests) ? cfg.tests : [];
  const same = (a, b) => a?.runner === b.runner && a?.cwd === b.cwd;
  // an entry that is already there keeps its hand-set args and budgetSec; entries detect did not find stay
  const merged = [...entries.map((e) => old.find((o) => same(o, e)) ?? e), ...old.filter((o) => !entries.some((e) => same(o, e)))];
  const kept = old.filter((o) => !entries.some((e) => same(o, e)));
  if (kept.length) console.log(`kept, detect did not find them: ${kept.map((o) => `${o?.cwd} (${o?.runner})`).join(', ')}`);
  const next = { ...cfg, tests: merged };
  const errs = validateLoopConfig(next, root);
  if (errs.length) { console.error(`codemyrules: loop.json would be invalid:\n${errs.join('\n')}`); return 1; }
  // record first: a runner that cannot run its suite leaves the config as it was
  if (!record(root, merged)) { console.error(`codemyrules: ${CONFIG_DIR}/loop.json is unchanged`); return 1; }
  const tmp = `${loopFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, loopFile);
  console.log(`wrote the tests entries to ${CONFIG_DIR}/loop.json`);
  return 0;
}
