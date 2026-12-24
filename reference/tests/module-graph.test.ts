import { describe, expect, it } from 'vitest';
import { adjacency, cycleEdges, fileCycleWithin, moduleEdgeFiles, moduleEdges, shortestPath } from '../../scripts/arch/module-graph.mjs';

describe('cycleEdges', () => {
  it('keeps only edges inside a strongly connected component', () => {
    expect(
      cycleEdges([
        ['a', 'b'],
        ['b', 'a'],
        ['b', 'c'],
      ]),
    ).toEqual([
      ['a', 'b'],
      ['b', 'a'],
    ]);
  });

  it('finds a three-node cycle and ignores the edge leaving it', () => {
    expect(
      cycleEdges([
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'a'],
        ['c', 'd'],
      ]),
    ).toEqual([
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'a'],
    ]);
  });

  it('returns nothing for an acyclic graph', () => {
    expect(cycleEdges([['a', 'b']])).toEqual([]);
  });
});

describe('moduleEdges', () => {
  it('maps file deps to distinct module edges, skipping node_modules, core and unmapped paths', () => {
    const cruise = {
      modules: [
        {
          source: 'lib/db/q.ts',
          dependencies: [
            { resolved: 'lib/catalog/c.ts', coreModule: false },
            { resolved: 'lib/db/r.ts', coreModule: false },
            { resolved: 'node_modules/x/index.js', coreModule: false },
            { resolved: 'fs', coreModule: true },
            { resolved: 'lib/catalog/d.ts', coreModule: false },
          ],
        },
        {
          source: 'lib/ai/analyze/a.ts',
          dependencies: [{ resolved: 'lib/ai/models.ts', coreModule: false }],
        },
        {
          source: 'scripts/x.ts',
          dependencies: [{ resolved: 'lib/db/q.ts', coreModule: false }],
        },
      ],
    };
    expect(moduleEdges(cruise)).toEqual([
      ['lib/ai/analyze', 'lib/ai'],
      ['lib/db', 'lib/catalog'],
    ]);
  });
});

describe('moduleEdges path matching (C2)', () => {
  it('a file whose name merely contains "node_modules" is still an edge; unresolved deps are skipped', () => {
    const cruise = {
      modules: [
        {
          source: 'lib/db/q.ts',
          dependencies: [
            { resolved: 'lib/catalog/node_modules_shim.ts', coreModule: false },
            { resolved: '@/lib/capture/m', coreModule: false, couldNotResolve: true },
          ],
        },
      ],
    };
    expect(moduleEdges(cruise)).toEqual([['lib/db', 'lib/catalog']]);
  });
});

describe('shortestPath (v1.4 loop chain)', () => {
  it('finds the shortest module chain by BFS, not the first one found', () => {
    const edges: [string, string][] = [
      ['b', 'c'],
      ['c', 'd'],
      ['d', 'a'],
      ['b', 'a'],
    ];
    expect(shortestPath(edges, 'b', 'a')).toEqual(['b', 'a']);
    expect(shortestPath(edges, 'c', 'a')).toEqual(['c', 'd', 'a']);
  });
  it('returns null when there is no path', () => {
    expect(shortestPath([['a', 'b']], 'b', 'a')).toBeNull();
  });
});

describe('moduleEdgeFiles (v1.4)', () => {
  it('counts distinct file edges per module edge and keeps the first file pair as the example', () => {
    const cruise = {
      modules: [
        {
          source: 'lib/db/q.ts',
          dependencies: [
            { resolved: 'lib/catalog/d.ts', coreModule: false },
            { resolved: 'lib/catalog/c.ts', coreModule: false },
          ],
        },
        { source: 'lib/db/a.ts', dependencies: [{ resolved: 'lib/catalog/c.ts', coreModule: false }] },
      ],
    };
    const m = moduleEdgeFiles(cruise);
    expect(m.get('lib/db\u0000lib/catalog')).toEqual({ count: 3, typeOnly: 0, example: ['lib/db/a.ts', 'lib/catalog/c.ts'] });
  });
  it('counts declared type-only file imports per module edge, from every import on that edge (v1.7)', () => {
    const t = (resolved: string) => ({ resolved, coreModule: false, dependencyTypes: ['local', 'type-only', 'import'] });
    const v = (resolved: string) => ({ resolved, coreModule: false, dependencyTypes: ['local', 'import'] });
    const cruise = {
      modules: [
        // q.ts imports c.ts both as a value and as a type: one import, not type-only
        { source: 'lib/db/q.ts', dependencies: [t('lib/catalog/c.ts'), v('lib/catalog/c.ts'), t('lib/catalog/d.ts')] },
        { source: 'lib/db/a.ts', dependencies: [t('lib/catalog/e.ts'), v('lib/capture/m.ts')] },
        { source: 'lib/capture/m.ts', dependencies: [t('lib/db/a.ts'), t('lib/db/a.ts')] },
      ],
    };
    const m = moduleEdgeFiles(cruise);
    expect(m.get('lib/db\u0000lib/catalog')).toMatchObject({ count: 3, typeOnly: 2 });
    expect(m.get('lib/db\u0000lib/capture')).toMatchObject({ count: 1, typeOnly: 0 });
    expect(m.get('lib/capture\u0000lib/db')).toMatchObject({ count: 1, typeOnly: 1 });
  });
});

