import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// These tests start git and node processes; under a parallel run they can pass vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });
import { addedEntries, checkBaselineGrowth, sortEntries } from '../../scripts/arch/check-deps.mjs';

describe('addedEntries', () => {
  it('returns entries new in the second list', () => {
    expect(addedEntries([{ a: 1 }], [{ a: 1 }, { b: 2 }])).toEqual([{ b: 2 }]);
  });
  it('stale entries are ignored and dropped on update', () => {
    expect(addedEntries([{ a: 1 }, { b: 2 }], [{ a: 1 }])).toEqual([]);
  });
});

describe('sortEntries', () => {
  it('gives the same order for shuffled input', () => {
    const a = [{ z: 1 }, { a: 2 }, ['m', 'n'], { a: 1 }];
    const b = [a[2], a[3], a[0], a[1]];
    expect(sortEntries(a)).toEqual(sortEntries(b));
  });
});

describe('checkBaselineGrowth', () => {
  it('baseline grown versus HEAD fails', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'baseline-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    const A = { rule: 'A' };
    const B = { rule: 'B' };
    writeFileSync(path.join(dir, 'base.json'), JSON.stringify([A]));
    git('add', 'base.json');
    git('commit', '-q', '-m', 'x', '--no-gpg-sign');
    expect(checkBaselineGrowth(dir, ['base.json'])[0]!.added).toEqual([]);
    writeFileSync(path.join(dir, 'base.json'), JSON.stringify([A, B]));
    const res = checkBaselineGrowth(dir, ['base.json']);
    expect(res).toHaveLength(1);
    expect(res[0]!.added).toEqual([B]);
  });
  it('a file absent at HEAD yields no entry', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'baseline-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(path.join(dir, 'new.json'), '[1]');
    expect(checkBaselineGrowth(dir, ['new.json'])).toEqual([]);
  });
});

// ---- gate behavior, run as a subprocess against a tiny fixture repo ----
const SCRIPT = path.resolve(__dirname, '../../scripts/arch/check-deps.mjs');
const KNOWN_FILE = '.dependency-cruiser-known-violations.json';
const CYCLES_FILE = '.module-cycles-baseline.json';
const CONFIG = `module.exports = { forbidden: [{ name: 'no-upward', severity: 'error', from: { path: '^lib/low' }, to: { path: '^lib/high' } }] };\n`;

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'gate-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  mkdirSync(path.join(dir, 'lib/low'), { recursive: true });
  mkdirSync(path.join(dir, 'lib/high'), { recursive: true });
  writeFileSync(path.join(dir, 'lib/high/a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(dir, 'lib/low/b.ts'), 'export const b = 1;\n');
  writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), CONFIG);
  return { dir, git };
}
function run(dir: string, ...args: string[]) {
  return runEnv(dir, {}, ...args);
}
function runEnv(dir: string, extra: Record<string, string>, ...args: string[]) {
  const r = spawnSync('node', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib', ...extra },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const violate = (dir: string) =>
  writeFileSync(path.join(dir, 'lib/low/b.ts'), "import { a } from '../high/a';\nexport const b = a;\n");
const clean = (dir: string) => writeFileSync(path.join(dir, 'lib/low/b.ts'), 'export const b = 1;\n');
const read = (dir: string, f: string) => readFileSync(path.join(dir, f), 'utf8');

describe('lint:deps gate', () => {
  it('passes a clean fixture and fails on a new upward import', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    expect(run(dir).code).toBe(0);
    violate(dir);
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('no-upward lib/low/b.ts');
  });

  it('--update refuses to grow a baseline and leaves both files untouched', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    const before = [read(dir, KNOWN_FILE), read(dir, CYCLES_FILE)];
    violate(dir);
    const r = run(dir, '--update');
    expect(r.code).toBe(1);
    expect(r.out).toContain('never add to the baseline');
    expect([read(dir, KNOWN_FILE), read(dir, CYCLES_FILE)]).toEqual(before);
  });

  it('a stale baseline entry does not fail check and --update removes it', () => {
    const { dir } = fixture();
    violate(dir);
    expect(run(dir, '--update', '--init').code).toBe(0); // first run: file absent, allowed to start non-empty
    expect(JSON.parse(read(dir, KNOWN_FILE))).toHaveLength(1);
    expect(run(dir).code).toBe(0);
    clean(dir);
    expect(run(dir).code).toBe(0);
    expect(run(dir, '--update', '--init').code).toBe(0);
    expect(JSON.parse(read(dir, KNOWN_FILE))).toEqual([]);
  });

  it('fails clearly when dependency-cruiser cannot run', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), 'module.exports = {{{;\n');
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('layer check could not run');
  });

  it('fails when zero modules are cruised', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    mkdirSync(path.join(dir, 'empty-root'));
    const r = spawnSync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'empty-root' },
    });
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain('layer check could not run');
    // The commonest real cause is a missing TypeScript compiler; the message must name it.
    expect(`${r.stdout}${r.stderr}`).toContain('typescript');
  });

  it('fails on a baseline grown in the index even when the working copy is reverted', () => {
    const { dir, git } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    git('add', '.');
    git('commit', '-q', '-m', 'base', '--no-gpg-sign');
    writeFileSync(path.join(dir, KNOWN_FILE), JSON.stringify([{ rule: { name: 'sneaky' } }]));
    git('add', KNOWN_FILE);
    writeFileSync(path.join(dir, KNOWN_FILE), '[]\n'); // working copy back to HEAD content
    expect(read(dir, KNOWN_FILE)).toBe('[]\n');
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('index');
  });

  it('fails when a baseline present at HEAD is deleted from the working copy', () => {
    const { dir, git } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    git('add', '.');
    git('commit', '-q', '-m', 'base', '--no-gpg-sign');
    rmSync(path.join(dir, CYCLES_FILE));
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline missing');
  });

  it('treats empty ARCH_* env vars as unset, so the rules still apply', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    violate(dir);
    const env = { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib', ARCH_CONFIG: '  ' };
    const r = spawnSync('node', [SCRIPT], { cwd: dir, encoding: 'utf8', env });
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain('no-upward lib/low/b.ts');
  });
});

