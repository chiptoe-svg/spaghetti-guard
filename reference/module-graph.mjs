// Module-level graph checks for the blocking import check. Consumes the
// dependency-cruiser JSON output and the module map in layers.cjs.
import layers from './layers.cjs';

const { moduleOf } = layers;

const byEdge = ([fa, ta], [fb, tb]) => (fa < fb ? -1 : fa > fb ? 1 : ta < tb ? -1 : ta > tb ? 1 : 0);

/** dependency-cruiser JSON -> sorted, distinct module->module edges. */
export function moduleEdges(cruiseJson) {
  const seen = new Map();
  for (const mod of cruiseJson.modules) {
    const from = moduleOf(mod.source);
    if (from === null) continue;
    for (const dep of mod.dependencies) {
      // moduleOf is null for packages, core modules and anything outside the roots, so no
      // path substring test is needed (one used to drop lib files named like node_modules).
      if (dep.coreModule || dep.couldNotResolve) continue;
      const to = moduleOf(dep.resolved);
      if (to === null || to === from) continue;
      seen.set(`${from}\u0000${to}`, [from, to]);
    }
  }
  return [...seen.values()].sort(byEdge);
}

/**
 * dependency-cruiser JSON -> Map `${from}\u0000${to}` -> { count, typeOnly, example } for every
 * module edge moduleEdges reports: `count` distinct file imports behind it, `typeOnly` how many
 * of those are declared type-only (every import statement from that file to that file is
 * `import type`), `example` the first [file, file] pair in sort order. Labels only: type-only
 * imports count as loop edges and violations like any other.
 */
export function moduleEdgeFiles(cruiseJson) {
  const out = new Map();
  const pairs = new Map(); // file pair -> { key, typeOnly }
  for (const mod of cruiseJson.modules) {
    const from = moduleOf(mod.source);
    if (from === null) continue;
    for (const dep of mod.dependencies) {
      if (dep.coreModule || dep.couldNotResolve) continue;
      const to = moduleOf(dep.resolved);
      if (to === null || to === from) continue;
      const typeOnly = (dep.dependencyTypes ?? []).includes('type-only');
      const pair = `${mod.source}\u0000${dep.resolved}`;
      const seen = pairs.get(pair);
      if (seen) {
        if (seen.typeOnly && !typeOnly) {
          seen.typeOnly = false;
          out.get(seen.key).typeOnly--;
        }
        continue;
      }
      const key = `${from}\u0000${to}`;
      pairs.set(pair, { key, typeOnly });
      const cur = out.get(key);
      const example = [mod.source, dep.resolved];
      if (!cur) out.set(key, { count: 1, typeOnly: typeOnly ? 1 : 0, example });
      else {
        cur.count++;
        if (typeOnly) cur.typeOnly++;
        if (byEdge(example, cur.example) < 0) cur.example = example;
      }
    }
  }
  return out;
}

/**
 * One file-level circular import under a module loop, as a closed chain [f0, f1, ..., f0]
 * starting at its first file in sort order, or null. `chain`: the printed module chain
 * [m0, m1, ..., m0]. Only files of those modules count, and only a circle that crosses
 * modules along one of the chain's module edges is named: a circle inside one module, or one
 * that never uses a chain edge, says nothing about this loop.
 */
export function fileCycleWithin(cruiseJson, chain) {
  const modules = new Set(chain);
  const chainEdges = new Set();
  for (let i = 0; i + 1 < chain.length; i++) chainEdges.add(`${chain[i]}\u0000${chain[i + 1]}`);
  const seen = new Set();
  const edges = [];
  for (const mod of cruiseJson.modules) {
    if (!modules.has(moduleOf(mod.source))) continue;
    for (const dep of mod.dependencies) {
      if (dep.coreModule || dep.couldNotResolve || dep.resolved === mod.source) continue;
      if (!modules.has(moduleOf(dep.resolved))) continue;
      const k = `${mod.source}\u0000${dep.resolved}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push([mod.source, dep.resolved]);
    }
  }
  const inCircles = cycleEdges(edges);
  const along = inCircles.find(([a, b]) => chainEdges.has(`${moduleOf(a)}\u0000${moduleOf(b)}`));
  if (!along) return null;
  const [from, to] = along;
  const ring = [from, ...shortestPath(adjacency(inCircles), to, from)].slice(0, -1);
  const start = ring.indexOf([...ring].sort()[0]);
  const rotated = [...ring.slice(start), ...ring.slice(0, start)];
  return [...rotated, rotated[0]];
}

/** Edges -> Map node -> successors in sorted order. Build it once and pass it to shortestPath. */
export function adjacency(edges) {
  const adj = new Map();
  for (const [from, to] of [...edges].sort(byEdge)) {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from).push(to);
  }
  return adj;
}

/** Shortest node chain start -> ... -> goal (BFS), or null. `graph`: edges or an adjacency() map. */
export function shortestPath(graph, start, goal) {
  const adj = graph instanceof Map ? graph : adjacency(graph);
  const prev = new Map([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const v = queue.shift();
    if (v === goal) {
      const chain = [];
      for (let n = goal; n !== null; n = prev.get(n)) chain.unshift(n);
      return chain;
    }
    for (const w of adj.get(v) ?? []) {
      if (prev.has(w)) continue;
      prev.set(w, v);
      queue.push(w);
    }
  }
  return null;
}

/** Edges whose both ends lie in the same strongly connected component of size > 1 (Tarjan). */
export function cycleEdges(edges) {
  const adj = new Map();
  for (const [from, to] of edges) {
    if (!adj.has(from)) adj.set(from, []);
    if (!adj.has(to)) adj.set(to, []);
    adj.get(from).push(to);
  }

  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const comp = new Map();
  let compCount = 0;

  // Iterative, so a long chain of files cannot overflow the call stack (review M6).
  const visit = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
  };
  const strongconnect = (root) => {
    visit(root);
    const work = [[root, 0]];
    while (work.length > 0) {
      const top = work[work.length - 1];
      const v = top[0];
      const succ = adj.get(v);
      if (top[1] < succ.length) {
        const w = succ[top[1]++];
        if (!index.has(w)) {
          visit(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w)));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
      if (low.get(v) === index.get(v)) {
        let w;
        do {
          w = stack.pop();
          onStack.delete(w);
          comp.set(w, compCount);
        } while (w !== v);
        compCount++;
      }
    }
  };
  for (const v of adj.keys()) if (!index.has(v)) strongconnect(v);

  const size = new Map();
  for (const c of comp.values()) size.set(c, (size.get(c) ?? 0) + 1);

  return edges
    .filter(([from, to]) => comp.get(from) === comp.get(to) && size.get(comp.get(from)) > 1)
    .map(([from, to]) => [from, to])
    .sort(byEdge);
}
