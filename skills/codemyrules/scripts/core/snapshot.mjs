// Harness-neutral before/after check for tools whose file changes are not known in advance (shell commands, notebooks).
// takeSnapshot stores every dirty file, plus the codemyrules setup, in git's object store;
// checkChanges finds every file changed since then and checks each one like an edit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { contentReason, logAsk, protectReason } from './checks.mjs';
import { CONFIG_DIR, HARNESS_FILES, cleanHashes, committedFiles, dirtyFiles, hashFiles, headCommit, indexEntries, isSecretFile, matchesPattern, readBlob, readLoopConfig, statKey, treeEntries } from './lib.mjs';
import { batchStep, lintFast, recordEdited } from './loop.mjs';
import { projectKey, stateDir, writeRecord } from './undo.mjs';

// Snapshots live in the work tree's git folder (stateDir), so a command that deletes the setup folder
// (`rm -rf .claude`, `git clean -fdx`) does not delete the snapshot and leave nothing to check against.
const snapshotPath = (cwd, id) => {
  const dir = stateDir(cwd);
  return dir && path.join(dir, `shell-${projectKey(cwd)}-${String(id || 'default').replace(/[^\w-]/g, '_')}.json`);
};
const firstLine = (e) => e.message.split('\n')[0];
const skipped = (e) => `codemyrules: shell guard skipped (${firstLine(e)})`;
// hook state (turn files, snapshots, the failure log) changes on every run and is not the agent's change
const ours = (f) => f.startsWith(`${CONFIG_DIR}/`);

// The setup itself is git-excluded, so dirtyFiles never lists it: always snapshot it.
// That is the harness files (Claude Code settings, pi extension, opencode plugin, Copilot hooks), loop.json, the pinned package the hooks run (pin.json and pkg/),
// plus scripts copied by versions before the npm package (top level and core/).
// Not recursive: a project may keep its linters' own node_modules in this folder, thousands of files to hash per command.
const PKG_SCRIPTS = 'pkg/skills/codemyrules/scripts';
function setupFiles(cwd) {
  const dir = path.join(cwd, CONFIG_DIR);
  const scripts = (sub) => {
    try { return fs.readdirSync(path.join(dir, sub)).filter((f) => f.endsWith('.mjs') || f.endsWith('.json')).map((f) => path.posix.join(sub, f)); } catch { return []; }
  };
  const pinned = ['pin.json', 'pkg/package.json', ...scripts(PKG_SCRIPTS), ...scripts(`${PKG_SCRIPTS}/core`)];
  return [...HARNESS_FILES, `${CONFIG_DIR}/loop.json`, ...[...pinned, ...scripts('core')].map((f) => `${CONFIG_DIR}/${f}`),
    ...scripts('.').filter((f) => f.endsWith('.mjs') || f === 'secret-patterns.json').map((f) => `${CONFIG_DIR}/${path.posix.normalize(f)}`)];
}

// A snapshot whose tool never finished (the user denied it, the session crashed) and a turn that never
// reached its end-of-turn check leave their file behind; a day old is long past any real tool call or turn.
// Undo records are kept for a day too (KEEP_MS), and a .tmp file is a write that never got to its rename.
// The background test batch's state, result, lock, .tmp and .taken files go the same way.
const STALE_MS = 24 * 3600 * 1000;
function sweep(cwd) {
  for (const dir of [path.join(cwd, CONFIG_DIR), stateDir(cwd)].filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names.filter((f) => /^(?:shell-.*\.json|undo-.*\.json(?:\.tmp)?|turn-.*\.(?:txt|base|retry)|test-(?:batch|run)-.*\.json(?:\..+)?)$/.test(f))) {
      const p = path.join(dir, n);
      try { if (Date.now() - fs.statSync(p).mtimeMs > STALE_MS) fs.rmSync(p, { force: true }); } catch { /* gone already */ }
    }
  }
}

