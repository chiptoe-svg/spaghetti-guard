import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GRAPH_HEADER, mermaidGraph } from '../../scripts/arch/graph.mjs';

const TABLE = { layers: [['lib/low', 'lib/util'], ['lib/mid'], ['app']] };
const k = (a: string, b: string) => `${a}\u0000${b}`;
const files = new Map([
  [k('app', 'lib/mid'), { count: 3, example: ['app/p.ts', 'lib/mid/m.ts'] }],
  [k('lib/low', 'lib/mid'), { count: 1, example: ['lib/low/a.ts', 'lib/mid/m.ts'] }],
  [k('lib/low', 'lib/util'), { count: 2, example: ['lib/low/a.ts', 'lib/util/u.ts'] }],
  [k('lib/util', 'lib/low'), { count: 1, example: ['lib/util/u.ts', 'lib/low/a.ts'] }],
]);
const opts = { baselined: new Map([[k('lib/low', 'lib/mid'), 1]]), loops: new Set([k('lib/low', 'lib/util'), k('lib/util', 'lib/low')]) };

/** Mermaid edge lines in order, and the linkStyle line(s) by index. */
function parse(md: string) {
  const body = md.split('```mermaid\n')[1]!.split('\n```')[0]!;
  const lines = body.split('\n').map((l) => l.trim());
  const edges = lines.filter((l) => /^n\d+ (-->|-\.->)/.test(l));
  const styles = new Map<number, string>();
  for (const l of lines.filter((x) => x.startsWith('linkStyle '))) {
    const [, idx, style] = l.match(/^linkStyle ([\d,]+) (.*)$/)!;
    for (const i of idx!.split(',')) styles.set(Number(i), style!);
  }
  return { body, lines, edges, styles };
}
const indexOf = (edges: string[], ids: Map<string, string>, from: string, to: string) =>
  edges.findIndex((e) => e.startsWith(`${ids.get(from)} `) && e.endsWith(` ${ids.get(to)}`));
const nodeIds = (lines: string[]) => {
  const m = new Map<string, string>();
  for (const l of lines) {
    const x = l.match(/^(n\d+)\["(.*)"\]$/);
    if (x) m.set(x[2]!, x[1]!);
  }
  return m;
};

describe('mermaidGraph (v1.4 --graph)', () => {
  it('has one subgraph per layer, top layer first, and quoted labels', () => {
    const { lines, body } = parse(mermaidGraph(files, opts, TABLE));
    expect(lines[0]).toBe('flowchart TB');
    const subs = lines.filter((l) => l.startsWith('subgraph '));
    expect(subs).toEqual(['subgraph L2["Layer 2"]', 'subgraph L1["Layer 1"]', 'subgraph L0["Layer 0"]']);
    expect(lines.filter((l) => l === 'end')).toHaveLength(3);
    expect(body).toContain('["lib/mid"]');
  });
  it('collapses file edges to one module edge labeled with the count', () => {
    const { lines, edges } = parse(mermaidGraph(files, opts, TABLE));
    const ids = nodeIds(lines);
    expect(edges).toHaveLength(4);
    expect(edges[indexOf(edges, ids, 'app', 'lib/mid')]).toBe(`${ids.get('app')} -->|"3 (0 type)"| ${ids.get('lib/mid')}`);
  });
  it('a baselined edge is red and labeled baselined; a normal edge is not styled', () => {
    const { lines, edges, styles } = parse(mermaidGraph(files, opts, TABLE));
    const ids = nodeIds(lines);
    const b = indexOf(edges, ids, 'lib/low', 'lib/mid');
    expect(edges[b]).toContain('"upward: 1 (0 type, 1 baselined)"');
    expect(styles.get(b)).toMatch(/stroke:red/);
    const n = indexOf(edges, ids, 'app', 'lib/mid');
    expect(edges[n]).not.toContain('baselined');
    expect(styles.has(n)).toBe(false);
  });
  it('an edge inside a module loop is dashed orange', () => {
    const { lines, edges, styles } = parse(mermaidGraph(files, opts, TABLE));
    const ids = nodeIds(lines);
    const l = indexOf(edges, ids, 'lib/low', 'lib/util');
    expect(edges[l]).toContain('-.->');
    expect(styles.get(l)).toMatch(/stroke:orange/);
  });
});

