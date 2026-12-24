import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { forbiddenRules, moduleOf, layerOf } = require('../../scripts/arch/layers.cjs');

const ROOT = path.resolve(__dirname, '../..');
const FIXTURE = 'tests/arch/fixtures/repo';

describe('layer rules on the fixture tree', () => {
  it('reports exactly the expected violations', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'depcruise-'));
    const cfg = path.join(dir, 'config.json');
    writeFileSync(
      cfg,
      JSON.stringify({
        forbidden: forbiddenRules(`${FIXTURE}/`),
        options: { tsPreCompilationDeps: true, doNotFollow: { path: 'node_modules' } },
      }),
    );
    const bin = path.join(ROOT, 'node_modules/.bin/depcruise');
    let out: string;
    try {
      out = execFileSync(
        bin,
        [FIXTURE, '--config', cfg, '--ts-config', `${FIXTURE}/tsconfig.json`, '--output-type', 'json'],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 },
      );
    } catch (e) {
      // depcruise exits non-zero when error-severity violations exist; JSON is on stdout.
      out = (e as { stdout: string }).stdout;
    }
    const violations = new Set<string>();
    for (const v of JSON.parse(out).summary.violations) {
      violations.add(`${v.rule.name} ${v.from.replace(`${FIXTURE}/`, '')}`);
    }
    expect(violations).toEqual(
      new Set([
        'no-upward-L1 lib/db/q.ts',
        'no-upward-L1 lib/db/rel.ts',
        'no-upward-L1 lib/db/dyn.ts',
        'no-upward-L1 lib/db/t.ts',
        'no-upward-L3 lib/capture/bad.ts', // lib-not-app folded into no-upward-L3
        'no-upward-L2 lib/ai/core.ts',
        'unmapped-module lib/foo/f.ts',
      ]),
    );
  });
});

describe('moduleOf', () => {
  it.each([
    ['lib/ai/models.ts', 'lib/ai'],
    ['lib/ai/prompts/x.md', 'lib/ai'],
    ['lib/ai/capture/x.ts', 'lib/ai/capture'],
    ['lib/faculty.ts', 'lib/faculty'],
    ['lib/db/schema/a.ts', 'lib/db'],
    ['app/a/b/page.tsx', 'app'],
    ['components/x.tsx', 'components'],
    ['middleware.ts', 'middleware'],
    ['instrumentation.ts', 'instrumentation'],
    ['scripts/x.ts', null],
  ])('%s -> %s', (p, m) => {
    expect(moduleOf(p)).toBe(m);
  });
});

describe('mapped/unmapped parity between moduleOf/layerOf and the generated regex', () => {
  const unmapped = forbiddenRules('').find((r: { name: string }) => r.name === 'unmapped-module').from.path;
  const re = new RegExp(unmapped);
  it.each([
    ['lib/ai/models.ts', true],
    ['lib/ai/prompts/x.md', true],
    ['lib/ai/capture/x.ts', true],
    ['lib/faculty.ts', true],
    ['lib/db/q.ts', true],
    ['lib/what-if/x.ts', true],
    ['lib/app/x.ts', false],
    ['lib/components/y.ts', false],
    ['lib/middleware.ts', false],
    ['lib/instrumentation.ts', false],
    ['lib/ai/zzz/x.ts', false],
  ])('%s mapped=%s', (p, mapped) => {
    const m = moduleOf(p);
    expect(m !== null && layerOf(m) !== undefined).toBe(mapped);
    expect(re.test(p)).toBe(!mapped);
  });
});

// ---- I1 / I7: rules derived from any layer table ----
type Rule = {
  name: string;
  from: { path?: string | string[]; pathNot?: string | string[] };
  to: { path?: string | string[]; pathNot?: string | string[]; couldNotResolve?: boolean };
};
type Table = { roots: unknown[]; splits: unknown[]; layers: string[][] };
const { TABLE } = require('../../scripts/arch/layers.cjs');
const anyOf = (p: string | string[] | undefined, s: string) =>
  (Array.isArray(p) ? p : [p]).some((x) => x !== undefined && new RegExp(x).test(s));
/** Does `rule` forbid a resolved, local import from file `a` to file `b`? (dependency-cruiser semantics) */
function forbids(rule: Rule, a: string, b: string) {
  if (rule.from.path !== undefined && !anyOf(rule.from.path, a)) return false;
  if (rule.from.pathNot !== undefined && anyOf(rule.from.pathNot, a)) return false;
  if (rule.to.couldNotResolve === true) return false;
  if (rule.to.path !== undefined && !anyOf(rule.to.path, b)) return false;
  if (rule.to.pathNot !== undefined && anyOf(rule.to.pathNot, b)) return false;
  return true;
}
/** A file path inside module m, chosen so that moduleOf maps it back to m. */
function sampleFile(m: string, table: Table) {
  const c = [`${m}/x.ts`, `${m}.ts`, `${m}/x/y.ts`].find((p) => moduleOf(p, table) === m);
  if (!c) throw new Error(`no sample path for ${m}`);
  return c;
}
function pairwiseParity(table: Table) {
  const rules: Rule[] = forbiddenRules('', table);
  const mods = table.layers.flat();
  const bad: string[] = [];
  for (const a of mods) {
    for (const b of mods) {
      if (a === b) continue;
      const fa = sampleFile(a, table);
      const fb = sampleFile(b, table);
      const hit = rules.some((r) => forbids(r, fa, fb));
      const want = layerOf(a, table) < layerOf(b, table);
      if (hit !== want) bad.push(`${a} -> ${b}: forbidden=${hit}, expected ${want}`);
    }
  }
  return bad;
}
const ROOTS = [
  { path: 'lib', modules: 'children' },
  { path: 'app', modules: 'self' },
  { path: 'middleware.ts', modules: 'self' },
];

