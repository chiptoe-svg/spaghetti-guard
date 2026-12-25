// scripts/arch/limits.mjs and .githooks/limits-gate.sh on a flat repo, through real git commits
// and pushes. Brings its own settings, so it does not depend on this repo's.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const ROOT = path.resolve(__dirname, '../..');
const LIST = '.limits-baseline.json';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'limits-test-'));
  dirs.push(d);
  return d;
};

type Config = Record<string, unknown>;
const CONFIG: Config = {
  folders: ['src'],
  maxFileLines: 20,
  maxFunctionLines: 8,
  boundaries: [
    { name: 'database', packages: ['pg', '@scope/db'], only: ['src/db'], why: 'One place for queries.' },
    { name: 'network', globals: ['fetch'], only: ['src/api.ts'] },
    { name: 'settings', env: true, only: ['src/config.ts'] },
  ],
  places: { 'src/db': 'queries' },
};
const lines = (n: number, tag = 'a') => Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};\n`).join('');
const fn = (name: string, body: number) => `export function ${name}() {\n${'  void 0;\n'.repeat(body - 2)}}\n`;

/** A committed flat repo: big.ts (30 lines, listed), old.ts (one listed pg import), and allowed uses. */
function repo(config: Config = CONFIG, extra: Record<string, string> = {}) {
  const dir = temp();
  const run = (cmd: string, args: string[], input?: string) => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', input });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a: string[]) => run('git', a);
  const limits = (...a: string[]) => run('node', ['scripts/arch/limits.mjs', ...a]);
  const put = (f: string, c: string) => {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), c);
  };
  const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
  const commit = (m = 'x') => {
    git('add', '-A');
    return git('commit', '-q', '-m', m);
  };
  const settings = (c: Config) => put('limits.config.json', JSON.stringify(c));
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.githooks']]) git('config', k!, v!);
  put('scripts/arch/limits.mjs', readFileSync(path.join(ROOT, 'scripts/arch/limits.mjs'), 'utf8'));
  mkdirSync(path.join(dir, '.githooks'));
  cpSync(path.join(ROOT, '.githooks/limits-gate.sh'), path.join(dir, '.githooks/limits-gate.sh'));
  for (const [hook, mode] of [['pre-commit', 'commit'], ['pre-merge-commit', 'commit'], ['pre-push', 'push']]) {
    writeFileSync(path.join(dir, '.githooks', hook!), `#!/bin/sh\n"$(dirname "$0")/limits-gate.sh" ${mode} || exit 1\n`, { mode: 0o755 });
  }
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  put('.gitignore', 'node_modules\n');
  put('package.json', '{ "name": "flat", "private": true }\n');
  settings(config);
  put('src/big.ts', lines(30));
  put('src/old.ts', "import pg from 'pg';\nexport const o = pg;\n");
  put('src/db/q.ts', "import pg from 'pg';\nexport const q = pg;\n");
  put('src/api.ts', "export const get = () => fetch('/x');\n");
  put('src/config.ts', 'export const url = process.env.URL;\n');
  for (const [f, c] of Object.entries(extra)) put(f, c);
  const init = limits('--update', '--init');
  expect(init.code, init.out).toBe(0);
  const first = commit('init');
  expect(first.code, first.out).toBe(0);
  return { dir, run, git, limits, put, read, commit, settings, list: () => JSON.parse(read(LIST)) };
}

describe('the list of today', () => {
  it('holds exactly what is over a limit or across a boundary, and allowed folders are not in it', () => {
    const r = repo();
    expect(r.list()).toEqual({ 'src/big.ts': { fileLines: 30 }, 'src/old.ts': { boundaries: { database: 1 } } });
    expect(r.limits().out).toContain('limits ok');
  });
  it('blank lines and comments do not count, so deleting comments buys nothing', () => {
    const r = repo();
    r.put('src/c.ts', `${lines(19)}\n\n// note\n/* a\n b */\n`);
    expect(r.commit().code).toBe(0);
  });
});