// Protected files that git ignores never show up as dirty, so they are always snapshotted, like the setup.
// ponytail: literal paths and globs in the last path part only (`rules/*.js`); an ignored file matched only by
// a `**` pattern stays invisible to the shell guard (the edit guard still sees it). Expand `**` if that matters.
function protectedFiles(cwd) {
  let protect;
  try { protect = readLoopConfig(cwd).protect; } catch { return []; }
  return protect.flatMap((p) => {
    const dir = path.posix.dirname(p);
    if (/[*?]/.test(dir)) return [];
    if (!/[*?]/.test(path.posix.basename(p))) return [p];
    try { return fs.readdirSync(path.join(cwd, dir)).map((n) => path.posix.join(dir, n)).filter((f) => matchesPattern(f, p)); } catch { return []; }
  // a pattern over the setup folder would add the hooks' own state (hash-cache.json, the log), which every command rewrites;
  // the setup files themselves are always snapshotted through setupFiles
  }).filter((f) => !isSecretFile(f) && !ours(f));
}

// Hashes of dirty files from the previous command, so an unchanged file is not read again.
// Entries older than a day are not trusted: git prunes unreferenced objects after about two weeks.
const cachePath = (cwd) => path.join(cwd, CONFIG_DIR, 'hash-cache.json');
const CACHE_MS = 24 * 3600 * 1000;
// an entry of a snapshot: { h: blob id or null, k: stat key }; snapshots from before the cache held the bare id
const entry = (v) => (v && typeof v === 'object' ? v : { h: v ?? null });

// the file's type flags for an undo record: x for a regular file with an executable bit (POSIX), l for a symbolic link
function flags(cwd, f) {
  const st = fs.lstatSync(path.join(cwd, f), { throwIfNoEntry: false });
  if (!st) return {};
  if (st.isSymbolicLink()) return { l: true };
  return st.isFile() && process.platform !== 'win32' && st.mode & 0o111 ? { x: true } : {};
}

// before the tool runs; returns notes (empty when fine)
// meta: { command, session } for the undo record; the record's id is 6 hex characters of the id and the time
export function takeSnapshot(cwd, id, meta = {}) {
  sweep(cwd);
  try {
    const dirty = dirtyFiles(cwd);
    if (!dirty) return [];
    const file = snapshotPath(cwd, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const files = [...new Set([...[...dirty].filter((f) => !ours(f)), ...setupFiles(cwd), ...protectedFiles(cwd)])];
    let cache = {};
    try { cache = JSON.parse(fs.readFileSync(cachePath(cwd), 'utf8')); } catch { /* first command, or unreadable: hash everything */ }
    const now = Date.now();
    const entries = {};
    const toHash = [];
    for (const f of files) {
      const k = statKey(cwd, f);
      const c = cache[f];
      if (!k) entries[f] = { h: null, k: null };
      else if (c?.k === k && c.h && now - c.t < CACHE_MS) entries[f] = c;
      else { entries[f] = { k, t: now }; toHash.push(f); }
    }
    // -w keeps the content in git's object store, so checkChanges can diff against it
    for (const [f, h] of hashFiles(cwd, toHash, true)) entries[f].h = h;
    const time = Date.now();
    const recordId = crypto.createHash('sha1').update(`${id}\0${time}`).digest('hex').slice(0, 6);
    const command = String(meta.command ?? '').split(/\r?\n/)[0].slice(0, 200);
    // flags go on copies: cache hits are the cache's own objects
    const recorded = Object.fromEntries(Object.entries(entries).map(([f, e]) => [f, { ...e, ...flags(cwd, f) }]));
    // head: a commit inside the command makes its changes clean again, so they are found by comparing commits
    fs.writeFileSync(file, JSON.stringify({ id: recordId, time: new Date(time).toISOString(), command, session: meta.session ?? null, head: headCommit(cwd), files: recorded }));
    fs.mkdirSync(path.join(cwd, CONFIG_DIR), { recursive: true });
    fs.writeFileSync(cachePath(cwd), JSON.stringify(Object.fromEntries(Object.entries(entries).filter(([, e]) => e.h))));
    return [];
  } catch (e) { return [skipped(e)]; }
}

// A command part that starts the codemyrules installer: `codemyrules install`, `npx codemyrules@x uninstall`, `node …/install.mjs`.
// Only a part's first word counts, so a mention in a comment or an argument is not the installer.
// An install.mjs counts only outside the project (the skill's own copy) or as the pinned copy: any script in the
// project can be named install.mjs, and the agent can write one. PATH= in front could run another `codemyrules`.
const INSTALLER = /^(?:(?!PATH=)\w+=\S*\s+)*(?:(?:npx\s+(?:-y\s+)?)?codemyrules(?:@\S+)?(?:\.cmd)?\s+(?:un)?install\b|node\s+"?([^"\s]*install\.mjs)"?(?:\s|$))/;
export function runsInstaller(command, cwd) {
  const trusted = (script) => {
    if (!script) return true; // the `codemyrules` command
    // the shell expands ~ before node sees it
    const abs = path.resolve(cwd, script.replace(/^~(?=[/\\])/, os.homedir()));
    const rel = path.relative(cwd, abs);
    const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    return outside || abs === path.join(cwd, CONFIG_DIR, 'pkg', 'skills', 'codemyrules', 'scripts', 'install.mjs');
  };
  return String(command ?? '').split(/;|&&|\|\||\||\n/).some((part) => {
    const m = INSTALLER.exec(part.trim());
    return !!m && trusted(m[1]);
  });
}
const isSetup = (f) => HARNESS_FILES.includes(f) || ours(f);

