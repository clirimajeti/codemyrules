import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as psa from './psscriptanalyzer.mjs';
import * as arch from './archformats.mjs';

export const CONFIG_DIR = '.claude/codemyrules';
export const SETTINGS_FILE = '.claude/settings.local.json';
// the pi extension the installer writes; it loads the pi adapter from the pinned package
export const PI_EXTENSION = '.pi/extensions/codemyrules.js';
// the opencode plugin the installer writes; it loads the opencode adapter from the pinned package
export const OPENCODE_PLUGIN = '.opencode/plugins/codemyrules.js';
// the GitHub Copilot CLI hooks file the installer writes; its hooks run the pinned package's copilot adapter
export const COPILOT_HOOKS = '.github/hooks/codemyrules.json';
// the Gemini CLI settings file the installer merges its hooks into; they run the pinned package's gemini adapter
export const GEMINI_SETTINGS = '.gemini/settings.json';
// the Codex hooks file the installer merges its hooks into; they run the pinned package's codex adapter
export const CODEX_HOOKS = '.codex/hooks.json';
// every file outside CONFIG_DIR the installer writes for a harness
export const HARNESS_FILES = [SETTINGS_FILE, PI_EXTENSION, OPENCODE_PLUGIN, COPILOT_HOOKS, GEMINI_SETTINGS, CODEX_HOOKS];
const CONFIG_FILE = 'loop.json';
const LOG_FILE = 'failures.log';

export const FOOTER = 'Fix these before you finish. If you think a case is legitimate, ask the user and show the rule, its message and why you think so. If they agree, propose a change to the rule (an exclusion or a narrower pattern, plus a test case), not to the code. Never add an ignore comment or change lint config on your own. With nobody to ask, finish the rest of the task and list these in your final report.';

// Files that hold credentials by convention (secret-patterns.json, lowercase, matched case-insensitively).
// codemyrules never reads them, diffs them or hands them to a linter.
export const SECRET_PATTERNS = JSON.parse(fs.readFileSync(new URL('./secret-patterns.json', import.meta.url), 'utf8'));
export const isSecretFile = (rel) => {
  const p = rel.split(path.sep).join('/').toLowerCase();
  return SECRET_PATTERNS.some((pat) => matchesPattern(p, pat));
};
// git pathspec: the given files (taken literally, `[id].ts` is no glob) or everything, except the secret files
const pathspec = (files) => ['--', ...(files ? files.map((f) => `:(literal)${f}`) : ['.']), ...SECRET_PATTERNS.map((p) => `:(exclude,glob,icase)${p}`)];

const toPosix = (p) => p.split(path.sep).join('/');
// linters report realpaths, so resolve a symlinked project dir (macOS /var) before going relative;
// a path that does not exist yet resolves through its nearest existing parent
export function realPath(p) {
  // native: on a case-insensitive file system (macOS, Windows) it returns the name as stored, so `ESLint.Config.js` is `eslint.config.js`
  try { return fs.realpathSync.native(p); } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realPath(parent), path.basename(p));
  }
}
// a linter's path (absolute, or relative to the folder it ran in) as a path relative to the project root
const relFile = (cwd, file, base = cwd) => toPosix(path.relative(realPath(cwd), realPath(path.resolve(realPath(base), file))));

// git C-quotes a path that holds ", \ or a control character, even with core.quotepath=off: "b/we\"ird.ts"
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
export function unquotePath(p) {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const s = p.slice(1, -1);
  const parts = [];
  let last = 0;
  for (const m of s.matchAll(/\\([0-7]{3}|.)/g)) {
    parts.push(Buffer.from(s.slice(last, m.index)));
    const e = m[1];
    parts.push(e.length === 3 ? Buffer.from([parseInt(e, 8)]) : ESCAPES[e] ? Buffer.from([ESCAPES[e]]) : Buffer.from(e));
    last = m.index + m[0].length;
  }
  parts.push(Buffer.from(s.slice(last)));
  return Buffer.concat(parts).toString('utf8');
}

export function parseHunks(diff) {
  const result = new Map();
  let file = null;
  let prev = '';
  for (const line of diff.split('\n')) {
    const header = line.startsWith('+++ ') && prev.startsWith('--- ');
    prev = line;
    if (header) {
      const name = unquotePath(line.slice(4).replace(/\t.*$/, ''));
      file = name === '/dev/null' ? null : name.replace(/^b\//, '');
      continue;
    }
    const m = file && /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count === 0) continue;
    if (!result.has(file)) result.set(file, []);
    result.get(file).push([start, start + count - 1]);
  }
  return result;
}

