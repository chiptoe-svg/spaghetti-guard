// limits.mjs on Python files ("languages": ["python"]), through real git commits and pushes.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = path.resolve(__dirname, '../..');
const HERE = existsSync(path.join(ROOT, 'scripts/arch/limits.mjs')) && spawnSync('python3', ['--version']).status === 0;
const WITH_JS = existsSync(path.join(ROOT, 'node_modules/eslint'));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'limits-py-'));
  dirs.push(d);
  return d;
};

type Config = Record<string, unknown>;
const CONFIG: Config = {
  languages: ['python'],
  levels: 'strict',
  folders: ['app'],
  maxFileLines: 20,
  maxFunctionLines: 8,
  boundaries: [
    { name: 'database', packages: ['psycopg', 'google.cloud.storage'], only: ['app/db'] },
    { name: 'settings', env: true, only: ['app/config.py'] },
  ],
};
const lines = (n: number) => Array.from({ length: n }, (_, i) => `a${i} = ${i}\n`).join('');
const fn = (name: string, body: number) => `def ${name}():\n${'    pass\n'.repeat(body - 1)}`;

/** A committed Python repo: big.py (30 lines, listed), old.py (one listed import). No node_modules unless asked. */
function repo(config: Config = CONFIG, extra: Record<string, string> = {}, nodeModules = false) {
  const dir = temp();
  const run = (cmd: string, args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a: string[]) => run('git', a);
  const limits = (...a: string[]) => run('node', ['scripts/arch/limits.mjs', ...a]);
  const put = (f: string, c: string) => {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), c);
  };
  const commit = (m = 'x') => {
    git('add', '-A');
    return git('commit', '-q', '-m', m);
  };
  const settings = (c: Config) => put('limits.config.json', JSON.stringify(c));
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.githooks']]) git('config', k!, v!);
  mkdirSync(path.join(dir, 'scripts/arch'), { recursive: true });
  for (const f of ['limits.mjs', 'measure_python.py']) cpSync(path.join(ROOT, 'scripts/arch', f), path.join(dir, 'scripts/arch', f));
  mkdirSync(path.join(dir, '.githooks'));
  cpSync(path.join(ROOT, '.githooks/limits-gate.sh'), path.join(dir, '.githooks/limits-gate.sh'));
  for (const [hook, mode] of [['pre-commit', 'commit'], ['pre-merge-commit', 'commit'], ['pre-push', 'push "$1"']]) {
    writeFileSync(path.join(dir, '.githooks', hook!), `#!/bin/sh\n"$(dirname "$0")/limits-gate.sh" ${mode} || exit 1\n`, { mode: 0o755 });
  }
  if (nodeModules) symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  put('.gitignore', 'node_modules\n__pycache__\n');
  settings(config);
  put('app/__init__.py', '');
  put('app/big.py', lines(30));
  put('app/old.py', 'import psycopg\n');
  put('app/db/q.py', 'import psycopg\n');
  put('app/config.py', 'import os\nURL = os.environ["URL"]\n');
  for (const [f, c] of Object.entries(extra)) put(f, c);
  const init = limits('--update', '--init');
  expect(init.code, init.out).toBe(0);
  const first = commit('init');
  expect(first.code, first.out).toBe(0);
  const list = () => JSON.parse(run('cat', ['.limits-baseline.json']).out);
  return { dir, run, git, limits, put, commit, settings, list };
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