describe('pairwise parity: a rule forbids a -> b exactly when layerOf(a) < layerOf(b)', () => {
  it('the repo table', () => {
    expect(pairwiseParity(TABLE)).toEqual([]);
  });
  it('a six-layer table (layers 4 and 5 are checked)', () => {
    const t = { roots: ROOTS, splits: [], layers: [['lib/a'], ['lib/b'], ['lib/c'], ['lib/d'], ['app'], ['middleware']] };
    expect(pairwiseParity(t)).toEqual([]);
  });
  it('a three-layer table', () => {
    const t = { roots: ROOTS, splits: [], layers: [['lib/a'], ['lib/b', 'lib/c'], ['app', 'middleware']] };
    expect(pairwiseParity(t)).toEqual([]);
  });
  it('a two-layer table', () => {
    const t = { roots: ROOTS, splits: [], layers: [['lib/a', 'lib/b'], ['app', 'middleware']] };
    expect(pairwiseParity(t)).toEqual([]);
  });
  it('an empty layer generates no rule (an empty path list would match every file)', () => {
    const t = { roots: ROOTS, splits: [], layers: [['lib/a'], [], ['app', 'middleware']] };
    expect(pairwiseParity(t)).toEqual([]);
    for (const r of forbiddenRules('', t) as Rule[]) {
      for (const p of [r.from.path, r.to.path]) if (Array.isArray(p)) expect(p.length).toBeGreaterThan(0);
    }
  });
  it('a table with a src/ root and a split (no lib/ hardcoded anywhere)', () => {
    const t = {
      roots: [{ path: 'src', modules: 'children' }],
      splits: [{ module: 'src/lib', keep: ['shared'] }],
      layers: [['src/lib'], ['src/lib/feature', 'src/app']],
    };
    expect(moduleOf('src/lib/x.ts', t)).toBe('src/lib');
    expect(moduleOf('src/lib/shared/x.ts', t)).toBe('src/lib');
    expect(moduleOf('src/lib/feature/x.ts', t)).toBe('src/lib/feature');
    expect(pairwiseParity(t)).toEqual([]);
    const unmapped = forbiddenRules('', t).find((r: Rule) => r.name === 'unmapped-module').from.path;
    expect(new RegExp(unmapped).test('src/lib/other/x.ts')).toBe(true);
    expect(new RegExp(unmapped).test('src/zzz/x.ts')).toBe(true);
    expect(new RegExp(unmapped).test('src/app/x.ts')).toBe(false);
  });
});

// ---- C1 / C2: no tunnel through files outside the roots, test paths or unresolvable imports ----
describe('tunnels through unchecked files (fixture tests/arch/fixtures/tunnels)', () => {
  const T = 'tests/arch/fixtures/tunnels';
  const { cruiseOptions } = require('../../scripts/arch/layers.cjs');
  function cruise() {
    const dir = mkdtempSync(path.join(tmpdir(), 'depcruise-'));
    const cfg = path.join(dir, 'config.json');
    const options = { ...cruiseOptions(`${T}/`), tsConfig: { fileName: `${T}/tsconfig.json` } };
    writeFileSync(cfg, JSON.stringify({ forbidden: forbiddenRules(`${T}/`), options }));
    let out: string;
    try {
      out = execFileSync(path.join(ROOT, 'node_modules/.bin/depcruise'), [`${T}/lib`, '--config', cfg, '--output-type', 'json'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 26,
      });
    } catch (e) {
      out = (e as { stdout: string }).stdout;
    }
    const strip = (s: string) => s.replace(`${T}/`, '');
    return JSON.parse(out).summary.violations.map((v: { rule: { name: string }; from: string; to: string }) =>
      `${v.rule.name} ${strip(v.from)} -> ${strip(v.to)}`,
    ) as string[];
  }
  it('blocks every tunnel and nothing legitimate', () => {
    const got = cruise();
    // macOS resolves ../../LIB case-insensitively (outside the roots); Linux cannot resolve it at all.
    const cs = got.filter((v) => v.includes('lib/db/cs.ts'));
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatch(/^(not-outside-roots|not-unresolvable) /);
    expect(new Set(got.filter((v) => !v.includes('lib/db/cs.ts')))).toEqual(
      new Set([
        'not-to-test lib/db/t1.ts -> lib/db/__tests__/tunnel.ts', // t1: __tests__/ tunnel
        'no-upward-L1 lib/db/bridge.test.util.ts -> lib/capture/m.ts', // t1b: ".test." mid-name is not a test file
        'no-upward-L1 lib/db/x.nextgen.ts -> lib/capture/m.ts', // t1c: ".next" substring
        'not-outside-roots lib/db/t2.ts -> shared/tunnel.ts', // t2: file outside the roots
        'not-outside-roots lib/db/al.ts -> vendor/v.ts', // tsconfig alias to vendor/
        'not-unresolvable lib/db/unres.ts -> ./nope',
      ]),
    );
  });
});
