// scripts/arch/measure.mjs: SKILL.md Step 0 (measure, then pick) without a layer table.
// Most cases feed a saved cruise through --from; one runs dependency-cruiser for real.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// These tests start git and node processes; under a parallel run they can pass vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const ROOT = path.resolve(__dirname, '../..');
// Run from a folder of its own, as the installed skill is: no node_modules next to it.
const ALONE = mkdtempSync(path.join(tmpdir(), 'measure-script-'));
for (const f of ['measure.mjs', 'measure_python.py']) cpSync(path.join(ROOT, 'scripts/arch', f), path.join(ALONE, f));
afterAll(() => rmSync(ALONE, { recursive: true, force: true }));
const SCRIPT = path.join(ALONE, 'measure.mjs');

type Dep = { module?: string; resolved: string; dependencyTypes: string[]; coreModule?: boolean; couldNotResolve?: boolean };
/** file -> imports; a target written `type:x.ts` is an `import type`, `unres:spec` an import that did not resolve. */
function cruise(graph: Record<string, string[]>) {
  const modules = Object.entries(graph).map(([source, deps]) => ({
    source,
    dependencies: deps.map((d): Dep => {
      const typeOnly = d.startsWith('type:');
      const resolved = typeOnly ? d.slice(5) : d;
      if (d.startsWith('unres:')) return { module: d.slice(6), resolved: d.slice(6), dependencyTypes: ['unknown'], couldNotResolve: true };
      if (resolved === 'node:fs') return { resolved: 'fs', dependencyTypes: ['core', 'import'], coreModule: true };
      return { resolved, dependencyTypes: typeOnly ? ['local', 'type-only', 'import'] : ['local', 'import'] };
    }),
  }));
  return { summary: { violations: [] }, modules };
}

function measure(graph: object | null, args: string[], setup?: (dir: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'measure-'));
  setup?.(dir);
  const from = path.join(dir, 'graph.json');
  if (graph) writeFileSync(from, JSON.stringify(graph));
  const r = spawnSync('node', [SCRIPT, ...(graph ? ['--from', from] : []), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } }); // no global packages
  const out = `${r.stdout}${r.stderr}`;
  return { code: r.status, out, json: () => JSON.parse(r.stdout) };
}