// The undo record of a command: for each changed file its content before and after, as git blob ids.
// snap: the parsed snapshot; changed: the changed files; current: raw hashes of the moved files; committed: files of the commits the command made.
// Returns { record, discarded } or null when no file content changed.
function undoRecord(cwd, snap, { changed, current, committed, headAfter, installer }) {
  const before = snap.files;
  const headBefore = snap.head ?? null;
  const moved = headBefore !== headAfter;
  const isDir = (f) => fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isDirectory();
  const candidates = changed.filter((f) => !isSecretFile(f) && !isDir(f));
  // without the tree from before, a path the snapshot does not hold could not be told apart as tracked or new
  const treeBefore = headBefore ? treeEntries(cwd, headBefore, candidates) : new Map();
  const paths = candidates.filter((f) => treeBefore.get(f)?.mode !== '160000');
  const rest = hashFiles(cwd, paths.filter((f) => !current.has(f)));
  const state = paths.map((f) => {
    const after = current.has(f) ? current.get(f) : rest.get(f);
    const tree = treeBefore.get(f);
    const e = f in before ? entry(before[f]) : null;
    const was = e ? (e.h ?? null) : tree ? 'head' : null;
    // uncommitted before: the snapshot's raw blob is not the one in the tree (under line-ending conversion a clean file may count too)
    return { f, after, tree, e, was, dirtyBefore: was !== null && was !== 'head' && tree?.blob !== was };
  });
  // Tree and index blobs hold the content after git's clean filters (line endings, LFS), so the current file is
  // compared with them by its filtered hash: one call for the files that exist and were at HEAD or uncommitted before.
  const clean = cleanHashes(cwd, state.filter((s) => s.after !== null && (s.was === 'head' || s.dirtyBefore)).map((s) => s.f));
  const files = {};
  const uncommitted = [];
  for (const { f, after, tree, e, was, dirtyBefore } of state) {
    if (was === after || (was === 'head' && clean.get(f) === tree.blob) || (was === null && after === null)) continue;
    if (e?.l || tree?.mode === '120000' || fs.lstatSync(path.join(cwd, f), { throwIfNoEntry: false })?.isSymbolicLink()) {
      files[f] = { link: true };
      continue;
    }
    files[f] = { before: was, after };
    if (e?.x || (was === 'head' && tree.mode === '100755')) files[f].x = true;
    if (dirtyBefore) uncommitted.push(f);
    else if (moved && committed.has(f)) files[f].withHead = true;
  }
  if (!Object.keys(files).length) return null;

  // Discarded: work that was not committed before and that git can no longer give back.
  // It is gone, or it now equals what git holds (HEAD or the staging area), the trace of a checkout, reset, stash or restore.
  // Setup files the installer changed are the user's own install, not lost work.
  const candidatesForDiscard = uncommitted.filter((f) => !(installer && isSetup(f)));
  const existing = candidatesForDiscard.filter((f) => files[f].after !== null);
  let headNow = new Map();
  let index = new Map();
  if (existing.length) {
    headNow = !moved ? treeBefore : headAfter ? treeEntries(cwd, headAfter, existing) : new Map();
    index = indexEntries(cwd, existing);
  }
  const discarded = candidatesForDiscard.filter((f) => files[f].after === null
    || (clean.get(f) != null && (clean.get(f) === headNow.get(f)?.blob || clean.get(f) === index.get(f))));
  for (const f of discarded) files[f].discarded = true;
  return {
    record: { v: 1, id: snap.id, time: snap.time, session: snap.session ?? null, command: snap.command ?? '', headBefore, headAfter, files },
    discarded,
  };
}

