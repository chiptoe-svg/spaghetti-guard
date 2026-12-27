// scripts/arch/limits.mjs and .githooks/limits-gate.sh on a flat repo, through real git commits
// and pushes. Brings its own settings, so it does not depend on this repo's.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = path.resolve(__dirname, '../..');
const LIST = '.limits-baseline.json';
// A repo that took only the layer gate has neither the script nor ESLint: nothing to test there.
const HERE = existsSync(path.join(ROOT, 'scripts/arch/limits.mjs')) && existsSync(path.join(ROOT, 'node_modules/eslint'));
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
  levels: 'strict',
  folders: ['src'],
  maxFileLines: 20,
  maxFunctionLines: 8,
  boundaries: [
    { name: 'database', packages: ['pg', '@scope/db', 'sqlite'], only: ['src/db'], why: 'One place for queries.' },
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
  for (const [hook, mode] of [['pre-commit', 'commit'], ['pre-merge-commit', 'commit'], ['pre-push', 'push "$1"']]) {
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

/** Many small cases in one commit, each in a folder of its own: what the hook said about each of them. */
function together(cases: readonly (readonly string[])[], also: Record<string, string> = {}) {
  const at = (i: number) => cases[i]![1]!.replace(/([^/]+)$/, `c${i}/$1`);
  const c = { out: '', code: null as number | null };
  beforeAll(() => {
    const r = repo();
    cases.forEach(([, , text], i) => r.put(at(i), text!));
    for (const [f, text] of Object.entries(also)) r.put(f, text);
    Object.assign(c, r.commit());
  });
  return { all: c, at, said: (i: number) => c.out.split('\n').filter((l) => l.includes(at(i))).join('\n') };
}

describe.runIf(HERE)('the list of today', () => {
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

describe.runIf(HERE)('a commit is blocked when', () => {
  const cases = [
    ['a self-running function is over the limit', 'src/f.ts', `(async () => {\n${'  void 0;\n'.repeat(7)}})();\n`, 'Async arrow function, 9 lines of code'],
    ['a node: spelling of a package is imported', 'src/x.ts', "import { DatabaseSync } from 'node:sqlite';\nexport const p = DatabaseSync;\n", 'boundary database'],
    ['a package is imported with backticks', 'src/x.ts', 'export const p = () => import(`pg`);\n', 'boundary database'],
    ['a package is required with backticks', 'src/x.cjs', 'module.exports = require(`pg`);\n', 'boundary database'],
    ['module.require is used', 'src/x.cjs', "module.exports = module.require('pg');\n", 'boundary database'],
    ['require.call is used', 'src/x.cjs', "module.exports = require.call(null, 'pg');\n", 'boundary database'],
    ['createRequire is used under a usual name', 'src/x.ts', "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nexport const p = req('pg');\n", 'boundary database'],
    ['globalThis.process.env is read', 'src/x.ts', 'export const p = globalThis.process.env.P;\n', 'boundary settings'],
    ['env is taken from require(process)', 'src/x.cjs', "const { env } = require('process');\nmodule.exports = env.P;\n", 'boundary settings'],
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
    ['fetch is called', 'src/x.ts', "export const p = () => fetch('/y');\n", 'boundary network src/x.ts:1: 1 import(s) or use(s) of fetch'],
    ['window.fetch is called', 'src/x.ts', "export const p = () => window.fetch('/y');\n", 'boundary network'],
    ['process.env is read', 'src/x.ts', 'export const p = process.env.P;\n', 'boundary settings'],
    ['process.env is destructured', 'src/x.ts', 'export const { env } = process;\n', 'boundary settings'],
    ['import.meta.env is read', 'src/x.ts', 'export const p = import.meta.env.P;\n', 'boundary settings'],
    ['env is imported from node:process', 'src/x.ts', "import { env } from 'node:process';\nexport const p = env.P;\n", 'boundary settings'],
  ] as const;
  const c = together(cases);
  it.each(cases.map((x, i) => [x[0], i] as const))('%s', (_name, i) => {
    const [, file, , message] = cases[i]!;
    expect(c.said(i), c.all.out).toContain(message.replace(file, c.at(i)));
    expect(c.said(i)).not.toMatch(/^warning/m);
    expect(c.all.code).not.toBe(0);
  });

  it('a file cannot be parsed, with nothing else wrong in the commit', () => {
    const r = repo();
    r.put('src/x.ts', 'export const = ;\n');
    const c = r.commit();
    expect(c.out).toContain('cannot read src/x.ts:1');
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

describe.runIf(HERE)('what is let through', () => {
  const cases = [
    ['a type-only import', 'src/x.ts', "import type { Pool } from 'pg';\nexport type P = Pool;\n"],
    ['an inline type import', 'src/x.ts', "import { type Pool } from 'pg';\nexport type P = Pool;\n"],
    ['a package with a similar name', 'src/x.ts', "import pg from 'pg-format';\nexport const p = pg;\n"],
    ['a local function named fetch', 'src/x.ts', 'export const f = (fetch: () => void) => fetch();\n'],
    ['a test file', 'src/x.test.ts', `import 'pg';\n${lines(40)}`],
    ['a declaration file', 'src/x.d.ts', lines(40).replace(/ = \d+/g, ': number')],
    ['a file outside the folders', 'tools/x.ts', lines(40)],
  ] as const;
  // One new file that is too long, so that the check has something to say about this commit.
  const c = together(cases, { 'src/long.ts': lines(21) });
  it.each(cases.map((x, i) => [x[0], i] as const))('%s', (_name, i) => {
    expect(c.all.out).toContain('file-too-long src/long.ts');
    expect(c.said(i)).toBe('');
  });
});

describe.runIf(HERE)('the list may only shrink', () => {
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
  it('a list raised by hand is put back by --update', () => {
    const r = repo();
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/big.ts': { fileLines: 90 } }));
    r.put('src/big.ts', lines(40));
    r.limits('--update');
    expect(r.list()['src/big.ts']).toEqual({ fileLines: 30 });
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

describe.runIf(HERE)('growth of listed code', () => {
  /** A repo with a bare remote that has main. */
  const pushed = (config: Config, extra = {}) => {
    const r = repo(config, extra);
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    const p = r.git('push', '-q', '-u', 'origin', 'main');
    expect(p.code, p.out).toBe(0);
    return r;
  };
  it('past the allowance: a warning at commit, refused at push, fine again once it is back', () => {
    const r = pushed(CONFIG);
    r.put('src/big.ts', lines(31));
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('warning: file-too-long src/big.ts: 31 lines of code, the list allows 30');
    const p = r.git('push', '-q');
    expect(p.out).toContain('file-too-long src/big.ts: 31 lines of code, the list allows 30');
    expect(p.code).not.toBe(0);
    r.put('src/big.ts', lines(30));
    expect(r.commit().code).toBe(0);
    const ok = r.git('push', '-q');
    expect(ok.code, ok.out).toBe(0);
  });
  it('within the allowance it passes, but the number never rises, so the allowance is spent once', () => {
    const r = pushed({ ...CONFIG, growthAllowance: 5 }, { 'src/f.ts': fn('long', 12) });
    r.put('src/big.ts', lines(35));
    r.put('src/f.ts', fn('long', 17));
    expect(r.limits().out).toContain('limits ok (2 listed within the allowance)');
    expect(r.limits('--update').code).toBe(0);
    expect(r.list()['src/big.ts']).toEqual({ fileLines: 30 });
    const c = r.commit();
    expect(c.out).not.toContain('warning');
    const p = r.git('push', '-q');
    expect(p.code, p.out).toBe(0);
    r.put('src/big.ts', lines(36));
    expect(r.commit().out).toContain('36 lines of code, the list allows 30 and 5 on top');
    expect(r.git('push', '-q').code).not.toBe(0);
  });
  it('the allowance is not for new code', () => {
    const r = repo({ ...CONFIG, growthAllowance: 5 });
    r.put('src/new.ts', lines(21));
    expect(r.commit().code).not.toBe(0);
  });
  it('shrinking one named function does not let another grow to its size', () => {
    const r = repo(CONFIG, { 'src/f.ts': fn('one', 30) + fn('two', 12) });
    r.settings({ ...CONFIG, maxFileLines: 100 });
    r.put('src/f.ts', fn('one', 12) + fn('two', 30));
    expect(r.limits().out).toContain("Function 'two', 30 lines of code, the list allows 12");
  });
});

describe.runIf(HERE)('the ways around it that the v1.9 reviews found', () => {
  it('rewording a boundary does not let new uses in', () => {
    const r = repo();
    r.put('src/x.ts', "import 'pg';\n");
    r.settings({ ...CONFIG, boundaries: (CONFIG.boundaries as { name: string }[]).map((b) => ({ ...b, why: 'Reworded.' })) });
    expect(r.limits('--update').out).toContain('would grow');
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/x.ts': { boundaries: { database: 1 } } }));
    const c = r.commit();
    expect(c.out).toContain('list grown');
    expect(c.code).not.toBe(0);
  });
  it.each([
    ['a new folder', { folders: ['src', 'lib'] }, 'lib/new.ts', lines(21)],
    ['a lower limit', { maxFileLines: 10 }, 'src/new.ts', lines(15)],
    ['a new boundary', { boundaries: [...(CONFIG.boundaries as object[]), { name: 'http', packages: ['axios'], only: ['src/api.ts'] }] }, 'src/new.ts', "import 'axios';\n"],
  ])('new code cannot arrive with the settings that would list it: %s', (_name, change, file, code) => {
    const r = repo(CONFIG, { [file.replace('new', 'had')]: code });
    r.settings({ ...CONFIG, ...change });
    expect(r.limits('--update').code).toBe(0); // what was already committed may be listed
    expect(r.list()).toHaveProperty([file.replace('new', 'had')]);
    r.put(file, code);
    expect(r.limits('--update').out).toContain('would grow');
    r.put(LIST, JSON.stringify({ ...r.list(), [file]: r.list()[file.replace('new', 'had')] }));
    const c = r.commit();
    expect(c.out).toContain('list grown');
    expect(c.code).not.toBe(0);
  });
  it('a changed checker, hook or setting is announced at commit and at push', () => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', '-u', 'origin', 'main');
    r.put('scripts/arch/limits.mjs', "console.log('limits ok');\n");
    const notice = '!!! scripts/arch/limits.mjs changed in this commit: the owner must approve this';
    expect(r.commit().out).toContain(notice);
    expect(r.git('push', '-q').out).toContain(notice.replace('commit', 'push'));
    const s = repo();
    s.git('remote', 'add', 'origin', bare);
    s.git('push', '-q', '-f', '-u', 'origin', 'main');
    s.settings({ ...CONFIG, maxFileLines: 40 });
    s.git('add', '-A');
    s.git('commit', '-q', '--no-verify', '-m', 'x');
    expect(s.git('push', '-q').out).toContain('!!! limits.config.json changed in this push');
  });
  it('a use that main got rid of does not come back through an older branch', () => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', '-b', 'older');
    r.put('src/fine.ts', 'export const f = 1;\n');
    expect(r.commit().code).toBe(0);
    r.git('checkout', '-q', 'main');
    r.put('src/old.ts', 'export const o = 1;\n');
    r.limits('--update');
    expect(r.commit().code).toBe(0);
    expect(r.git('push', '-q', 'origin', 'main').code).toBe(0);
    r.git('merge', '-q', '--no-commit', '--no-ff', 'older');
    r.git('checkout', 'older', '--', 'src/old.ts', LIST);
    r.git('commit', '-q', '-m', 'merge');
    const p = r.git('push', '-q', 'origin', 'main');
    expect(p.out).toContain('list grown');
    expect(p.code).not.toBe(0);
  });
  it.each(['by name', 'by URL'])('a branch cut from develop may be pushed %s, although main does not have the list of develop yet', (how) => {
    const r = repo({ ...CONFIG, boundaries: [] });
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', '-b', 'develop');
    r.put('src/n.ts', "import 'redis';\n");
    expect(r.commit().code).toBe(0);
    expect(r.git('push', '-q', 'origin', 'develop').code).toBe(0);
    r.settings({ ...CONFIG, boundaries: [{ name: 'cache', packages: ['redis'], only: ['src/db'] }] });
    r.limits('--update');
    expect(r.commit().code).toBe(0);
    const both = r.git('push', '-q', 'origin', 'develop');
    expect(both.code, both.out).toBe(0);
    r.git('checkout', '-q', '-b', 'feat');
    r.put('src/fine.ts', 'export const f = 1;\n');
    expect(r.commit().code).toBe(0);
    const p = r.git('push', '-q', how === 'by URL' ? bare : 'origin', 'feat');
    expect(p.code, p.out).toBe(0);
  });
  it('a damaged remote branch stops the push instead of switching the comparison off', () => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.put('src/n.ts', "import 'pg';\n");
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/n.ts': { boundaries: { database: 1 } } }));
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'grown by hand');
    r.put('.git/refs/remotes/foo/bar', '');
    const p = r.git('push', '-q', 'origin', 'main:other');
    expect(p.out).toContain('cannot read the remote branches');
    expect(p.code).not.toBe(0);
  });
  it('a commit that is on the remote already may go out under another branch name', () => {
    const r = repo({ ...CONFIG, boundaries: [] });
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', '-b', 'develop');
    r.put('src/n.ts', "import 'redis';\n");
    r.commit();
    r.git('push', '-q', 'origin', 'develop');
    r.settings({ ...CONFIG, boundaries: [{ name: 'cache', packages: ['redis'], only: ['src/db'] }] });
    r.limits('--update');
    r.commit();
    expect(r.git('push', '-q', 'origin', 'develop').code).toBe(0);
    for (const to of ['release-1', 'main']) {
      const p = r.git('push', '-q', 'origin', `develop:${to}`);
      expect(p.code, p.out).toBe(0);
    }
  });
  it('a branch cut from upstream may be pushed to origin, a fork that lags behind', () => {
    const r = repo({ ...CONFIG, boundaries: [] });
    for (const name of ['origin', 'upstream']) {
      const bare = temp();
      r.run('git', ['init', '-q', '--bare', bare]);
      r.git('remote', 'add', name, bare);
      r.git('push', '-q', name, 'main');
    }
    r.put('src/n.ts', "import 'redis';\n");
    r.commit();
    r.git('push', '-q', 'upstream', 'main');
    r.settings({ ...CONFIG, boundaries: [{ name: 'cache', packages: ['redis'], only: ['src/db'] }] });
    r.limits('--update');
    r.commit();
    const up = r.git('push', '-q', 'upstream', 'main');
    expect(up.code, up.out).toBe(0);
    r.git('checkout', '-q', '-b', 'feat');
    r.put('src/fine.ts', 'export const f = 1;\n');
    expect(r.commit().code).toBe(0);
    const p = r.git('push', '-q', 'origin', 'feat');
    expect(p.code, p.out).toBe(0);
  });
  it('code and the rule that lists it, pushed together, are refused with the way out', () => {
    const r = repo({ ...CONFIG, boundaries: [] });
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.put('src/n.ts', "import 'redis';\n");
    r.commit();
    r.settings({ ...CONFIG, boundaries: [{ name: 'cache', packages: ['redis'], only: ['src/db'] }] });
    r.limits('--update');
    expect(r.commit().code).toBe(0);
    const p = r.git('push', '-q', 'origin', 'main');
    expect(p.code).not.toBe(0);
    expect(p.out).toContain('push that code first, then the settings');
    expect(r.git('push', '-q', 'origin', 'main~1:main').code).toBe(0);
    const again = r.git('push', '-q', 'origin', 'main');
    expect(again.code, again.out).toBe(0);
  });
  it('a new entry in the list of a rule that only warns is still said, and logged', () => {
    const r = repo({ ...CONFIG, levels: 'balanced' });
    r.put('src/huge.ts', lines(60));
    expect(r.limits('--update').code).toBe(0);
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toMatch(/warning: new in \.limits-baseline\.json: file-too-long src\/huge\.ts: 60 lines/);
    expect(r.limits('--log').out).toContain('still there: src/huge.ts');
  });
  it('a backslash in the settings does not cut the result short', () => {
    const r = repo({ ...CONFIG, levels: 'advise', boundaries: [{ name: 'database', packages: ['pg'], only: ['src/db'], why: 'see C:\\code' }] });
    r.put('src/n.ts', "import 'pg';\n");
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('C:\\code');
  });
  it('a forecast without history says that', () => {
    expect(repo().limits('--replay').out).toContain('no changes to replay yet');
  });
  it('a clean branch from the newest main may go to a fork whose main is behind', () => {
    const r = repo();
    for (const name of ['origin', 'fork']) {
      const bare = temp();
      r.run('git', ['init', '-q', '--bare', bare]);
      r.git('remote', 'add', name, bare);
      r.git('push', '-q', name, 'main');
    }
    // the owner let one more file into the list, and only origin has that
    r.put('src/new.ts', "import pg from 'pg';\nexport const n = pg;\n");
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/new.ts': { boundaries: { database: 1 } } }));
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'approved');
    r.git('push', '-q', '--no-verify', 'origin', 'main');
    r.git('checkout', '-q', '-b', 'feat');
    r.put('src/fine.ts', 'export const f = 1;\n');
    expect(r.commit().code).toBe(0);
    const p = r.git('push', '-q', 'fork', 'feat');
    expect(p.code, p.out).toBe(0);
  });
  it('a listed file that is renamed to a test, or ignored, is announced', () => {
    const r = repo();
    r.git('mv', 'src/big.ts', 'src/big.spec.ts');
    r.limits('--update');
    expect(r.commit().out).toContain('!!! src/big.spec.ts was on the list and is no longer checked');
    const s = repo();
    s.settings({ ...CONFIG, ignore: ['src/big.ts'] });
    s.limits('--update');
    expect(s.commit().out).toContain('!!! src/big.ts was on the list and is no longer checked');
  });
  it.each([
    ['the remote main branch is called master', 'origin', 'main:master', true],
    ['the remote is not called origin', 'upstream', 'main:main', true],
    ['the remote has nothing yet', 'origin', '', false],
  ])('a list grown on a new branch is refused when %s', (_name, remote, first, tracked) => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', remote, bare);
    if (first) {
      const p = r.git('push', '-q', remote, first);
      expect(p.code, p.out).toBe(0);
    }
    if (tracked) r.git('fetch', '-q', remote);
    r.git('switch', '-q', '-c', 'feat');
    r.put('src/big.ts', lines(40));
    r.put(LIST, JSON.stringify({ ...r.list(), 'src/big.ts': { fileLines: 40 } }));
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'x');
    const p = r.git('push', '-q', remote, 'feat');
    expect(p.out).toContain('list grown');
    expect(p.code).not.toBe(0);
  });
  it('a staged file marked skip-worktree is still checked', () => {
    const r = repo();
    r.put('src/new.ts', lines(21));
    r.git('add', '-A');
    r.git('update-index', '--skip-worktree', 'src/new.ts');
    expect(r.git('commit', '-q', '-m', 'x').code).not.toBe(0);
  });
});

it.runIf(HERE)('merging a branch that brought its own list entries in is not growth', () => {
  const r = repo();
  r.git('switch', '-q', '-c', 'side');
  r.put('side.md', 'x\n');
  expect(r.commit().code).toBe(0);
  r.git('switch', '-q', 'main');
  r.put('lib/a.ts', lines(25));
  expect(r.commit().code).toBe(0);
  r.settings({ ...CONFIG, folders: ['src', 'lib'] });
  expect(r.limits('--update').code).toBe(0);
  expect(r.commit().code).toBe(0);
  r.git('switch', '-q', 'side');
  const m = r.git('merge', '--no-edit', 'main');
  expect(m.code, m.out).toBe(0);
});

it.runIf(HERE)('folders can be the repo root; the check leaves its own files and minified ones alone', () => {
  const r = repo({ ...CONFIG, folders: ['.'] }, { 'root.ts': lines(22), 'public/lib.min.js': lines(50) });
  expect(Object.keys(r.list())).toEqual(['root.ts', 'src/big.ts', 'src/old.ts']);
});

it.runIf(HERE)('--replay says how often recent changes would have been refused, for several allowances', () => {
  const r = repo();
  for (const n of [31, 32, 45]) {
    r.put('src/big.ts', lines(n));
    r.commit();
  }
  r.put('src/new.ts', lines(21));
  r.git('add', '-A');
  r.git('commit', '-q', '--no-verify', '-m', 'x');
  const out = r.limits('--replay', '4').out;
  expect(out).toContain('replayed the last 4 changes');
  expect(out).toContain('a new file over the limit: 1 of 4 (25%)');
  expect(out).toContain('boundary database: 0 of 4 (0%)');
  expect(out).toContain('growth of a listed file or function: 3 of 4 (75%)');
  expect(out).toContain('Only 4 changes: too few to judge any rule by (50 or more would do).');
  expect(out).not.toContain('->');
  expect(out).toContain('0: 75%, 10: 25%, 20: 0%, 50: 0% (the settings: 0)');
  expect(out).toContain('grew most often: src/big.ts (3)');
  expect(out).toMatch(/advise: 0 of 4 \(0%\)\n {2}balanced: 0 of 4 \(0%\)\n {2}strict: 4 of 4 \(100%\)/);
});

it.runIf(HERE)('--replay with enough history says what each rate means, and does not call a rule that never fired useful', () => {
  const r = repo();
  r.git('config', 'core.hooksPath', '/dev/null');
  for (let i = 0; i < 50; i++) {
    r.put('src/n.ts', `export const n = ${i};\n`);
    if (i === 10) r.put('src/x.ts', "import 'pg';\n");
    if (i % 5 === 0) r.put('src/big.ts', lines(31 + i));
    r.commit();
  }
  const out = r.limits('--replay', '50').out;
  expect(out).toContain('boundary database: 1 of 50 (2%) -> rare: blocking would seldom get in the way');
  expect(out).toContain('boundary network: 0 of 50 (0%) -> never fired: harmless to block, but nothing here shows it is needed');
  expect(out).toMatch(/growth of a listed file or function: 10 of 50 \(20%\) -> often: let it warn/);
});

it.runIf(HERE)('keeps a private log of warnings and refusals, and --log says which were acted on', () => {
  const r = repo({ ...CONFIG, levels: 'balanced' });
  expect(r.limits('--log').out).toContain('nothing logged yet');
  r.put('src/new.ts', lines(21));
  r.put('src/big.ts', lines(40));
  expect(r.commit().code).toBe(0);
  r.put('src/x.ts', "import 'pg';\n");
  expect(r.commit().code).not.toBe(0);
  r.git('rm', '-q', '-f', 'src/x.ts');
  r.put('src/new.ts', lines(5));
  expect(r.commit().code).toBe(0);
  const out = r.limits('--log').out;
  expect(out).toContain('warned about 2 things (2 warnings), 1 of them fixed since');
  expect(out).toContain('refused 1 thing (1 time), 1 of them fixed since');
  expect(out).toContain('still there: src/big.ts (growth)');
  expect(r.git('status', '--short').out).toBe('');
});

it.runIf(HERE)('says when this clone does not run the hooks', () => {
  const r = repo();
  expect(r.limits().out).not.toContain('note:');
  r.git('config', '--unset', 'core.hooksPath');
  expect(r.limits().out).toContain("note: this clone's pre-commit hook does not call limits-gate.sh");
});

describe.runIf(HERE)('levels', () => {
  const at = (levels: unknown): Config => ({ ...CONFIG, levels });
  const remote = (r: ReturnType<typeof repo>) => {
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', '-u', 'origin', 'main');
  };
  it('balanced, the default: size warns at commit and push, a boundary blocks', () => {
    const { levels: _levels, ...noLevels } = CONFIG;
    const r = repo(noLevels);
    remote(r);
    r.put('src/big.ts', lines(60));
    r.put('src/new.ts', lines(21) + fn('long', 9));
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    for (const m of ['warning: file-too-long src/big.ts', 'warning: file-too-long src/new.ts', 'warning: function-too-long src/new.ts']) expect(c.out).toContain(m);
    const p = r.git('push', '-q');
    expect(p.code, p.out).toBe(0);
    expect(p.out).toContain('warning: file-too-long src/big.ts');
    r.put('src/x.ts', "import 'pg';\n");
    const b = r.commit();
    expect(b.out).toContain('boundary database src/x.ts');
    expect(b.code).not.toBe(0);
  });
  it('a rule that warns speaks only about files the commit touches, and its list is not a promise', () => {
    const r = repo(at('balanced'));
    r.put('src/new.ts', lines(21));
    expect(r.commit().out).toContain('warning: file-too-long src/new.ts');
    r.put('src/other.ts', lines(2));
    expect(r.commit().out).not.toContain('warning');
    r.git('mv', 'src/big.ts', 'src/large.ts'); // no list upkeep needed for size alone
    const m = r.commit();
    expect(m.code, m.out).toBe(0);
    expect(r.limits('--update').code).toBe(0);
    expect(r.list()['src/new.ts']).toEqual({ fileLines: 21 });
    expect(r.commit().code).toBe(0);
  });
  it('advise never stops a commit, not even when the check cannot run', () => {
    const r = repo(at('advise'));
    r.put('src/x.ts', "import 'pg';\n");
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('warning: boundary database src/x.ts');
    r.put('src/y.ts', 'export const = ;\n');
    const e = r.commit();
    expect(e.code, e.out).toBe(0);
    expect(e.out).toContain('warning: cannot read src/y.ts');
  });
  it('one rule, or one boundary, can have its own level, and loosening one is announced', () => {
    const r = repo(at({ newFile: 'block' }));
    r.put('src/new.ts', lines(21));
    expect(r.commit().code).not.toBe(0);
    r.git('rm', '-q', '-f', 'src/new.ts');
    r.settings({ ...at({}), boundaries: (CONFIG.boundaries as { name: string }[]).map((b) => (b.name === 'settings' ? { ...b, level: 'warn' } : b)) });
    r.put('src/x.ts', 'export const p = process.env.P;\n');
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('warning: boundary settings src/x.ts');
    expect(c.out).toContain('!!! newFile no longer blocks (warn): the owner must approve this');
    expect(c.out).toContain('!!! boundary settings no longer blocks (warn): the owner must approve this');
  });
  it('bad levels stop the check', () => {
    const r = repo();
    for (const [levels, message] of [['loose', 'levels must be advise, balanced, strict'], [{ size: 'warn' }, 'unknown level "size"'], [{ growth: 'maybe' }, 'growth must be block or warn']] as const) {
      r.settings(at(levels));
      expect(r.limits().out).toContain(message);
    }
  });
  it('the guide says what is refused and what to do with a warning', () => {
    const r = repo(at('balanced'));
    r.limits('--guide');
    const t = r.read('CLAUDE.md');
    expect(t).toContain('The git hooks refuse: a use across the database boundary; ');
    expect(t).not.toContain('refuse: a new file');
    expect(t).toContain('start with `warning:`');
  });
});

describe.runIf(HERE)('changing the settings', () => {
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
  it('bad settings stop the check', () => {
    const r = repo();
    for (const [config, message] of [
      [{ ...CONFIG, maxFileLine: 5 }, 'unknown setting "maxFileLine"'],
      [{ ...CONFIG, folders: ['nope'] }, 'no code file found in nope'],
      [{ ...CONFIG, folders: ['./src'] }, 'without ./ or wildcards'],
      [{ folders: ['src'] }, 'nothing to check'],
      [{ ...CONFIG, boundaries: [{ name: 'x', only: ['src/db'] }] }, 'restricts nothing'],
    ] as const) {
      r.settings(config as unknown as Config);
      const c = r.limits();
      expect(c.out).toContain(message);
      expect(c.code, message).toBe(1);
    }
  });
});

describe.runIf(HERE)('hooks', () => {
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

describe.runIf(HERE)('--guide', () => {
  it('adds the section, keeps the rest, is idempotent, and a stale one blocks', () => {
    const r = repo();
    r.put('CLAUDE.md', '# Mine\n\nKeep this.\n');
    expect(r.limits('--guide').code).toBe(0);
    const text = r.read('CLAUDE.md');
    expect(text).toContain('Keep this.');
    expect(text).toContain('- `src/db`: queries');
    expect(text).toContain('Only `src/db` may import `pg` or import `@scope/db` or import `sqlite`. One place for queries.');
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
  it('writes only guide files inside the repo, checks them wherever they are, and does not mind blank lines', () => {
    const r = repo(CONFIG, { 'docs/x.md': 'x\n' });
    for (const f of ['src/api.ts', 'docs/x.md', '../CLAUDE.md']) expect(r.limits('--guide', f).code).toBe(1);
    expect(r.limits('--guide', 'docs/AGENTS.md').code).toBe(0);
    r.put('docs/AGENTS.md', r.read('docs/AGENTS.md').replaceAll('\n', '\n\n'));
    const ok = r.commit();
    expect(ok.code, ok.out).toBe(0);
    r.settings({ ...CONFIG, places: {} });
    expect(r.commit().out).toContain('docs/AGENTS.md: the "Where things go" section does not match');
  });
});
