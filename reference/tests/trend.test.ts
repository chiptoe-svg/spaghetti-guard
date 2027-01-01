// trend.mjs: measure an older commit with the same script, and say what got better or worse.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/arch/trend.mjs');
const HERE = existsSync(SCRIPT);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (name: string) => {
  const d = mkdtempSync(path.join(tmpdir(), name));
  dirs.push(d);
  return d;
};
const lines = (n: number, word = 'x') => Array.from({ length: n }, (_, i) => `${word}${i} = ${i}\n`).join('');
const fn = (name: string, n: number) => `def ${name}(a):\n${Array.from({ length: n - 1 }, (_, i) => `    a = a + ${i}\n`).join('')}`;
const helper = (name: string) => `def ${name}(raw):\n    out = raw.strip().lower()\n    parts = [p for p in out.split("-") if p]\n    return "-".join(parts)[:40]\n`;

function repo() {
  const dir = temp('trend-');
  const scratch = temp('trend-tmp-'); // what the script leaves behind would be here
  const env = { ...process.env, TMPDIR: scratch, GIT_AUTHOR_DATE: '', GIT_COMMITTER_DATE: '' };
  const git = (...a: string[]) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  let date = '2026-01-01T12:00:00Z';
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false']]) git('config', k!, v!);
  const put = (list: Record<string, string | null>) => {
    for (const [f, c] of Object.entries(list)) {
      const p = path.join(dir, f);
      if (c === null) rmSync(p);
      else {
        mkdirSync(path.dirname(p), { recursive: true });
        writeFileSync(p, c);
      }
    }
  };
  return {
    dir,
    scratch,
    git,
    put,
    at: (d: string) => (date = d),
    commit(list: Record<string, string | null> = {}) {
      put(list);
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', 'x');
      return git('rev-parse', 'HEAD');
    },
    trend(...args: string[]) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } });
      return { code: r.status, out: `${r.stdout}${r.stderr}`, json: () => JSON.parse(r.stdout) };
    },
  };
}