describe('shortestPath is breadth-first (I3, M5)', () => {
  it('returns the shorter chain even when depth-first in sorted order finds a longer one first', () => {
    // From b, sorted neighbours are c then z: depth-first finds b c d a before b z a.
    const edges: [string, string][] = [
      ['b', 'c'],
      ['c', 'd'],
      ['d', 'a'],
      ['b', 'z'],
      ['z', 'a'],
    ];
    expect(shortestPath(edges, 'b', 'a')).toEqual(['b', 'z', 'a']);
  });
  it('takes a prebuilt adjacency map, built once per run', () => {
    const adj = adjacency([
      ['b', 'c'],
      ['c', 'a'],
    ]);
    expect(adj.get('b')).toEqual(['c']);
    expect(shortestPath(adj, 'b', 'a')).toEqual(['b', 'c', 'a']);
  });
});

describe('fileCycleWithin (v1.7)', () => {
  const dep = (resolved: string) => ({ resolved, coreModule: false });
  const cruise = (g: Record<string, string[]>) => ({ modules: Object.entries(g).map(([source, d]) => ({ source, dependencies: d.map(dep) })) });
  it('names a circle that crosses modules along an edge of the printed chain', () => {
    const c = cruise({
      'lib/db/a.ts': ['lib/db/b.ts'],
      'lib/db/b.ts': ['lib/db/a.ts', 'lib/catalog/c.ts'],
      'lib/catalog/c.ts': ['lib/catalog/d.ts'],
      'lib/catalog/d.ts': ['lib/db/b.ts'],
    });
    expect(fileCycleWithin(c, ['lib/db', 'lib/catalog', 'lib/db'])).toEqual(['lib/catalog/c.ts', 'lib/catalog/d.ts', 'lib/db/b.ts', 'lib/catalog/c.ts']);
  });
  it('a circle inside one module of the loop is not named (review I2)', () => {
    const c = cruise({
      'lib/db/a.ts': ['lib/db/b.ts', 'lib/catalog/c.ts'],
      'lib/db/b.ts': ['lib/db/a.ts'],
      'lib/catalog/c.ts': ['lib/catalog/d.ts'],
      'lib/catalog/d.ts': ['lib/catalog/c.ts', 'lib/db/x.ts'],
    });
    expect(fileCycleWithin(c, ['lib/db', 'lib/catalog', 'lib/db'])).toBeNull();
  });
  it('only files of the chain modules count; null when there is no circle', () => {
    const c = cruise({ 'lib/db/a.ts': ['lib/capture/m.ts'], 'lib/capture/m.ts': ['lib/db/a.ts'] });
    expect(fileCycleWithin(c, ['lib/db', 'lib/catalog', 'lib/db'])).toBeNull();
    expect(fileCycleWithin(c, ['lib/db', 'lib/capture', 'lib/db'])).toEqual(['lib/capture/m.ts', 'lib/db/a.ts', 'lib/capture/m.ts']);
  });
  it('a long file chain does not overflow the stack (review M6)', () => {
    const g: Record<string, string[]> = {};
    const n = 20000;
    for (let i = 0; i < n; i++) g[`lib/db/f${i}.ts`] = [`lib/db/f${i + 1}.ts`];
    g[`lib/db/f${n}.ts`] = ['lib/catalog/c.ts'];
    g['lib/catalog/c.ts'] = ['lib/db/f0.ts'];
    const circle = fileCycleWithin(cruise(g), ['lib/db', 'lib/catalog', 'lib/db']);
    expect(circle).toHaveLength(n + 3);
  });
});