/** n files with no imports under `folder`. */
const plain = (folder: string, n: number, prefix = 'f') =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${prefix}${i}.ts`, [] as string[]]));

describe('measure.mjs (Step 0 without a table)', () => {
  it('a flat repo with a file circle picks cycles', () => {
    const g = cruise({
      ...plain('src', 10),
      'src/a.ts': ['src/b.ts', 'node:fs'],
      'src/b.ts': ['src/a.ts'],
      'src/util/u.ts': [],
    });
    const r = measure(g, ['--json', 'src']);
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.files).toBe(13);
    expect(j.codeFolders).toBe(2);
    expect(j.flattest).toEqual({ folder: 'src', files: 12, share: 12 / 13 });
    expect(j.fileCycles.all).toEqual({ count: 1, cycles: [['src/a.ts', 'src/b.ts']] });
    expect(j.pick.pick).toBe('cycles');
    const text = measure(g, ['src']);
    expect(text.out).toMatch(/^pick: cycles — /m);
  });

  it('a tiny clean repo picks none', () => {
    const r = measure(cruise({ ...plain('src', 5), 'src/a.ts': ['src/f0.ts'] }), ['--json', 'src']);
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.fileCycles.all.count).toBe(0);
    expect(j.folderLoops).toEqual([]);
    expect(j.pick.pick).toBe('none');
    expect(j.pick.reason).toContain('under about 50 files');
  });

  it('six code folders with a folder loop (no file circle) pick layers', () => {
    const g = cruise({
      ...plain('lib/c', 2),
      ...plain('lib/d', 2),
      ...plain('lib/e', 2),
      ...plain('app', 2, 'p'),
      'lib/a/x.ts': ['lib/b/y.ts'],
      'lib/a/w.ts': [],
      'lib/b/y.ts': [],
      'lib/b/z.ts': ['type:lib/a/w.ts', 'lib/a/w.ts'],
      'lib/b/v.ts': ['type:lib/a/w.ts'],
    });
    const r = measure(g, ['--json', 'lib', 'app']);
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.codeFolders).toBe(6);
    expect(j.fileCycles.all.count).toBe(0);
    expect(j.folderLoops).toEqual([
      {
        folders: ['lib/a', 'lib/b'],
        edges: [
          { from: 'lib/a', to: 'lib/b', imports: 1, typeOnly: 0 },
          // z.ts imports w.ts twice (one value, one type): one import, not type-only; v.ts is type-only
          { from: 'lib/b', to: 'lib/a', imports: 2, typeOnly: 1 },
        ],
      },
    ]);
    expect(j.pick.pick).toBe('layers');
    const text = measure(g, ['lib', 'app']).out;
    expect(text).toContain('lib/b → lib/a: 2 imports, 1 declared type-only');
    expect(text).toMatch(/^pick: layers — /m);
  });

  it('a file directly in a source folder belongs to that folder', () => {
    const g = cruise({ 'lib/top.ts': ['lib/a/x.ts'], 'lib/a/x.ts': ['lib/top.ts'] });
    const j = measure(g, ['--json', 'lib']).json();
    expect(j.folderLoops.map((l: { folders: string[] }) => l.folders)).toEqual([['lib', 'lib/a']]);
  });

  it('counts file circles with and without type-only imports', () => {
    const g = cruise({
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['type:src/a.ts'],
      'src/c.ts': ['src/d.ts'],
      'src/d.ts': ['src/c.ts', 'type:src/c.ts'],
    });
    const j = measure(g, ['--json', 'src']).json();
    expect(j.fileCycles.all).toEqual({ count: 2, cycles: [['src/a.ts', 'src/b.ts'], ['src/c.ts', 'src/d.ts']] });
    expect(j.fileCycles.withoutTypeOnly).toEqual({ count: 1, cycles: [['src/c.ts', 'src/d.ts']] });
  });

  it('a repo with workspace packages picks none', () => {
    const g = cruise({ ...plain('src', 3), 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] });
    const viaPkg = measure(g, ['--json', 'src'], (d) => writeFileSync(path.join(d, 'package.json'), '{ "workspaces": ["packages/*"] }\n'));
    expect(viaPkg.json().workspaces).toBe('package.json workspaces');
    expect(viaPkg.json().pick.pick).toBe('none');
    expect(viaPkg.json().pick.reason).toContain('monorepo');
    const viaPnpm = measure(g, ['--json', 'src'], (d) => writeFileSync(path.join(d, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n'));
    expect(viaPnpm.json().pick.pick).toBe('none');
  });

  it('reports Python files and reminds that the Python and process-call rows are by hand', () => {
    const g = cruise(plain('src', 2));
    const r = measure(g, ['src'], (d) => {
      mkdirSync(path.join(d, 'tools'));
      writeFileSync(path.join(d, 'tools/x.py'), 'import os\n');
    });
    expect(r.out).toContain('Python files: 1');
    expect(r.out).toMatch(/check by hand/);
  });

  it.each([
    ['zero modules', cruise({}), ['src']],
    ['no TS/JS file inside the source folders', cruise({ 'other/a.ts': [] }), ['src']],
    ['no source folders', cruise(plain('src', 1)), []],
  ])('%s: exit 2 with a readable message', (_label, g, args) => {
    const r = measure(g, args);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/^measure: /m);
  });

  it('a saved cruise that is not JSON: exit 2', () => {
    const r = measure(null, ['--from', 'nope.json', 'src'], (d) => writeFileSync(path.join(d, 'nope.json'), '{'));
    expect(r.code).toBe(2);
    expect(r.out).toContain('measure: ');
  });

  // One real cruise: local dependency-cruiser through the symlinked install.
  const real = (setup: (d: string) => void, args: string[]) =>
    measure(null, args, (d) => {
      symlinkSync(path.join(ROOT, 'node_modules'), path.join(d, 'node_modules'));
      setup(d);
    });
  it('runs dependency-cruiser itself on a tiny folder, type-only imports kept', () => {
    const r = real((d) => {
      mkdirSync(path.join(d, 'src'));
      writeFileSync(path.join(d, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n');
      writeFileSync(path.join(d, 'src/a.ts'), "import { b } from './b';\nexport type A = number;\nexport const a = () => b;\n");
      writeFileSync(path.join(d, 'src/b.ts'), "import type { A } from './a';\nexport const b: A = 1;\n");
    }, ['--json', 'src']);
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.files).toBe(2);
    expect(j.fileCycles.all.count).toBe(1);
    expect(j.fileCycles.withoutTypeOnly.count).toBe(0);
    expect(j.pick.pick).toBe('cycles');
  }, 60000);
  it('a dependency-cruiser error (a folder that does not exist): exit 2', () => {
    const r = real(() => {}, ['no-such-folder']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('measure: ');
  }, 60000);
});

// The script must run in a repo that has none of this gate: no imports of its siblings.
describe('measure.mjs is standalone', () => {
  it('imports only node: modules', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    const specs = [...src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((s) => !s!.startsWith('node:'))).toEqual([]);
    expect(src).not.toMatch(/\bimport\((?!\))/); // `import()` in a message is fine
  });
});

// ---- v1.7 review fixes ----
const loopOf6 = (extra: Record<string, string[]> = {}) => ({
  ...plain('lib/c', 2),
  ...plain('lib/d', 2),
  ...plain('lib/e', 2),
  ...plain('lib/f', 2),
  'lib/a/x.ts': ['lib/b/y.ts'],
  'lib/b/y.ts': [],
  'lib/b/z.ts': ['lib/a/w.ts'],
  'lib/a/w.ts': [],
  ...extra,
});

describe('measure.mjs review fixes', () => {
  it('I1: a local import that did not resolve is counted and blocks the pick; a package subpath is not', () => {
    const g = cruise({ ...plain('src', 3), 'src/a/x.ts': ['unres:@/b/y', 'unres:zod/v4/x'], 'src/b/y.ts': ['unres:../a/x'] });
    const r = measure(g, ['--json', 'src']);
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.unresolved.local.count).toBe(2);
    expect(j.unresolved.local.examples).toEqual(['src/a/x.ts -> @/b/y', 'src/b/y.ts -> ../a/x']);
    expect(j.unresolved.packages).toBe(1);
    expect(j.pick.pick).toBe('undecided');
    const text = measure(g, ['src']).out;
    expect(text).toContain('local imports that could not be resolved: 2');
    expect(text).toMatch(/^pick: undecided — .*--ts-config/m);
    const pkgOnly = measure(cruise({ ...plain('src', 3), 'src/a.ts': ['unres:zod/v4/x'] }), ['--json', 'src']).json();
    expect(pkgOnly.unresolved.local.count).toBe(0);
    expect(pkgOnly.pick.pick).toBe('none');
  });

  it('I1: --ts-config <file> is passed to dependency-cruiser (alias only in tsconfig.app.json)', () => {
    const setup = (d: string) => {
      symlinkSync(path.join(ROOT, 'node_modules'), path.join(d, 'node_modules'));
      mkdirSync(path.join(d, 'src/a'), { recursive: true });
      mkdirSync(path.join(d, 'src/b'), { recursive: true });
      writeFileSync(path.join(d, 'tsconfig.json'), '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n');
      writeFileSync(path.join(d, 'tsconfig.app.json'), '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }\n');
      writeFileSync(path.join(d, 'src/a/x.ts'), "import { y } from '@/b/y';\nexport const x = () => y;\n");
      writeFileSync(path.join(d, 'src/b/y.ts'), "import { x } from '@/a/x';\nexport const y = () => x;\n");
    };
    const plainRun = measure(null, ['--json', 'src'], setup);
    expect(plainRun.code, plainRun.out).toBe(0);
    expect(plainRun.json().pick.pick).toBe('undecided');
    const withApp = measure(null, ['--json', '--ts-config', 'tsconfig.app.json', 'src'], setup);
    expect(withApp.code, withApp.out).toBe(0);
    expect(withApp.json().unresolved.local.count).toBe(0);
    expect(withApp.json().fileCycles.all.count).toBe(1);
    expect(withApp.json().pick.pick).toBe('cycles');
  }, 60000);

  it('I3: test files are left out by default and counted', () => {
    const g = cruise(loopOf6({ 'lib/b/z.ts': [], 'lib/b/z.test.ts': ['lib/a/w.ts'], 'lib/a/__tests__/t.ts': [], 'lib/a/__mocks__/m.ts': [] }));
    const j = measure(g, ['--json', 'lib']).json();
    expect(j.testFilesLeftOut).toBe(3);
    expect(j.folderLoops).toEqual([]);
    const text = measure(g, ['lib']).out;
    expect(text).toContain('test files left out: 3');
  });

  it('I3: the folder-loop section says it is a pre-table estimate, and the printed edge list is capped', () => {
    const many: Record<string, string[]> = {};
    for (let i = 0; i < 20; i++) {
      many[`lib/m${i}/x.ts`] = [`lib/m${(i + 1) % 20}/x.ts`];
    }
    const g = cruise(many);
    const text = measure(g, ['lib']).out;
    expect(text).toContain('pre-table estimate');
    expect(text).toMatch(/\.\.\. and 8 more edges \(full list in --json\)/);
    expect(measure(g, ['--json', 'lib']).json().folderLoops[0].edges).toHaveLength(20);
  });

  it('I4: few top-level folders with many nested ones and a loop is not layers', () => {
    const g = cruise({
      'src/hooks/useX.ts': ['src/components/Button/index.tsx'],
      'src/components/Button/index.tsx': ['src/hooks/useX.ts'],
      'src/components/Card/index.tsx': ['src/hooks/useX.ts'],
      'src/components/Footer/index.tsx': ['src/hooks/useX.ts'],
      'src/components/Modal/index.tsx': ['src/hooks/useX.ts'],
      'src/components/Nav/index.tsx': ['src/hooks/useX.ts'],
    });
    const j = measure(g, ['--json', 'src']).json();
    expect(j.codeFolders).toBe(6);
    expect(j.topFolders).toBe(2);
    expect(j.pick.pick).toBe('cycles');
    expect(j.pick.reason).toContain('(folder loop noted above)');
  });

  it('M2: a source folder whose code all sits in one child folder is grouped one level down', () => {
    const g = cruise(Object.fromEntries(Object.entries(loopOf6()).map(([k, v]) => [k.replace(/^lib\//, 'src/app/'), v.map((t) => t.replace(/^lib\//, 'src/app/'))])));
    const j = measure(g, ['--json', 'src']).json();
    expect(j.grouping).toEqual([{ folder: 'src', groupedBy: 'src/app' }]);
    expect(j.folderLoops[0].folders).toEqual(['src/app/a', 'src/app/b']);
    expect(j.pick.pick).toBe('layers');
    expect(measure(g, ['src']).out).toContain('src grouped by the folders under src/app');
  });

  it('M3: when no row fits, the pick is "undecided"', () => {
    const g = cruise({ ...plain('lib/a', 12), ...plain('lib/b', 12), ...plain('lib/c', 12), ...plain('lib/d', 12), ...plain('lib/e', 12) });
    const j = measure(g, ['--json', 'lib']).json();
    expect(j.pick.pick).toBe('undecided');
    expect(j.pick.reason).toContain('no row fits');
  });

  it('M1: absolute folders or folders outside the repo root: exit 2', () => {
    for (const f of ['../src', '/abs/src']) {
      const r = measure(cruise(plain('src', 1)), [f]);
      expect(r.code).toBe(2);
      expect(r.out).toContain('relative to the repo root');
    }
  });

  it('M8: an empty "workspaces" list is not a monorepo', () => {
    const j = measure(cruise(plain('src', 3)), ['--json', 'src'], (d) => writeFileSync(path.join(d, 'package.json'), '{ "workspaces": [] }\n')).json();
    expect(j.workspaces).toBeNull();
  });

  it('M9: -h prints usage; a missing --from file exits 2 without a stack trace', () => {
    const h = measure(null, ['-h']);
    expect(h.code).toBe(0);
    expect(h.out).toContain('Usage: node measure.mjs');
    const r = measure(null, ['--from', 'nofile.json', 'src']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('measure: cannot read nofile.json');
    expect(r.out).not.toMatch(/\n\s+at /);
  });

  it('M10: .vue and .svelte files are counted as skipped', () => {
    const j = measure(cruise({ ...plain('src', 2), 'src/App.vue': [], 'src/x.svelte': [] }), ['--json', 'src']).json();
    expect(j.skippedComponentFiles).toBe(2);
    expect(measure(cruise({ ...plain('src', 2), 'src/App.vue': [] }), ['src']).out).toContain('.vue/.svelte files not measured: 1');
  });
});

describe('measure.mjs reports the mess that is not in the imports (v1.9)', () => {
  const body = (n: number) => 'export const a = 1;\n\n'.repeat(n); // blank lines do not count
  const files = (list: Record<string, string>) => (d: string) => {
    for (const [f, c] of Object.entries(list)) {
      mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      writeFileSync(path.join(d, f), c);
    }
  };
  it('names the files over 500 lines, largest first, and suggests size limits without changing the pick', () => {
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [] });
    const setup = files({ 'src/a.ts': body(501), 'src/b.ts': body(900), 'src/c.ts': body(500) });
    const j = measure(g, ['--json', 'src'], setup).json();
    expect(j.pick.pick).toBe('none');
    expect(j.limits.over).toBe(2);
    expect(j.limits.largest.slice(0, 2)).toEqual([{ file: 'src/b.ts', lines: 900 }, { file: 'src/a.ts', lines: 501 }]);
    expect(j.limits.suggest).toEqual(['split']);
    expect(measure(g, ['src'], setup).out).toMatch(/^also: long files — 2 over 500 lines; splitting\.md/m);
  });
  it('suggests a boundary when a database package is imported in several folders, types left out', () => {
    const db = { module: 'pg', resolved: 'node_modules/pg/index.js', dependencyTypes: ['npm', 'import'] };
    const type = { ...db, dependencyTypes: ['npm', 'type-only', 'import'] };
    const g = cruise({ 'src/a/x.ts': [], 'src/b/y.ts': [], 'src/c/z.ts': [], 'src/d/t.ts': [] });
    g.modules.forEach((m, i) => m.dependencies.push(i < 3 ? db : type));
    const setup = files({ 'src/a/x.ts': "fetch('/x'); process.env.A;\n", 'src/b/y.ts': 'process.env.B;\n', 'src/c/z.ts': '\n', 'src/d/t.ts': '\n' });
    const j = measure(g, ['--json', 'src'], setup).json();
    expect(j.limits.spread.databases).toEqual([{ package: 'pg', files: 3, folders: 3, spread: true }]);
    expect(j.limits.spread.env).toEqual({ files: 2, folders: 2 });
    expect(j.limits.spread.fetch).toEqual({ files: 1, folders: 1 });
    expect(j.limits.suggest).toEqual(['one rule']);
  });
  it('leaves comments out, as the check does, so both name the same files', () => {
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': [] });
    const tricky = [
      '// one', '/* two', ' three */', 'const a = 1; // four', "const u = 'http://x/*';", 'const r = /[/*]/;', 'const t = `', '// text', '/* text', '${a /* x */}`;',
      'const d = a / 2; /* five */', '/* six */ const e = 1;', '', '/** seven', ' */',
    ].join('\n');
    const setup = files({ 'src/a.ts': `${body(499)}${'// note\n'.repeat(50)}`, 'src/b.ts': tricky });
    const l = measure(g, ['--json', 'src'], setup).json().limits;
    expect(l.over).toBe(0);
    expect(l.largest).toEqual([{ file: 'src/a.ts', lines: 499 }, { file: 'src/b.ts', lines: 9 }]);
  });
  it('reports functions over 100 lines when typescript is there, and says so instead of "nothing more"', () => {
    const g = cruise({ 'src/a.ts': [] });
    const text = `#!/usr/bin/env node\nexport function long() {\n${'  void 0; // x\n\n'.repeat(110)}}\nexport const page = () => \`\n${'<p>\n'.repeat(150)}\`;\n`;
    const setup = files({ 'src/a.ts': text });
    const withTs = (d: string) => {
      setup(d);
      symlinkSync(path.join(ROOT, 'node_modules'), path.join(d, 'node_modules'));
    };
    const l = measure(g, ['--json', 'src'], withTs).json().limits;
    expect(l.largest).toEqual([{ file: 'src/a.ts', lines: 264 }]);
    expect(l.functions).toEqual({ maxFunctionLines: 100, over: 1, largest: [{ file: 'src/a.ts', line: 2, name: 'long', lines: 112 }] });
    expect(l.suggest).toEqual([]);
    const out = measure(g, ['src'], withTs).out;
    expect(out).toMatch(/^functions over 100 lines of code: 1; largest:\n {2}src\/a\.ts:2 long: 112$/m);
    expect(out).toMatch(/^also: nothing pressing.*1 function over 100 lines/m);
    expect(measure(g, ['src'], setup).out).toMatch(/^function sizes: not read \(typescript is not installed here/m);
  });
  it('leaves minified files out', () => {
    const g = cruise({ 'app/static/lib.min.js': [], 'app/x.js': [] });
    expect(measure(g, ['app'], files({ 'app/static/lib.min.js': 'x\n', 'app/x.js': 'x\n' })).out).toMatch(/^TS\/JS files: 1;/m);
  });
  it('a database package used only under one folder is already contained', () => {
    const db = { module: 'pg', resolved: 'node_modules/pg/index.js', dependencyTypes: ['npm', 'import'] };
    const names = ['src/db/i.ts', 'src/db/migrations/1.ts', 'src/a/a.ts', 'src/b/b.ts', 'src/c/c.ts'];
    const g = cruise(Object.fromEntries(names.map((n) => [n, []])));
    g.modules.slice(0, 2).forEach((m) => m.dependencies.push(db));
    const setup = files(Object.fromEntries(names.map((n) => [n, '\n'])));
    expect(measure(g, ['--json', 'src'], setup).json().limits.suggest).toEqual([]);
    g.modules[2]!.dependencies.push(db);
    expect(measure(g, ['--json', 'src'], setup).json().limits.suggest).toEqual(['one rule']);
  });
  it('--ignore leaves paths out, so broken fixtures do not make the pick undecided', () => {
    const g = cruise({ 'src/a.ts': [], 'src/fixtures/bad.ts': [] });
    g.modules[1]!.dependencies.push({ module: '@/gone', resolved: '@/gone', couldNotResolve: true, dependencyTypes: ['unknown'] });
    const setup = files({ 'src/a.ts': 'x\n', 'src/fixtures/bad.ts': body(600) });
    expect(measure(g, ['--json', 'src'], setup).json().pick.pick).toBe('undecided');
    for (const p of ['src/fixtures', 'src/fixtures/']) {
      const j = measure(g, ['--json', '--ignore', p, 'src'], setup).json();
      expect(j.pick.pick).toBe('none');
      expect(j.files).toBe(1);
      expect(j.limits.over).toBe(0);
    }
    expect(measure(g, ['src', '--ignore'], setup).code).toBe(2);
  });
  it('says how many of the recent commits touched each long file', () => {
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': [] });
    const setup = (d: string) => {
      const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: d });
      git('init', '-q');
      for (const n of [600, 601, 602]) {
        files(n === 600 ? { 'src/a.ts': body(n), 'src/b.ts': body(700) } : { 'src/a.ts': body(n) })(d);
        git('add', 'src');
        git('commit', '-q', '-m', 'x');
      }
    };
    const l = measure(g, ['--json', 'src'], setup).json().limits;
    expect(l.commits).toBe(3);
    expect(l.largest).toEqual([{ file: 'src/b.ts', lines: 700, changes: 1 }, { file: 'src/a.ts', lines: 602, changes: 3 }]);
    expect(measure(g, ['src'], setup).out).toMatch(/^ {2}src\/a\.ts: 602 lines, changed in 3 of the last 3 commits$/m);
  });
  it('lists every long file in --json, and names the busiest even when it is not among the largest', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `src/${n}.ts`);
    const g = cruise(Object.fromEntries(names.map((n) => [n, []])));
    const setup = (d: string) => {
      const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: d });
      git('init', '-q');
      files(Object.fromEntries(names.map((n, i) => [n, body(700 - i * 10)])))(d);
      git('add', 'src');
      git('commit', '-q', '-m', 'x');
      for (const n of [641, 642]) {
        files({ 'src/g.ts': body(n) })(d);
        git('commit', '-q', '-am', 'x');
      }
    };
    const l = measure(g, ['--json', 'src'], setup).json().limits;
    expect(l.overLimit.map((f: { file: string }) => f.file)).toEqual(names);
    expect(measure(g, ['src'], setup).out).toMatch(/^changed most often among them: src\/g\.ts \(3 of the last 3 commits\)/m);
  });
  it.each([true, false])('counts code lines right around text that looks like a comment (typescript here: %s)', (ts) => {
    const g = cruise({ 'src/a.tsx': [] });
    const text = `export const V = () => <code>src/**</code>;\n${body(20)}export const w = <p>it's \`x\n// text\n</p>;\nconst r = 1; if (r) /\`/.test('');\n// comment\n`;
    const setup = (d: string) => {
      files({ 'src/a.tsx': text })(d);
      if (ts) symlinkSync(path.join(ROOT, 'node_modules'), path.join(d, 'node_modules'));
    };
    const r = measure(g, ['src'], setup).out;
    if (ts) expect(r).toMatch(/^ {2}src\/a\.tsx: 25 lines/m);
    else expect(r).toMatch(/line counts can be off in JSX/);
  });
  it('says so when --ignore matches nothing, and leaves ignored Python out of the count', () => {
    const g = cruise({ 'src/a.ts': [] });
    const setup = files({ 'src/a.ts': 'x\n', 'vendor/a.py': '', 'vendor/b.py': '' });
    const r = measure(g, ['src', '--ignore', 'gen', '--ignore', 'vendor'], setup).out;
    expect(r).toMatch(/^--ignore gen matched nothing/m);
    expect(r).not.toMatch(/--ignore vendor matched/);
    expect(r).toMatch(/Python files: 0/);
  });
  it('does not claim that no long file was seen when the files are not here, or count commits in a shallow clone', () => {
    const g = cruise({ 'src/a.ts': [] });
    expect(measure(g, ['src']).out).toMatch(/^also: not measured — the files are not here/m);
    const setup = (d: string) => {
      const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: d });
      git('init', '-q');
      files({ 'src/a.ts': body(600) })(d);
      git('add', 'src');
      git('commit', '-q', '-m', 'x');
      writeFileSync(path.join(d, '.git/shallow'), spawnSync('git', ['rev-parse', 'HEAD'], { cwd: d, encoding: 'utf8' }).stdout);
    };
    expect(measure(g, ['src'], setup).out).toMatch(/shallow clone/);
  });
  it('says that the fetch and process.env counts decide nothing', () => {
    expect(measure(cruise({ 'src/a.ts': [] }), ['src'], files({ 'src/a.ts': '\n' })).out).toMatch(/\(a text search, for information: not used for "also:"\)$/m);
  });
  it('on a flat repo, judges spread by files and does not quote folders', () => {
    const db = { module: 'pg', resolved: 'node_modules/pg/index.js', dependencyTypes: ['npm', 'import'] };
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [], 'src/d.ts': [] });
    const setup = files({ 'src/a.ts': 'process.env.A;\n', 'src/b.ts': '\n', 'src/c.ts': '\n', 'src/d.ts': '\n' });
    g.modules.slice(0, 2).forEach((m) => m.dependencies.push(db));
    expect(measure(g, ['--json', 'src'], setup).json().limits.suggest).toEqual([]);
    g.modules[2]!.dependencies.push(db);
    const out = measure(g, ['src'], setup).out;
    expect(out).toMatch(/^database package pg: imported by 3 files$/m);
    expect(out).toMatch(/process\.env: 1 file \(a text search/m);
    expect(out).toMatch(/^also: database access — pg in 3 files; "One rule"/m);
  });
  it('says nothing is needed on a small tidy repo, and that sizes were not read when the files are absent', () => {
    const g = cruise({ 'src/a.ts': [] });
    expect(measure(g, ['src'], files({ 'src/a.ts': body(3) })).out).toMatch(/^also: nothing/m);
    const gone = measure(g, ['--json', 'src']).json();
    expect(gone.limits.over).toBeNull();
  });
});