const writeBaselines = (dir: string) => {
  writeFileSync(path.join(dir, KNOWN_FILE), '[]\n');
  writeFileSync(path.join(dir, CYCLES_FILE), '[]\n');
};

// ---- review fixes: baseline laundering, index snapshot, missing deps, loops, unmapped ----
function committedBase() {
  const f = fixture();
  expect(run(f.dir, '--update', '--init').code).toBe(0);
  f.git('add', '.');
  f.git('commit', '-q', '-m', 'base', '--no-gpg-sign');
  return f;
}

describe('baseline presence', () => {
  it('fails when a baseline is git rm-ed', () => {
    const { dir, git } = committedBase();
    git('rm', '-q', KNOWN_FILE);
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline missing');
  });

  it('fails when a baseline is removed from the index but kept in the working copy', () => {
    const { dir, git } = committedBase();
    git('rm', '-q', '--cached', CYCLES_FILE);
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline missing');
  });

  it('--update refuses to create a missing baseline without --init', () => {
    const { dir } = fixture();
    const r = run(dir, '--update');
    expect(r.code).toBe(1);
    expect(r.out).toContain('--init');
    expect(existsSync(path.join(dir, KNOWN_FILE))).toBe(false);
    expect(existsSync(path.join(dir, CYCLES_FILE))).toBe(false);
  });

  it('git rm then --update --init with a new violation is still caught by the growth guard', () => {
    const { dir, git } = committedBase();
    git('rm', '-q', KNOWN_FILE);
    violate(dir);
    expect(run(dir, '--update', '--init').code).toBe(0);
    git('add', '-A');
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline grown');
  });
});

