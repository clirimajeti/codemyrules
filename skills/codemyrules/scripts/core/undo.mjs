// Undo records: what a shell command changed, kept 24 hours so the user can get the content back.
// A record is undo-<project>-<epoch ms>-<id>.json in the work tree's git folder, next to the snapshots.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG_DIR, cleanHashes, gitDir, hashBytes, hashFiles, headCommit, indexEntries, isSecretFile, missingObjects, readBlobBytes, showPrefix, statKey, treeEntries } from './lib.mjs';

// Hook state lives in the work tree's git folder, not the setup folder: a command that deletes the setup folder
// (`rm -rf .claude`, `git clean -fdx`) would otherwise delete it too.
export const stateDir = (cwd) => { const g = gitDir(cwd); return g && path.join(g, 'codemyrules'); };
// monorepo projects share one git folder, so file names hold a hash of the project folder
export const projectKey = (cwd) => crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 8);
export const KEEP_MS = 24 * 3600 * 1000;

// writes the record through a .tmp file and a rename, so a reader never sees half a record; returns its path
export function writeRecord(cwd, record) {
  const dir = stateDir(cwd);
  if (!dir) throw new Error('not in a git repository');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `undo-${projectKey(cwd)}-${Date.parse(record.time)}-${record.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(record));
  fs.renameSync(`${file}.tmp`, file);
  return file;
}

// this project's records not older than KEEP_MS, newest first, each with its path in `file`; unreadable ones are left out
export function readRecords(cwd) {
  const dir = stateDir(cwd);
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const re = new RegExp(`^undo-${projectKey(cwd)}-(\\d+)-[0-9a-f]{6}\\.json$`);
  const now = Date.now();
  return names.map((n) => ({ n, m: re.exec(n) }))
    .filter(({ m }) => m && now - Number(m[1]) <= KEEP_MS)
    .sort((a, b) => Number(b.m[1]) - Number(a.m[1]))
    .flatMap(({ n }) => {
      const file = path.join(dir, n);
      try { return [{ ...JSON.parse(fs.readFileSync(file, 'utf8')), file }]; } catch { return []; }
    });
}

// the one line for the user (or, with viaAgent, for the agent to pass on) when a command discarded uncommitted work
export function undoNotice(undo, viaAgent = false) {
  const names = [...new Set(undo.discarded.map((f) => (f.startsWith(`${CONFIG_DIR}/pkg/`) ? `${CONFIG_DIR}/pkg/` : f)))];
  const n = names.length;
  const shown = names.slice(0, 3).join(', ') + (n > 3 ? `, and ${n - 3} more` : '');
  const cmd = `codemyrules restore . ${undo.id} --discarded --apply (without --apply it only shows what it would do)`;
  const head = `codemyrules: the last command discarded uncommitted changes in ${n} file${n === 1 ? '' : 's'}: ${shown}.`;
  const moved = undo.headMoved ? ` HEAD also moved (${undo.headMoved.from.slice(0, 7)} to ${undo.headMoved.to.slice(0, 7)}); git reflog shows how to move it back.` : '';
  return viaAgent
    ? `${head} Tell the user they can get them back with: ${cmd}. Do not run it yourself.${moved}`
    : `${head} To get them back: ${cmd}.${moved}`;
}

// A snapshot whose after-hook did not run (the hook failed, the session crashed): no undo record was made from it,
// but it still holds the content from before the command. This project's shell-*.json snapshots that have an id,
// are not older than KEEP_MS and hold a file that is gone or has another stat key now, newest first, each with its
// path in `file` and `unfinished: true`. A snapshot whose files did not move (for example a denied command, or the
// command that runs restore) is left out until one of its files changes.
export function readUnfinished(cwd) {
  const dir = stateDir(cwd);
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const prefix = `shell-${projectKey(cwd)}-`;
  const now = Date.now();
  const moved = (f, e) => { try { return statKey(cwd, f) !== (e.k ?? null); } catch { return false; } };
  return names.filter((n) => n.startsWith(prefix) && n.endsWith('.json')).flatMap((n) => {
    const file = path.join(dir, n);
    let snap;
    try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
    if (!snap || typeof snap.id !== 'string' || !snap.files || typeof snap.files !== 'object') return [];
    if (!(now - Date.parse(snap.time) <= KEEP_MS)) return [];
    if (!Object.entries(snap.files).some(([f, e]) => typeof e?.h === 'string' && moved(f, e))) return [];
    return [{ ...snap, file, unfinished: true }];
  }).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

// the line for the user when unfinished snapshots exist, else null
export function unfinishedNote(cwd) {
  const n = readUnfinished(cwd).length;
  return n ? `codemyrules: ${n} unfinished snapshot${n === 1 ? '' : 's'} from the last 24 hours (a command that was denied, interrupted, or whose after-hook did not run); codemyrules restore . lists ${n === 1 ? 'it' : 'them'}.` : null;
}

// the undo records and the unfinished snapshots, newest first; a snapshot that also has its record is the record
export function readRestorable(cwd) {
  const recs = readRecords(cwd);
  const ids = new Set(recs.map((r) => r.id));
  return [...recs, ...readUnfinished(cwd).filter((s) => !ids.has(s.id))]
    .sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0));
}

// the records and unfinished snapshots whose id starts with prefix
export const findRecords = (cwd, prefix) => readRestorable(cwd).filter((r) => String(r.id).startsWith(prefix));

export const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// a commit id from a record, shortened; a missing or malformed one is shown as HEAD
export const short = (rev) => (OBJECT_ID.test(rev ?? '') ? rev.slice(0, 7) : 'HEAD');
const isLink = (abs) => !!fs.lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink();

// Why restore must not write this path (relative to cwd, which is a realpath), or null when it may.
// A record is a plain file in the git folder, so its paths are not trusted: no absolute path, no `..`, no `.git` part,
// and no symbolic link on the way, also not a dangling one (mkdir would create its target).
const outside = (cwd, p) => { const r = path.relative(cwd, p); return r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r); };
function unsafeReason(cwd, file) {
  const win = process.platform === 'win32';
  const parts = file.split(win ? /[\\/]/ : '/');
  if (!file || path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || (win && file.includes(':'))) return 'not in the project';
  // Windows drops trailing dots and spaces, so `.git.` is `.git` there
  // and its 8.3 short name `GIT~1` (or `GIT~2` and so on) is too
  if (parts.some((p) => p === '..' || p.toLowerCase().replace(/[. ]+$/, '') === '.git' || (win && /^git~\d+$/i.test(p.replace(/[. ]+$/, ''))))) return 'not in the project';
  const abs = path.resolve(cwd, file);
  const rel = path.relative(cwd, abs);
  if (!rel || outside(cwd, abs)) return 'not in the project';
  // each folder from the project down to the first one that does not exist; lstat sees a link, dangling or not
  let p = cwd;
  for (const part of rel.split(path.sep).slice(0, -1)) {
    p = path.join(p, part);
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st) return null;
    if (st.isSymbolicLink()) {
      let to;
      try { to = fs.realpathSync.native(p); } catch {
        try { to = path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch { return 'not in the project'; }
      }
      return outside(cwd, to) ? 'not in the project' : 'path through a symbolic link';
    }
    // a file where a folder should be: the write fails, and nothing is written
    if (!st.isDirectory()) return null;
  }
  return null;
}

// The mode for a file that restore writes at abs (POSIX): the mode of the file it replaces, with the x bits set or
// cleared as the record says (x set where r is set); for a new file, or in place of a link, the default with the umask.
function restoreMode(abs, x) {
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isFile()) return (x ? 0o777 : 0o666) & ~process.umask();
  const mode = st.mode & 0o777;
  return x ? mode | ((mode & 0o444) >> 2) : mode & ~0o111;
}

// What restore would do with each file of the record: restore, delete, unchanged or skip (with why).
// discarded keeps only the discarded files; files keeps only these project-relative paths; force overwrites newer changes.
// A restore item carries blob (what to write), root (the path for the checkout filters, for a tree blob) and x.
export function planRestore(cwd, rec, { discarded = false, files = null, force = false } = {}) {
  if (rec.unfinished) return planUnfinished(cwd, rec, { files, force });
  const want = files && new Set(files);
  const entries = Object.entries(rec.files ?? {}).filter(([f, e]) => e && typeof e === 'object' && (!discarded || e.discarded) && (!want || want.has(f)));
  const headBefore = OBJECT_ID.test(rec.headBefore ?? '') ? rec.headBefore : null;
  const plan = [];
  const open = [];
  for (const [file, e] of entries) {
    const why = e.link || isLink(path.join(cwd, file))
      ? `symbolic link; git checkout ${short(rec.headBefore)} -- ${file} brings it back if git tracked it`
      : unsafeReason(cwd, file) ?? (isSecretFile(file) ? 'credential file' : null)
        // a file that was not there before came with the new HEAD: there is nothing to check out from the old one
        ?? (e.withHead ? (e.before == null ? 'came with HEAD; moving HEAD back removes it' : `changed with HEAD; git checkout ${short(rec.headBefore)} -- ${file}`) : null);
    if (why) plan.push({ file, action: 'skip', why });
    else open.push([file, e]);
  }
  if (!open.length) return plan;

  // the safe files only reach git: raw hashes compare with record blobs, filtered ones with tree and index blobs
  const paths = open.map(([f]) => f);
  const raw = hashFiles(cwd, paths);
  const clean = cleanHashes(cwd, paths.filter((f) => raw.get(f) !== null));
  const fromHead = open.filter(([, e]) => e.before === 'head').map(([f]) => f);
  const treeBefore = headBefore && fromHead.length ? treeEntries(cwd, headBefore, fromHead) : new Map();
  const head = headCommit(cwd);
  const headNow = head ? treeEntries(cwd, head, paths) : new Map();
  const index = indexEntries(cwd, paths);
  const target = (f, e) => (e.before === 'head' ? treeBefore.get(f)?.blob ?? null : e.before);
  const missing = missingObjects(cwd, [...new Set(open.map(([f, e]) => target(f, e)).filter((id) => OBJECT_ID.test(id ?? '')))]);
  const prefix = fromHead.length ? showPrefix(cwd) : '';
  for (const [file, e] of open) {
    const now = raw.get(file);
    const asAfter = now !== null && now === e.after;
    if (e.before == null) {
      if (now === null) plan.push({ file, action: 'unchanged' });
      else if (asAfter || force) plan.push({ file, action: 'delete' });
      else plan.push({ file, action: 'skip', why: 'newer changes' });
      continue;
    }
    const isHead = e.before === 'head';
    const blob = target(file, e);
    const c = clean.get(file);
    if (now !== null && (isHead ? c === blob : now === blob)) { plan.push({ file, action: 'unchanged' }); continue; }
    if (!OBJECT_ID.test(blob ?? '') || missing.has(blob)) { plan.push({ file, action: 'skip', why: 'content gone' }); continue; }
    const held = c != null && (c === headNow.get(file)?.blob || c === index.get(file));
    if (now === null || asAfter || held || force) {
      plan.push({ file, action: 'restore', blob, ...(isHead ? { root: `${prefix}${file}` } : {}), ...(e.x ? { x: true } : {}) });
    } else plan.push({ file, action: 'skip', why: 'newer changes' });
  }
  return plan;
}

// planRestore for an unfinished snapshot: each file with a blob (h, raw bytes) comes back when it is gone now,
// when git holds what is there now (HEAD or the staging area), or with force. A file the command created is not known.
function planUnfinished(cwd, snap, { files, force }) {
  const want = files && new Set(files);
  const plan = [];
  const open = [];
  for (const [file, e] of Object.entries(snap.files ?? {})) {
    if (typeof e?.h !== 'string' || (want && !want.has(file))) continue;
    const why = e.l || isLink(path.join(cwd, file)) ? 'symbolic link'
      : unsafeReason(cwd, file) ?? (isSecretFile(file) ? 'credential file' : null);
    if (why) plan.push({ file, action: 'skip', why });
    else open.push([file, e]);
  }
  if (!open.length) return plan;

  // a file with the stat key of the snapshot is as it was; the others are hashed, raw to compare with h
  const keys = new Map(open.map(([f]) => [f, statKey(cwd, f)]));
  const moved = open.filter(([f, e]) => keys.get(f) !== null && keys.get(f) !== e.k).map(([f]) => f);
  const raw = hashFiles(cwd, moved);
  const other = moved.filter((f) => raw.get(f) !== null && raw.get(f) !== snap.files[f].h);
  // filtered, to compare with tree and index blobs
  const clean = cleanHashes(cwd, other);
  const head = other.length ? headCommit(cwd) : null;
  const headNow = head ? treeEntries(cwd, head, other) : new Map();
  const index = other.length ? indexEntries(cwd, other) : new Map();
  const missing = missingObjects(cwd, [...new Set(open.map(([, e]) => e.h).filter((id) => OBJECT_ID.test(id)))]);
  for (const [file, e] of open) {
    const k = keys.get(file);
    if (k !== null && (k === e.k || raw.get(file) === e.h)) { plan.push({ file, action: 'unchanged' }); continue; }
    if (!OBJECT_ID.test(e.h) || missing.has(e.h)) { plan.push({ file, action: 'skip', why: 'content gone' }); continue; }
    const c = clean.get(file);
    const held = c != null && (c === headNow.get(file)?.blob || c === index.get(file));
    if (k === null || held || force) plan.push({ file, action: 'restore', blob: e.h, ...(e.x ? { x: true } : {}) });
    else plan.push({ file, action: 'skip', why: 'changed since the snapshot' });
  }
  return plan;
}

// An unfinished snapshot is deleted after its restore, when nothing of it is left to restore:
// the plan holds all its files and none was skipped or failed. The restore's own record takes its place.
function finishSnapshot(rec, plan, result) {
  if (!rec.unfinished || !rec.file || result.failed.length || plan.some((p) => p.action === 'skip')) return;
  const planned = new Set(plan.map((p) => p.file));
  if (Object.entries(rec.files ?? {}).some(([f, e]) => typeof e?.h === 'string' && !planned.has(f))) return;
  try { fs.rmSync(rec.file, { force: true }); } catch { /* the sweep gets it */ }
}

// Carries out the restore and delete items of a plan from planRestore.
// First it keeps an undo record of the restore itself, with the current content of every file it overwrites or deletes,
// so restoring that record undoes this one and --force loses nothing.
export function applyRestore(cwd, rec, plan) {
  const result = { written: [], deleted: [], failed: [], undoId: null };
  const todo = plan.filter((p) => p.action === 'restore' || p.action === 'delete');
  const firstLine = (e) => String(e.message ?? e).split('\n')[0];
  // read every blob before anything changes
  const bytes = new Map();
  for (const p of todo.filter((x) => x.action === 'restore')) {
    const b = readBlobBytes(cwd, p.blob, p.root);
    if (b) bytes.set(p.file, b);
    else result.failed.push({ file: p.file, why: 'git could not read the content' });
  }
  const go = todo.filter((p) => p.action === 'delete' || bytes.has(p.file));
  if (!go.length) { finishSnapshot(rec, plan, result); return result; }

  const current = hashFiles(cwd, go.map((p) => p.file), true);
  const head = headCommit(cwd);
  const time = Date.now();
  const id = crypto.createHash('sha1').update(`restore\0${rec.id}\0${time}`).digest('hex').slice(0, 6);
  const executable = (f) => {
    const st = fs.lstatSync(path.join(cwd, f), { throwIfNoEntry: false });
    return !!st?.isFile() && process.platform !== 'win32' && (st.mode & 0o111) !== 0;
  };
  const files = Object.fromEntries(go.map((p) => [p.file, {
    before: current.get(p.file),
    // a tree blob is written through the checkout filters, so its bytes can differ from it: record what lands on disk
    after: p.action === 'delete' ? null : p.root == null ? p.blob : hashBytes(cwd, bytes.get(p.file)),
    ...(executable(p.file) ? { x: true } : {}),
  }]));
  writeRecord(cwd, { v: 1, id, time: new Date(time).toISOString(), session: null, command: `codemyrules restore ${rec.id}`, headBefore: head, headAfter: head, files });
  result.undoId = id;

  for (const p of go) {
    const abs = path.join(cwd, p.file);
    try {
      // checked again right before the write: the folders may have changed since the plan
      const why = unsafeReason(cwd, p.file) ?? (isLink(abs) ? 'symbolic link' : null);
      if (why) throw new Error(why);
      if (p.action === 'delete') {
        fs.rmSync(abs, { force: true });
        result.deleted.push(p.file);
        continue;
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const again = unsafeReason(cwd, p.file);
      if (again) throw new Error(again);
      // a new file next to the target, then a rename over it: a link or a hard link at the target is replaced,
      // not written through, and a failed write leaves the target as it was
      const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${id}.codemyrules-tmp`);
      try {
        fs.writeFileSync(tmp, bytes.get(p.file), { flag: 'wx', mode: 0o600 });
        if (process.platform !== 'win32') fs.chmodSync(tmp, restoreMode(abs, p.x));
        fs.renameSync(tmp, abs);
      } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      result.written.push(p.file);
    } catch (e) { result.failed.push({ file: p.file, why: firstLine(e) }); }
  }
  finishSnapshot(rec, plan, result);
  return result;
}