describe.runIf(HERE)('Python limits', () => {
  it('lists what is there today, without ESLint or node_modules', () => {
    const r = repo();
    expect(r.list()).toEqual({ 'app/big.py': { fileLines: 30 }, 'app/old.py': { boundaries: { database: 1 } } });
    expect(r.limits().out).toContain('limits ok');
  });

  it('is checked at push too, with the pushed copy of the reader', () => {
    const r = repo();
    const bare = temp();
    r.run('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare);
    expect(r.git('push', '-q', 'origin', 'main').code).toBe(0);
    r.put('app/x.py', 'import psycopg\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'x');
    rmSync(path.join(r.dir, 'scripts/arch/measure_python.py'));
    const p = r.git('push', '-q', 'origin', 'main');
    expect(p.out).toContain('boundary database app/x.py:1');
    expect(p.code).not.toBe(0);
  });

  it('says so when the reader is not committed, and when it changes', () => {
    const r = repo();
    r.put('scripts/arch/measure_python.py', `${r.run('cat', ['scripts/arch/measure_python.py']).out}# changed\n`);
    const changed = r.commit();
    expect(changed.code, changed.out).toBe(0);
    expect(changed.out).toMatch(/!!! .*measure_python\.py changed in this commit: the owner must approve this/);
    r.git('rm', '-q', 'scripts/arch/measure_python.py');
    const gone = r.commit();
    expect(gone.out).toContain('measure_python.py is missing next to limits.mjs');
    expect(gone.code).not.toBe(0);
  });

  it('never runs the code it reads, and takes nothing from the folder it runs in', () => {
    const r = repo();
    r.put('ast.py', 'open("ran", "w")\n');
    r.put('app/x.py', 'open("ran", "w")\n');
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(existsSync(path.join(r.dir, 'ran'))).toBe(false);
  });

  it('uses the Python of the repo when there is one, since that can read newer syntax', () => {
    const r = repo();
    const real = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
    r.put('.venv/bin/python', `#!/bin/sh\necho used > "${r.dir}/venv-used"\nexec ${real} "$@"\n`);
    spawnSync('chmod', ['+x', path.join(r.dir, '.venv/bin/python')]);
    expect(r.limits().code).toBe(0);
    expect(existsSync(path.join(r.dir, 'venv-used'))).toBe(true);
    r.put('.venv/bin/python', '#!/bin/sh\nexit 3\n');
    expect(r.limits().out).toContain('limits ok');
  });

  it.each([
    ['an encoding line', '# -*- coding: shift_jis -*-\nx = "\x95\x5c"\nimport psycopg\n', 'boundary database app/x.py:3'],
    ['a latin-1 name', '# coding: latin-1\ncaf\xe9 = 1\nimport psycopg\n', 'boundary database app/x.py:3'],
  ])('reads a file with %s the way Python does', (_n, bytes, says) => {
    const r = repo();
    writeFileSync(path.join(r.dir, 'app/x.py'), Buffer.from(bytes, 'latin1'));
    expect(r.commit().out).toContain(says);
  });

  it('asks the next Python about a file that the first one cannot read', () => {
    const r = repo();
    const real = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
    // a stand-in for an old Python: it finds a syntax error in every file that holds MATCH
    r.put('old.py', `import json, sys, subprocess
q = json.load(sys.stdin)
a = json.loads(subprocess.run(["${real}", *sys.argv[1:]], input=json.dumps(q), capture_output=True, text=True).stdout)
a["texts"] = [{"error": "invalid syntax", "line": 1} if "MATCH" in t else x for t, x in zip(q["texts"], a["texts"])]
print(json.dumps(a))
`);
    r.put('.venv/bin/python', `#!/bin/sh\nexec ${real} "${r.dir}/old.py" "$@"\n`);
    spawnSync('chmod', ['+x', path.join(r.dir, '.venv/bin/python')]);
    r.put('app/x.py', '# MATCH\nimport psycopg\n');
    expect(r.limits().out).toContain('boundary database app/x.py:2');
  });

  it('a worktree uses the .venv of the main checkout', () => {
    const r = repo();
    const real = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
    r.put('.venv/bin/python', `#!/bin/sh\necho used > "${r.dir}/venv-used"\nexec ${real} "$@"\n`);
    spawnSync('chmod', ['+x', path.join(r.dir, '.venv/bin/python')]);
    const tree = path.join(temp(), 'tree');
    r.git('worktree', 'add', '-q', tree);
    expect(r.run('sh', ['-c', `cd "${tree}" && node scripts/arch/limits.mjs`]).out).toContain('limits ok');
    expect(existsSync(path.join(r.dir, 'venv-used'))).toBe(true);
  });

  it('a file that cannot be read stops only the commits that touch it', () => {
    const r = repo();
    r.put('app/x.py', 'def f(:\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'broken');
    r.put('app/fine.py', 'a = 1\n');
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(c.out).toContain('warning: cannot read app/x.py:1');
    r.put('app/x.py', 'def g(:\n');
    expect(r.commit().code).not.toBe(0);
  });

  it('merging in a file that this Python cannot read is not refused, and --update still works', () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'feat');
    r.put('app/fine.py', 'a = 1\n');
    expect(r.commit().code).toBe(0);
    r.git('checkout', '-q', 'main');
    r.put('app/x.py', 'def f(:\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'newer syntax');
    r.git('checkout', '-q', 'feat');
    const m = r.git('merge', '-q', '-m', 'merge', 'main');
    expect(m.code, m.out).toBe(0);
    r.git('mv', 'app/big.py', 'app/large.py');
    const u = r.limits('--update');
    expect(u.code, u.out).toBe(0);
    expect(u.out).toContain('warning: cannot read app/x.py:1');
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
  });

  it('--update keeps the entry of a listed file that it cannot read', () => {
    const r = repo();
    r.put('app/old.py', 'import psycopg\ndef f(:\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'broken');
    expect(r.limits('--update').code).toBe(0);
    expect(r.list()['app/old.py']).toEqual({ boundaries: { database: 1 } });
  });

  it('text outside ASCII is read whatever the console of the machine uses, and an odd encoding line is only that file\'s problem', () => {
    const r = repo();
    r.put('app/x.py', '# caf\u00e9 \u8868\nimport psycopg\n');
    const text = { input: JSON.stringify({ texts: [Buffer.from('# caf\u00e9 \u8868\nimport psycopg\n').toString('latin1'), '# coding: rot13\n'] }), encoding: 'utf8' as const, env: { ...process.env, PYTHONIOENCODING: 'cp1252' } };
    const said = JSON.parse(spawnSync('python3', [path.join(ROOT, 'scripts/arch/measure_python.py')], text).stdout);
    expect(said.texts[0].imports).toHaveLength(1);
    expect(said.texts[1].error).toBeTruthy();
  });

  it('new settings are not refused because an older version of a file could not be read', () => {
    const { languages: _l, ...js } = CONFIG;
    const r = repo({ ...js, languages: ['python'], ignore: ['app/p2.py'] }, { 'app/p2.py': 'print "x"\n' });
    r.put('app/p2.py', 'print("x")\n');
    r.settings({ ...js, languages: ['python'] });
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
  });

  it('counts a function with a long f-string the same on every Python, and code beside a loose string as code', () => {
    const r = repo();
    r.put('app/x.py', `def f(a):\n    return f\"\"\"\n${'    {a}\n'.repeat(12)}    \"\"\"\n`);
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    r.put('app/y.py', `def f():\n${'    pass; ""\n'.repeat(12)}`);
    expect(r.commit().out).toContain("Function 'f', 13 lines");
  });

  it('sees import_module(name=...)', () => {
    const r = repo();
    r.put('app/x.py', 'from importlib import import_module\np = import_module(name="psycopg")\n');
    expect(r.commit().out).toContain('boundary database app/x.py:2');
  });

  it('replays Python history', () => {
    const r = repo();
    r.put('app/x.py', 'import psycopg\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'x');
    r.put('app/y.py', 'def f(:\n');
    r.git('add', '-A');
    r.git('commit', '-q', '--no-verify', '-m', 'broken');
    const out = r.limits('--replay');
    expect(out.code, out.out).toBe(0);
    expect(out.out).toContain('boundary database: 1 of 2');
  });

  it('writes the section in Python words', () => {
    const r = repo();
    r.limits('--guide');
    const text = r.run('cat', ['CLAUDE.md']).out;
    expect(text).toContain('Only `app/config.py` may read `os.environ`.');
    expect(text).not.toContain('process.env');
  });
});

describe.runIf(HERE)('Python: a commit is blocked when', () => {
  const cases = [
    ['a new file is too long', 'app/x.py', lines(21), 'file-too-long app/x.py: 21 lines of code, the limit is 20'],
    ['a function is too long', 'app/x.py', fn('f', 9), "function-too-long app/x.py: Function 'f', 9 lines of code, the limit is 8"],
    ['a method is too long', 'app/x.py', `class A:\n${fn('f', 9).replace(/^/gm, '    ').trimEnd()}\n`, "Function 'A.f', 9 lines"],
    ['a package is imported', 'app/x.py', 'import psycopg\n', 'boundary database app/x.py:1'],
    ['a submodule is imported', 'app/x.py', 'import psycopg.rows as rows\n', 'boundary database'],
    ['it is imported from', 'app/x.py', 'from psycopg import connect\n', 'boundary database'],
    ['a dotted package is imported as a name', 'app/x.py', 'from google.cloud import storage\n', 'boundary database'],
    ['it is imported inside a function', 'app/x.py', 'def f():\n    import psycopg\n    return psycopg\n', 'boundary database app/x.py:2'],
    ['it is imported by name at run time', 'app/x.py', 'import importlib\np = importlib.import_module("psycopg")\n', 'boundary database app/x.py:2'],
    ['it is imported with __import__', 'app/x.py', 'p = __import__("psycopg")\n', 'boundary database'],
    ['os.environ is read', 'app/x.py', 'import os\nP = os.environ["P"]\n', 'boundary settings app/x.py:2: 1 import(s) or use(s) of os.environ'],
    ['os.getenv is called', 'app/x.py', 'import os\nP = os.getenv("P")\n', 'boundary settings'],
    ['os is renamed', 'app/x.py', 'import os as o\nP = o.environ.get("P")\n', 'boundary settings'],
    ['environ is imported', 'app/x.py', 'from os import environ\nP = environ["P"]\n', 'boundary settings app/x.py:1'],
    ['the file has Windows line ends and a BOM', 'app/x.py', '\ufeff' + 'import psycopg\r\n', 'boundary database app/x.py:1:'],
    ['the file does not parse', 'app/x.py', 'def f(:\n', 'cannot read app/x.py:1'],
  ] as const;
  const c = together(cases);
  it.each(cases.map((x, i) => [x[0], i] as const))('%s', (_name, i) => {
    const [, file, , message] = cases[i]!;
    expect(c.said(i), c.all.out).toContain(message.replace(file, c.at(i)));
    expect(c.said(i)).not.toMatch(/^warning/m);
    expect(c.all.code).not.toBe(0);
  });
});

describe.runIf(HERE)('Python: a commit is let through with', () => {
  const cases = [
    ['blank lines, comments and docstrings', 'app/x.py', `"""${'doc\n'.repeat(30)}"""\n# c\n\n${lines(19)}`],
    ['a long query inside a function', 'app/x.py', `def f():\n    return """\n${'  select 1\n'.repeat(15)}    """\n`],
    ['an import for type checking only', 'app/x.py', 'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import psycopg\n'],
    ['a package whose name only starts the same', 'app/x.py', 'import psycopg_pool\nfrom google.cloud import storage_v2\n'],
    ['a local module of that name, imported with a dot', 'app/x.py', 'from . import psycopg\nfrom .psycopg import y\n'],
    ['other uses of os', 'app/x.py', 'import os\nP = os.path.join("a", "b")\nenviron = 1\n'],
    ['a name that only looks like os', 'app/x.py', 'class os: environ = {}\nP = os.environ\n'],
    ['a test', 'app/tests/test_x.py', `import psycopg\n${lines(30)}`],
    ['generated code', 'app/x_pb2.py', lines(30)],
    ['the folder that may', 'app/db/new.py', 'import psycopg\n'],
  ] as const;
  // One new file that is too long, so that the check has something to say about this commit.
  const c = together(cases, { 'app/long.py': lines(21) });
  it.each(cases.map((x, i) => [x[0], i] as const))('%s', (_name, i) => {
    expect(c.all.out).toContain('file-too-long app/long.py');
    expect(c.said(i)).toBe('');
  });
});

describe.runIf(HERE && WITH_JS)('both languages', () => {
  const BOTH = { ...CONFIG, languages: ['js', 'python'] };
  it('are checked in one commit under one set of rules', () => {
    const r = repo(BOTH, {}, true);
    r.put('app/x.py', 'import psycopg\n');
    r.put('app/x.js', 'export const p = process.env.P;\n');
    const c = r.commit();
    expect(c.out).toContain('boundary database app/x.py:1');
    expect(c.out).toMatch(/boundary settings app\/x\.js:1: 1 import\(s\) or use\(s\) of process\.env/);
  });

  it('Python stays out until the settings name it, and says so; adding it later lists what is there', () => {
    const { languages: _l, ...js } = CONFIG;
    const r = repo(js, { 'app/a.js': 'export const a = 1;\n' }, true);
    expect(r.list()).toEqual({});
    expect(r.limits('--update').out).toContain('Python files there are not checked: "languages" does not name python');
    r.settings(BOTH);
    expect(r.limits('--update').code).toBe(0);
    const c = r.commit();
    expect(c.code, c.out).toBe(0);
    expect(Object.keys(r.list())).toEqual(['app/big.py', 'app/old.py']);
  });

  it('refuses a language it does not know', () => {
    const r = repo();
    r.settings({ ...CONFIG, languages: ['ruby'] });
    expect(r.limits().out).toContain('languages must list js, python or both');
  });
});