describe('--staged checks the index, not the working copy', () => {
  it('an unstaged upward import does not fail a staged clean change', () => {
    const { dir, git } = committedBase();
    violate(dir); // unstaged, someone else's edit
    writeFileSync(path.join(dir, 'lib/high/a.ts'), 'export const a = 2;\n');
    git('add', 'lib/high/a.ts');
    expect(run(dir, '--staged').code).toBe(0);
    expect(run(dir).code).toBe(1); // interactive mode still sees the working tree
  });

  it('a staged upward import fixed only in the working copy still fails', () => {
    const { dir, git } = committedBase();
    violate(dir);
    git('add', 'lib/low/b.ts');
    clean(dir); // working copy fixed, index not
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('no-upward lib/low/b.ts');
    expect(run(dir).code).toBe(0);
  });

  it('cleans up its snapshot directory', () => {
    const { dir } = committedBase();
    const tmp = mkdtempSync(path.join(tmpdir(), 'tmproot-'));
    violate(dir);
    runEnv(dir, { TMPDIR: tmp }, '--staged');
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe('missing dependency-cruiser', () => {
  it('says to install the dependencies, naming no single package manager', () => {
    const { dir } = fixture();
    writeBaselines(dir);
    const r = runEnv(dir, { ARCH_DEPCRUISE_BIN: path.join(dir, 'no-such-bin') });
    expect(r.code).toBe(1);
    expect(r.out).toContain('dependency-cruiser not installed');
    expect(r.out).toContain('install the dependencies (pnpm install / npm install)');
    expect(r.out).not.toContain('run `pnpm install`');
  });
});

describe('module loops end to end', () => {
  it('a new module loop fails the gate with module-loop', () => {
    const { dir } = fixture();
    writeFileSync(path.join(dir, 'lib/high/a.ts'), "import { b } from '../low/b';\nexport const a = b;\n");
    expect(run(dir, '--update', '--init').code).toBe(0);
    expect(JSON.parse(read(dir, CYCLES_FILE))).toEqual([]);
    violate(dir); // low -> high closes the loop
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('module-loop');
  });
});

describe('module loop shortest chain (v1.4)', () => {
  it('a blocked loop edge prints the shortest chain that closes it, with one file import per hop', () => {
    const { dir } = fixture();
    mkdirSync(path.join(dir, 'lib/mid'), { recursive: true });
    writeFileSync(path.join(dir, 'lib/mid/m.ts'), "import { b } from '../low/b';\nexport const m = b;\n");
    writeFileSync(path.join(dir, 'lib/high/a.ts'), "import { m } from '../mid/m';\nexport const a = m;\n");
    expect(run(dir, '--update', '--init').code).toBe(0);
    violate(dir); // low -> high closes high -> mid -> low
    const r = run(dir);
    expect(r.code).toBe(1);
    // A fresh loop makes all three edges new to the cycles baseline; the first in sort order
    // carries the chain.
    expect(r.out).toContain('loop: lib/high → lib/mid → lib/low → lib/high');
    expect(r.out).toContain('lib/low → lib/high: lib/low/b.ts imports lib/high/a.ts');
    expect(r.out).toContain('lib/high → lib/mid: lib/high/a.ts imports lib/mid/m.ts');
    expect(r.out).toContain('lib/mid → lib/low: lib/mid/m.ts imports lib/low/b.ts');
    // The three new loop edges are one loop: its chain is printed once.
    expect(r.out.split('\n').filter((l) => l.trimStart().startsWith('loop: '))).toHaveLength(1);
  });
});

describe('loop messages tell new edges from baselined ones (M4)', () => {
  it('a new module joining a baselined loop: hops marked new or baselined, the second edge says same loop', () => {
    const { dir } = fixture();
    const x = (m: string, to: string) => {
      mkdirSync(path.join(dir, `lib/${m}`), { recursive: true });
      writeFileSync(path.join(dir, `lib/${m}/x.ts`), `${to.split(',').map((t, i) => `import { x as y${i} } from '../${t}/x';`).join('\n')}\nexport const x = () => [${to.split(',').map((_, i) => `y${i}`).join(', ')}];\n`);
    };
    x('a', 'b');
    x('b', 'a');
    expect(run(dir, '--update', '--init').code).toBe(0);
    expect(JSON.parse(read(dir, CYCLES_FILE))).toEqual([
      ['lib/a', 'lib/b'],
      ['lib/b', 'lib/a'],
    ]);
    x('b', 'a,c');
    x('c', 'a');
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('loop: lib/b → lib/c → lib/a → lib/b');
    expect(r.out).toContain('lib/b → lib/c: lib/b/x.ts imports lib/c/x.ts  (new)');
    expect(r.out).toContain('lib/c → lib/a: lib/c/x.ts imports lib/a/x.ts  (new)');
    expect(r.out).toContain('lib/a → lib/b: lib/a/x.ts imports lib/b/x.ts  (in the cycles baseline, now part of a larger loop)');
    expect(r.out).toContain('module-loop lib/c -> lib/a  (same loop as above)');
  });
});

describe('module-loop hops count imports and declared type-only ones (v1.7)', () => {
  it('counts come from every file import on the edge, and a type-only loop still blocks', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    // lib/high -> lib/low: two file imports, one of them declared type-only
    writeFileSync(path.join(dir, 'lib/high/a.ts'), "import { b } from '../low/b';\nexport const a = b;\n");
    writeFileSync(path.join(dir, 'lib/high/t.ts'), "import type { B } from '../low/b';\nexport type T = B;\n");
    // lib/low -> lib/high: one import, type-only
    writeFileSync(path.join(dir, 'lib/low/b.ts'), "import type { T } from '../high/t';\nexport type B = number;\nexport const b = 1;\nexport type U = T;\n");
    writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), "module.exports = { forbidden: [], options: { tsPreCompilationDeps: true } };\n");
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('module-loop lib/high -> lib/low');
    expect(r.out).toMatch(/lib\/high → lib\/low: lib\/high\/a\.ts imports lib\/low\/b\.ts {2}\(new\); 2 imports, 1 declared type-only/);
    expect(r.out).toMatch(/lib\/low → lib\/high: lib\/low\/b\.ts imports lib\/high\/t\.ts {2}\(new\); 1 import, 1 declared type-only/);
  });
});

describe('a file-level circle under a module loop is named (v1.7)', () => {
  const loopRepo = (lowImports: string, extra: Record<string, string> = {}) => {
    const { dir } = fixture();
    for (const [f, body] of Object.entries(extra)) writeFileSync(path.join(dir, f), body);
    expect(run(dir, '--update', '--init').code).toBe(0);
    writeFileSync(path.join(dir, 'lib/high/a.ts'), "import { b } from '../low/b';\nexport const a = () => b;\n");
    writeFileSync(path.join(dir, 'lib/high/d.ts'), 'export const d = 1;\n');
    writeFileSync(path.join(dir, 'lib/low/c.ts'), "import { d } from '../high/d';\nexport const c = d;\n");
    writeFileSync(path.join(dir, 'lib/low/b.ts'), `${lowImports}export const b = 1;\n`);
    writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), 'module.exports = { forbidden: [] };\n');
    return run(dir);
  };
  it('with a file circle under the loop: one line naming it', () => {
    const r = loopRepo("import { a } from '../high/a';\nexport const z = () => a;\n");
    expect(r.code).toBe(1);
    expect(r.out).toContain('  a file-level circle sits under this loop: lib/high/a.ts → lib/low/b.ts → lib/high/a.ts');
    expect(r.out.split('\n').filter((l) => l.includes('file-level circle'))).toHaveLength(1);
  });
  it('a circle inside one module of the loop is not named (review I2)', () => {
    const r = loopRepo("import { q } from './q';\nexport const p = q;\n", { 'lib/low/q.ts': "import { b } from './b';\nexport const q = b;\n" });
    expect(r.code).toBe(1);
    expect(r.out).toContain('module-loop');
    expect(r.out).not.toContain('file-level');
  });
  it('without one: no such line, and no "comes from grouping" line either', () => {
    const r = loopRepo('');
    expect(r.code).toBe(1);
    expect(r.out).toContain('module-loop');
    expect(r.out).not.toContain('file-level');
    expect(r.out).not.toContain('grouping');
  });
});