// after the tool runs; null without a snapshot, else { reasons, discardReasons, notes, installed, findings, undo, testContext }.
// testContext: failures of a finished background test run, for the agent as context (never a block), or null.
// The changed files are recorded for the end-of-turn check and get the fast linters now, like an Edit would.
// command: the shell command; when it runs the codemyrules installer, its changes to the setup are listed in `installed`
// for the user instead of sending the agent back, and every other changed file is still checked.
// undo: { id, discarded, headMoved: { from, to } | null } when an undo record was kept, else null.
export function checkChanges(cwd, id, sessionId, command) {
  const file = snapshotPath(cwd, id);
  let snap;
  try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  // the snapshot stays only when its undo record could not be written: it still holds the content from before
  let keep = false;
  const drop = () => { if (!keep) try { fs.rmSync(file, { force: true }); } catch { /* the sweep gets it */ } };
  const { head = null, files: before } = snap ?? {};
  if (!before) { drop(); return null; }

  const reasons = [];
  const discardReasons = [];
  const notes = [];
  const installed = [];
  let findings = [];
  let testContext = null;
  let undo = null;
  let settled = false;
  const installer = runsInstaller(command, cwd);
  try {
    const now = dirtyFiles(cwd) ?? new Set();
    const known = Object.keys(before);
    // only a file whose size or times moved can have new content; hash just those
    const moved = known.filter((f) => { const e = entry(before[f]); return e.k === undefined || statKey(cwd, f) !== e.k; });
    const current = hashFiles(cwd, moved);
    const setup = new Set(setupFiles(cwd));
    // a file dirty before changed when its content did; a file clean before changed when it is dirty now
    const changed = [...moved.filter((f) => current.get(f) !== entry(before[f]).h), ...[...now].filter((f) => !(f in before) && !ours(f))];
    // a commit inside the command: its files are clean now, but changed since the snapshot
    const headNow = headCommit(cwd);
    const committed = new Set(head && headNow && headNow !== head ? committedFiles(cwd, head, headNow) : []);
    const seen = new Set(changed);
    for (const f of committed) if (!seen.has(f) && !(f in before) && !ours(f)) changed.push(f);

    // the undo record, before anything else looks at the changes; a snapshot from an older version has no id and gives none
    try {
      const kept = snap.id ? undoRecord(cwd, snap, { changed, current, committed, headAfter: headNow, installer }) : null;
      if (kept) {
        writeRecord(cwd, kept.record);
        undo = { id: snap.id, discarded: kept.discarded, headMoved: head !== headNow ? { from: head, to: headNow } : null };
      }
    } catch (e) {
      keep = true;
      notes.push(`codemyrules: could not keep an undo record (${firstLine(e)})`);
    }
    settled = true;
    drop();

    // a command that rewrites loop.json and edits a file in one go is judged by the protect list from before it too
    const loop = `${CONFIG_DIR}/loop.json`;
    let wasProtected = [];
    try { wasProtected = entry(before[loop]).h ? JSON.parse(readBlob(cwd, entry(before[loop]).h)).protect ?? [] : []; } catch { /* unreadable before: the current list decides */ }
    if (!Array.isArray(wasProtected)) wasProtected = [];
    // the end of the turn gets the deleted files too (they make the test run take the whole suite); the linters only the rest
    const turn = changed.filter((f) => !setup.has(f) && !ours(f));
    const code = turn.filter((f) => fs.existsSync(path.join(cwd, f)));
    try { recordEdited(cwd, sessionId, turn); } catch (e) {
      notes.push(`codemyrules: could not record the changed files (${firstLine(e)})`);
    }
    testContext = batchStep(cwd, sessionId, code, notes);
    const lint = lintFast(cwd, sessionId, code);
    notes.push(...lint.info, ...lint.notes);
    findings = lint.findings;
    for (const f of changed) {
      if (installer && isSetup(f)) { installed.push(f); continue; }
      const old = () => (f in before ? (entry(before[f]).h ? readBlob(cwd, entry(before[f]).h) : '') : readBlob(cwd, `${head ?? 'HEAD'}:./${f}`));
      const cur = () => { try { return fs.readFileSync(path.join(cwd, f), 'utf8'); } catch { return ''; } };
      const reason = protectReason(cwd, f, wasProtected.filter((p) => typeof p === 'string')) ?? contentReason(f, old, cur);
      if (reason) {
        const text = reason.replace(/^this edit/, 'this command');
        reasons.push(text);
        if (undo?.discarded.includes(f)) discardReasons.push(text);
      }
    }
  } catch (e) {
    notes.push(skipped(e));
    // failed before the undo record was kept: the snapshot stays, so restore can still find it as an unfinished one
    if (!settled) keep = true;
    drop();
  }
  logAsk(cwd, reasons, 'shell');
  return { reasons, discardReasons, notes, installed, findings, undo, testContext };
}