// pin every output-shaping setting, so user git config cannot change what we parse
const git = (cwd, args, input) => spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'color.ui=never', ...args], { cwd, input, encoding: 'utf8', maxBuffer: 1 << 28 });
// NUL-separated output (-z) is never quoted, whatever the file name
const names = (s) => s.split('\0').filter(Boolean);
const inRepo = (cwd) => git(cwd, ['rev-parse', '--is-inside-work-tree']).status === 0;
const hasHead = (cwd) => git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).status === 0;

// the commit HEAD points at, or null (no commits yet, not a repo)
export function headCommit(cwd) {
  const r = git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']);
  return r.status === 0 ? r.stdout.trim() : null;
}
// files that differ between two commits, relative to cwd, secret files left out
export const committedFiles = (cwd, from, to) => names(git(cwd, ['diff', '--name-only', '-z', '--no-renames', '--relative', from, to, ...pathspec()]).stdout);
// this work tree's own git folder, where hook state lives that a command in the work tree should not reach by accident
export const gitDir = (cwd) => { const r = git(cwd, ['rev-parse', '--absolute-git-dir']); return r.status === 0 ? r.stdout.trim() : null; };

// files: limit the diff to these paths (relative to cwd); a whole-repo diff costs seconds with thousands of changed files
// base: the commit to compare with, by default HEAD; a commit that no longer exists falls back to HEAD
export function changedLines(cwd, files, base = 'HEAD') {
  if (!inRepo(cwd)) return null;
  const spec = pathspec(files);
  const result = new Map();
  const markAll = (out) => names(out).forEach((f) => result.set(f, 'all'));
  if (hasHead(cwd)) {
    const from = base !== 'HEAD' && git(cwd, ['rev-parse', '--verify', '-q', `${base}^{commit}`]).status === 0 ? base : 'HEAD';
    for (const [f, ranges] of parseHunks(git(cwd, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--relative', from, ...spec]).stdout)) result.set(f, ranges);
  } else {
    markAll(git(cwd, ['ls-files', '--cached', '-z', ...spec]).stdout);
  }
  markAll(git(cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...spec]).stdout);
  return result;
}

// every file that differs from HEAD (changed, deleted or untracked), relative to cwd, secret files left out; null outside a repo
export function dirtyFiles(cwd) {
  if (!inRepo(cwd)) return null;
  const spec = pathspec();
  const tracked = hasHead(cwd)
    // diff-index compares stat data only (git diff reads every changed file: 350 ms against 16 ms for 5000 files);
    // a file that was only touched is listed too, and the content hash then shows it unchanged
    ? git(cwd, ['diff-index', '--name-only', '-z', '--no-renames', '--relative', 'HEAD', ...spec])
    : git(cwd, ['ls-files', '--cached', '-z', ...spec]);
  return new Set([...names(tracked.stdout), ...names(git(cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...spec]).stdout)]);
}

// Size, mtime and ctime, as git compares them: no tool can set ctime back, so an edit that restores the mtime still shows.
// null for a path that is not a regular file now.
export const statKey = (cwd, f) => {
  const st = fs.statSync(path.join(cwd, f), { throwIfNoEntry: false });
  return st?.isFile() ? `${st.size}:${st.mtimeMs}:${st.ctimeMs}` : null;
};

// git blob ids of the given files as they are on disk (null for a file that is gone); write keeps the content in git's object store.
// The ids are of the raw bytes (--no-filters), so a restore writes the content back byte for byte.
export const hashFiles = (cwd, files, write = false) => hashObjects(cwd, files, ['--no-filters', ...(write ? ['-w'] : [])]);
// blob ids of the files after git's clean filters (line endings, LFS), as git would store them: these compare with tree and index blobs
export const cleanHashes = (cwd, files) => hashObjects(cwd, files, []);
function hashObjects(cwd, files, flags) {
  const result = new Map(files.map((f) => [f, null]));
  const present = files.filter((f) => !f.includes('\n') && fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile());
  if (!present.length) return result;
  const r = git(cwd, ['hash-object', ...flags, '--stdin-paths'],
    // git reads stdin paths from the repository root, not from cwd, so give absolute paths
    present.map((f) => path.join(cwd, f)).join('\n'));
  if (r.status !== 0) throw new Error(`git hash-object failed: ${r.stderr.split('\n')[0]}`);
  r.stdout.trim().split('\n').forEach((h, i) => result.set(present[i], h));
  return result;
}

// The items in batches of at most count items and about chars characters (an item longer than chars gets its own batch).
export function batches(items, { count = 200, chars = 8000 } = {}) {
  const out = [];
  let cur = [];
  let len = 0;
  for (const item of items) {
    if (cur.length && (cur.length >= count || len + 1 + item.length > chars)) { out.push(cur); cur = []; len = 0; }
    len += (cur.length ? 1 : 0) + item.length;
    cur.push(item);
  }
  if (cur.length) out.push(cur);
  return out;
}

// One git call per batch of paths, so a long list of deep paths stays under the Windows command line limit (32767).
function perBatch(cwd, args, files, what) {
  const out = [];
  for (const batch of batches(files.map((f) => `:(literal)${f}`))) {
    const r = git(cwd, [...args, '--', ...batch]);
    if (r.status !== 0) throw new Error(`git ${what} failed: ${r.stderr.split('\n')[0]}`);
    out.push(...names(r.stdout));
  }
  return out;
}
// the given files (relative to cwd) in the tree of rev: path to { mode, blob }; a path not in the tree is absent
export function treeEntries(cwd, rev, files) {
  const result = new Map();
  for (const line of perBatch(cwd, ['ls-tree', '-r', '-z', rev], files, 'ls-tree')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(line);
    if (m) result.set(m[3], { mode: m[1], blob: m[2] });
  }
  return result;
}
// the given files (relative to cwd) in the staging area: path to blob, stage 0 only (a file in a merge conflict is absent)
export function indexEntries(cwd, files) {
  const result = new Map();
  for (const line of perBatch(cwd, ['ls-files', '-s', '-z'], files, 'ls-files')) {
    const m = /^\d+ ([0-9a-f]+) 0\t(.*)$/s.exec(line);
    if (m) result.set(m[2], m[1]);
  }
  return result;
}

// a blob's text, or a file's text at HEAD; '' when there is none
export const readBlob = (cwd, rev) => { const r = git(cwd, ['cat-file', 'blob', rev]); return r.status === 0 ? r.stdout : ''; };

// git without an encoding, so content stays a Buffer on its way to disk
const gitBytes = (cwd, args, input) => spawnSync('git', args, { cwd, input, maxBuffer: 1 << 30 });
// A blob's bytes; null when git cannot give them.
// With rootPath (the path from the repository root), the checkout filters for that path apply (line endings, LFS), as for a tree blob;
// without it, the bytes are as stored, as for a blob of raw file content (hashFiles).
export function readBlobBytes(cwd, blob, rootPath) {
  const r = gitBytes(cwd, ['cat-file', ...(rootPath == null ? ['blob'] : ['--filters', `--path=${rootPath}`]), blob]);
  return r.status === 0 ? r.stdout : null;
}
// the blob id of these bytes as hashFiles gives it (no filters), without writing the object
export function hashBytes(cwd, bytes) {
  const r = gitBytes(cwd, ['hash-object', '--no-filters', '--stdin'], bytes);
  if (r.status !== 0) throw new Error(`git hash-object failed: ${r.stderr.toString().split('\n')[0]}`);
  return r.stdout.toString().trim();
}
// the ids git's object store does not have
export function missingObjects(cwd, ids) {
  if (!ids.length) return new Set();
  const r = git(cwd, ['cat-file', '--batch-check'], `${ids.join('\n')}\n`);
  if (r.status !== 0) throw new Error(`git cat-file failed: ${r.stderr.split('\n')[0]}`);
  return new Set(r.stdout.split('\n').filter((l) => l.endsWith(' missing')).map((l) => l.slice(0, -' missing'.length)));
}
// the path of cwd from the repository root, with a trailing slash ('' at the root); git reads --path from the root
export function showPrefix(cwd) {
  const r = git(cwd, ['rev-parse', '--show-prefix']);
  if (r.status !== 0) throw new Error(`git rev-parse failed: ${r.stderr.split('\n')[0]}`);
  return r.stdout.trim();
}

const parsers = {
  eslint: (data, cwd, base) => data.flatMap((r) => r.messages.map((m) => ({
    file: relFile(cwd, r.filePath, base), line: m.line, ruleId: m.ruleId ?? 'eslint',
    message: m.message, severity: m.severity === 2 ? 'error' : 'warning',
  }))),
  'ast-grep': (data, cwd, base) => data.map((m) => ({
    file: relFile(cwd, m.file, base), line: m.range.start.line + 1, ruleId: m.ruleId,
    message: m.message, severity: m.severity === 'error' ? 'error' : 'warning',
  })),
  ruff: (data, cwd, base) => data.map((m) => ({
    file: relFile(cwd, m.filename, base), line: m.location.row, ruleId: m.code,
    message: m.message, severity: 'error',
  })),
  // code is "plugin(rule)": eslint(no-console), local(gen-x); a finding without a label has no line
  oxlint: (data, cwd, base) => data.diagnostics.map((d) => ({
    file: relFile(cwd, d.filename, base), line: d.labels?.[0]?.span?.line ?? 0,
    ruleId: String(d.code ?? 'oxlint').replace(/^(.+?)\((.+)\)$/, '$1/$2'),
    message: d.message, severity: d.severity === 'error' ? 'error' : 'warning',
  })),
  // SARIF 2.1 (detekt and others): a path is a file:// URI or relative to the folder the linter ran in.
  // Every result blocks except level note or none: detekt fails the build on any issue, and leaves level out in 2.x.
  sarif: (data, cwd, base) => (data.runs ?? []).flatMap((run) => (run.results ?? []).map((r) => {
    const loc = r.locations?.[0]?.physicalLocation;
    const uri = loc?.artifactLocation?.uri ?? '';
    return {
      file: relFile(cwd, uri.startsWith('file:') ? fileURLToPath(uri) : decodeURIComponent(uri), base), line: loc?.region?.startLine ?? 0,
      ruleId: r.ruleId ?? run.tool?.driver?.name ?? 'sarif', message: r.message?.text ?? '', severity: ['note', 'none'].includes(r.level) ? 'warning' : 'error',
    };
  })),
  'dependency-cruiser': (data, cwd, base) => arch.parseDependencyCruiser(data).map((f) => ({ ...f, file: relFile(cwd, f.file, base) })),
  [psa.FORMAT]: (data, cwd, base) => psa.findings(data).map((f) => ({ ...f, file: relFile(cwd, f.file, base) })),
};

// base: the folder the linter ran in, when it is not the project root
export function parseLinterOutput(format, stdout, cwd, base = cwd) {
  // text formats: no JSON to parse; their paths are suffixes (a/b.py, com/acme/Foo.java) that lintTurn matches against edited files
  if (format === 'import-linter') return arch.parseImportLinter(stdout);
  if (format === 'junit') return arch.parseJunit(stdout);
  // oxlint prints "No files found to lint..." before its JSON when every file is ignored
  const text = format === 'oxlint' ? stdout.slice(Math.max(0, stdout.indexOf('{'))) : stdout;
  let data;
  try { data = JSON.parse(text); } catch {
    // the linter's own reason, such as a config it cannot parse, instead of a JSON syntax error
    throw new Error(stdout.split('\n').map((l) => l.trim()).find(Boolean) ?? 'no output');
  }
  return parsers[format](data, cwd, base);
}

export function onChangedLines(findings, changed) {
  if (!changed) return [];
  return findings.filter((f) => {
    if (f.severity !== 'error') return false;
    const ranges = changed.get(f.file);
    if (ranges === 'all') return true;
    // line 0 is about the whole file (a rule that crashed on it), so it counts once the file changed
    return !!ranges && (f.line === 0 || ranges.some(([a, b]) => f.line >= a && f.line <= b));
  });
}

// one time budget per hook run, shared by all its linters, so several linters cannot add up past the hook's own timeout
export const BUDGET_MS = { edit: 10000, turn: 60000 };
// the end-of-turn hook timeout install writes for every harness: the linters (BUDGET_MS.turn), then the related tests
export const TURN_TIMEOUT_SEC = 240;
// the most the end-of-turn test run may take: the hook timeout less the lint budget and 20 s for git, re-runs and the harness
export const TEST_BUDGET_MAX_SEC = TURN_TIMEOUT_SEC - BUDGET_MS.turn / 1000 - 20;

// the files (relative to cwd) that exist in the commit base; one git call
export function existedAt(cwd, base, files) {
  if (!files.length) return [];
  const r = git(cwd, ['cat-file', '--batch-check'], files.map((f) => `${base}:./${f}\n`).join(''));
  // git failed: take them all as there, so the tests run the whole suite (the safe side)
  if (r.status !== 0) return files;
  const lines = r.stdout.split('\n');
  return files.filter((f, i) => lines[i] !== undefined && !lines[i].endsWith(' missing'));
}

export function runLinters(cwd, linters, files, budget = BUDGET_MS.edit) {
  const findings = [];
  const notes = [];
  // findings of project-scope linters, with the extensions that make an edited file theirs
  const project = [];
  const deadline = Date.now() + budget;
  for (const l of linters) {
    // a linter with a cwd (one package of a monorepo) runs there, on its own files only, named relative to it
    const base = l.cwd ? path.join(cwd, l.cwd) : cwd;
    const inside = (f) => { const r = path.relative(base, path.join(cwd, f)); return !r.startsWith('..') && !path.isAbsolute(r); };
    // exclude: project-relative globs this linter skips, such as a module another entry covers with its own config
    const mine = files.filter((f) => !isSecretFile(f) && l.extensions.includes(path.extname(f)) && (!l.cwd || inside(f)) && !(l.exclude ?? []).some((p) => matchesPattern(f, p)));
    if (!mine.length) continue;
    const timeout = deadline - Date.now();
    if (timeout <= 0) { notes.push(`codemyrules: ${l.name} skipped: time budget ${budget / 1000}s used up`); continue; }
    const isProject = l.scope === 'project';
    const args = l.cwd ? mine.map((f) => path.relative(base, path.join(cwd, f))) : mine;
    // {files-joined}: one argument, joined with the path separator (detekt 2); {files-comma}: joined with commas (detekt 1);
    // {report}: a fresh file the linter writes its report to, read instead of stdout (detekt writes SARIF only to a file)
    const report = l.command.some((a) => a.includes('{report}')) ? path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codemyrules-')), 'report') : null;
    const command = l.command.flatMap((a) => (a === '{files}' ? args
      : a === '{files-joined}' ? [args.join(path.delimiter)]
        : a === '{files-comma}' ? [args.join(',')]
          : [report ? a.replaceAll('{report}', report) : a]));
    const started = Date.now();
    // SIGKILL: a linter that ignores SIGTERM would otherwise keep the hook waiting
    // lint-imports prints through rich, which wraps at 80 columns when stdout is no terminal: a wide one keeps each edge on one line
    const env = l.format === 'import-linter' ? { ...process.env, COLUMNS: '10000' } : undefined;
    const r = spawnSync(command[0], command.slice(1), { cwd: base, encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL', ...(env && { env }) });
    try {
      if (r.error?.code === 'ETIMEDOUT') throw new Error(`timed out (time budget ${budget / 1000}s)`);
      if (r.error) throw r.error;
      let found;
      if (l.format === 'junit') {
        // a test command exits non-zero when tests fail; its findings are in the report files it wrote during this run
        const reports = arch.globFiles(base, l.report ?? '');
        if (!reports.length) { notes.push(`codemyrules: ${l.name}: no file matches the report "${l.report}"; check the path in loop.json`); project.push({ extensions: l.extensions, findings: [] }); continue; }
        // 2 s of slack: some file systems store coarse times
        found = reports.filter((f) => fs.statSync(f).mtimeMs >= started - 2000)
          .flatMap((f) => arch.parseJunit(fs.readFileSync(f, 'utf8')))
          // an absolute path outside a source set, made relative to the project when it is inside; both sides resolved,
          // since a report can name the project by another form of its path (Windows 8.3 `RUNNER~1`, macOS `/var`)
          .map((f) => {
            if (!path.isAbsolute(f.file)) return f;
            const rel = relFile(cwd, f.file);
            return rel.startsWith('..') || path.isAbsolute(rel) ? f : { ...f, file: rel };
          });
      } else if (report) {
        let text;
        try { text = fs.readFileSync(report, 'utf8'); } catch { throw new Error(`exit code ${r.status}, no report written`); }
        found = parseLinterOutput(l.format, text, cwd, base);
      } else found = parseLinterOutput(l.format, r.stdout, cwd, base);
      // a project-scope run that failed and found nothing (a build error, a missing config) is not a clean run
      if (arch.PROJECT_FORMATS.includes(l.format) && !found.length && r.status !== 0) throw new Error(`exit code ${r.status}`);
      (isProject ? project.push({ extensions: l.extensions, findings: found }) : findings.push(...found));
    } catch (e) {
      // the JVM prints WARNING lines (deprecated Unsafe, native access) before the real error
      const reason = (r.error ? '' : (r.stderr || '').split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('WARNING:'))) || e.message.split('\n')[0];
      notes.push(`codemyrules: ${l.name} failed: ${reason}`);
    } finally {
      if (report) fs.rmSync(path.dirname(report), { recursive: true, force: true });
    }
  }
  // present only when a project-scope linter ran
  return project.length ? { findings, notes, project } : { findings, notes };
}

// a finding is one line of at most this many characters: 20 findings with a long diagnostic each would flood the agent's context
const MESSAGE_MAX = 1000;
const oneLine = (message) => {
  const line = String(message ?? '').trim().split('\n')[0];
  return line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX)}…` : line;
};

export function formatFindings(findings, limit = 20) {
  if (!findings.length) return '';
  const out = findings.slice(0, limit).map((f) => `${f.file}:${f.line} ${f.ruleId} ${oneLine(f.message)}`);
  if (findings.length > limit) out.push(`…and ${findings.length - limit} more`);
  out.push(FOOTER);
  return out.join('\n');
}

export function logFindings(cwd, findings, event) {
  logRows(cwd, findings.map((f) => ({ event, ruleId: f.ruleId, file: f.file, line: f.line })));
}

// one row per object, all with the same timestamp; never throws (the log is for the report, not the loop)
export function logRows(cwd, rows) {
  if (!rows.length) return;
  try {
    const dir = path.join(cwd, CONFIG_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString();
    fs.appendFileSync(path.join(dir, LOG_FILE), rows.map((r) => JSON.stringify({ ts, ...r })).join('\n') + '\n');
  } catch (e) {
    console.log(`codemyrules: could not write ${LOG_FILE} (${e.message.split('\n')[0]})`);
  }
}

// the project-relative paths edited in this session's current turn, one per line
export const turnFile = (cwd, sessionId) =>
  path.join(cwd, CONFIG_DIR, `turn-${String(sessionId || 'default').replace(/[^\w-]/g, '_')}.txt`);
// next to the turn file: the commit HEAD was at when the turn's first edit was recorded (.base),
// and the mark that the end-of-turn check sent this turn back (.retry)
export const turnBaseFile = (cwd, sessionId) => turnFile(cwd, sessionId).replace(/\.txt$/, '.base');
export const turnRetryFile = (cwd, sessionId) => turnFile(cwd, sessionId).replace(/\.txt$/, '.retry');

export function readLoopConfig(cwd) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(path.join(cwd, CONFIG_DIR, CONFIG_FILE), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    linters: list(raw?.linters).filter((l) => Array.isArray(l?.command) && Array.isArray(l.extensions) && (l.cwd === undefined || typeof l.cwd === 'string')
      && (l.exclude === undefined || (Array.isArray(l.exclude) && l.exclude.every((p) => typeof p === 'string')))),
    protect: list(raw?.protect).filter((p) => typeof p === 'string'),
    weeklySummary: raw?.weeklySummary !== false,
    tests: list(raw?.tests).filter((e) => e && typeof e === 'object' && ['vitest', 'jest'].includes(e.runner) && typeof e.cwd === 'string' && e.cwd
      && !path.isAbsolute(e.cwd) && !/^\.\.(?:[\\/]|$)/.test(path.normalize(e.cwd))
      && (e.args === undefined || (Array.isArray(e.args) && e.args.every((a) => typeof a === 'string')))
      && (e.budgetSec === undefined || (typeof e.budgetSec === 'number' && e.budgetSec > 0))),
  };
}

// true when this module is the script node was started with; compared resolved, because a symlinked path
// (macOS /var, a symlinked project dir) gives a different argv[1] and the script would silently do nothing
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(metaUrl)); } catch { return false; }
}

// `--opt=value` as two arguments, so `--config=x` and `--config x` parse the same
export function splitOptions(args) {
  return args.flatMap((a) => (/^--[a-z-]+=/.test(a) ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a]));
}

export async function readHookInput() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data.trim() ? JSON.parse(data) : {};
}

export function matchesPattern(p, pattern) {
  const re = pattern.split(/(\*\*\/|\*\*|\*)/).map((t) => {
    if (t === '**/') return '(?:.*/)?';
    if (t === '**') return '.*';
    if (t === '*') return '[^/]*';
    return t.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${re}$`).test(p);
}