describe('a commit is blocked when', () => {
  it.each([
    ['a listed file grows by one line', 'src/big.ts', lines(31), 'file-too-long src/big.ts: 31 lines of code, the list allows 30'],
    ['a new file is over the limit', 'src/new.ts', lines(21), 'file-too-long src/new.ts: 21 lines of code, the limit is 20'],
    ['a function is over the limit', 'src/f.ts', fn('long', 9), "function-too-long src/f.ts: Function 'long', 9 lines of code, the limit is 8"],
    ['a JSX file is over the limit', 'src/v.jsx', `${lines(21)}export const V = () => <b>x</b>;\n`, 'file-too-long src/v.jsx: 22'],
    ['a file sits in a [param] folder', 'src/[id]/page.tsx', lines(21), 'file-too-long src/[id]/page.tsx'],
    ['an eslint-disable comment tries to switch it off', 'src/d.ts', `/* eslint-disable */\n${lines(21)}`, 'file-too-long src/d.ts'],
    ['a package is imported', 'src/x.ts', "import { Pool } from 'pg';\nexport const p = Pool;\n", 'boundary database src/x.ts:1'],
    ['a package subpath is imported', 'src/x.ts', "import t from 'pg/lib/t';\nexport const p = t;\n", 'boundary database'],
    ['a scoped package is imported', 'src/x.ts', "import t from '@scope/db/x';\nexport const p = t;\n", 'boundary database'],
    ['a package is imported for its side effects', 'src/x.ts', "import 'pg';\n", 'boundary database'],
    ['a package is re-exported', 'src/x.ts', "export * from 'pg';\n", 'boundary database'],
    ['a package is re-exported by name', 'src/x.ts', "export { Pool } from 'pg';\n", 'boundary database'],
    ['a package is imported dynamically', 'src/x.ts', "export const p = () => import('pg');\n", 'boundary database'],
    ['a package is required', 'src/x.cjs', "module.exports = require('pg');\n", 'boundary database'],
    ['a package is import = required', 'src/x.cts', "import pg = require('pg');\nexport = pg;\n", 'boundary database'],
    ['a value comes along with a type', 'src/x.ts', "import { type A, Pool } from 'pg';\nexport const p: A = Pool;\n", 'boundary database'],
    ['fetch is called', 'src/x.ts', "export const p = () => fetch('/y');\n", 'boundary network src/x.ts:1: 1 use(s) of fetch'],
    ['window.fetch is called', 'src/x.ts', "export const p = () => window.fetch('/y');\n", 'boundary network'],
    ['process.env is read', 'src/x.ts', 'export const p = process.env.P;\n', 'boundary settings'],
    ['process.env is destructured', 'src/x.ts', 'export const { env } = process;\n', 'boundary settings'],
    ['import.meta.env is read', 'src/x.ts', 'export const p = import.meta.env.P;\n', 'boundary settings'],
    ['env is imported from node:process', 'src/x.ts', "import { env } from 'node:process';\nexport const p = env.P;\n", 'boundary settings'],
    ['a file cannot be parsed', 'src/x.ts', 'export const = ;\n', 'cannot read src/x.ts:1'],
  ])('%s', (_name, file, code, message) => {
    const r = repo();
    r.put(file, code);
    const c = r.commit();
    expect(c.out).toContain(message);
    expect(c.code).not.toBe(0);
  });

  it('a listed function grows, but not when it is renamed or shrinks', () => {
    const r = repo(CONFIG, { 'src/f.ts': fn('long', 12) });
    r.put('src/f.ts', fn('renamed', 12));
    expect(r.commit().code).toBe(0);
    r.put('src/f.ts', fn('renamed', 11));
    expect(r.commit().out).not.toContain('too-long');
    r.put('src/f.ts', fn('renamed', 13));
    expect(r.commit().out).toContain("Function 'renamed', 13 lines of code, the list allows 12");
  });
  it('template text does not count toward a function, but code in and around it does, and the file still counts it all', () => {
    const page = (text: number, code: number) =>
      `export function page(a: string[]) {\n${'  void 0;\n'.repeat(code)}  return \`\n${'<p>text</p>\n'.repeat(text)}\`;\n}\n`;
    const r = repo({ ...CONFIG, maxFileLines: 60 });
    r.put('src/p.ts', page(40, 4)); // 8 lines without the text
    const ok = r.commit();
    expect(ok.code, ok.out).toBe(0);
    r.put('src/p.ts', page(40, 5));
    expect(r.commit().out).toContain("Function 'page', 9 lines of code, the limit is 8");
    r.put('src/p.ts', page(60, 1));
    expect(r.commit().out).toContain('file-too-long src/p.ts: 65');
    // an arrow, a method and a function inside a template are each measured on their own lines
    const inner = `export const v = (a: number[]) => \`\n<ul>\n\${a.map((x) => {\n${'  void 0;\n'.repeat(8)}  return x;\n})}\n</ul>\n\`;\n`;
    r.put('src/p.ts', inner);
    const c = r.commit();
    expect(c.out).toContain('Arrow function, 11 lines of code');
    expect(c.out).toContain('Arrow function, 13 lines of code');
    r.put('src/p.ts', `export class C {\n  async m() {\n    return \`\n${'x\n'.repeat(20)}\`;\n  }\n}\n`);
    const m = r.commit();
    expect(m.code, m.out).toBe(0);
  });
  it('files in noFunctionLimit are exempt from the function limit only, and taking one off the list may enter it', () => {
    const r = repo({ ...CONFIG, noFunctionLimit: ['src/routes.ts'] });
    r.put('src/routes.ts', fn('routes', 15));
    const ok = r.commit();
    expect(ok.code, ok.out).toBe(0);
    r.put('src/routes.ts', fn('routes', 21));
    expect(r.commit().out).toContain('file-too-long src/routes.ts');
    r.put('src/routes.ts', fn('routes', 15));
    r.put('src/other.ts', fn('other', 15));
    expect(r.commit().out).toContain('function-too-long src/other.ts');
    r.git('rm', '-q', '-f', 'src/other.ts');
    r.settings(CONFIG);
    expect(r.limits('--update').code).toBe(0);
    expect(r.list()['src/routes.ts']).toEqual({ functions: [{ name: "Function 'routes'", lines: 15 }] });
    expect(r.commit().code).toBe(0);
  });
  it('a second long function joins a listed one', () => {
    const r = repo(CONFIG, { 'src/f.ts': fn('long', 12) });
    r.put('src/f.ts', fn('long', 10) + fn('two', 9));
    expect(r.commit().out).toContain("Function 'two', 9 lines of code, the limit is 8");
  });
});