describe('malformed loop baseline (M6)', () => {
  it.each([
    ['not JSON', '[["lib/a",'],
    ['not a list of module pairs', '[{"from":"lib/a"}]'],
  ])('%s: a readable error naming the file', (_label, body) => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    writeFileSync(path.join(dir, CYCLES_FILE), body);
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${CYCLES_FILE} is malformed`);
  });
});

describe('unmapped lookalikes', () => {
  it('lib/app, lib/components, lib/middleware, lib/instrumentation are unmapped-module', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'unmapped-'));
    mkdirSync(path.join(dir, 'lib/domain'), { recursive: true });
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 1;\n');
    const files = ['lib/app/x.ts', 'lib/components/y.ts', 'lib/middleware.ts', 'lib/instrumentation.ts'];
    for (const f of files) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      const rel = path.relative(path.dirname(f), 'lib/domain/d');
      writeFileSync(path.join(dir, f), `import { d } from '${rel.startsWith('.') ? rel : `./${rel}`}';\nexport const v = d;\n`);
    }
    const layers = path.resolve(__dirname, '../../scripts/arch/layers.cjs');
    writeFileSync(
      path.join(dir, '.dependency-cruiser.cjs'),
      `module.exports = { forbidden: require(${JSON.stringify(layers)}).forbiddenRules('') };\n`,
    );
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeBaselines(dir);
    const r = run(dir);
    expect(r.code).toBe(1);
    for (const f of files) expect(r.out).toContain(`unmapped-module ${f}`);
  });
});

// ---- C3: hook mode (index snapshot) resolves imports exactly like plain mode ----
describe('--staged resolves like plain mode', () => {
  const PARITY_CONFIG = `module.exports = { forbidden: [{ name: 'no-upward', severity: 'error', from: { path: '^lib/low' }, to: { path: '^lib/high' } }], options: { tsPreCompilationDeps: true, tsConfig: { fileName: 'tsconfig.json' } } };\n`;
  function parityRepo(setup: (dir: string) => void, importLine: string) {
    const { dir, git } = fixture();
    writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), PARITY_CONFIG);
    writeFileSync(path.join(dir, 'tsconfig.base.json'), '{ "compilerOptions": { "baseUrl": ".", "paths": { "~h/*": ["./lib/high/*"] } } }\n');
    writeFileSync(path.join(dir, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json" }\n');
    writeFileSync(path.join(dir, 'package.json'), '{ "name": "p", "private": true }\n');
    setup(dir);
    expect(run(dir, '--update', '--init').code).toBe(0);
    git('add', '-A');
    git('commit', '-q', '-m', 'base', '--no-gpg-sign');
    writeFileSync(path.join(dir, 'lib/low/b.ts'), `${importLine}\nexport const b = a;\n`);
    git('add', '-A');
    const lines = (out: string) => out.split('\n').filter((l) => /^(no-upward|not-)/.test(l)).sort();
    const plain = run(dir);
    const staged = run(dir, '--staged');
    return { plain: { code: plain.code, lines: lines(plain.out) }, staged: { code: staged.code, lines: lines(staged.out) } };
  }
  it('package.json "imports" alias', () => {
    const r = parityRepo((dir) => {
      writeFileSync(path.join(dir, 'package.json'), '{ "name": "p", "private": true, "imports": { "#hi/*": "./lib/high/*.ts" } }\n');
    }, "import { a } from '#hi/a';");
    expect(r.plain.code).toBe(1);
    expect(r.plain.lines).toEqual(['no-upward lib/low/b.ts -> lib/high/a.ts  (move the code down a layer or pass the dependency in from above; never add to the baseline)']);
    expect(r.staged).toEqual(r.plain);
  });
  it('tsconfig "paths" alias declared in an extended tsconfig', () => {
    const r = parityRepo(() => {}, "import { a } from '~h/a';");
    expect(r.plain.code).toBe(1);
    expect(r.plain.lines).toHaveLength(1);
    expect(r.staged).toEqual(r.plain);
  });
  it('directory symlink outside the scanned roots', () => {
    const r = parityRepo((dir) => symlinkSync('lib/high', path.join(dir, 'hl')), "import { a } from '../../hl/a';");
    expect(r.plain.code).toBe(1);
    expect(r.plain.lines).toHaveLength(1);
    expect(r.staged).toEqual(r.plain);
  });
});

// ---- I2: the ARCH_* overrides exist for tests only ----
describe('ARCH_* overrides are ignored outside vitest', () => {
  it('ARCH_TARGETS and a fake ARCH_DEPCRUISE_BIN cannot hide a violation without VITEST', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    violate(dir);
    const fake = path.join(dir, 'fakedc.sh');
    writeFileSync(fake, `#!/bin/sh\necho '{"summary":{"violations":[]},"modules":[{"source":"x","dependencies":[]}]}'\n`, { mode: 0o755 });
    const { VITEST: _v, ...env } = process.env;
    for (const extra of [{ ARCH_TARGETS: 'lib/high' }, { ARCH_DEPCRUISE_BIN: fake }]) {
      const r = spawnSync('node', [SCRIPT], { cwd: dir, encoding: 'utf8', env: { ...env, ...extra } });
      expect(`${r.stdout}${r.stderr}`).toContain('no-upward lib/low/b.ts');
      expect(r.status).toBe(1);
    }
  });
});

