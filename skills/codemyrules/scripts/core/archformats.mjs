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
    file: v.from, line: Number.isInteger(v.line) ? v.line : 0, ruleId: v.rule.name,
    message: comments.get(v.rule.name) || `imports ${v.to}`,
    severity: v.rule.severity === 'error' ? 'error' : 'warning',
  }));
}

// import-linter: under "Broken contracts", a contract name (underlined with dashes), then import chains whose
// lines read `a.b.c -> d.e (l.12)` or `a.b.c -> d.e (l.3, l.9)`. A module a.b.c is reported as the path suffix a/b/c.py.
export function parseImportLinter(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l, i) => l.trim() === 'Broken contracts' && /^-+$/.test((lines[i + 1] ?? '').trim()));
  if (start < 0) return [];
  const findings = [];
  let contract = 'import-linter';
  for (let i = start + 2; i < lines.length; i++) {
    const edge = /^(?:-   |    )([\w.]+) -> ([\w.]+)(?: \(l\.(\d+))?/.exec(lines[i]);
    if (edge) {
      findings.push({ file: `${edge[1].replaceAll('.', '/')}.py`, line: edge[3] ? Number(edge[3]) : 0, ruleId: contract, message: `imports ${edge[2]}`, severity: 'error' });
    } else if (lines[i].trim() && /^-+$/.test((lines[i + 1] ?? '').trim()) && !lines[i].startsWith(' ')) {
      contract = lines[i].trim();
    }
  }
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
        for (const r of line.matchAll(/\(([\w$-]+)\.(java|kt):(\d+)\)|((?:\/|[A-Za-z]:[\\/])[^\s:()<>"']*\.(?:java|kt)):(\d+)/g)) {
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
    else if (path.isAbsolute(l.report) || /^[A-Za-z]:/.test(l.report) || l.report.startsWith('/') || l.report.startsWith('\\')) errs.push(`${at}.report must be relative to the folder the linter runs in, not absolute`);
    else if (l.report.split(/[\\/]/).includes('..')) errs.push(`${at}.report must not contain ".."`);
  } else if (l.report !== undefined) errs.push(`${at}.report is only for the junit format`);
  if (PROJECT_FORMATS.includes(l.format) && l.scope !== 'project') errs.push(`${at}: the ${l.format} format runs once for the whole project, so it needs scope "project"`);
  return errs;
}