// the user-facing line for setup files the installer changed
// the pinned copy counts as one entry, not one per file
export const installerNotice = (files) => `codemyrules: the codemyrules installer changed ${[...new Set(files.map((f) => (f.startsWith(`${CONFIG_DIR}/pkg/`) ? `${CONFIG_DIR}/pkg/` : f)))].join(', ')}.`;

// what to tell the agent and the user; what: "command" or "notebook edit", tool: the harness's tool name
// discardReasons: the reasons whose file had uncommitted work the command discarded; undoing those would not help,
// so the agent is told to leave them alone and the user to restore them
export function changeBlock(what, tool, reasons, discardReasons = []) {
  const bullets = (rs) => rs.map((r) => `- ${r}`).join('\n');
  const undo = reasons.filter((r) => !discardReasons.includes(r));
  const toAgent = [];
  const toUser = [];
  if (undo.length) {
    toAgent.push(`codemyrules: the last ${what} made changes only the user can approve:\n${bullets(undo)}\nUndo them now. If you think they are needed, ask the user and show the change and why.`);
    toUser.push(`codemyrules: the agent was told to undo changes made through ${tool}:\n${bullets(undo)}`);
  }
  if (discardReasons.length) {
    toAgent.push(`codemyrules: the last ${what} discarded uncommitted changes only the user can approve:\n${bullets(discardReasons)}\nDo not change these files again. Tell the user, who can restore them.`);
    toUser.push(`codemyrules: the agent was told to leave alone the files whose uncommitted changes ${tool} discarded:\n${bullets(discardReasons)}`);
  }
  return { toAgent: toAgent.join('\n'), toUser: toUser.join('\n') };
}