describe.runIf(HERE)('trend.mjs', () => {
  it('says what got worse and what got better, in files, functions, loops, copies and dead code', () => {
    const r = repo();
    r.commit({
      'app/__init__.py': '',
      'app/shrinks.py': lines(700),
      'app/grows.py': lines(600),
      'app/gone.py': lines(520),
      'app/near.py': lines(200),
      'app/fn.py': fn('big', 130) + fn('fixed', 120),
      'app/loop_a.py': 'import app.loop_b\n',
      'app/loop_b.py': 'import app.loop_a\n',
      'app/one.py': helper('clean'),
      'app/used.py': 'import app.dead\n',
      'app/dead.py': 'y = 1\n',
      'tests/test_dead.py': 'import app.dead\n',
    });
    r.git('tag', 'start');
    r.commit({
      'app/shrinks.py': lines(300),
      'app/grows.py': lines(690),
      'app/gone.py': null,
      'app/new.py': lines(510, 'n'),
      'app/near.py': lines(420),
      'app/fn.py': fn('big', 160) + fn('fixed', 60) + fn('fresh', 101),
      'app/loop_b.py': '',
      'app/c.py': 'import app.d\n',
      'app/d.py': 'import app.c\n',
      'app/two.py': helper('slug'),
      'app/used.py': '',
    });
    const before = r.git('status', '--porcelain');
    const t = r.trend('--since', 'start', 'app', 'tests');
    expect(t.code, t.out).toBe(0);
    const [, worse, better] = /\nworse:\n([\s\S]*?)\n\nbetter:\n([\s\S]*?)\n\n/.exec(t.out) ?? [];
    expect(worse!.split('\n').map((l) => l.trim())).toEqual([
      'now a long file: app/new.py, 510 lines (new file)',
      'long file grew: app/grows.py, 600 to 690 lines',
      'on its way to 500 lines: app/near.py, 200 to 420 lines',
      'on its way to 500 lines: app/fn.py, 250 to 321 lines',
      'now a long function: fresh in app/fn.py, 101 lines',
      'long function grew: big in app/fn.py, 130 to 160 lines',
      'new import loop: app/c.py, app/d.py',
      'new copy: app/two.py:1 slug, same as app/one.py:1 clean',
      'now imported only by tests: app/dead.py',
    ]);
    expect(better!.split('\n').map((l) => l.trim())).toEqual([
      'no longer a long file: app/shrinks.py, 700 to 300 lines',
      'long file gone: app/gone.py, 520 lines',
      'no longer a long function: fixed in app/fn.py, 120 to 60 lines',
      'import loop gone: app/loop_a.py, app/loop_b.py',
    ]);
    expect(t.out).toMatch(/^files over 500 lines +3 +2$/m);
    expect(t.out).toMatch(/^functions over 100 lines +2 +2$/m);
    expect(t.out).toMatch(/^files in import loops +2 +2$/m);
    expect(t.out).toMatch(/^copied functions +0 +2$/m);
    // it only looks
    expect(r.git('status', '--porcelain')).toBe(before);
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(readdirSync(r.scratch)).toEqual([]);
    const j = r.trend('--json', '--since', 'start', 'app', 'tests').json();
    expect(j.parts[0].worse).toHaveLength(9);
    expect(j.parts[0].worse[0]).toMatchObject({ kind: 'long-file', file: 'app/new.py', now: 510 });
    expect(j.since.commit).toBe(r.git('rev-parse', 'start'));
  });

  it('a renamed or moved file is the same file, staged or not committed yet', () => {
    const r = repo();
    r.commit({ 'app/__init__.py': '', 'app/old.py': lines(600) + fn('big', 120) });
    mkdirSync(path.join(r.dir, 'app/sub'));
    renameSync(path.join(r.dir, 'app/old.py'), path.join(r.dir, 'app/sub/new.py'));
    r.git('add', '-A');
    const t = r.trend('--since', 'HEAD', 'app');
    expect(t.out).toMatch(/^nothing got better or worse/m);
    writeFileSync(path.join(r.dir, 'app/sub/new.py'), lines(650) + fn('big', 120));
    expect(r.trend('--since', 'HEAD', 'app').out).toContain('long file grew: app/sub/new.py, 720 to 770 lines');
  });

  it('a loop that grew or shrank, and copies of which only one was changed', () => {
    const r = repo();
    const ring = (names: string[]) => Object.fromEntries(names.map((n, i) => [`app/${n}.py`, `import app.${names[(i + 1) % names.length]}\n`]));
    r.commit({ 'app/__init__.py': '', ...ring(['a', 'b']), ...ring(['p', 'q', 'r']), 'app/one.py': helper('clean'), 'app/two.py': helper('slug'), 'app/three.py': helper('key'), 'app/x.py': helper('first').replace('40', '41'), 'app/y.py': helper('second').replace('40', '41') });
    r.git('tag', 'start');
    r.commit({ ...ring(['a', 'b', 'c']), ...ring(['p', 'q']), 'app/r.py': '', 'app/two.py': helper('slug').replace('"-"', '"_"'), 'app/y.py': null });
    const t = r.trend('--since', 'start', 'app');
    expect(t.out).toContain('import loop grew: 2 to 3 files, new in it: app/c.py');
    expect(t.out).toContain('import loop shrank: 3 to 2 files, out of it: app/r.py');
    expect(t.out).toMatch(/copies drifted apart: clean in app\/one\.py, key in app\/three\.py, slug in app\/two\.py; did the others need that change too\?/);
    expect(t.out).toContain('copy gone: second in app/y.py');
  });

  it('a long function that moved to another file is not a new one', () => {
    const r = repo();
    r.commit({ 'app/a.py': `${lines(30)}${fn('big', 130)}`, 'app/b.py': lines(30, 'b') });
    r.git('tag', 'start');
    r.commit({ 'app/a.py': lines(30), 'app/b.py': `${lines(30, 'b')}${fn('big', 130)}` });
    expect(r.trend('--since', 'start', 'app').out).toMatch(/^nothing got better or worse/m);
  });

  it('small growth is not reported, and the long file that changes most is named even when it stood still', () => {
    const r = repo();
    r.commit({ 'app/a.py': lines(600), 'app/b.py': lines(600, 'b') });
    r.git('tag', 'start');
    for (let i = 1; i < 4; i++) r.commit({ 'app/a.py': lines(600 + i) });
    const t = r.trend('--since', 'start', 'app');
    expect(t.out).toMatch(/^nothing got better or worse/m);
    expect(t.out).toMatch(/^still long and busy: app\/a\.py, 603 lines, changed in 3 commits since then$/m);
  });

  it('takes a date, and the first parent of the main line', () => {
    const r = repo();
    const first = r.commit({ 'app/a.py': lines(10) });
    r.at('2026-03-01T12:00:00Z');
    r.commit({ 'app/a.py': lines(20) });
    expect(r.trend('--json', '--since', '2026-02-01', 'app').json().since.commit).toBe(first);
  });

  it.each([
    ['a name that is neither', ['--since', 'v9.9'], /neither a commit, a tag nor a branch, nor a date/],
    ['a date before the first commit', ['--since', '2020-01-01'], /first commit.*2026-01-01/],
    ['a folder that did not exist then', ['--since', 'start', 'later'], /none of the folders .*later.* existed/],
    ['no folder', ['--since', 'start'], /Usage/],
  ])('says so for %s', (_name, args, message) => {
    const r = repo();
    r.commit({ 'app/a.py': lines(10) });
    r.git('tag', 'start');
    r.commit({ 'later/a.py': lines(10) });
    const t = r.trend(...args, ...(args.length === 2 && _name !== 'no folder' ? ['app'] : []));
    expect(t.out).toMatch(message);
    expect(t.code).toBe(2);
    expect(readdirSync(r.scratch)).toEqual([]);
  });

  it('a folder that is newer than the commit is named, and what is in it counts as new', () => {
    const r = repo();
    r.commit({ 'app/a.py': lines(10) });
    r.git('tag', 'start');
    r.commit({ 'later/a.py': lines(600) });
    const t = r.trend('--since', 'start', 'app', 'later');
    expect(t.code, t.out).toBe(0);
    expect(t.out).toContain('not there yet then: later');
    expect(t.out).toContain('now a long file: later/a.py, 600 lines (new file)');
  });

  it('works from a folder inside the repo, and passes --ignore on', () => {
    const r = repo();
    r.commit({ 'pkg/app/a.py': lines(10), 'other/x.py': lines(900) });
    r.git('tag', 'start');
    r.commit({ 'pkg/app/a.py': lines(600), 'pkg/app/gen/b.py': lines(900) });
    const t = spawnSync(process.execPath, [SCRIPT, '--since', 'start', '--ignore', 'app/gen', 'app'], { cwd: path.join(r.dir, 'pkg'), encoding: 'utf8', env: { ...process.env, TMPDIR: r.scratch } });
    expect(t.stdout, t.stderr).toContain('now a long file: app/a.py, 10 to 600 lines');
    expect(t.stdout).not.toContain('gen/b.py');
  });

  it('TypeScript: uses the installed packages of the repo for the old commit too, and leaves them alone', () => {
    const r = repo();
    mkdirSync(path.join(r.dir, 'node_modules'));
    for (const e of readdirSync(path.join(ROOT, 'node_modules'))) symlinkSync(path.join(ROOT, 'node_modules', e), path.join(r.dir, 'node_modules', e));
    writeFileSync(path.join(r.dir, 'node_modules/mine.txt'), 'keep');
    const fnTs = (n: number) => `export function big(a: number) {\n${'  a += 1;\n'.repeat(n - 2)}}\n`;
    r.commit({ '.gitignore': 'node_modules/\n', 'package.json': '{}\n', 'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }\n', 'src/a/a.ts': "import { b } from '@/src/b/b';\nexport const a = b;\n", 'src/b/b.ts': 'export const b = 1;\n', 'src/c.ts': fnTs(90) });
    r.git('tag', 'start');
    r.commit({ 'src/b/b.ts': "import { a } from '@/src/a/a';\nexport const b = 1;\nexport const d = a;\n", 'src/c.ts': fnTs(120) });
    const t = r.trend('--since', 'start', 'src');
    expect(t.code, t.out).toBe(0);
    expect(t.out).toContain('new import loop: src/a/a.ts, src/b/b.ts');
    expect(t.out).toContain('new loop between folders: src/a, src/b');
    expect(t.out).toContain('now a long function: big in src/c.ts, 90 to 120 lines');
    expect(readFileSync(path.join(r.dir, 'node_modules/mine.txt'), 'utf8')).toBe('keep');
    expect(readdirSync(r.scratch)).toEqual([]);
  });

  it('never fails because things got worse, and says what could not be compared', () => {
    const r = repo();
    r.commit({ 'app/a.py': 'def (\n', 'app/b.py': 'x = 1\n' });
    r.git('tag', 'start');
    r.commit({ 'app/a.py': lines(700) });
    const t = r.trend('--since', 'start', 'app');
    expect(t.code).toBe(0);
    expect(t.out).toMatch(/1 file could not be read then/);
  });

  const installed = (dir: string, skip: string[] = []) => {
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    for (const e of readdirSync(path.join(ROOT, 'node_modules'))) if (!skip.includes(e)) symlinkSync(path.join(ROOT, 'node_modules', e), path.join(dir, 'node_modules', e));
  };
  const nothing = /^nothing got better or worse/m;

  it.each(['npm', 'pnpm'])('a workspace (%s) where nothing changed has no new loop', (kind) => {
    const r = repo();
    installed(r.dir);
    for (const [at, to] of [['a', 'b'], ['b', 'a']]) {
      r.put({ [`packages/${at}/package.json`]: `{ "name": "@w/${at}", "main": "src/index.ts" }\n`, [`packages/${at}/src/index.ts`]: `import { ${to} } from '@w/${to}';\nexport const ${at} = 1;\nexport const u${at} = ${to};\n` });
    }
    const link = (base: string, name: string) => {
      mkdirSync(path.join(r.dir, base, 'node_modules/@w'), { recursive: true });
      symlinkSync(path.join(r.dir, 'packages', name), path.join(r.dir, base, 'node_modules/@w', name));
    };
    if (kind === 'npm') ['a', 'b'].forEach((n) => link('.', n));
    else {
      link('packages/a', 'b');
      link('packages/b', 'a');
    }
    r.commit({ '.gitignore': 'node_modules\n', 'package.json': '{ "workspaces": ["packages/*"] }\n' });
    const t = r.trend('--since', 'HEAD', 'packages');
    expect(t.out).toMatch(/^files in import loops +2 +2$/m);
    expect(t.out).toMatch(nothing);
    expect(existsSync(path.join(r.dir, 'packages/a/src/index.ts'))).toBe(true);
  });

  const small = (name: string) => `def ${name}(a):\n    return a.one.two(3, 4, [5, 6, 7])\n`; // size 14: counts when there are four
  it.each([
    ['both changed in the same way', { 'app/a.py': helper('x'), 'app/b.py': helper('y') }, { 'app/a.py': small('x'), 'app/b.py': small('y') }],
    ['one of four small ones is gone', Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`app/${n}.py`, small(n)])), { 'app/d.py': null }],
    ['one is marked as generated', { 'app/a.py': helper('x'), 'app/b.py': helper('y') }, { 'app/b.py': `# @generated\n${helper('y')}` }],
    ['one calls the other now', { 'app/a.py': helper('x'), 'app/b.py': helper('y') }, { 'app/b.py': 'from app.a import x\n\n\ndef y(raw):\n    return x(raw)\n' }],
  ])('copies did not drift apart when %s', (_name, a, b) => {
    const r = repo();
    r.commit({ 'app/__init__.py': '', ...(a as Record<string, string>) });
    r.git('tag', 'start');
    r.commit(b as Record<string, string | null>);
    const t = r.trend('--since', 'start', 'app');
    expect(t.out).toMatch(/^copied functions +[24] /m);
    expect(t.out).not.toContain('drifted');
  });
  it('copies that were renamed or moved are not new copies', () => {
    const r = repo();
    r.commit({ 'app/a.py': helper('x'), 'app/b.py': helper('y') });
    r.git('tag', 'start');
    r.commit({ 'app/a.py': helper('p'), 'app/b.py': '', 'app/other.py': helper('q') });
    expect(r.trend('--since', 'start', 'app').out).toMatch(nothing);
  });

  it('does not write to the index of the repo', () => {
    const r = repo();
    r.commit({ 'app/a.py': lines(10) });
    utimesSync(path.join(r.dir, 'app/a.py'), new Date(0), new Date(0)); // git would like to note this
    const index = () => [readFileSync(path.join(r.dir, '.git/index')).toString('hex'), statSync(path.join(r.dir, '.git/index')).ino];
    const before = index();
    r.trend('--since', 'HEAD', 'app');
    expect(index()).toEqual(before);
  });

  it('does not follow a link that was there then out of its temp folder', () => {
    const r = repo();
    const outside = temp('trend-outside-');
    symlinkSync(outside, path.join(r.dir, 'pkg'));
    r.commit();
    r.git('tag', 'start');
    rmSync(path.join(r.dir, 'pkg'));
    r.commit({ 'pkg/app/a.py': lines(3) });
    mkdirSync(path.join(r.dir, 'pkg/node_modules'));
    const t = spawnSync(process.execPath, [SCRIPT, '--since', 'start', 'app'], { cwd: path.join(r.dir, 'pkg'), encoding: 'utf8', env: { ...process.env, TMPDIR: r.scratch } });
    expect(t.status).toBe(2);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(r.scratch)).toEqual([]);
  });

  it('leaves submodules out, and says so', () => {
    const lib = repo();
    lib.commit({ 'big.py': lines(600) });
    const r = repo();
    r.put({ 'app/a.py': lines(3) });
    r.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib.dir, 'app/vend');
    r.commit();
    const t = r.trend('--since', 'HEAD', 'app');
    expect(t.out).toMatch(nothing);
    expect(t.out).toContain('submodules are left out: app/vend');
  });

  it('a renamed folder in a loop, a loop that fell in two, a folder that is gone', () => {
    const r = repo();
    installed(r.dir);
    r.commit({ '.gitignore': 'node_modules\n', 'package.json': '{}\n', 'src/a/a.ts': "import { b } from '../b/b';\nexport const a = b;\n", 'src/b/b.ts': "import { a } from '../a/a';\nexport const b = 1;\nexport const c = a;\n", 'old/x.ts': 'export const x = 1;\n' });
    r.git('tag', 'start');
    mkdirSync(path.join(r.dir, 'src/z'));
    renameSync(path.join(r.dir, 'src/b/b.ts'), path.join(r.dir, 'src/z/b.ts'));
    r.commit({ 'src/a/a.ts': "import { b } from '../z/b';\nexport const a = b;\n", 'old/x.ts': null });
    rmSync(path.join(r.dir, 'old'), { recursive: true, force: true });
    const t = r.trend('--since', 'start', 'src', 'old');
    expect(t.out).toMatch(nothing);
    expect(t.out).toContain('no longer there: old');
    const p = repo();
    p.commit({ 'app/__init__.py': '', 'app/a.py': 'import app.b\n', 'app/b.py': 'import app.a\nimport app.c\n', 'app/c.py': 'import app.d\n', 'app/d.py': 'import app.c\nimport app.a\n' });
    p.git('tag', 'start');
    p.commit({ 'app/b.py': 'import app.a\n', 'app/d.py': 'import app.c\n' });
    expect(p.trend('--since', 'start', 'app').out).toContain('import loop fell apart: 4 files, now in 2 loops');
  });

  it('dates: a day means its start, and a day that does not exist is refused', () => {
    const r = repo();
    const first = r.commit({ 'app/a.py': lines(10) });
    r.at('2026-03-01T00:30:00Z');
    r.commit({ 'app/a.py': lines(20) });
    const since = (d: string) => r.trend('--json', '--since', d, 'app');
    expect(since('2026-03-01 00:10 +0000').json().since.commit).toBe(first);
    for (const bad of ['2026-02-31', '2026-03-01 99:99', '2026-13-01']) expect(since(bad).code, bad).toBe(2);
    const local = spawnSync(process.execPath, [SCRIPT, '--json', '--since', '2026-03-01', 'app'], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
    expect(JSON.parse(local.stdout).since.commit).toBe(first);
  });

  it('says so when the commit is on another branch, and when there is no temp folder', () => {
    const r = repo();
    r.commit({ 'app/a.py': lines(10) });
    r.git('switch', '-q', '-c', 'side');
    r.commit({ 'app/b.py': lines(10, 'b') });
    r.git('switch', '-q', 'main');
    r.commit({ 'app/c.py': lines(10, 'c') });
    expect(r.trend('--since', 'side', 'app').out).toContain('side is not part of this branch');
    const t = spawnSync(process.execPath, [SCRIPT, '--since', 'HEAD', 'app'], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, TMPDIR: '/does/not/exist' } });
    expect([t.status, t.stderr]).toEqual([2, expect.stringMatching(/^trend: no temp folder/)]);
  });

  it('files outside a sparse checkout are not gone', () => {
    const r = repo();
    r.commit({ 'app/a/x.py': lines(600), 'app/b/y.py': lines(600, 'y') });
    r.git('sparse-checkout', 'set', 'app/b');
    const t = r.trend('--since', 'HEAD', 'app');
    expect(t.out).toMatch(nothing);
    expect(t.out).toMatch(/1 file is outside this sparse checkout/);
  });

  const step = (a: Record<string, string | null>, b: Record<string, string | null>) => {
    const r = repo();
    r.commit({ 'app/__init__.py': '', ...a });
    r.git('tag', 'start');
    r.commit(b);
    return r.trend('--since', 'start', 'app').out;
  };
  const fixed = (name: string) => helper(name).replace('40', '50');
  it('copies: the same fix in all of them is no news; in some of them it is drift and nothing else', () => {
    const two = { 'app/a.py': helper('x'), 'app/b.py': helper('y') };
    expect(step(two, { 'app/a.py': fixed('x'), 'app/b.py': fixed('y') })).toMatch(nothing);
    const some = step({ ...two, 'app/c.py': helper('z') }, { 'app/a.py': fixed('x'), 'app/b.py': fixed('y') });
    expect(some).toContain('copies drifted apart: x in app/a.py, y in app/b.py, z in app/c.py');
    expect(some).not.toContain('new copy');
  });
  it('copies: one drifts while another one is added, both are said', () => {
    const t = step({ 'app/a.py': helper('x'), 'app/b.py': helper('y') }, { 'app/b.py': fixed('y'), 'app/c.py': helper('z') });
    expect(t).toContain('copies drifted apart: x in app/a.py, y in app/b.py');
    expect(t).toContain('new copy: app/c.py:1 z, same as app/a.py:1 x');
  });
  it('copies: one that calls the other now is merged, however long the call is', () => {
    const t = step({ 'app/a.py': helper('x'), 'app/b.py': helper('y') }, { 'app/b.py': 'from app.a import x\n\n\ndef y(raw):\n    """Kept for old callers."""\n    return x(\n        raw,\n    ) or (\n        None\n    )\n' });
    expect(t).not.toContain('drifted');
    expect(t).toContain('copy gone: y in app/b.py');
  });

  it.each(['folder', 'name'])('a workspace whose %s was changed has no new loop', (what) => {
    const r = repo();
    installed(r.dir);
    const pkg = (dir: string, name: string, other: string) => r.put({ [`packages/${dir}/package.json`]: `{ "name": "${name}", "main": "src/index.ts" }\n`, [`packages/${dir}/src/index.ts`]: `import * as o from '${other}';\nexport const x = 1;\nexport const y = o;\n` });
    const links = (map: Record<string, string>) => {
      rmSync(path.join(r.dir, 'node_modules/@w'), { recursive: true, force: true });
      mkdirSync(path.join(r.dir, 'node_modules/@w'));
      for (const [n, d] of Object.entries(map)) symlinkSync(path.join(r.dir, 'packages', d), path.join(r.dir, 'node_modules/@w', n));
    };
    pkg('a', '@w/a', '@w/b');
    pkg('b', '@w/b', '@w/a');
    r.commit({ '.gitignore': 'node_modules\n', 'package.json': '{ "workspaces": ["packages/*"] }\n' });
    r.git('tag', 'start');
    if (what === 'folder') {
      r.git('mv', 'packages/b', 'packages/bee');
      links({ a: 'a', b: 'bee' });
    } else {
      pkg('a', '@w/a', '@w/bb');
      pkg('b', '@w/bb', '@w/a');
      links({ a: 'a', bb: 'b' });
    }
    r.commit();
    const t = r.trend('--since', 'start', 'packages');
    expect(t.out).toMatch(/^files in import loops +2 +2$/m);
    expect(t.out).not.toContain('loop: ');
  });

  it('a loop outside a sparse checkout is not gone, and a submodule is refused as a source folder', () => {
    const r = repo();
    r.commit({ 'app/a/__init__.py': '', 'app/a/p.py': 'import app.a.q\n', 'app/a/q.py': 'import app.a.p\n', 'app/b/y.py': lines(3) });
    r.git('sparse-checkout', 'set', 'app/b');
    expect(r.trend('--since', 'HEAD', 'app').out).toMatch(nothing);
    const s = repo();
    s.commit();
    s.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', r.dir, 'vend');
    s.commit({ 'app/a.py': lines(3) });
    expect(s.trend('--since', 'HEAD', 'vend').out).toMatch(/vend is a submodule.*run this inside it/);
  });
});