describe('what is let through', () => {
  it.each([
    ['a type-only import', 'src/x.ts', "import type { Pool } from 'pg';\nexport type P = Pool;\n"],
    ['an inline type import', 'src/x.ts', "import { type Pool } from 'pg';\nexport type P = Pool;\n"],
    ['a package with a similar name', 'src/x.ts', "import pg from 'pg-format';\nexport const p = pg;\n"],
    ['a local function named fetch', 'src/x.ts', 'export const f = (fetch: () => void) => fetch();\n'],
    ['a test file', 'src/x.test.ts', `import 'pg';\n${lines(40)}`],
    ['a declaration file', 'src/x.d.ts', lines(40).replace(/ = \d+/g, ': number')],
    ['a file outside the folders', 'tools/x.ts', lines(40)],
  ])('%s', (_name, file, code) => {
    const r = repo();
    r.put(file, code);
    r.put('src/touch.ts', 'export const t = 1;\n'); // so the check does run
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
  });
});

describe('the list may only shrink', () => {
  it('--update refuses growth and leaves the list alone; --init is refused once committed', () => {
    const r = repo();
    const before = r.read(LIST);
    r.put('src/new.ts', lines(21));
    const u = r.limits('--update');
    expect(u.code).toBe(1);
    expect(u.out).toContain('would grow');
    expect(r.limits('--update', '--init').out).toContain('--init is refused');
    expect(r.read(LIST)).toBe(before);
  });
  it('a hand-edited list is refused', () => {
    const r = repo();
    r.put('src/new.ts', lines(21));
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/new.ts': { fileLines: 21 } }));
    const c = r.commit();
    expect(c.out).toContain('list grown');
    expect(c.code).not.toBe(0);
  });
  it('a deleted list or deleted settings are refused', () => {
    for (const f of [LIST, 'limits.config.json']) {
      const r = repo();
      r.git('rm', '-q', f);
      const c = r.git('commit', '-q', '-m', 'gone');
      expect(c.out).toContain(`${f} is not in the index`);
      expect(c.code).not.toBe(0);
    }
  });
  it('after a shrink, --update locks it in', () => {
    const r = repo();
    r.put('src/big.ts', lines(25));
    expect(r.limits().out).toContain('run node scripts/arch/limits.mjs --update to lock that in');
    expect(r.limits('--update').code).toBe(0);
    expect(r.list()['src/big.ts']).toEqual({ fileLines: 25 });
    expect(r.commit().code).toBe(0);
    r.put('src/big.ts', lines(26));
    expect(r.commit().out).toContain('the list allows 25');
  });
  it('a renamed file keeps its entry once --update has run', () => {
    const r = repo();
    r.git('mv', 'src/big.ts', 'src/large.ts');
    expect(r.commit().out).toContain('listed file renamed: src/big.ts -> src/large.ts');
    const u = r.limits('--update');
    expect(u.code, u.out).toBe(0);
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(r.list()['src/large.ts']).toEqual({ fileLines: 30 });
  });
  it('a deleted file must leave the list, so nothing can reuse its entry', () => {
    const r = repo();
    r.git('rm', '-q', 'src/big.ts');
    expect(r.commit().out).toContain('listed file is gone: src/big.ts');
    r.limits('--update');
    expect(r.commit().code).toBe(0);
    r.put('src/big.ts', lines(30));
    expect(r.commit().out).toContain('file-too-long src/big.ts: 30 lines of code, the limit is 20');
  });
  it('a listed use of one boundary does not cover a use of another in the same file', () => {
    const r = repo();
    r.put('src/old.ts', "export const o = () => fetch('/x');\n");
    const c = r.commit();
    expect(c.out).toContain('boundary network src/old.ts:1');
    expect(c.code).not.toBe(0);
  });
});

