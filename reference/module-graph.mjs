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
 * dependency-cruiser JSON -> Map `${from}\u0000${to}` -> { count, example } for every module edge
 * moduleEdges reports: `count` distinct file imports behind it, `example` the first [file, file]
 * pair in sort order.
 */
export function moduleEdgeFiles(cruiseJson) {
  const out = new Map();
  const pairs = new Set();
  for (const mod of cruiseJson.modules) {
    const from = moduleOf(mod.source);
    if (from === null) continue;
    for (const dep of mod.dependencies) {
      if (dep.coreModule || dep.couldNotResolve) continue;
      const to = moduleOf(dep.resolved);
      if (to === null || to === from) continue;
      const pair = `${mod.source}\u0000${dep.resolved}`;
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      const key = `${from}\u0000${to}`;
      const cur = out.get(key);
      const example = [mod.source, dep.resolved];
      if (!cur) out.set(key, { count: 1, example });
      else {
        cur.count++;
        if (byEdge(example, cur.example) < 0) cur.example = example;
      }
    }
  }
  return out;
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

  const strongconnect = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v)) {
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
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
  };
  for (const v of adj.keys()) if (!index.has(v)) strongconnect(v);

  const size = new Map();
  for (const c of comp.values()) size.set(c, (size.get(c) ?? 0) + 1);

  return edges
    .filter(([from, to]) => comp.get(from) === comp.get(to) && size.get(comp.get(from)) > 1)
    .map(([from, to]) => [from, to])
    .sort(byEdge);
}