describe('lint:deps --graph (v1.4)', () => {
  const SCRIPT = path.resolve(__dirname, '../../scripts/arch/check-deps.mjs');
  it('writes the graph, prints the path, exits 0 despite a violation and touches no baseline', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'graph-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(path.join(dir, 'lib/low'), { recursive: true });
    mkdirSync(path.join(dir, 'lib/high'), { recursive: true });
    writeFileSync(path.join(dir, 'lib/high/a.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(dir, 'lib/low/b.ts'), "import { a } from '../high/a';\nexport const b = a;\n");
    writeFileSync(
      path.join(dir, '.dependency-cruiser.cjs'),
      `module.exports = { forbidden: [{ name: 'no-upward', severity: 'error', from: { path: '^lib/low' }, to: { path: '^lib/high' } }] };\n`,
    );
    const r = spawnSync('node', [SCRIPT, '--graph'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib' },
    });
    expect(r.status).toBe(0);
    const out = path.join(dir, 'arch-graph.md');
    expect(r.stdout).toContain(out);
    const md = readFileSync(out, 'utf8');
    expect(md).toContain('```mermaid');
    expect(md).toMatch(/\["lib\/low"\]/);
    expect(existsSync(path.join(dir, '.dependency-cruiser-known-violations.json'))).toBe(false);
    expect(existsSync(path.join(dir, '.module-cycles-baseline.json'))).toBe(false);
    const named = spawnSync('node', [SCRIPT, '--graph', 'sub-graph.md'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib' },
    });
    expect(named.status).toBe(0);
    expect(existsSync(path.join(dir, 'sub-graph.md'))).toBe(true);
  });
});

// ---- v1.4 fix round (adversarial review I1-I3, M2-M7) ----
const SCRIPT = path.resolve(__dirname, '../../scripts/arch/check-deps.mjs');
const KNOWN = '.dependency-cruiser-known-violations.json';
const CYCLES = '.module-cycles-baseline.json';
const runIn = (dir: string, ...args: string[]) => {
  const r = spawnSync('node', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, VITEST: 'true', ARCH_ROOT: dir, ARCH_TARGETS: 'lib' },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const put = (dir: string, f: string, body: string) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), body);
};
/** Real layer-table modules: lib/db (1) imports lib/privacy (3), baselined by a no-upward-L1 rule. */
function graphFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'graph-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  put(dir, 'lib/privacy/s.ts', 'export const s = 1;\n');
  put(dir, 'lib/db/q.ts', "import { s } from '../privacy/s';\nexport const q = s;\n");
  put(
    dir,
    '.dependency-cruiser.cjs',
    `module.exports = { forbidden: [{ name: 'no-upward-L1', severity: 'error', from: { path: '^lib/db' }, to: { path: '^lib/privacy' } }] };\n`,
  );
  expect(runIn(dir, '--update', '--init').code).toBe(0);
  expect(JSON.parse(readFileSync(path.join(dir, KNOWN), 'utf8'))).toHaveLength(1);
  return dir;
}
const graphOf = (dir: string, file = 'arch-graph.md') => {
  const { lines, edges, styles } = parse(readFileSync(path.join(dir, file), 'utf8'));
  const ids = nodeIds(lines);
  const edge = (a: string, b: string) => {
    const i = indexOf(edges, ids, a, b);
    return { line: edges[i], style: styles.get(i) ?? '' };
  };
  return { lines, edge };
};

describe('--graph upward edges (I2, I3)', () => {
  it('with both baselines present: bytes unchanged, the baselined upward edge red, a new un-baselined upward edge red too', () => {
    const dir = graphFixture();
    put(dir, 'lib/utils/u.ts', "import { q } from '../db/q';\nexport const u = q;\n"); // 0 -> 1, new, no rule catches it
    const before = [readFileSync(path.join(dir, KNOWN)), readFileSync(path.join(dir, CYCLES))];
    const r = runIn(dir, '--graph');
    expect(r.code).toBe(0);
    expect([readFileSync(path.join(dir, KNOWN)), readFileSync(path.join(dir, CYCLES))]).toEqual(before);
    const g = graphOf(dir);
    const old = g.edge('lib/db', 'lib/privacy');
    expect(old.line).toContain('"upward: 1 (0 type, 1 baselined)"');
    expect(old.style).toMatch(/stroke:red/);
    const fresh = g.edge('lib/utils', 'lib/db');
    expect(fresh.line).toContain('"upward: 1 (0 type, 0 baselined)"');
    expect(fresh.style).toMatch(/stroke:red/);
  });
  it('only no-upward baseline entries count as baselined', () => {
    const dir = graphFixture();
    const known = JSON.parse(readFileSync(path.join(dir, KNOWN), 'utf8'));
    known[0].rule.name = 'not-to-test';
    writeFileSync(path.join(dir, KNOWN), JSON.stringify(known));
    expect(runIn(dir, '--graph').code).toBe(0);
    expect(graphOf(dir).edge('lib/db', 'lib/privacy').line).toContain('"upward: 1 (0 type, 0 baselined)"');
  });
});

describe('mermaidGraph type-only counts (v1.7)', () => {
  it('labels every edge with its imports and how many are declared type-only', () => {
    const T = { layers: [['lib/low'], ['lib/mid']] };
    const f = new Map([
      [k('lib/mid', 'lib/low'), { count: 4, typeOnly: 3, example: ['lib/mid/m.ts', 'lib/low/a.ts'] }],
      [k('lib/low', 'lib/mid'), { count: 1, typeOnly: 1, example: ['lib/low/a.ts', 'lib/mid/m.ts'] }],
    ]);
    const { lines, edges } = parse(mermaidGraph(f, {}, T));
    const ids = nodeIds(lines);
    expect(edges[indexOf(edges, ids, 'lib/mid', 'lib/low')]).toContain('"4 (3 type)"');
    expect(edges[indexOf(edges, ids, 'lib/low', 'lib/mid')]).toContain('"upward: 1 (1 type, 0 baselined)"');
  });
});

