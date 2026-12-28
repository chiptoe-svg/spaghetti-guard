// The whole gate on a layout that is not the reference one: fixtures/src-app has a src/ root,
// its own table, its own alias and a different test-file pattern. Only the TABLE is swapped in
// layers.cjs, which is all layers.md tells an adopting repo to edit, so these tests hold
// whatever table this repo uses.
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installGateHooks } from './gate-hooks';

vi.setConfig({ testTimeout: 30_000 });

const ROOT = path.resolve(__dirname, '../..');
const FIXTURE = path.join(__dirname, 'fixtures/src-app');
const KNOWN = '.dependency-cruiser-known-violations.json';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function srcRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'src-app-'));
  dirs.push(dir);
  const { VITEST: _v, ...env } = process.env;
  const run = (cmd: string, ...a: string[]) => {
    const r = spawnSync(cmd, a, { cwd: dir, encoding: 'utf8', env });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a: string[]) => run('git', ...a);
  const check = (...a: string[]) => run('node', 'scripts/arch/check-deps.mjs', ...a);
  const write = (f: string, c: string) => {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), c);
    git('add', f);
  };
  cpSync(FIXTURE, dir, { recursive: true });
  for (const p of ['scripts/arch', '.dependency-cruiser.cjs']) cpSync(path.join(ROOT, p), path.join(dir, p), { recursive: true });
  installGateHooks(ROOT, dir);
  const layers = path.join(dir, 'scripts/arch/layers.cjs');
  const before = readFileSync(layers, 'utf8');
  // Pasted in, not required: the hook copies only the checker's own files out of the index.
  const table = readFileSync(path.join(dir, 'table.cjs'), 'utf8').replace('module.exports =', 'const TABLE =');
  const after = before.replace(/^const TABLE = \{\n[\s\S]*?^\};$/m, () => table);
  expect(after).not.toBe(before);
  writeFileSync(layers, after);
  rmSync(path.join(dir, 'table.cjs'));
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.githooks']]) git('config', k!, v!);
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n');
  writeFileSync(path.join(dir, 'package.json'), '{ "name": "src-app", "private": true }\n');
  const init = check('--update', '--init');
  expect(init.code, init.out).toBe(0);
  git('add', '-A');
  const first = git('commit', '-q', '-m', 'init');
  expect(first.code, first.out).toBe(0);
  return { dir, git, check, write };
}

