import { describe, expect, it } from 'vitest';
import { cycleEdges, moduleEdges } from '../../scripts/arch/module-graph.mjs';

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