describe('mermaidGraph upward and loop styling (I2, M7)', () => {
  const T = { layers: [['lib/low', 'lib/util'], ['lib/mid'], ['app']], names: ['Foundation', 'Data'] };
  const f = new Map([
    [k('lib/low', 'lib/mid'), { count: 2, example: ['lib/low/a.ts', 'lib/mid/m.ts'] }],
    [k('lib/mid', 'lib/low'), { count: 1, example: ['lib/mid/m.ts', 'lib/low/a.ts'] }],
    [k('lib/util', 'app'), { count: 2, example: ['lib/util/u.ts', 'app/p.ts'] }],
  ]);
  const md = mermaidGraph(f, { baselined: new Map(), loops: new Set([k('lib/low', 'lib/mid'), k('lib/mid', 'lib/low')]) }, T);
  const { lines, edges, styles } = parse(md);
  const ids = nodeIds(lines);
  const at = (a: string, b: string) => indexOf(edges, ids, a, b);
  it('an upward edge with no baseline entry is red', () => {
    expect(edges[at('lib/util', 'app')]).toContain('"upward: 2 (0 type, 0 baselined)"');
    expect(styles.get(at('lib/util', 'app'))).toMatch(/stroke:red/);
  });
  it('an upward edge inside a loop is red and dashed; a downward loop edge is dashed orange', () => {
    expect(edges[at('lib/low', 'lib/mid')]).toContain('-.->');
    expect(styles.get(at('lib/low', 'lib/mid'))).toMatch(/stroke:red/);
    expect(edges[at('lib/mid', 'lib/low')]).toContain('-.->');
    expect(styles.get(at('lib/mid', 'lib/low'))).toMatch(/stroke:orange/);
  });
  it('subgraph titles carry the layer names, falling back to "Layer N"', () => {
    expect(lines.filter((l) => l.startsWith('subgraph '))).toEqual([
      'subgraph L2["Layer 2"]',
      'subgraph L1["Layer 1: Data"]',
      'subgraph L0["Layer 0: Foundation"]',
    ]);
  });
  it('starts with the graph header line', () => {
    expect(md.split('\n')[0]).toBe(GRAPH_HEADER);
  });
});

describe('--graph dashes only current loops (M3)', () => {
  it('a stale loop-baseline entry is not drawn dashed', () => {
    const dir = graphFixture();
    put(dir, 'lib/utils/u.ts', 'export const u = 1;\n');
    put(dir, 'lib/db/r.ts', "import { u } from '../utils/u';\nexport const r = u;\n"); // downward, no loop
    writeFileSync(path.join(dir, CYCLES), JSON.stringify([['lib/db', 'lib/utils'], ['lib/utils', 'lib/db']]));
    expect(runIn(dir, '--graph').code).toBe(0);
    const e = graphOf(dir).edge('lib/db', 'lib/utils');
    expect(e.line).toMatch(/-->/);
    expect(e.line).not.toContain('-.->');
  });
});

describe('--graph refuses to overwrite what it did not write (I1)', () => {
  it('an existing file without the graph header is left alone', () => {
    const dir = graphFixture();
    put(dir, 'notes.md', 'my notes\n');
    const r = runIn(dir, '--graph', 'notes.md');
    expect(r.code).toBe(1);
    expect(r.out).toContain('refusing to overwrite');
    expect(readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('my notes\n');
  });
  it('a graph it wrote earlier is overwritten', () => {
    const dir = graphFixture();
    expect(runIn(dir, '--graph', 'g.md').code).toBe(0);
    expect(runIn(dir, '--graph', 'g.md').code).toBe(0);
  });
  it.each([
    ['a baseline file', KNOWN],
    ['the loop baseline', CYCLES],
    ['a missing file under scripts/arch/', 'scripts/arch/new.md'],
    ['a missing file under .githooks/', '.githooks/x.md'],
    ['a missing file under .husky/', '.husky/x.md'],
  ])('refuses %s even when missing', (_label, target) => {
    const dir = graphFixture();
    rmSync(path.join(dir, CYCLES), { force: true });
    const r = runIn(dir, '--graph', target);
    expect(r.code).toBe(1);
    expect(r.out).toContain('refusing to write the graph to');
    expect(existsSync(path.join(dir, target))).toBe(target === KNOWN);
  });
});

describe('--graph cannot be combined with gate modes (M2)', () => {
  it.each([['--update'], ['--init'], ['--staged'], ['--tree', '.'], ['--base', 'HEAD']])('--graph %s is an error', (...flags) => {
    const dir = graphFixture();
    const before = [readFileSync(path.join(dir, KNOWN)), readFileSync(path.join(dir, CYCLES))];
    const r = runIn(dir, '--graph', ...flags);
    expect(r.code).toBe(1);
    expect(r.out).toContain('--graph cannot be combined with');
    expect([readFileSync(path.join(dir, KNOWN)), readFileSync(path.join(dir, CYCLES))]).toEqual(before);
    expect(existsSync(path.join(dir, 'arch-graph.md'))).toBe(false);
  });
});