describe('changing the settings', () => {
  it('a lowered limit and a new boundary may enter the list, with a notice', () => {
    const r = repo(CONFIG, { 'src/mid.ts': lines(15), 'src/ax.ts': "import axios from 'axios';\nexport const a = axios;\n" });
    r.settings({ ...CONFIG, maxFileLines: 10, boundaries: [...(CONFIG.boundaries as object[]), { name: 'http', packages: ['axios'], only: ['src/api.ts'] }] });
    const u = r.limits('--update');
    expect(u.code, u.out).toBe(0);
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('limits.config.json changed in this commit: the owner must approve this');
    expect(r.list()['src/mid.ts']).toEqual({ fileLines: 15 });
    expect(r.list()['src/ax.ts']).toEqual({ boundaries: { http: 1 } });
  });
  it('a settings change cannot carry in code that broke the old limits', () => {
    const r = repo();
    r.settings({ ...CONFIG, maxFileLines: 10 });
    r.put('src/new.ts', lines(21));
    expect(r.limits('--update').out).toContain('file-too-long src/new.ts: 21 lines of code, the limit is 20');
  });
  it.each([
    [{ ...CONFIG, maxFileLine: 5 }, 'unknown setting "maxFileLine"'],
    [{ ...CONFIG, folders: ['nope'] }, 'no code file found in nope'],
    [{ ...CONFIG, folders: ['./src'] }, 'without ./ or wildcards'],
    [{ folders: ['src'] }, 'nothing to check'],
    [{ ...CONFIG, boundaries: [{ name: 'x', only: ['src/db'] }] }, 'restricts nothing'],
  ])('bad settings stop the check: %#', (config, message) => {
    const r = repo();
    r.settings(config as Config);
    const c = r.limits();
    expect(c.out).toContain(message);
    expect(c.code).toBe(1);
  });
});

