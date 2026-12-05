// Architecture formats in the loop: dependency-cruiser (JSON), import-linter (text) and JUnit XML reports,
// as written by architecture tests (ArchUnit, Konsist) and read from the report files a test command leaves behind.
import fs from 'node:fs';
import path from 'node:path';

export const FORMATS = ['dependency-cruiser', 'import-linter', 'junit'];
// formats that run once for the project, not on a list of files
export const PROJECT_FORMATS = ['import-linter', 'junit'];

// dependency-cruiser: violations in summary.violations; the message is the violated rule's comment
export function parseDependencyCruiser(data) {
  const comments = new Map((data.summary?.ruleSetUsed?.forbidden ?? []).map((r) => [r.name, r.comment]));
  return (data.summary?.violations ?? []).map((v) => ({
    file: v.from, line: 0, ruleId: v.rule.name,
    message: comments.get(v.rule.name) || `imports ${v.to}`,
    severity: v.rule.severity === 'error' ? 'error' : 'warning',
  }));
}

// import-linter: under "Broken contracts", a contract name (underlined with dashes), then import chains. The contract
// types print them differently: forbidden `-   a -> b (l.12)` then four spaces, layers and independence `- a -> b (l.12)`
// then two spaces, with `& x (l.3)` for more importers of the same module and a deeper-indented `& y (l.4)` for more imported
// modules. A module a.b.c is reported as the path suffix a/b/c.py; "l.?" (unknown line) is line 0.
// rich wraps at the terminal width when stdout is no terminal (the loop sets COLUMNS to avoid it), so a line that
// does not end its edge is joined with the next one.
export function parseImportLinter(text) {
  const raw = text.split(/\r?\n/);
  const start = raw.findIndex((l, i) => l.trim() === 'Broken contracts' && /^-+$/.test((raw[i + 1] ?? '').trim()));
  if (start < 0) return [];
  const lines = [];
  for (const l of raw.slice(start + 2)) {
    const prev = lines.at(-1);
    if (prev !== undefined && /^(?:-\s|\s)\s*\S/.test(prev) && /(?:->|[\w.&-])\s*$/.test(prev) && !/\)\s*$/.test(prev) && l.trim() && !/^(?:-\s|\s)/.test(l)) lines[lines.length - 1] = `${prev} ${l.trim()}`;
    else lines.push(l);
  }
  const findings = [];
  let contract = 'import-linter';
  lines.forEach((line, i) => {
    const edge = /^(\s*)(?:-\s+)?(?:&\s+)?([\w.]+)(?:\s+->\s+([\w.]+))?\s+\(l\.(\d+|\?)/.exec(line);
    // `& y (l.4)` with no arrow and a deep indent is one more imported module, not an importing file
    if (edge && (edge[3] || edge[1].length <= 2)) {
      findings.push({ file: `${edge[2].replaceAll('.', '/')}.py`, line: /^\d+$/.test(edge[4]) ? Number(edge[4]) : 0, ruleId: contract, message: edge[3] ? `imports ${edge[3]}` : 'imports the module that the next line of the chain imports', severity: 'error' });
    } else if (line.trim() && !edge && /^-+$/.test((lines[i + 1] ?? '').trim()) && !line.startsWith(' ')) {
      contract = line.trim();
    }
  });
  return findings;
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? m);
const TAG_BODY = '(?:"[^"]*"|\'[^\']*\'|[^>"\'])*';
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], decode(m[2] ?? m[3])]));

// the package path of a class named in an ArchUnit message: `<com.acme.web.Foo.bar()>` for file Foo.java is com/acme/web
function packagePath(line, base) {
  const names = [...line.matchAll(/<([\w.$]+)/g)].map((m) => m[1].split('.'));
  for (const parts of names) {
    const i = parts.findIndex((p) => p.split('$')[0] === base);
    if (i > 0) return `${parts.slice(0, i).join('/')}/`;
  }
  // Kotlin top-level functions live in FooKt: the lower-case leading segments are the package
  for (const parts of names) {
    const i = parts.findIndex((p) => /^[A-Z]/.test(p));
    if (i > 0) return `${parts.slice(0, i).join('/')}/`;
  }
  return '';
}

// an absolute path inside a source set (`.../src/main/kotlin/com/acme/X.kt`) as its package path
const sourceSuffix = (abs) => abs.replaceAll('\\', '/').replace(/^.*?\/src\/[^/]+\/(?:java|kotlin)\//, '');

// JUnit XML: one finding per source reference (`(Foo.java:12)` or an absolute `/x/Foo.kt:12`) in a failure or error message
export function parseJunit(xml) {
  const findings = [];
  for (const tc of xml.matchAll(new RegExp(`<testcase\\b(${TAG_BODY}?)(?:/>|>([\\s\\S]*?)</testcase>)`, 'g'))) {
    const name = attrs(tc[1]).name ?? 'junit';
    for (const f of (tc[2] ?? '').matchAll(new RegExp(`<(failure|error)\\b(${TAG_BODY}?)(?:/>|>([\\s\\S]*?)</\\1>)`, 'g'))) {
      const message = attrs(f[2]).message ?? decode((f[3] ?? '').replace(/<!\[CDATA\[|\]\]>/g, '')).trim();
      let found = false;
      for (const line of message.split('\n')) {
        for (const r of line.matchAll(/\(([\w$-]+)\.(java|kt):(\d+)\)|(?<![\w.:\\/-])((?:\/|[A-Za-z]:[\\/])[^:()<>"'\n]*?\.(?:java|kt)):(\d+)/g)) {
          const file = r[1] ? `${packagePath(line, r[1])}${r[1]}.${r[2]}` : sourceSuffix(r[4]);
          findings.push({ file, line: Number(r[3] ?? r[5]), ruleId: name, message: line.trim(), severity: 'error' });
          found = true;
        }
      }
      if (!found) findings.push({ file: '', line: 0, ruleId: name, message: message.split('\n')[0].trim(), severity: 'error' });
    }
  }
  return findings;
}

// the files a glob names, relative to base: one `*` (any characters but `/`) per path segment is enough
export function globFiles(base, pattern) {
  let dirs = [base];
  const segments = pattern.split('/').filter(Boolean);
  segments.forEach((seg, i) => {
    const last = i === segments.length - 1;
    const re = seg.includes('*') ? new RegExp(`^${seg.split('*').map((t) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`) : null;
    dirs = dirs.flatMap((d) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
      return entries.filter((e) => (re ? re.test(e.name) : e.name === seg) && (last ? e.isFile() : e.isDirectory()))
        .map((e) => path.join(d, e.name));
    });
  });
  return dirs;
}

// config errors for one loop.json linter entry of an architecture format or a project scope
export function validate(l, at) {
  const errs = [];
  if (l.format === 'junit') {
    if (typeof l.report !== 'string' || !l.report) errs.push(`${at}: the junit format needs "report", a glob relative to the folder the linter runs in, for example "build/test-results/test/TEST-*.xml"`);
    else if (l.report.includes('\\')) errs.push(`${at}.report must use "/" as separator, on every system`);
    else if (path.isAbsolute(l.report) || /^[A-Za-z]:/.test(l.report) || l.report.startsWith('/')) errs.push(`${at}.report must be relative to the folder the linter runs in, not absolute`);
    else if (l.report.split('/').includes('..')) errs.push(`${at}.report must not contain ".."`);
  } else if (l.report !== undefined) errs.push(`${at}.report is only for the junit format`);
  if (PROJECT_FORMATS.includes(l.format) && l.scope !== 'project') errs.push(`${at}: the ${l.format} format runs once for the whole project, so it needs scope "project"`);
  return errs;
}