describe('measure.mjs on Python (v1.9.1)', () => {
  const write = (list: Record<string, string>) => (d: string) => {
    for (const [f, c] of Object.entries(list)) {
      mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      writeFileSync(path.join(d, f), c);
    }
  };
  const py = (list: Record<string, string>, ...args: string[]) => measure(null, args, write(list));
  const body = (n: number) => 'x = 1\n\n'.repeat(n);

  it('measures a Python repo without needing dependency-cruiser, and names long files and functions', () => {
    const long = `class A:\n    \"\"\"Doc.\n\n    More.\n    \"\"\"\n\n    async def run(self):\n        '''Doc.'''\n${'        y = 1  # note\n        # note\n'.repeat(101)}`;
    const page = `def page(a):\n    return f\"\"\"\n${'<p>text</p>\n'.repeat(150)}{a}\n\"\"\"\n`;
    const r = py({ 'app/__init__.py': '', 'app/big.py': body(501), 'app/a.py': long, 'app/page.py': page }, '--json', 'app');
    expect(r.code, r.out).toBe(0);
    const j = r.json();
    expect(j.language).toBe('Python');
    expect(j.files).toBe(4);
    expect(j.limits.over).toBe(1);
    expect(j.limits.largest.slice(0, 3)).toEqual([{ file: 'app/big.py', lines: 501 }, { file: 'app/page.py', lines: 154 }, { file: 'app/a.py', lines: 103 }]);
    expect(j.limits.functions).toMatchObject({ over: 1, largest: [{ file: 'app/a.py', line: 7, name: 'A.run', lines: 102 }] });
    const t = py({ 'app/big.py': body(501) }, 'app').out;
    expect(t).toMatch(/^also: long files — 1 over 500 lines/m);
    expect(t).not.toMatch(/not measured —|fetch\(/);
  });
  it.each([
    ['absolute imports', { 'app/__init__.py': '', 'app/a.py': 'from app.b import f\n', 'app/b.py': 'import app.a\n' }, ['app']],
    ['relative imports', { 'app/__init__.py': '', 'app/a.py': 'from . import b\n', 'app/b.py': 'from .a import g\n' }, ['app']],
    ['a src layout', { 'src/app/__init__.py': '', 'src/app/a.py': 'from app.b import f\n', 'src/app/b.py': 'from app.a import g\n' }, ['src']],
    ['a package below another folder', { 'backend/app/__init__.py': '', 'backend/app/a.py': 'import app.b\n', 'backend/app/b.py': 'import app.a\n' }, ['backend/app']],
  ])('finds a circle through %s', (_name, list, args) => {
    const j = py(list as Record<string, string>, '--json', ...args).json();
    expect(j.fileCycles.all.count).toBe(1);
    expect(j.pick.pick).toBe('import-linter');
  });
  it('does not see circles that are not there', () => {
    const j = py({
      'app/__init__.py': '',
      'app/logging.py': 'import logging\nfrom app.redis import r\n', // the standard library, not itself
      'app/redis.py': 'import redis\nr = redis\n',
      'app/types_only.py': 'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from app.user import U\n',
      'app/user.py': 'import app.types_only\n',
    }, '--json', 'app').json();
    expect(j.fileCycles.withoutTypeOnly.count).toBe(0);
    expect(j.fileCycles.all.cycles).toEqual([['app/types_only.py', 'app/user.py']]);
    expect(j.unresolved.local.count).toBe(0);
  });
  it('sees loops between packages, database spread and environment reads; tests and generated code are left out', () => {
    const list = {
      'app/__init__.py': '',
      'app/db/__init__.py': '',
      'app/db/q.py': 'import sqlalchemy.orm\nfrom app.web import v\n',
      'app/web/__init__.py': '',
      'app/web/v.py': 'from sqlalchemy import select\nimport os\nfrom app.db import q\nk = os.environ["K"]\n',
      'app/x_pb2.py': body(600),
      'tests/test_a.py': body(600),
      'app/web/test_v.py': body(600),
    };
    const j = py(list, '--json', 'app', 'tests').json();
    expect(j.folderLoops.map((l: { folders: string[] }) => l.folders)).toEqual([['app/db', 'app/web']]);
    expect(j.limits.over).toBe(0);
    expect(j.testFilesLeftOut).toBe(2);
    expect(j.limits.spread.databases).toEqual([{ package: 'sqlalchemy', files: 2, folders: 2, spread: true }]);
    expect(j.limits.spread.env).toEqual({ files: 1, folders: 1 });
    expect(py(list, 'app').out).toMatch(/"Python" in SKILL\.md/);
  });
  it('a string that stands alone is documentation, wherever it is', () => {
    const j = py({ 'app/a.py': 'LIMIT = 1\n\"\"\"What the limit is for.\n\nMore.\n\"\"\"\nx = \"\"\"kept\nkept\n\"\"\"\n' }, '--json', 'app').json();
    expect(j.limits.largest).toEqual([{ file: 'app/a.py', lines: 4 }]);
  });
  it.each([
    ['a main file above its packages', { 'app/__init__.py': '', 'app/main.py': 'from app.routers import users\n', 'app/config.py': 'x = 1\n', 'app/routers/__init__.py': '', 'app/routers/users.py': 'import app.config\n' }],
    ['a circle only through __init__', { 'app/__init__.py': '__version__ = "1"\nfrom .a import f\n', 'app/a.py': 'from . import __version__\n' }],
    ['an ignored folder', { 'app/a.py': 'from app.gen import x\n', 'app/gen/x.py': '' }, ['--ignore', 'app/gen']],
    ['a file made at build time', { 'app/__init__.py': 'from ._version import v\n' }],
    ['a compiled module', { 'app/__init__.py': '', 'app/a.py': 'try:\n    from ._speed import v\nexcept ImportError:\n    v = 1\n' }],
    ['a folder named like an installed package', { 'alembic/env.py': 'from alembic.config import Config\n' }, [], '.'],
    ['a package at the repo root', { '__init__.py': 'from . import nodes\n', 'nodes.py': '' }, [], '.'],
    ['a relative import above the top', { 'app/a.py': 'from .....b import x\n', 'app/b.py': 'import app.a\n' }],
  ])('recommends nothing for %s', (_name, list, args = [], folder = 'app') => {
    const j = py(list as Record<string, string>, '--json', ...(args as string[]), folder as string).json();
    expect([j.pick.pick, j.pick.reason]).toEqual(['none', expect.any(String)]);
  });
  it('says that import-linter does not see a circle through __init__', () => {
    const t = py({ 'app/__init__.py': 'v = 1\nfrom .a import f\n', 'app/a.py': 'from . import v\n' }, 'app').out;
    expect(t).toMatch(/^file-level circular imports \(type-only imports left out\): 1$/m);
    expect(t).toMatch(/^pick: none — .*through a package's own __init__\.py/m);
  });
  it.each([
    ['scripts side by side', { 'tools/a.py': 'import b\n', 'tools/b.py': 'import a\n' }, ['tools']],
    ['a folder without __init__.py', { 'app/__init__.py': '', 'app/sub/a.py': 'import app.sub.b\n', 'app/sub/b.py': 'import app.sub.a\n' }, ['app']],
    ['a member without __init__.py', { 'app/__init__.py': '', 'app/a.py': 'from app.ns.b import x\n', 'app/ns/b.py': 'import app.a\n' }, ['app']],
    ['two packages', { 'app/__init__.py': '', 'app/a.py': 'import lib.b\n', 'lib/__init__.py': '', 'lib/b.py': 'import app.a\n' }, ['app', 'lib']],
  ])('reports a loop that import-linter cannot see without recommending it: %s', (_name, list, args) => {
    const j = py(list as Record<string, string>, '--json', ...args).json();
    expect(j.folderLoops).toHaveLength(1);
    expect(j.pick.pick).toBe('none');
    expect(j.pick.reason).toMatch(/1 loop.*cleanup\.md.*import-linter would not see/);
  });
  it('a mistyped option still stops it, and a failed side is said first', () => {
    const setup = write({ 'src/a.ts': 'x\n', 'src/b.py': 'x = 1\n' });
    const bad = measure(null, ['--ts-config', 'nope.json', 'src'], setup);
    expect(bad.code).toBe(2);
    expect(bad.out).toContain('nope.json: no such file');
    const r = py({ 'src/a.ts': 'x\n', 'src/b.py': 'x = 1\n', 'node_modules/.bin/depcruise': 'not runnable' }, 'src');
    expect(r.out).toMatch(/^TypeScript\/JavaScript: not measured/);
  });
  it('counts an import of an ignored file as left out, not as a package', () => {
    const list = { 'app/a.py': 'import app.gen.x\n', 'app/gen/x.py': '' };
    expect(py(list, '--json', '--ignore', 'app/gen', 'app').json().unresolved).toMatchObject({ local: { count: 1 }, packages: 0 });
  });
  it('a real circle inside a package named like a standard module is seen', () => {
    const j = py({ 'profile/__init__.py': '', 'profile/a.py': 'from profile.b import f\n', 'profile/b.py': 'import profile.a\n' }, '--json', 'profile').json();
    expect(j.pick.pick).toBe('import-linter');
  });
  it('a failure on the JavaScript side does not lose the Python part', () => {
    const min = py({ 'app/a.py': body(501), 'app/static/x.min.js': 'x\n' }, 'app');
    expect(min.code, min.out).toBe(0);
    expect(min.out).toMatch(/^also: long files/m);
    const dir = mkdtempSync(path.join(tmpdir(), 'measure-nojs-'));
    write({ 'app/a.py': body(501), 'app/b.ts': 'x\n', 'node_modules/.bin/depcruise': '#!/bin/sh\necho broken >&2\nexit 1\n' })(dir);
    spawnSync('chmod', ['+x', path.join(dir, 'node_modules/.bin/depcruise')]);
    const r = spawnSync('node', [SCRIPT, 'app'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^TypeScript\/JavaScript: not measured: .*broken/m);
    expect(r.stdout).toMatch(/^also: long files/m);
  });
  it('a form feed does not shift the lines', () => {
    const j = py({ 'app/a.py': `\f\n${'x = 1\n\n'.repeat(300)}`, 'app/b.py': `\n${'x = 1\n\n'.repeat(300)}` }, '--json', 'app').json();
    expect(j.limits.largest.map((f: { lines: number }) => f.lines)).toEqual([300, 300]);
  });
  it('does not say "no loop" when it could not read some imports, and copes with very deep code', () => {
    const j = py({ 'app/a.py': 'import app.b\nprint "x"\n', 'app/b.py': 'import app.a\n' }, '--json', 'app').json();
    expect(j.pick.pick).toBe('undecided');
    const deep = `import app.b\nx = ${Array(3000).fill('1').join(' + ')}\nif x == 0:\n    pass\n${Array.from({ length: 1100 }, (_, i) => `elif x == ${i}:\n    pass\n`).join('')}`;
    const d = py({ 'app/a.py': deep, 'app/b.py': 'import app.a\n', 'app/worse.py': `x = ${'-'.repeat(20000)}1\n` }, '--json', 'app').json();
    expect(d.fileCycles.all.count).toBe(1);
    expect(d.files).toBe(3);
  });
  it('skips a conda environment, tries the next python when one is broken, and stays quick on many files', () => {
    const j = py({ 'app/a.py': '', 'app/env/conda-meta/history': '', 'app/env/lib/x.py': '' }, '--json', 'app').json();
    expect(j.files).toBe(1);
    const dir = mkdtempSync(path.join(tmpdir(), 'measure-shim-'));
    write({ 'app/a.py': 'x = 1\n', 'bin/python3': '#!/bin/sh\necho shim >&2\nexit 1\n', 'bin/python': '#!/bin/sh\nexec "$REAL" "$@"\n' })(dir);
    spawnSync('chmod', ['+x', path.join(dir, 'bin/python3'), path.join(dir, 'bin/python')]);
    const real = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
    const r = spawnSync('node', [SCRIPT, 'app'], { cwd: dir, encoding: 'utf8', env: { ...process.env, REAL: real, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` } });
    expect(r.status, r.stderr).toBe(0);
    const many = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`app/p${i % 60}/m${i}.py`, `import app.p${(i + 1) % 60}.m${i}x\nimport os, json\nfrom app.p1 import m1\n`]));
    const t = Date.now();
    expect(py(many, 'app').code).toBe(0);
    expect(Date.now() - t).toBeLessThan(15_000);
  });
  it('a file that does not parse is counted roughly and named; the rest is measured', () => {
    const r = py({ 'app/old.py': `print "x"\n${body(510)}`, 'app/a.py': 'x = 1\n' }, 'app');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/could not be parsed.*: 1, e\.g\. app\/old\.py/);
    expect(r.out).toMatch(/^ {2}app\/old\.py: 511 lines/m);
  });
  it('a repo with both gets a part for each, and Python outside the given folders is mentioned', () => {
    const g = cruise({ 'web/a.ts': [] });
    const setup = write({ 'web/a.ts': 'x\n', 'api/a.py': body(501), 'other/b.py': '' });
    const j = measure(g, ['--json', 'web', 'api'], setup).json();
    expect(j.language).toBe('TypeScript/JavaScript');
    expect(j.files).toBe(1);
    expect(j.python.limits.over).toBe(1);
    const out = measure(g, ['web', 'api'], setup).out;
    expect(out).toMatch(/^== Python ==$/m);
    expect(out).toMatch(/^1 Python file outside the given folders: not measured/m);
  });
  it('never runs the code it reads', () => {
    const r = measure(null, ['app'], write({ 'app/a.py': 'open("ran", "w")\n', 'ast.py': 'raise SystemExit("planted")\n', 'app/tokenize.py': 'raise SystemExit("planted")\n' }));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('planted');
  });
  it('says so when there is no python to read it with', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'measure-nopy-'));
    write({ 'app/a.py': 'x = 1\n' })(dir);
    const r = spawnSync(process.execPath, [SCRIPT, 'app'], { cwd: dir, encoding: 'utf8', env: { PATH: dir } as unknown as NodeJS.ProcessEnv });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/python3 was not found/);
  });
});

describe('measure.mjs gives advice that fits (v1.11, issues #13, #14 and #17)', () => {
  const write = (list: Record<string, string>) => (d: string) => {
    for (const [f, c] of Object.entries(list)) {
      mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      writeFileSync(path.join(d, f), c);
    }
  };
  const git = (d: string) => (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: d, encoding: 'utf8' });
  const lazy = (g: ReturnType<typeof cruise>, from: string, to: string) => {
    g.modules.find((m) => m.source === from)!.dependencies.push({ resolved: to, dependencyTypes: ['local', 'dynamic-import'], dynamic: true } as Dep);
    return g;
  };
  const body = (n: number) => 'export const a = 1;\n'.repeat(n);

  // #13, 1
  it('leaves git-ignored files out and says how many, but keeps a tracked one', () => {
    const g = cruise({ 'src/a.ts': [], 'src/scratch/x.ts': ['unres:@/gone'], 'src/kept.ts': [] });
    const setup = (d: string) => {
      write({ '.gitignore': 'scratch/\nkept.ts\n', 'src/a.ts': 'x\n', 'src/scratch/x.ts': 'x\n', 'src/scratch/y.py': 'x = 1\n', 'src/kept.ts': 'x\n' })(d);
      git(d)('init', '-q');
      git(d)('add', '-f', 'src/a.ts', 'src/kept.ts', '.gitignore');
    };
    const j = measure(g, ['--json', 'src'], setup).json();
    expect(j.files).toBe(2);
    expect(j.pick.pick).toBe('none');
    expect(j.pythonFiles).toBe(0);
    expect(measure(g, ['src'], setup).out).toMatch(/^git-ignored files left out: 2$/m);
    const only = measure(cruise({ 'src/scratch/x.ts': [] }), ['src'], setup);
    expect(only.code).toBe(2);
    expect(only.out).toContain('git-ignored');
  });

  // #13, 2
  it('a circle closed only by a lazy import() is named as such and does not ask for a check', () => {
    const g = lazy(cruise({ ...plain('src', 60), 'src/a.ts': ['src/b.ts'], 'src/b.ts': [] }), 'src/b.ts', 'src/a.ts');
    const j = measure(g, ['--json', 'src']).json();
    expect(j.fileCycles.withoutTypeOnly.count).toBe(1);
    expect(j.fileCycles.atLoad.count).toBe(0);
    expect(j.pick.pick).toBe('none');
    expect(measure(g, ['src']).out).toMatch(/^ {2}src\/a\.ts, src\/b\.ts \(closed only by a lazy import\(\); usually harmless: loaded when it is needed\)$/m);
    const both = lazy(cruise({ ...plain('src', 60), 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] }), 'src/b.ts', 'src/a.ts');
    expect(measure(both, ['--json', 'src']).json().pick.pick).toBe('cycles');
  });

  // #14, 1
  const features = (direct: Record<string, string[]>, more: Record<string, string[]> = {}) =>
    cruise({
      ...plain('src', 40),
      ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].flatMap((x) => Array.from({ length: 10 }, (_, i) => [`src/${x}/m${i}.ts`, i === 0 ? ['src/f0.ts'] : []]))),
      ...direct,
      ...more,
    });
  it('a folder loop that only runs through the files directly in src/ does not ask for the layer gate', () => {
    const g = features({ 'src/main.ts': ['src/a/m1.ts', 'src/b/m1.ts'] });
    const j = measure(g, ['--json', 'src']).json();
    expect(j.fileCycles.all.count).toBe(0);
    expect(j.folderLoops).toHaveLength(1);
    expect(j.folderLoops[0].throughRoot).toEqual({ folder: 'src', files: 41 });
    expect(j.pick.pick).toBe('none');
    expect(j.pick.reason).toContain('41 files directly in src');
    expect(measure(g, ['src']).out).toMatch(/runs through the 41 files directly in src, counted as one folder/);
  });
  it('a loop between the feature folders themselves, or with another source folder, still does', () => {
    const between = features({ 'src/main.ts': ['src/a/m1.ts'] }, { 'src/a/m2.ts': ['src/b/m2.ts'], 'src/b/m3.ts': ['src/a/m3.ts'] });
    expect(measure(between, ['--json', 'src']).json().pick.pick).toBe('layers');
    const across = cruise({ ...loopOf6({ 'lib/b/z.ts': [] }), 'app/page.ts': ['lib/a/x.ts'], 'lib/a/up.ts': ['app/page.ts'] });
    const j = measure(across, ['--json', 'lib', 'app']).json();
    expect(j.folderLoops[0].throughRoot).toBeUndefined();
    expect(j.pick.pick).toBe('layers');
  });
  it('one file at the top is not a group, so a loop through it is a real one', () => {
    const g = cruise({ ...plain('src/a', 9), ...plain('src/b', 9), ...plain('src/c', 9), ...plain('src/d', 9), ...plain('src/e', 9), ...plain('src/ui', 9), 'src/db/q.ts': ['src/app.ts'], 'src/app.ts': ['src/ui/f0.ts'], 'src/ui/x.ts': ['src/db/r.ts'], 'src/db/r.ts': [] });
    expect(measure(g, ['--json', 'src']).json().pick.pick).toBe('layers');
  });
  it('with a file circle as well, it asks for the circle check, not the layer gate', () => {
    const g = features({ 'src/main.ts': ['src/a/m1.ts'] }, { 'src/c/m2.ts': ['src/c/m3.ts'], 'src/c/m3.ts': ['src/c/m2.ts'] });
    expect(measure(g, ['--json', 'src']).json().pick.pick).toBe('cycles');
  });

  // #14, 2
  it('a relative import of a file that is nowhere cannot close a circle, so there is still a pick', () => {
    const g = cruise({ 'src/planner/page.js': ['unres:../../cleaner/x.js', 'unres:/static/y.js'], 'src/a.ts': [] });
    const setup = write({ 'src/planner/page.js': 'x\n', 'src/a.ts': 'x\n' });
    const j = measure(g, ['--json', 'src'], setup).json();
    expect(j.unresolved.local.count).toBe(0);
    expect(j.unresolved.nowhere).toEqual({ count: 2, examples: ['src/planner/page.js -> ../../cleaner/x.js', 'src/planner/page.js -> /static/y.js'] });
    expect(j.pick.pick).toBe('none');
    expect(measure(g, ['src'], setup).out).toMatch(/^imports of a file that is not there.*: 2$/m);
  });
  it.each([
    ['an alias', '@/a', {}],
    ['a file that is there', '../b/thing', { 'src/b/thing.ts': 'x\n' }],
    ['a file with another ending', './thing.js', { 'src/a/thing.mts': 'x\n' }],
    ['a folder with an index', '../b', { 'src/b/index.ts': 'x\n' }],
    ['an unknown kind of file that is there', './query.gql', { 'src/a/query.gql': 'x\n' }],
  ])('stays undecided when the import could be a measured file: %s', (_name, spec, extra) => {
    const g = cruise({ 'src/a/x.ts': [`unres:${spec}`] });
    expect(measure(g, ['--json', 'src'], write({ 'src/a/x.ts': 'x\n', ...extra })).json().pick.pick).toBe('undecided');
  });

  // #14, 3
  it('Python: a loop closed only by an import inside a function is named as such and asks for no tool', () => {
    const list = { 'app/__init__.py': '', 'app/features.py': 'from app.model import m\n', 'app/model.py': 'def f():\n    from app.features import x\n    return x\nm = 1\n' };
    const j = measure(null, ['--json', 'app'], write(list)).json();
    expect(j.folderLoops).toHaveLength(1);
    expect(j.folderLoops[0].lazyOnly).toBe(true);
    expect(j.pick.pick).toBe('none');
    expect(j.pick.reason).toMatch(/inside a function/);
    expect(measure(null, ['app'], write(list)).out).toMatch(/closed only by an import inside a function/);
    const cls = { ...list, 'app/model.py': 'class A:\n    from app.features import x\nm = 1\n' }; // a class body runs at import time
    expect(measure(null, ['--json', 'app'], write(cls)).json().pick.pick).toBe('import-linter');
  });

  // #17, 1 and #14, 4
  it('leads with the last 100 commits, and says when a file is new there', () => {
    const g = cruise({ 'src/old.ts': [], 'src/now.ts': [], 'src/moved.ts': [] });
    const setup = (d: string) => {
      const run = git(d);
      run('init', '-q');
      const commit = (list: Record<string, string>) => {
        write(list)(d);
        run('add', '-A');
        run('commit', '-q', '-m', 'x');
      };
      commit({ 'src/old.ts': body(700), 'src/now.ts': body(600) });
      for (let i = 0; i < 6; i++) commit({ 'src/old.ts': body(700 + i + 1) });
      for (let i = 0; i < 95; i++) commit({ 'n.txt': `${i}` });
      for (let i = 0; i < 4; i++) commit({ 'src/now.ts': body(600 + i + 1) });
      commit({ 'src/moved.ts': body(550) });
    };
    const j = measure(g, ['--json', 'src'], setup).json().limits;
    expect(j.recentCommits).toBe(100);
    expect(j.largest.map((f: object) => f)).toEqual([
      { file: 'src/old.ts', lines: 706, changes: 7, recent: 0 },
      { file: 'src/now.ts', lines: 604, changes: 5, recent: 4 },
      { file: 'src/moved.ts', lines: 550, changes: 1, recent: 1, isNew: true },
    ]);
    const out = measure(g, ['src'], setup).out;
    expect(out).toMatch(/^ {2}src\/old\.ts: 706 lines, changed in 0 of the last 100 commits \(7 of the last 107\)$/m);
    expect(out).toMatch(/^ {2}src\/moved\.ts: 550 lines, .*; new here, so changes from before a move are not counted$/m);
    expect(out).toMatch(/^changed most often among them: src\/now\.ts \(4 of the last 100 commits\), src\/moved\.ts/m);
  });

  // #17, 2
  it('says when there are several packages without a workspace', () => {
    const g = cruise({ 'src/a.ts': [] });
    const setup = write({ 'src/a.ts': 'x\n', 'package.json': '{ "name": "x" }', 'lib/esm/package.json': '{ "type": "module" }', 'servers/one/pyproject.toml': '', 'servers/two/pyproject.toml': '', 'node_modules/x/package.json': '{}' });
    expect(measure(g, ['src'], setup).out).toMatch(/^3 packages and no workspace \(\., servers\/one, servers\/two\): if they are separate apps, measure each on its own/m);
    expect(measure(g, ['src'], write({ 'src/a.ts': 'x\n', 'package.json': '{ "name": "x" }' })).out).not.toMatch(/no workspace \(/);
  });

  // #4: code that only its own tests keep alive
  describe('files that only tests import', () => {
    const dead = {
      'src/main.ts': ['src/live.ts'],
      'src/live.ts': [],
      'src/live.test.ts': ['src/live.ts'],
      'src/dead.ts': ['src/deeper.ts'],
      'src/deeper.ts': ['src/live.ts'],
      'src/dead.test.ts': ['src/dead.ts'],
    };
    const text = Object.fromEntries(Object.keys(dead).map((f) => [f, body(10)]));
    it('are listed with the whole chain behind them', () => {
      const g = cruise(dead);
      const j = measure(g, ['--json', 'src'], write(text)).json();
      expect(j.onlyTests).toEqual({ files: 2, lines: 20, list: [{ file: 'src/dead.ts', lines: 10 }, { file: 'src/deeper.ts', lines: 10 }], named: [], searched: false });
      expect(measure(g, ['src'], write(text)).out).toMatch(/^imported only by tests: 2 files, 20 lines of code: src\/dead\.ts, src\/deeper\.ts; .*tests\.md before deleting/m);
    });
    it('a file nobody imports is a start, not dead; two that only import each other are not listed', () => {
      const g = cruise({ 'src/main.ts': [], 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] });
      expect(measure(g, ['--json', 'src'], write({})).json().onlyTests.files).toBe(0);
    });
    it('something that is started by its name is not dead: a page, a script, a file named in package.json', () => {
      const names = ['src/app/x/page.tsx', 'src/pages/about.tsx', 'src/run.ts', 'src/cli.ts', 'src/helper.ts'];
      const g = cruise({ ...Object.fromEntries(names.map((n) => [n, []])), 'src/t.test.ts': names });
      const setup = write({ ...Object.fromEntries(names.map((n) => [n, 'x\n'])), 'src/cli.ts': '#!/usr/bin/env node\nx\n', 'package.json': '{ "scripts": { "go": "tsx src/run.ts" } }' });
      expect(measure(g, ['--json', 'src'], setup).json().onlyTests.list).toEqual([{ file: 'src/helper.ts', lines: 1 }]);
    });
    it('helpers in a tests folder count as tests', () => {
      const g = cruise({ 'src/dead.ts': [], 'tests/helper.ts': ['src/dead.ts'], 'tests/a.test.ts': ['tests/helper.ts'] });
      expect(measure(g, ['--json', 'src', 'tests'], write({ 'src/dead.ts': 'x\n', 'tests/helper.ts': 'x\n' })).json().onlyTests.list.map((f: { file: string }) => f.file)).toEqual(['src/dead.ts']);
    });
    it('one that is named elsewhere in the repo is kept apart, with the place; test helpers are not listed', () => {
      const g = cruise({ 'src/dead.ts': [], 'src/worker.ts': ['src/part.ts'], 'src/part.ts': [], 'src/fake-cli.ts': [], 'src/testing/kit.ts': [], 'src/t.test.ts': ['src/dead.ts', 'src/worker.ts', 'src/fake-cli.ts', 'src/testing/kit.ts'] });
      const setup = (d: string) => {
        write({ 'src/dead.ts': 'x\n', 'src/worker.ts': 'x\n', 'src/part.ts': 'x\n', 'src/deadline.ts': 'x\n', 'other/start.sh': 'node src/worker.js && node src/deadline.js\n', 'src/t.test.ts': "import './dead';\n", 'CHANGELOG.md': 'src/dead.ts was added\n' })(d);
        git(d)('init', '-q');
        git(d)('add', '-A');
      };
      const j = measure(g, ['--json', 'src'], setup).json();
      expect(j.onlyTests).toEqual({ files: 1, lines: 1, list: [{ file: 'src/dead.ts', lines: 1 }], named: [{ file: 'src/worker.ts', lines: 1, namedIn: 'other/start.sh' }] });
      expect(measure(g, ['src'], setup).out).toMatch(/^imported only by tests: 1 file, .*src\/dead\.ts.*; 1 more is named elsewhere in the repo, so probably used \(src\/worker\.ts in other\/start\.sh\)/m);
    });
    it('works for Python', () => {
      const list = { 'app/__init__.py': '', 'app/main.py': 'from app import live\n', 'app/live.py': '', 'app/dead.py': 'x = 1\n', 'app/tool.py': 'x = 1\nif __name__ == "__main__":\n    print(x)\n', 'tests/test_a.py': 'from app import dead, live, tool\n' };
      expect(measure(null, ['--json', 'app', 'tests'], write(list)).json().onlyTests.list).toEqual([{ file: 'app/dead.py', lines: 1 }]);
    });
  });

  // ---- independent review of v1.11 ----
  it('an import inside a function that runs while the file loads is not harmless', () => {
    const list = (model: string) => ({ 'app/__init__.py': '', 'app/features.py': 'from app.model import m\nx = 1\n', 'app/model.py': model });
    const pick = (model: string) => measure(null, ['--json', 'app'], write(list(model))).json().pick.pick;
    const inside = 'def load():\n    from app.features import x\n    return x\n';
    expect(pick(`${inside}m = 1\n`)).toBe('none');
    expect(pick(`${inside}m = load()\n`)).toBe('import-linter');
    expect(pick(`${inside}def outer():\n    return load()\nm = outer()\n`)).toBe('import-linter');
    expect(pick('class A:\n    def __init__(self):\n        from app.features import x\nm = A()\n')).toBe('import-linter');
    expect(measure(null, ['app'], write(list(`${inside}m = 1\n`))).out).toMatch(/usually harmless/);
    const top = (line: string) => {
      const g = lazy(cruise({ ...plain('src', 60), 'src/a.mjs': ['src/b.mjs'], 'src/b.mjs': [] }), 'src/b.mjs', 'src/a.mjs');
      return measure(g, ['--json', 'src'], write({ 'src/b.mjs': line })).json().pick.pick;
    };
    expect(top("const a = await import('./a.mjs');\n")).toBe('cycles');
    expect(top("async function f() {\n  const a = await import('./a.mjs');\n}\n")).toBe('none');
  });
  it('a folder loop closed only by a lazy import() does not ask for the layer gate', () => {
    const g = lazy(cruise({ ...loopOf6({ 'lib/b/z.ts': [] }) }), 'lib/b/y.ts', 'lib/a/x.ts');
    const j = measure(g, ['--json', 'lib']).json();
    expect(j.folderLoops[0].lazyOnly).toBe(true);
    expect(j.pick.pick).toBe('none');
    expect(measure(g, ['lib']).out).toMatch(/^ {4}closed only by a lazy import\(\)/m);
  });
  it.each([
    ['an alias that starts with a slash', '/@/b', { 'src/b.ts': 'x\n' }],
    ['another case, which works on a Mac', './Bee', { 'src/bee.ts': 'x\n' }],
    ['rootDirs in a tsconfig this one extends', './gen', { 'tsconfig.json': '{ "extends": "./conf/base.json" }', 'conf/base.json': '{ "compilerOptions": { "rootDirs": ["src", "gen"] } }' }],
    ['rootDirs in another tsconfig here', './gen', { 'tsconfig.app.json': '{ "compilerOptions": { "rootDirs": ["src", "gen"] } }' }],
  ])('still undecided: %s', (_name, spec, extra) => {
    const g = cruise({ 'src/a.ts': [`unres:${spec}`], ...('src/bee.ts' in extra ? { 'src/bee.ts': [] } : {}) });
    expect(measure(g, ['--json', 'src'], write({ 'src/a.ts': 'x\n', ...extra })).json().pick.pick).toBe('undecided');
  });
  it('a submodule among the folders does not switch the git-ignore filter off', () => {
    const g = cruise({ 'src/a.ts': [], 'src/vendor/v.ts': [], 'src/scratch/x.ts': ['unres:@/gone'] });
    const setup = (d: string) => {
      write({ '.gitignore': 'scratch/\n', 'src/a.ts': 'x\n', 'src/scratch/x.ts': 'x\n', 'src/vendor/v.ts': 'x\n' })(d);
      const inner = git(path.join(d, 'src/vendor'));
      inner('init', '-q');
      inner('add', '-A');
      inner('commit', '-q', '-m', 'x');
      git(d)('init', '-q');
      git(d)('add', '-A');
      git(d)('commit', '-q', '-m', 'x');
    };
    const j = measure(g, ['--json', 'src'], setup).json();
    expect(j.files).toBe(2);
    expect(j.gitIgnored).toBe(1);
  });
  const unused = (graph: Record<string, string[]>, files: Record<string, string>, folders = ['src']) =>
    measure(cruise(graph), ['--json', ...folders], write({ ...Object.fromEntries(Object.keys(graph).map((f) => [f, 'x\n'])), ...files })).json().onlyTests.list.map((f: { file: string }) => f.file);
  it('a folder called fixtures that the app itself imports is app code', () => {
    expect(unused({ 'src/main.ts': ['src/fixtures/page.ts'], 'src/fixtures/page.ts': ['src/score.ts'], 'src/score.ts': [], 'src/t.test.ts': ['src/score.ts', 'src/fixtures/page.ts'] }, {})).toEqual([]);
  });
  it('files that are loaded by their place, a built path or a published name are not called unused', () => {
    const names = ['server/api/orders.get.ts', 'api/hello.ts', 'src/composables/useX.ts', 'src/plugins/p.ts', 'src/user.entity.ts', 'src/handlers/go.ts', 'src/index.ts', 'src/worker.ts', 'src/dead.ts'];
    const g = { ...Object.fromEntries(names.map((n) => [n, [] as string[]])), 'src/index.ts': ['src/behind.ts'], 'src/behind.ts': [], 'src/main.ts': [], 'src/t.test.ts': names };
    const files = { 'package.json': '{ "name": "x", "main": "dist/index.js", "dependencies": { "nuxt": "4" } }', 'src/main.ts': 'export const f = (n) => import(`./handlers/${n}.ts`);\nnew Worker(new URL("./worker.ts", import.meta.url));\n' };
    expect(unused(g, files, ['src', 'server', 'api'])).toEqual(['src/dead.ts']);
    const expo = { 'app/profile.tsx': [], 'app/x.test.ts': ['app/profile.tsx'] };
    expect(unused(expo, { 'package.json': '{ "dependencies": { "expo-router": "1" } }' }, ['app'])).toEqual([]);
  });
  it('Python files that Django, Celery or a plugin loader find by name are not called unused', () => {
    const names = ['models', 'signals', 'tasks', 'admin', 'templatetags/money', 'plugins/one', 'dead'];
    const list = { 'shop/__init__.py': '', 'shop/plugins/__init__.py': 'import pkgutil\nfor m in pkgutil.iter_modules(__path__):\n    pass\n', 'shop/templatetags/__init__.py': '', ...Object.fromEntries(names.map((n) => [`shop/${n}.py`, 'x = 1\n'])), 'tests/test_a.py': names.map((n) => `import shop.${n.replace('/', '.')}\n`).join('') };
    expect(measure(null, ['--json', 'shop', 'tests'], write(list)).json().onlyTests.list.map((f: { file: string }) => f.file)).toEqual(['shop/dead.py']);
  });
  it('looks for other uses from the top of the repo, says when it could not, and copes with many files', () => {
    const g = cruise({ 'src/dead.ts': [], 'src/t.test.ts': ['src/dead.ts'] });
    const files = { 'src/dead.ts': 'x\n', 'src/t.test.ts': "import './dead';\n" };
    expect(measure(g, ['src'], write(files)).out).toMatch(/^imported only by tests: 1 file.*not a git repo, so other uses were not looked for/m);
    const top = mkdtempSync(path.join(tmpdir(), 'measure-top-'));
    write({ ...Object.fromEntries(Object.entries(files).map(([f, c]) => [`web/${f}`, c])), 'deploy.sh': 'node web/src/dead.ts\n', 'web/g.json': JSON.stringify(g) })(top);
    git(top)('init', '-q');
    git(top)('add', '-A');
    const r = spawnSync('node', [SCRIPT, '--json', '--from', 'g.json', 'src'], { cwd: path.join(top, 'web'), encoding: 'utf8' });
    expect(JSON.parse(r.stdout).onlyTests).toMatchObject({ files: 0, named: [{ file: 'src/dead.ts', namedIn: 'deploy.sh' }] });
    const many = Array.from({ length: 400 }, (_, i) => `src/m${i}.ts`);
    const big = cruise({ ...Object.fromEntries(many.map((f) => [f, []])), 'src/t.test.ts': many });
    const t = Date.now();
    const j = measure(big, ['--json', 'src'], (d) => {
      write({ ...Object.fromEntries(many.map((f) => [f, 'x\n'])), ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`docs/d${i}.md`, 'word '.repeat(300)])), 'docs/use.md': 'see src/m7.ts\n' })(d);
      git(d)('init', '-q');
      git(d)('add', '-A');
    }).json();
    expect(j.onlyTests.files).toBe(399);
    expect(Date.now() - t).toBeLessThan(15_000);
  });
  it('knows a uv workspace, and does not take docs and examples for packages', () => {
    const g = cruise({ 'src/a.ts': [] });
    const uv = write({ 'src/a.ts': 'x\n', 'pyproject.toml': '[project]\n[tool.uv.workspace]\nmembers = ["packages/*"]\n', 'packages/a/pyproject.toml': '' });
    expect(measure(g, ['--json', 'src'], uv).json().packages).toEqual([]);
    const docs = write({ 'src/a.ts': 'x\n', 'package.json': '{ "name": "x" }', 'docs/package.json': '{ "name": "d" }', 'examples/one/package.json': '{ "name": "e" }' });
    expect(measure(g, ['--json', 'src'], docs).json().packages).toEqual(['.']);
  });
  it('the reason does not contradict the report above it', () => {
    const small = cruise({ 'src/main.ts': ['src/a/x.ts'], 'src/h.ts': [], 'src/a/x.ts': ['src/h.ts'] });
    expect(measure(small, ['--json', 'src']).json().pick.reason).toMatch(/no folder loop that matters/);
    const g = features({ 'src/main.ts': ['src/a/m1.ts'] });
    expect(measure(g, ['--json', 'src']).json().pick.reason).toMatch(/Upward imports/);
  });
  it('a file that was renamed is marked in a short history too', () => {
    const g = cruise({ 'src/b.ts': [], 'src/c.ts': [] });
    const setup = (d: string) => {
      const run = git(d);
      run('init', '-q');
      write({ 'src/a.ts': body(600) })(d);
      run('add', '-A');
      run('commit', '-q', '-m', 'x');
      run('mv', 'src/a.ts', 'src/b.ts');
      run('commit', '-q', '-m', 'x');
      write({ 'src/c.ts': 'const x = 1;\n'.repeat(700) })(d);
      run('add', '-A');
      run('commit', '-q', '-m', 'x');
    };
    const out = measure(g, ['src'], setup).out;
    expect(out).toMatch(/^ {2}src\/b\.ts: .*; new here/m);
    expect(out).toMatch(/^ {2}src\/c\.ts: 700 lines, changed in 1 of the last 3 commits$/m);
  });

  // ---- second pass of that review ----
  it.each([true, false])('knows an import() that runs at load from one in an ordinary function (typescript here: %s)', (ts) => {
    const pick = (line: string) => {
      const g = lazy(cruise({ ...plain('src', 60), 'src/a.ts': ['src/b.ts'], 'src/b.ts': [] }), 'src/b.ts', 'src/a.ts');
      return measure(g, ['--json', 'src'], (d) => {
        write({ 'src/b.ts': line })(d);
        if (ts) symlinkSync(path.join(ROOT, 'node_modules'), path.join(d, 'node_modules'));
      }).json().pick.pick;
    };
    for (const later of ["export const load = async () => await import('./a');\n", "export async function l() { return await import('./a'); }\n", "app.get('/x', async () => { const a = await import('./a'); });\n"]) expect(pick(later), later).toBe('none');
    expect(pick("export const a = await import('./a');\n")).toBe('cycles');
    if (ts) for (const now of ["const {\n  a,\n} = await import('./a');\n", "if (x) {\n  await import('./a');\n}\n", "await Promise.all([import('./a')]);\n"]) expect(pick(now), now).toBe('cycles');
  });
  it('Python: tells a call at load from one that only looks like it', () => {
    const pick = (model: string) => measure(null, ['--json', 'app'], write({ 'app/__init__.py': '', 'app/features.py': 'from app.model import m\nx = 1\n', 'app/model.py': model })).json().pick.pick;
    const inside = '    from app.features import x\n    return x\n';
    for (const later of [
      `m = 1\ndef main():\n${inside}if __name__ == "__main__":\n    main()\n`,
      `import os\nm = os.environ.get("A")\nclass C:\n    def get(self):\n        from app.features import x\n        return x\n`,
      `def f():\n${inside}m = lambda: f()\n`,
    ]) expect(pick(later), later).toBe('none');
    for (const now of [
      `def reg(n):\n${inside.replace('return x', 'return lambda f: f')}@reg("a")\ndef m():\n    pass\n`,
      `def load():\n${inside}def m(a=load()):\n    pass\n`,
      `class C:\n    def go(self):\n        from app.features import x\n        return x\nm = C().go()\n`,
    ]) expect(pick(now), now).toBe('import-linter');
  });
  it('an Express server/ folder is ordinary code, a Nuxt one is not; what was skipped is counted', () => {
    const g = { 'server/index.ts': ['server/live.ts'], 'server/live.ts': [], 'server/old.ts': [], 'server/api/x.ts': [], 'server/t.test.ts': ['server/old.ts', 'server/api/x.ts'] };
    expect(unused(g, { 'package.json': '{ "dependencies": { "express": "5" } }' }, ['server'])).toEqual(['server/api/x.ts', 'server/old.ts']);
    const nuxt = measure(cruise(g), ['server'], write({ ...Object.fromEntries(Object.keys(g).map((f) => [f, 'x\n'])), 'package.json': '{ "dependencies": { "nuxt": "4" } }' })).out;
    expect(nuxt).toMatch(/^imported only by tests: 1 file.*server\/old\.ts.*; 1 more is where a framework or a loader looks, so not judged/m);
  });
  it('a path built for one kind of file covers only that kind', () => {
    const g = { 'src/main.ts': [], 'src/dead.ts': [], 'src/t.test.ts': ['src/dead.ts'] };
    expect(unused(g, { 'src/main.ts': 'export const f = (n) => import(`./${n}.json`);\n' })).toEqual(['src/dead.ts']);
  });
  it('a setting that is commented out in tsconfig does not count', () => {
    const g = cruise({ 'src/a.ts': ['unres:../x/gone.js'] });
    const config = '{\n  "compilerOptions": {\n    // "rootDirs": [],\n    /* "paths": { "/x/*": ["y"] }, */\n    "strict": true, "paths": { "@/*": ["./src/*"] }\n  }\n}\n';
    expect(measure(g, ['--json', 'src'], write({ 'src/a.ts': 'x\n', 'tsconfig.json': config })).json().pick.pick).toBe('none');
  });

  // #18
  it("leaves out this gate's own broken examples and says so; other folders called fixtures are the repo's", () => {
    const g = cruise({ 'src/a.ts': [], 'tests/fixtures/b.ts': [], 'tests/arch/x.test.ts': ['src/a.ts'], 'tests/arch/fixtures/repo/lib/q.ts': ['unres:@/gone', 'src/a.ts'], 'tests/arch/fixtures/repo/lib/r.ts': [] });
    const j = measure(g, ['--json', 'src', 'tests']).json();
    expect(j.files).toBe(2);
    expect(j.unresolved.local.count).toBe(0);
    expect(j.pick.pick).toBe('none');
    expect(j.gateFixturesLeftOut).toBe(2);
    expect(measure(g, ['src', 'tests']).out).toMatch(/^this gate's own test examples .* left out: 2 files$/m);
    // asked for by name, they are measured
    expect(measure(g, ['--json', 'tests/arch/fixtures/repo']).json().files).toBe(2);
  });
});

describe('measure.mjs finds the same function in more than one place (v1.12)', () => {
  const write = (list: Record<string, string>) => (d: string) => {
    for (const [f, c] of Object.entries(list)) {
      mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      writeFileSync(path.join(d, f), c);
    }
    symlinkSync(path.join(__dirname, '../../node_modules'), path.join(d, 'node_modules'));
  };
  const js = (list: Record<string, string>, ...args: string[]) => measure(cruise(Object.fromEntries(Object.keys(list).filter((f) => /\.[jt]sx?$/.test(f)).map((f) => [f, []]))), [...args, 'src'], write(list));
  const names = (r: { json: () => any }) => r.json().duplicates.groups.map((g: any) => g.places.map((p: any) => `${p.file}:${p.name}`).sort());
  const clean = 'export function clean(raw: string): string {\n  const out = raw.trim().toLowerCase();\n  return out.replace(/[^a-z]+/g, "-").slice(0, 40);\n}\n';

  it('whatever the format, comments, types and own names', () => {
    const list = {
      'src/a.ts': clean,
      'src/b.ts': "const slug = (text) => {\n  // tidy\n  const s = text\n    .trim().toLowerCase()\n  return s.replace(/[^a-z]+/g, '-',).slice(0, 40)\n}\n",
      'src/c.tsx': 'class C {\n  slug(x: string) { const y = x.trim().toLowerCase(); return y.replace(/[^a-z]+/g, "-").slice(0, 40); }\n}\n',
    };
    const r = js(list, '--json');
    expect(names(r)).toEqual([['src/a.ts:clean', 'src/b.ts:slug', 'src/c.tsx:slug']]);
    expect(r.json().duplicates.groups[0].places[0]).toMatchObject({ file: 'src/a.ts', line: 1, lines: 4 });
    expect(js(list).out).toMatch(/^same function in more than one place: 1, 3 copies in all.*duplicates\.md.*\n  clean: 3 places, 4 lines: src\/a\.ts:1 \(exported\), src\/b\.ts:1 \(slug\), src\/c\.tsx:2 \(slug\)$/m);
  });
  it.each([
    ['another value', clean.replace('40', '50')],
    ['another function called', clean.replace('.trim()', '.trimEnd()')],
    ['another name from outside', clean.replace('raw.trim()', 'tidy(raw)')],
    ['the variables in another order', clean.replace('raw: string', 'other: string, raw: string')],
    ['async', clean.replace('export function', 'export async function')],
    ['a default value', clean.replace('raw: string', 'raw: string = "x"')],
  ])('not with %s', (_name, other) => {
    expect(names(js({ 'src/a.ts': _name === 'another name from outside' ? clean.replace('raw.trim()', 'strip(raw)') : clean, 'src/b.ts': other }, '--json'))).toEqual([]);
  });
  it('a property keeps its name, also when a variable is written as one', () => {
    const f = (v: string) => `export function f(a: any) {\n  const ${v} = a.load(1, 2, 3).first;\n  return { ${v}, more: a.more, last: a.last, all: [1, 2, 3, 4, 5] };\n}\n`;
    expect(names(js({ 'src/a.ts': f('id'), 'src/b.ts': f('key') }, '--json'))).toEqual([]);
    expect(names(js({ 'src/a.ts': f('id'), 'src/b.ts': f('id') }, '--json'))).toHaveLength(1);
  });
  it('a function inside a copied one is not listed again, tiny ones are left out, and two in one file count', () => {
    const outer = (n: string) => `export function ${n}(list: number[]) {\n  const inner = (v: number) => {\n    const w = v * 2 + 1; const z = w * w - v;\n    return Math.max(w, z, 10) + Math.min(w, z, 3);\n  };\n  return list.map(inner).filter(Boolean);\n}\n`;
    expect(names(js({ 'src/a.ts': outer('one') + outer('two') }, '--json'))).toEqual([['src/a.ts:one', 'src/a.ts:two']]);
    const tiny = 'export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));\n';
    expect(names(js({ 'src/a.ts': tiny, 'src/b.ts': tiny, 'src/c.ts': tiny }, '--json'))).toEqual([]);
    expect(names(js({ 'src/a.ts': tiny, 'src/b.ts': tiny, 'src/c.ts': tiny, 'src/d.ts': tiny }, '--json'))[0]).toHaveLength(4);
  });
  it('changes neither the pick nor the advice, and says nothing when there is none', () => {
    const j = js({ 'src/a.ts': clean, 'src/b.ts': clean }, '--json').json();
    expect(j.pick.pick).toBe('none');
    expect(j.limits.suggest).toEqual([]);
    expect(js({ 'src/a.ts': clean }).out).toMatch(/^same function in more than one place: 0$/m);
  });
  it('Python: docstrings, comments, types and own names do not matter; decorators, defaults and outside names do', () => {
    const f = (name: string, v: string, extra = '', deco = '', sig = '') => `${deco}def ${name}(${v}${sig}):\n${extra}    out = ${v}.strip().lower()\n    parts = [p for p in out.split("-") if p]\n    return "-".join(parts)[:40]\n`;
    const py = (b: string) => names(measure(null, ['--json', 'app'], write({ 'app/a.py': f('clean', 'raw'), 'app/b.py': b })));
    expect(py(f('slug', 'text', '    """Doc."""\n    # note\n', '', ': str'))).toEqual([['app/a.py:clean', 'app/b.py:slug']]);
    expect(py(f('slug', 'text').replace('40', '50'))).toEqual([]);
    expect(py(f('slug', 'text', '', '@cache\n'))).toEqual([]);
    expect(py(f('slug', 'text', '', '', '=None'))).toEqual([]);
    const stub = 'class C:\n    def run(self, one, two, three, four=None, five=None, six=None, seven=None):\n        """Doc."""\n        ';
    for (const body of ['...', 'pass', 'raise NotImplementedError', 'raise NotImplementedError("run")']) {
      expect(names(measure(null, ['--json', 'app'], write({ 'app/a.py': `${stub}${body}\n`, 'app/b.py': `${stub}${body}\n` }))), body).toEqual([]);
    }
    expect(py(f('slug', 'text').replace('text.strip()', 'tidy(text)'))).toEqual([]);
    expect(py(`class C:\n${f('slug', 'x').replace(/^/gm, '    ')}\n`)).toEqual([['app/a.py:clean', 'app/b.py:C.slug']]);
  });
  it('--functions lists every named function with its arguments, for grouping by what they do', () => {
    const list = { 'src/a.ts': 'export function one(a: string, { b, c }: X, ...rest: T[]) {\n  const inner = () => a;\n  return inner() + b + c + rest;\n}\nexport const two = async (x = 1) => x;\n[1].map((v) => v);\nclass K {\n  three() { return 1; }\n}\n', 'src/b.ts': 'export const n = 1;\n' };
    const r = js(list, '--functions');
    expect(r.code).toBe(0);
    expect(r.out).toBe('src/a.ts:1 one(a, { b, c }, ...rest)  4 lines, exported\nsrc/a.ts:5 two(x)  1 line, exported\nsrc/a.ts:8 three()  1 line\n');
    const py = measure(null, ['--functions', 'app'], write({ 'app/a.py': 'class C:\n    def go(self, a, *b, c=1, **d):\n        def inner():\n            pass\n\nasync def f(x: int):\n    return x\n' }));
    expect(py.out).toBe('app/a.py:2 C.go(self, a, *b, c, **d)  3 lines\napp/a.py:6 f(x)  2 lines\n');
  });
  it('--functions without typescript says why there is no list', () => {
    const g = cruise({ 'src/a.ts': [] });
    const r = measure(g, ['--functions', 'src'], (d) => { mkdirSync(path.join(d, 'src')); writeFileSync(path.join(d, 'src/a.ts'), 'x\n'); });
    expect(r.code).toBe(2);
    expect(r.out).toContain('typescript');
    expect(measure(g, ['src'], (d) => { mkdirSync(path.join(d, 'src')); writeFileSync(path.join(d, 'src/a.ts'), 'x\n'); }).out).toMatch(/^function sizes: not read.*copied functions/m);
  });
  it('a plain JavaScript repo without typescript can use the one installed next to the script', () => {
    const beside = mkdtempSync(path.join(tmpdir(), 'measure-beside-'));
    cpSync(SCRIPT, path.join(beside, 'measure.mjs'));
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(beside, 'node_modules'));
    const repo = mkdtempSync(path.join(tmpdir(), 'measure-js-'));
    write({ 'src/a.js': 'function f(a) { return a; }\nmodule.exports = { f };\n', 'src/b.mjs': 'export const g = (b) => b;\n', 'src/c.jsx': 'export function H({ x }) { return <b>{x}</b>; }\n' })(repo);
    rmSync(path.join(repo, 'node_modules'));
    const r = spawnSync('node', [path.join(beside, 'measure.mjs'), '--functions', 'src'], { cwd: repo, encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
    expect(r.stdout).toBe('src/a.js:1 f(a)  1 line, exported\nsrc/b.mjs:1 g(b)  1 line, exported\nsrc/c.jsx:1 H({ x })  1 line, exported\n');
  });
  const f = (body: string, sig = 'a: any') => `export function f(${sig}) {\n  a.start("one", 1, 2, 3, 4, 5, 6);\n  ${body}\n}\n`;
  it.each([
    ['a return that ends and one that goes on', f('if (a.done) return; a.close(1);'), f('if (a.done) return a.close(1);')],
    ['a return with the call on the next line', f('if (a.done) return\n  a.close(1)'), f('if (a.done) return a.close(1)')],
    ['an if with nothing in it', f('if (a.done); a.close(1);'), f('if (a.done) a.close(1);')],
    ['the parts of a for', f('for (; a.next(1);) a.x();'), f('for (;; a.next(1)) a.x();')],
    ['one statement or two', f('let x = a.one(1); -b.two(x);'), f('let x = a.one(1) - b.two(x);')],
    ['an outside name that an inner function also uses', f('read(a); return a.map((read: any) => read.id);'), f('remove(a); return a.map((remove: any) => remove.id);')],
    ['an outside name that a block also uses', f('{ const total = 1; a.go(total); } return total;'), f('{ const count = 1; a.go(count); } return count;')],
    ['an HTML tag and a variable of that name', f('const label = a.b; return <label>{label}</label>;'), f('const button = a.b; return <button>{button}</button>;')],
    ['a space that shows', f('return <p><b/> <i/></p>;'), f('return <p><b/><i/></p>;')],
    ['brackets that end an optional chain', f('return (a?.b as any).c;'), f('return a?.b.c;')],
    ['what new is called on', f('return new (a.b() as any)(1);'), f('return new a.b()(1);')],
    ['a part of what new is called on', f('return new (a.b() as any).C(1);'), f('return new a.b().C(1);')],
    ['a hole and a variable called hole', f('return [a, , 1];'), f('return [a, hole, 1];')],
    ['a space before text and a line break before it', f('return <p><b/> foo</p>;'), f('return <p><b/>\n  foo</p>;')],
    ['constructors, which depend on their class', 'class K extends A { constructor(a) { super(a); a.start("one", 1, 2, 3, 4, 5, 6); } run(a) { a.start("one", 1, 2, 3, 4, 5, 6); } }\n', 'class K extends B { constructor(a) { super(a); a.start("one", 1, 2, 3, 4, 5, 6); } }\n'],
    ['a hole in a list', f('return [,];'), f('return [];')],
    ['decorators', `class K { @Get("/a") run(a) { a.start("one", 1, 2, 3, 4, 5, 6); } }\n`, `class K { @Delete("/b") run(a) { a.start("one", 1, 2, 3, 4, 5, 6); } }\n`],
    ['static', `class K { static run(a) { a.start("one", 1, 2, 3, 4, 5, 6); } }\n`, `class K { run(a) { a.start("one", 1, 2, 3, 4, 5, 6); } }\n`],
    ['whose this it is', `const r = () => { this.start("one", 1, 2, 3, 4, 5, 6); };\n`, `const r = function () { this.start("one", 1, 2, 3, 4, 5, 6); };\n`],
  ])('tells apart: %s', (_name, a, b) => {
    expect(names(js({ 'src/a.tsx': a, 'src/b.tsx': b }, '--json'))).toEqual([]);
    expect(names(js({ 'src/a.tsx': a, 'src/b.tsx': a }, '--json'))).toHaveLength(1);
  });
  it.each([
    ['semicolons', f('const x = a.b; return x;'), f('const x = a.b\n  return x')],
    ['brackets around one argument', f('return a.map((x) => x.id);'), f('return a.map(x => x.id);')],
    ['brackets around its own argument', 'export const f = async (a) => { a.start("one", 1, 2, 3, 4, 5, 6); };\n', 'export const f = async a => { a.start("one", 1, 2, 3, 4, 5, 6); };\n'],
    ['types', f('const m = new Map<string, number>(); (a as any).load(m); let b!: T; return b;'), f('const m = new Map(); a.load(m); let b; return b;')],
    ['one name used in two places', f('{ const x = 1; a.go(x); } { const x = 2; a.go(x); }'), f('{ const x = 1; a.go(x); } { const y = 2; a.go(y); }')],
    ['a function put on exports', `exports.f = function (a) { a.start("one", 1, 2, 3, 4, 5, 6); };\n`, `export default function (b) { b.start("one", 1, 2, 3, 4, 5, 6); }\n`],
  ])('sees through: %s', (_name, a, b) => {
    expect(names(js({ 'src/a.ts': a, 'src/b.ts': b }, '--json'))).toHaveLength(1);
  });
  const pf = (body: string, sig = 'a', deco = '') => `${deco}def f(${sig}):\n    a.start("one", 1, 2, 3, 4, 5, 6)\n    a.start("two", 1, 2, 3, 4, 5, 6)\n    ${body}\n`;
  const twoPy = (a: string, b: string) => names(measure(null, ['--json', 'app'], write({ 'app/a.py': a, 'app/b.py': b })));
  it.each([
    ['an outside name that a comprehension also uses', pf('read(a); return [read.x for read in a]'), pf('drop(a); return [drop.x for drop in a]')],
    ['an outside name that a lambda also uses', pf('read(a); return a.map(lambda read: read.x)'), pf('drop(a); return a.map(lambda drop: drop.x)')],
    ['a default from outside', pf('return limit', 'a, limit=limit'), pf('return size', 'a, size=size')],
    ['a decorator', pf('return app', 'a, app', '@app.get("/x")\n'), pf('return db', 'a, db', '@db.get("/x")\n')],
    ['a global', pf('global n; n = 1'), pf('global m; m = 1')],
  ])('Python tells apart: %s', (_name, a, b) => {
    expect(twoPy(a, b)).toEqual([]);
    expect(twoPy(a, a)).toHaveLength(1);
  });
  it.each([
    ['types', pf('b: int = a.x; return b'), pf('b = a.x; return b')],
    ['names of imports', pf('import numpy as np; return np.sum(a)'), pf('import numpy as n; return n.sum(a)')],
    ['nonlocal', pf('x = 1\n    def g():\n        nonlocal x\n        x = 2\n    return g'), pf('y = 1\n    def h():\n        nonlocal y\n        y = 2\n    return h')],
    ['names in a comprehension', pf('return {k: v for k, v in a if k}'), pf('return {x: y for x, y in a if x}')],
  ])('Python sees through: %s', (_name, a, b) => {
    expect(twoPy(a, b)).toHaveLength(1);
  });
  it('a generated file with thousands of functions does not take long', () => {
    const many = Array.from({ length: 12000 }, (_, i) => `function f${i}(a) { const b = a + ${i}; return b * b; }\n`).join('');
    const start = Date.now();
    expect(js({ 'src/a.ts': many }, '--json').code).toBe(0);
    expect(Date.now() - start).toBeLessThan(8000);
  });
  it('two functions on one line are two functions', () => {
    const small = '{ return [1, 2, 3, 4, 5, 6, 7, 8, 9]; }';
    const line = `export const big = () => { return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; }; export const s = () => ${small};\n`;
    expect(names(js({ 'src/a.ts': line, 'src/b.ts': line }, '--json'))).toHaveLength(2);
  });
  it('--functions can be cut short with head', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'measure-head-'));
    write({ 'app/a.py': Array.from({ length: 20000 }, (_, i) => `def f${i}(a):\n    return a\n`).join('') })(repo);
    const r = spawnSync('bash', ['-c', `node "${SCRIPT}" --functions app | head -1; echo "${'$'}{PIPESTATUS[0]}"`], { cwd: repo, encoding: 'utf8' });
    expect(r.stdout).toBe('app/a.py:1 f0(a)  2 lines\n0\n');
    expect(r.stderr).toBe('');
  });
  it('--functions looks inside a wrapper without a name, and says which Python file it could not read', () => {
    expect(js({ 'src/a.ts': 'export default plugin(() => {\n  function setup(x: any) {\n    const deep = () => x;\n    return deep;\n  }\n});\n' }, '--functions').out).toBe('src/a.ts:2 setup(x)  4 lines\n');
    const r = measure(null, ['--functions', 'app'], write({ 'app/a.py': 'def f(x):\n    return x\n', 'app/bad.py': 'def (\n' }));
    expect(r.out).toContain('app/a.py:1 f(x)  2 lines\n');
    expect(r.out).toContain('could not be read: app/bad.py');
  });
  it('longer functions come first, whatever the number of copies', () => {
    const short = (n: string) => `function ${n}(a) { return [a, 1, 2, 3, 4, 5, 6, 7, 8]; }\n`;
    const r = js({ 'src/a.ts': clean + short('x'), 'src/b.ts': clean + short('y'), 'src/c.ts': short('z') + short('q') + short('w') + short('v') + short('u') }, '--json').json().duplicates.groups;
    expect(r.map((g: any) => [g.lines, g.places.length])).toEqual([[4, 2], [1, 7]]);
    expect(r[0].size).toBeGreaterThan(18);
  });
  it('functions shared by the same files are one line, and generated files are kept apart', () => {
    const many = ['one', 'two', 'three'].map((n, i) => clean.replace('clean', n).replace('40', String(40 + i))).join('');
    const same = js({ 'src/a.ts': many, 'src/b.ts': many });
    expect(same.out).toMatch(/^same function in more than one place: 3, 6 copies/m);
    expect(same.out).toMatch(/^  3 functions, 12 lines, in the same files: src\/a\.ts, src\/b\.ts \(one, two, three\)$/m);
    for (const list of [{ 'src/a.ts': many, 'src/a.generated.ts': many }, { 'src/a.ts': many, 'src/b.ts': `// Generated by build.mjs. Do not edit.\n${many}` }, { 'src/a.ts': many, 'src/generated/b.ts': many }]) {
      const r = js(list as unknown as Record<string, string>);
      expect(r.out).toMatch(/^same function in more than one place: 0; 3 more have a copy in a generated file/m);
      expect(r.out).not.toContain('in the same files');
      expect(js(list as unknown as Record<string, string>, '--json').json().duplicates).toMatchObject({ functions: 0, extraLines: 0, generated: 3, groups: [{ generated: true }, { generated: true }, { generated: true }] });
    }
  });
  it('says which outside names do not mean the same in each file', () => {
    const use = 'export function f(a) {\n  const x = KEYS[a.name] ?? clean(a.name);\n  return helper(x, 1, 2, 3, 4, 5);\n}\n';
    const differs = (a: string, b: string, more: Record<string, string> = {}) => js({ 'src/a.ts': a + use, 'src/b.ts': b + use, ...more }, '--json').json().duplicates.groups.map((g: any) => g.differs ?? []);
    expect(differs('const KEYS = { a: 1 };\n', 'const KEYS = { a: 2 };\n')).toEqual([['KEYS']]);
    expect(differs('const KEYS = { a: 1 };\n', 'const KEYS = {a:1}; // same\n')).toEqual([[]]);
    expect(differs("import { KEYS } from './k';\n", "import { KEYS } from './k.js';\n")).toEqual([[]]);
    expect(differs("import { KEYS } from './k';\n", "import { KEYS } from './other';\n")).toEqual([['KEYS']]);
    expect(differs("import { KEYS } from './k';\n", "import { ALL as KEYS } from './k';\n")).toEqual([['KEYS']]);
    expect(differs('function helper(x) { return x; }\n', 'function helper(x) { return -x; }\n')).toEqual([['helper']]);
    expect(differs('const KEYS = { a: 1 };\n', '')).toEqual([['KEYS']]);
    expect(js({ 'src/a.ts': `const KEYS = 1;\n${use}`, 'src/b.ts': `const KEYS = 2;\n${use}` }).out).toMatch(/^  f: 2 places.*; not the same in each file: KEYS$/m);
  });
  it('Python: says the same', () => {
    const use = 'def f(a):\n    x = KEYS.get(a.name) or clean(a.name)\n    y = helper(x, 1, 2, 3, 4, 5)\n    return [y, x, a]\n';
    const differs = (a: string, b: string) => measure(null, ['--json', 'src'], write({ 'src/app/__init__.py': '', 'src/app/k.py': '', 'src/app/a.py': a + use, 'src/app/b.py': b + use })).json().duplicates.groups.map((g: any) => g.differs ?? []);
    expect(differs('KEYS = {"a": 1}\n', 'KEYS = {"a": 2}\n')).toEqual([['KEYS']]);
    expect(differs('KEYS = {"a": 1}\n', 'KEYS = {"a":1}  # same\n')).toEqual([[]]);
    expect(differs('from app.k import KEYS\n', 'from .k import KEYS\n')).toEqual([[]]);
    expect(differs('from app.k import KEYS\n', 'from app.j import KEYS\n')).toEqual([['KEYS']]);
    expect(differs('try:\n    from app.k import KEYS\nexcept ImportError:\n    KEYS = {}\n', 'from app.k import KEYS\n')).toEqual([['KEYS']]);
    expect(differs('def helper(x):\n    return x\n', 'def helper(x):\n    return -x\n')).toEqual([['helper']]);
  });
  it('marks the exported copy, and a file that imports the other copy already', () => {
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': ['src/a.ts'], 'src/c.ts': [] });
    const list = { 'src/a.ts': clean, 'src/b.ts': clean.replace('export ', ''), 'src/c.ts': `${clean.replace('export ', '')}export { clean };\n` };
    const r = measure(g, ['--json', 'src'], write(list)).json().duplicates.groups[0];
    expect(r.places).toEqual([
      { file: 'src/a.ts', line: 1, name: 'clean', lines: 4, exported: true },
      { file: 'src/b.ts', line: 1, name: 'clean', lines: 4, exported: false, imports: ['src/a.ts'] },
      { file: 'src/c.ts', line: 1, name: 'clean', lines: 4, exported: true },
    ]);
    expect(measure(g, ['src'], write(list)).out).toMatch(/^  clean: 3 places, 4 lines: src\/a\.ts:1 \(exported\), src\/b\.ts:1, src\/c\.ts:1 \(exported\); src\/b\.ts already imports src\/a\.ts$/m);
  });
  it('says "not checked" instead of nothing when typescript cannot be used', () => {
    const broken = (d: string) => {
      write({ 'src/a.ts': clean, 'src/b.ts': clean })(d);
      rmSync(path.join(d, 'node_modules'));
      write2(d);
    };
    const write2 = (d: string) => {
      mkdirSync(path.join(d, 'node_modules/typescript'), { recursive: true });
      writeFileSync(path.join(d, 'node_modules/typescript/index.js'), 'exports.version = "7.0.0";\n'); // all that TypeScript 7 exports
    };
    const g = cruise({ 'src/a.ts': [], 'src/b.ts': [] });
    expect(measure(g, ['src'], broken).out).toMatch(/^same function in more than one place: not checked/m);
    expect(measure(g, ['--json', 'src'], broken).json().duplicates).toBeNull();
  });
  it.each([
    ['src/token-gen.ts', ''],
    ['src/id_gen.ts', ''],
    ['src/b.ts', '// Runs the code generated by the model in a sandbox.\n'],
    ['src/b.ts', '// Helpers. Do not edit the order of the exports.\n'],
    ['src/b.ts', '/**\n * Sends the PDF generated from the order.\n */\n'],
  ])('%s is not taken for a generated file: %s', (file, head) => {
    expect(js({ 'src/a.ts': clean, [file]: head + clean }, '--json').json().duplicates).toMatchObject({ functions: 2, generated: 0 });
  });
  it.each(['// @generated\n', '// Code generated by protoc. DO NOT EDIT.\n', '/* This file was automatically generated by x. */\n', '// This file is auto-generated from schema.json\n', '// AUTO-GENERATED FILE, do not modify by hand\n'])('is taken for a generated file: %s', (head) => {
    expect(js({ 'src/a.ts': clean, 'src/b.ts': head + clean }, '--json').json().duplicates).toMatchObject({ functions: 0, generated: 1 });
  });
  it('a generated copy does not hide two written by hand', () => {
    const d = js({ 'src/a.ts': clean, 'src/b.ts': clean, 'src/a.generated.ts': clean }, '--json').json().duplicates;
    expect(d).toMatchObject({ functions: 2, generated: 0 });
    expect(d.groups[0].places.map((p: any) => p.file)).toEqual(['src/a.ts', 'src/b.ts']);
  });
  it('names that mean the same, written in another way, are not pointed at', () => {
    const use = 'export function f(a) {\n  const x = fs.read(a.name) ?? clean(a.name);\n  return helper(x, 1, 2, 3, 4, 5);\n}\n';
    const differs = (a: string, b: string, g?: object) => measure(g ?? cruise({ 'src/a.ts': [], 'src/b.ts': [] }), ['--json', 'src'], write({ 'src/a.ts': a + use, 'src/b.ts': b + use })).json().duplicates.groups.find((x: any) => x.places[0].name === 'f').differs ?? [];
    expect(differs("import fs from 'fs';\n", "import * as fs from 'node:fs';\n")).toEqual([]);
    expect(differs('function helper(x: any) { return x; }\n', '/** Doc. */\nexport const helper = (y) => { return y; };\n')).toEqual([]);
    expect(differs('const fs = { a: 1 };\n', 'export const fs: T = { a: 1 };\n')).toEqual([]);
    expect(differs('export const fs = { a: 1 };\n', "import { fs } from './a';\n", { summary: {}, modules: [{ source: 'src/a.ts', dependencies: [] }, { source: 'src/b.ts', dependencies: [{ module: './a', resolved: 'src/a.ts', dependencyTypes: ['local', 'import'] }] }] })).toEqual([]);
    const py = (b: string, c = '') => measure(null, ['--json', 'app'], write({ 'app/a.py': `def helper(x):\n    return x\n${PY}`, 'app/b.py': `${b}${PY}${c}` })).json().duplicates.groups[0].differs ?? [];
    const PY = 'class K:\n    def f(self, a):\n        x = helper(a.name, 1, 2, 3, 4, 5)\n        return [x, a, K, 1, 2, 3]\n';
    expect(py('def helper(y: int) -> int:\n    """Doc."""\n    return y\n', '    other = 1\n')).toEqual([]);
  });
  it('a big table that many Python functions read does not blow up the report', () => {
    const table = `T = {${Array.from({ length: 20000 }, (_, i) => `"k${i}": ${i}`).join(', ')}}\n`;
    const r = measure(null, ['--json', 'app'], write({ 'app/a.py': table + Array.from({ length: 600 }, (_, i) => `def f${i}(a):\n    return T[a] + ${i}\n`).join('') }));
    expect(r.code, r.out.slice(0, 300)).toBe(0);
  });
  it('export default f marks f as exported', () => {
    expect(js({ 'src/a.ts': 'function f(a) { return a; }\nexport default f;\n' }, '--functions').out).toBe('src/a.ts:1 f(a)  1 line, exported\n');
  });
});