describe('hooks', () => {
  it('the index is judged, not the working copy, and with the checker from the index', () => {
    const r = repo();
    r.put('src/new.ts', lines(21));
    r.git('add', '-A');
    r.put('src/new.ts', lines(1));
    r.put('scripts/arch/limits.mjs', "console.log('limits ok');\n");
    expect(r.git('commit', '-q', '-m', 'x').out).toContain('file-too-long src/new.ts');
    const s = repo();
    s.put('src/new.ts', lines(21));
    s.put('src/fine.ts', lines(1));
    s.git('add', 'src/fine.ts');
    const c = s.git('commit', '-q', '-m', 'x');
    expect(c.code, c.out).toBe(0);
  });
  it('a checker that exits 0 without a result blocks', () => {
    const r = repo();
    r.put('scripts/arch/limits.mjs', 'process.exit(0);\n');
    expect(r.commit().out).toContain('did not report a result');
  });
  it('a docs-only commit is not checked', () => {
    const r = repo();
    r.put('notes.md', 'x\n');
    const c = r.run('git', ['add', '-A']);
    expect(c.code).toBe(0);
    expect(r.limits('--staged').out).toContain('nothing staged is checked');
  });
  it('a merge of two fine branches that together pass the limit is blocked', () => {
    const r = repo(CONFIG, { 'src/m.ts': lines(16) });
    r.git('switch', '-q', '-c', 'side');
    r.put('src/m.ts', lines(3, 'top') + lines(16));
    expect(r.commit().code).toBe(0);
    r.git('switch', '-q', 'main');
    r.put('src/m.ts', lines(16) + lines(3, 'end'));
    expect(r.commit().code).toBe(0);
    const m = r.git('merge', '--no-edit', 'side');
    expect(m.out).toContain('file-too-long src/m.ts: 22');
    expect(m.code).not.toBe(0);
  });
  it('push: --no-verify code, a grown list and a deleted checker are blocked; a fine push and an older branch pass', () => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    const ok = r.git('push', '-q', '-u', 'origin', 'main');
    expect(ok.code, ok.out).toBe(0);
    const sneak = (name: string, change: () => void) => {
      r.git('switch', '-q', '-c', name, 'main');
      change();
      r.git('add', '-A');
      r.git('commit', '-q', '--no-verify', '-m', name);
      const p = r.git('push', '-q', 'origin', name);
      return p;
    };
    const a = sneak('a', () => r.put('src/new.ts', lines(21)));
    expect(a.out).toContain('file-too-long src/new.ts');
    expect(a.code).not.toBe(0);
    const b = sneak('b', () => {
      r.put('src/new.ts', lines(21));
      r.put(LIST, JSON.stringify({ ...r.list(), 'src/new.ts': { fileLines: 21 } }));
    });
    expect(b.out).toContain('list grown');
    expect(b.code).not.toBe(0);
    const c = sneak('c', () => r.git('rm', '-q', 'scripts/arch/limits.mjs'));
    expect(c.out).toContain('deleted scripts/arch/limits.mjs');
    expect(c.code).not.toBe(0);
    r.git('switch', '-q', 'main');
    r.put('src/fine.ts', lines(2));
    expect(r.commit().code).toBe(0);
    const d = r.git('push', '-q', 'origin', 'main');
    expect(d.code, d.out).toBe(0);
    const tree = r.run('git', ['commit-tree', '-m', 'old', r.run('git', ['mktree'], '').out.trim()]).out.trim();
    const e = r.git('push', '-q', 'origin', `${tree}:refs/heads/old`);
    expect(e.out).toContain('predates the check');
    expect(e.code, e.out).toBe(0);
  });
});

describe('--guide', () => {
  it('adds the section, keeps the rest, is idempotent, and a stale one blocks', () => {
    const r = repo();
    r.put('CLAUDE.md', '# Mine\n\nKeep this.\n');
    expect(r.limits('--guide').code).toBe(0);
    const text = r.read('CLAUDE.md');
    expect(text).toContain('Keep this.');
    expect(text).toContain('- `src/db`: queries');
    expect(text).toContain('Only `src/db` may import `pg` or import `@scope/db`. One place for queries.');
    expect(text).toContain('20 lines of code per file, 8 per function');
    r.limits('--guide');
    expect(r.read('CLAUDE.md')).toBe(text);
    expect(r.commit().code).toBe(0);
    r.settings({ ...CONFIG, places: { 'src/db': 'queries and schema' } });
    const c = r.commit();
    expect(c.out).toContain('does not match the settings');
    expect(c.code).not.toBe(0);
    r.limits('--guide');
    expect(r.commit().code).toBe(0);
    expect(r.read('CLAUDE.md').startsWith('# Mine\n\nKeep this.\n')).toBe(true);
  });
  it('writes only Markdown', () => {
    expect(repo().limits('--guide', 'src/api.ts').code).toBe(1);
  });
});