// ---- I5: baseline identity is {rule name, from, to}; git renames keep an entry ----
function legacyBase() {
  const f = fixture();
  violate(f.dir);
  expect(run(f.dir, '--update', '--init').code).toBe(0);
  f.git('add', '-A');
  f.git('commit', '-q', '-m', 'legacy', '--no-gpg-sign');
  return f;
}
const knownFroms = (dir: string) => JSON.parse(read(dir, KNOWN_FILE)).map((e: { from: string; to: string }) => `${e.from}>${e.to}`);

describe('baseline entries survive honest edits', () => {
  it('renaming the file that holds a baselined import: the rename commit must rewrite the baselines (R7b)', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/renamed.ts');
    const blocked = run(dir, '--staged');
    expect(blocked.code).toBe(1);
    expect(blocked.out).toContain('file renamed: run node scripts/arch/check-deps.mjs --update and stage both baselines');
    const u = run(dir, '--update');
    expect(u.out).not.toContain('would grow');
    expect(u.code).toBe(0);
    expect(knownFroms(dir)).toEqual(['lib/low/renamed.ts>lib/high/a.ts']);
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(0);
    git('commit', '-q', '-m', 'rename', '--no-gpg-sign');
    expect(run(dir).code).toBe(0);
  });

  it('a heavy edit of a renamed file in a later commit is not a dead end (R7)', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/renamed.ts');
    // Commit the rename the way the gate allows: run --update only if it asks for it.
    const first = run(dir, '--staged');
    if (first.code !== 0) {
      expect(first.out).toContain('run node scripts/arch/check-deps.mjs --update');
      expect(run(dir, '--update').code).toBe(0);
      git('add', '-A');
      expect(run(dir, '--staged').code).toBe(0);
    }
    git('commit', '-q', '-m', 'rename', '--no-gpg-sign');
    const body = Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i} * a;`).join('\n');
    writeFileSync(path.join(dir, 'lib/low/renamed.ts'), `import { a } from '../high/a';\n${body}\n`);
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(0);
    expect(run(dir).code).toBe(0);
    expect(run(dir, '--update').code).toBe(0);
  }, 30000);

  it('renaming a baselined target', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/high/a.ts', 'lib/high/a2.ts');
    writeFileSync(path.join(dir, 'lib/low/b.ts'), "import { a } from '../high/a2';\nexport const b = a;\n");
    git('add', '-A');
    expect(run(dir, '--staged').out).toContain('file renamed');
    expect(run(dir, '--update').code).toBe(0);
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(0);
  });

  it('changing the specifier style of a baselined import is not growth', () => {
    const { dir, git } = legacyBase();
    writeFileSync(path.join(dir, 'lib/low/b.ts'), "import { a } from './../high/a';\nexport const b = a;\n");
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(0);
    const u = run(dir, '--update');
    expect(u.out).not.toContain('would grow');
    expect(u.code).toBe(0);
  });

  it('a rename does not let a genuinely new violation through', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/renamed.ts');
    writeFileSync(path.join(dir, 'lib/low/n.ts'), "import { a } from '../high/a';\nexport const n = a;\n");
    git('add', '-A');
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('no-upward lib/low/n.ts');
  });

  it('default targets that do not exist are skipped (git rm instrumentation.ts)', () => {
    const { dir } = fixture();
    const r = run(dir, '--update', '--init');
    const r2 = runEnv(dir, { ARCH_TARGETS: '' }, '--update', '--init');
    expect(r.code).toBe(0);
    expect(r2.out).not.toContain("Can't open");
    expect(r2.code).toBe(0);
  });
});

// ---- C4: --base ratchets the committed baselines against the merge base ----
describe('--base <ref>', () => {
  it('a laundered baseline committed without the hook passes plain mode but fails --base', () => {
    const { dir, git } = committedBase();
    violate(dir);
    rmSync(path.join(dir, KNOWN_FILE));
    rmSync(path.join(dir, CYCLES_FILE));
    expect(run(dir, '--update', '--init').code).toBe(0);
    git('add', '-A');
    git('commit', '-q', '-m', 'launder', '--no-gpg-sign'); // as with --no-verify
    expect(run(dir).code).toBe(0);
    const r = run(dir, '--base', 'HEAD~1');
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline grown');
    expect(run(dir, '--base', 'HEAD').code).toBe(0);
  });

  it('a rename since the merge base is not growth', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/renamed.ts');
    expect(run(dir, '--update').code).toBe(0);
    git('add', '-A');
    git('commit', '-q', '-m', 'rename', '--no-gpg-sign');
    expect(run(dir, '--base', 'HEAD~1').code).toBe(0);
  });

  it('fails closed on a ref with no merge base', () => {
    const { dir } = committedBase();
    const r = run(dir, '--base', 'no-such-ref');
    expect(r.code).toBe(1);
  });
});

// ---- N1: renames apply to the old side only, entries count as a multiset, stale entries are refused ----
describe('a rename cannot launder baseline growth', () => {
  const addDup = (dir: string, from: string) => {
    const j = JSON.parse(read(dir, KNOWN_FILE));
    j.push({ ...j[0], from });
    writeFileSync(path.join(dir, KNOWN_FILE), `${JSON.stringify(j, null, 2)}\n`);
  };
  it('git mv plus a hand-added entry under the new name is refused (c.sh P1)', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/c.ts');
    addDup(dir, 'lib/low/c.ts');
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(1);
    // even with the old entry rewritten, a duplicate is one entry too many
    expect(run(dir, '--update').code).toBe(0);
    addDup(dir, 'lib/low/c.ts');
    git('add', '-A');
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline grown');
  });
  it('the second step of P1 (re-create the old path) after a --no-verify first step is caught by --base', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/c.ts');
    addDup(dir, 'lib/low/c.ts'); // old entry (b.ts) kept, dup added
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(1); // the hook refuses step 1
    git('commit', '-q', '-m', 'mv + dup', '--no-gpg-sign'); // as with --no-verify
    violate(dir); // re-creates lib/low/b.ts with an upward import, vouched for by the laundered entry
    git('add', '-A');
    git('commit', '-q', '-m', 'new violation', '--no-gpg-sign');
    const r = run(dir, '--base', 'HEAD~2'); // what pre-push runs
    expect(r.code).toBe(1);
    expect(r.out).toContain('lib/low/c.ts');
  }, 30000);
  it('an entry whose file is gone is refused until --update drops it', () => {
    const { dir, git } = legacyBase();
    git('rm', '-q', 'lib/low/b.ts');
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('baseline names a missing file');
    expect(run(dir, '--update').code).toBe(0);
    git('add', '-A');
    expect(run(dir, '--staged').code).toBe(0);
  });
});

// ---- N2 / N6: only the top-level install counts as a package ----
describe('node_modules folders other than the top-level install are ordinary files', () => {
  const LAYERS = path.resolve(__dirname, '../../scripts/arch/layers.cjs');
  function realRulesRepo() {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm-'));
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    const files: Record<string, string> = {
      '.dependency-cruiser.cjs': `const L = require(${JSON.stringify(LAYERS)});\nmodule.exports = { forbidden: L.forbiddenRules(''), options: L.cruiseOptions('') };\n`,
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"], "@s/*": ["./shared/node_modules/*"] } } }\n',
      'lib/domain/d.ts': 'export const d = 1;\n',
      'lib/capture/m.ts': 'export const m = 1;\n',
      'lib/db/ok.ts': "import type { Mock } from 'vitest';\nimport { d } from '@/lib/domain/d';\nexport type M = Mock;\nexport const ok = d;\n",
    };
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), c);
    }
    symlinkSync(path.join(__dirname, '../../node_modules'), path.join(dir, 'node_modules'));
    writeFileSync(path.join(dir, '.gitignore'), '/node_modules\n');
    expect(runEnv(dir, { ARCH_CONFIG: '' }, '--update', '--init').code).toBe(0);
    git('add', '-A');
    git('commit', '-q', '-m', 'base', '--no-gpg-sign');
    return { dir, git };
  }
  it('an installed package import passes in plain and --staged mode', () => {
    const { dir, git } = realRulesRepo();
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 2;\n');
    git('add', '-A');
    expect(run(dir).code).toBe(0);
    expect(run(dir, '--staged').code).toBe(0);
  });
  it('vendor/node_modules, an alias into shared/node_modules and lib/db/node_modules are all checked (a2.sh A1, A1b, A5c)', () => {
    const { dir, git } = realRulesRepo();
    const files: Record<string, string> = {
      'vendor/node_modules/tun/index.ts': "export * from '../../../lib/capture/m';\n",
      'shared/node_modules/tun.ts': "export * from '../../lib/capture/m';\n",
      'lib/db/node_modules/z.ts': "export * from '../../capture/m';\n",
      'lib/db/a1.ts': "import { m } from '../../vendor/node_modules/tun';\nexport const x = m;\n",
      'lib/db/a1b.ts': "import { m } from '@s/tun';\nexport const x = m;\n",
      'lib/db/a5c.ts': "import { m } from './node_modules/z';\nexport const x = m;\n",
    };
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), c);
    }
    git('add', '-A', '-f', 'lib', 'vendor', 'shared');
    for (const r of [run(dir), run(dir, '--staged')]) {
      expect(r.code).toBe(1);
      expect(r.out).toContain('not-outside-roots lib/db/a1.ts -> vendor/node_modules/tun/index.ts');
      expect(r.out).toContain('not-outside-roots lib/db/a1b.ts -> shared/node_modules/tun.ts');
      expect(r.out).toContain('no-upward-L1 lib/db/node_modules/z.ts -> lib/capture/m.ts');
      // N6: a rule-specific hint, not "move the code down a layer"
      const line = r.out.split('\n').find((l) => l.startsWith('not-outside-roots'))!;
      expect(line).not.toContain('move the code down a layer');
      expect(line).toContain('scanned roots');
    }
  });
  it('node_modules tracked in the index fails with a clear message (N10)', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    mkdirSync(path.join(dir, 'node_modules/x'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules/x/index.js'), 'module.exports = 1;\n');
    execFileSync('git', ['add', '-A', '-f'], { cwd: dir });
    for (const r of [run(dir), run(dir, '--staged')]) {
      expect(r.code).toBe(1);
      expect(r.out).toContain('node_modules is tracked in git');
    }
  });
});

// ---- N7 / N8 / N9 ----
describe('minor hardening', () => {
  it('a quoted "packages": key in pnpm-workspace.yaml fails closed in --staged (N7)', () => {
    const { dir, git } = committedBase();
    writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), '"packages":\n  - "lib/*"\n');
    git('add', '-A');
    const r = run(dir, '--staged');
    expect(r.code).toBe(1);
    expect(r.out).toContain('workspace');
  });
  it('SIGTERM during --staged still removes the snapshot (N8)', async () => {
    const { dir, git } = committedBase();
    violate(dir);
    git('add', '-A');
    const tmp = mkdtempSync(path.join(tmpdir(), 'sigroot-'));
    const { spawn } = await import('node:child_process');
    const child = spawn('node', [SCRIPT, '--staged'], {
      cwd: dir,
      env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib', TMPDIR: tmp },
      stdio: 'ignore',
    });
    await new Promise((r) => setTimeout(r, 400));
    child.kill('SIGTERM');
    const code = await new Promise((r) => child.on('exit', (c, sig) => r(c ?? sig)));
    expect(code).not.toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  });
  it('module-loop lines are capped when rule violations are present (N9)', () => {
    const { dir } = fixture();
    expect(run(dir, '--update', '--init').code).toBe(0);
    for (let i = 1; i <= 8; i++) {
      const next = (i % 8) + 1;
      mkdirSync(path.join(dir, `lib/r${i}`), { recursive: true });
      writeFileSync(path.join(dir, `lib/r${i}/x.ts`), `import { x as y } from '../r${next}/x';\nexport const x = () => y;\n`);
    }
    violate(dir);
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('no-upward lib/low/b.ts');
    expect(r.out.split('\n').filter((l) => l.startsWith('module-loop'))).toHaveLength(5);
    expect(r.out).toContain('and 3 more module-loop edges');
  });
});

describe('a rename plus a heavy edit in one commit', () => {
  it('--update explains the way out: commit the git mv first, then the edit (b.sh R7, uncommitted)', () => {
    const { dir, git } = legacyBase();
    git('mv', 'lib/low/b.ts', 'lib/low/renamed.ts');
    const body = Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i} * a;`).join('\n');
    writeFileSync(path.join(dir, 'lib/low/renamed.ts'), `import { a } from '../high/a';\n${body}\n`);
    git('add', '-A');
    const u = run(dir, '--update');
    expect(u.code).toBe(1);
    expect(u.out).toContain('commit the git mv with --update first');
  }, 30000);
});