describe('the gate on a src/ layout with its own table', () => {
  it('grandfathers exactly the one existing violation, and an allowed commit passes', () => {
    const { dir, git, check, write } = srcRepo();
    const known = JSON.parse(readFileSync(path.join(dir, KNOWN), 'utf8'));
    expect(known.map((v: { rule: { name: string }; from: string; to: string }) => [v.rule.name, v.from, v.to])).toEqual([
      ['no-upward-L1', 'src/store/legacy.ts', 'src/ui/title.ts'],
    ]);
    write('src/ui/more.ts', "import { money } from '~/core/money';\nexport const more = money(2);\n");
    const c = git('commit', '-q', '-m', 'ok');
    expect(c.code, c.out).toBe(0);
    expect(check().code).toBe(0);
  });

  it.each([
    ['an upward import', 'src/core/up.ts', "import { row } from '~/store/rows';\nexport const u = row;\n", 'no-upward-L0 src/core/up.ts'],
    ['an import from an unmapped folder', 'src/misc/y.ts', "import { money } from '~/core/money';\nexport const y = money(1);\n", 'unmapped-module src/misc/y.ts'],
    ['a new folder under the split', 'src/features/search/s.ts', "import { row } from '~/store/rows';\nexport const s = row;\n", 'unmapped-module src/features/search/s.ts'],
    ['an import of a test file (this table says .spec.)', 'src/ui/t.ts', "import { h } from './h.spec';\nexport const t = h;\n", 'not-to-test src/ui/t.ts'],
    ['a file outside the roots', 'src/ui/o.ts', "import { o } from '../../tools/o';\nexport const p = o;\n", 'not-outside-roots src/ui/o.ts'],
  ])('blocks %s', (_name, file, code, message) => {
    const { git, write } = srcRepo();
    write('src/ui/h.spec.ts', 'export const h = 1;\n');
    write('tools/o.ts', 'export const o = 1;\n');
    write(file, code);
    const c = git('commit', '-q', '-m', 'x');
    expect(c.out).toContain(message);
    expect(c.code).not.toBe(0);
  });

  it('two feature folders of a split may not import each other in a loop', () => {
    const { dir, git } = srcRepo();
    appendFileSync(path.join(dir, 'src/features/billing/invoice.ts'), "export { report } from '~/features/reports/report';\n");
    git('add', '-A');
    const c = git('commit', '-q', '-m', 'loop');
    expect(c.out).toContain('module-loop');
    expect(c.out).toContain('src/features/billing');
    expect(c.out).toContain('src/features/reports');
    expect(c.code).not.toBe(0);
  });

  it('--graph uses the names from the table', () => {
    const { dir, check } = srcRepo();
    const g = check('--graph');
    expect(g.code, g.out).toBe(0);
    const md = readFileSync(path.join(dir, 'arch-graph.md'), 'utf8');
    for (const n of ['Core', 'Store', 'Features', 'Screens']) expect(md).toContain(n);
  });

  it.runIf(existsSync(path.join(ROOT, 'scripts/arch/limits.mjs')) && existsSync(path.join(ROOT, 'node_modules/eslint')))('shares its hooks with the limits check, wired the way limits.md says; both still block a push', () => {
    const { dir, git, write } = srcRepo();
    const call = (mode: string) => `"$(dirname "$0")/limits-gate.sh" ${mode} || exit 1\n`;
    const hook = (name: string, lines: string) => {
      const p = path.join(dir, '.githooks', name);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/^(#!.*\n)/, (first) => first + lines));
    };
    hook('pre-commit', call('commit'));
    hook('pre-merge-commit', call('commit'));
    hook('pre-push', `refs=$(cat)\nprintf '%s\\n' "$refs" | ${call('push "$1"')}exec <<REFS\n$refs\nREFS\n`);
    write('limits.config.json', '{ "levels": "strict", "folders": ["src"], "maxFileLines": 20 }\n');
    const run = (...a: string[]) => spawnSync('node', ['scripts/arch/limits.mjs', ...a], { cwd: dir, encoding: 'utf8' });
    expect(run('--update', '--init').status).toBe(0);
    expect(run('--guide').status).toBe(0);
    expect(readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toContain('0: Core, `src/core`');
    git('add', '-A');
    const c = git('commit', '-q', '-m', 'limits');
    expect(c.code, c.out).toBe(0);
    const bare = mkdtempSync(path.join(tmpdir(), 'src-app-bare-'));
    dirs.push(bare);
    spawnSync('git', ['init', '-q', '--bare', bare]);
    git('remote', 'add', 'origin', bare);
    const ok = git('push', '-q', '-u', 'origin', 'main');
    expect(ok.code, ok.out).toBe(0);
    for (const [branch, file, code, message] of [
      ['size', 'src/ui/long.ts', Array.from({ length: 21 }, (_, i) => `export const a${i} = ${i};\n`).join(''), 'file-too-long src/ui/long.ts'],
      ['layer', 'src/core/up.ts', "import { row } from '~/store/rows';\nexport const u = row;\n", 'no-upward-L0 src/core/up.ts'],
    ] as const) {
      git('switch', '-q', '-c', branch, 'main');
      write(file, code);
      expect(git('commit', '-q', '-m', branch).out).toContain(message);
      git('commit', '-q', '--no-verify', '-m', branch);
      const p = git('push', '-q', 'origin', branch);
      expect(p.out).toContain(message);
      expect(p.code).not.toBe(0);
    }
  });
});
