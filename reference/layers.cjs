'use strict';
// Layer map and rule generator for the blocking import check (scripts/arch/check-deps.mjs,
// .dependency-cruiser.cjs). An import may target its own layer or a lower one, never a
// higher one. Everything below the table is generic: it reads only TABLE.

// =====================================================================================
// THE TABLE — to adapt the gate to another repo, edit this and nothing else.
// =====================================================================================
const TABLE = {
  // Scanned roots, repo-relative. A root whose last segment has an extension is a single file.
  //   modules: 'self'     -> the whole root is one module (a file's module id drops the extension)
  //   modules: 'children' -> each folder or single file directly under the root is a module
  roots: [
    { path: 'lib', modules: 'children' },
    { path: 'app', modules: 'self' },
    { path: 'components', modules: 'self' },
    { path: 'middleware.ts', modules: 'self' },
    { path: 'instrumentation.ts', modules: 'self' },
  ],
  // Path splits: the module keeps its direct files and the `keep` folders; every other
  // folder directly under it is its own module, `<module>/<folder>`.
  splits: [{ module: 'lib/ai', keep: ['prompts'] }, { module: 'lib/capture', keep: ['__tests__'] }],
  // Layers, lowest first; the position is the layer number. Every module is listed once.
  layers: [
    /* 0 Foundation */ ['lib/domain', 'lib/utils', 'lib/slug', 'lib/http', 'lib/ip-hash', 'lib/client', 'lib/faculty'],
    /* 1 Data */ ['lib/db'],
    /* 2 Services */ [
      'lib/ai', 'lib/auth', 'lib/settings', 'lib/rate-limit', 'lib/storage', 'lib/feedback',
      'lib/canvas', 'lib/google-docs', 'lib/google-drive', 'lib/onet', 'lib/sheets', 'lib/youtube',
    ],
    /* 3 Features */ [
      'lib/capture', 'lib/careers', 'lib/catalog', 'lib/courses', 'lib/curriculum', 'lib/builder',
      'lib/skill-tree', 'lib/what-if', 'lib/wiki', 'lib/strings', 'lib/partners', 'lib/privacy',
      'lib/objective-guide', 'lib/program', 'lib/okf', 'lib/sandbox',
      'lib/ai/agent', 'lib/ai/analyze', 'lib/ai/capture', 'lib/ai/catalog', 'lib/ai/course-profile',
      'lib/ai/position-capture', 'lib/ai/skills', 'lib/ai/stress-test', 'lib/ai/synthesis', 'lib/ai/wiki',
      'lib/capture/staged',
    ],
    /* 4 Interface */ ['app', 'components', 'middleware', 'instrumentation'],
  ],
  // Optional layer names by layer number, used only in the --graph picture.
  names: ['Foundation', 'Data', 'Services', 'Features', 'Interface'],
  // Test files (regex, any depth): never followed or checked; other code may not import them.
  testPaths: ['\\.test\\.[cm]?[jt]sx?$', '(^|/)__tests__/'],
  // Extensions of non-code files outside the roots that root files may import (data only).
  assetExtensions: ['json'],
  tsConfig: 'tsconfig.json',
};
// =====================================================================================

const fs = require('node:fs');
const nodePath = require('node:path');

const EXT = /\.[a-z]+$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
const isFileRoot = (r) => EXT.test(r.path.split('/').pop());
const rootId = (r) => (isFileRoot(r) ? r.path.replace(EXT, '') : r.path);

/** Repo-relative path -> module id, or null outside the roots. */
function moduleOf(p, t = TABLE) {
  for (const r of t.roots) {
    if (r.modules === 'self') {
      if (isFileRoot(r) ? new RegExp(`^${esc(rootId(r))}\\.[a-z]+$`).test(p) : p.startsWith(`${r.path}/`)) return rootId(r);
      continue;
    }
    if (!p.startsWith(`${r.path}/`)) continue;
    const rest = p.slice(r.path.length + 1).split('/');
    if (!rest[0]) return null;
    const id = `${r.path}/${rest.length === 1 ? rest[0].replace(EXT, '') : rest[0]}`;
    const split = t.splits.find((s) => s.module === id);
    if (split && rest.length >= 3 && !split.keep.includes(rest[1])) return `${id}/${rest[1]}`;
    return id;
  }
  return null;
}

/** Module id -> layer number; undefined = unmapped. */
function layerOf(moduleId, t = TABLE) {
  const i = t.layers.findIndex((mods) => mods.includes(moduleId));
  return i === -1 ? undefined : i;
}

/** Regex body (no anchor, no prefix) matching every file of a root. */
function rootBody(r) {
  if (isFileRoot(r)) return `${esc(rootId(r))}\\.[a-z]+$`;
  return `${esc(r.path)}/`;
}

/** Regex body (no anchor, no prefix) matching every file of module m; throws if no root can produce m. */
function moduleBody(m, t) {
  for (const r of t.roots) if (r.modules === 'self' && rootId(r) === m) return rootBody(r);
  const split = t.splits.find((s) => s.module === m);
  if (split) return `${esc(m)}/(?:[^/]+$${split.keep.map((k) => `|${esc(k)}/`).join('')})`;
  const parent = m.slice(0, m.lastIndexOf('/'));
  if (t.splits.some((s) => s.module === parent)) return `${esc(m)}/`;
  if (t.roots.some((r) => r.modules === 'children' && r.path === parent)) return `${esc(m)}(?:/|\\.[a-z]+$)`;
  throw new Error(`layers.cjs: module ${m} is not produced by any root or split in TABLE`);
}

function validate(t) {
  const seen = new Set();
  for (const m of t.layers.flat()) {
    if (seen.has(m)) throw new Error(`layers.cjs: module ${m} is listed twice`);
    seen.add(m);
    moduleBody(m, t);
  }
  if (t.layers.filter((l) => l.length > 0).length < 2) throw new Error('layers.cjs: need at least two non-empty layers');
}

/**
 * The top-level install as dependency-cruiser reports it: `node_modules`, or, when it is a
 * symlink (the --staged snapshot, a worktree sharing an install), the relative path to its
 * real location. Any other folder named node_modules is ordinary code and gets checked.
 */
function installDir() {
  try {
    const cwd = fs.realpathSync(process.cwd());
    const rel = nodePath.relative(cwd, fs.realpathSync(nodePath.join(cwd, 'node_modules')));
    return rel.split(nodePath.sep).join('/') || 'node_modules';
  } catch {
    return 'node_modules';
  }
}

/** Path regexes shared by the rules and the cruise options, all prefixed by `prefix`. */
function patterns(prefix, t) {
  const p = `^${esc(prefix)}`;
  const roots = `(?:${t.roots.map(rootBody).join('|')})`;
  const assets = t.assetExtensions ?? [];
  return {
    inRoots: `${p}${roots}`,
    // An installed package: a path inside the top-level install only.
    npm: `^${esc(installDir())}/`,
    asset: assets.length > 0 ? `\\.(?:${assets.map(esc).join('|')})$` : null,
    mapped: `(?:${t.layers.flat().map((m) => moduleBody(m, t)).join('|')})`,
  };
}

/** dependency-cruiser `forbidden` rules; every path pattern is prefixed by `prefix`. */
function forbiddenRules(prefix = '', t = TABLE) {
  validate(t);
  const pat = patterns(prefix, t);
  const bodies = (mods) => mods.map((m) => `^${esc(prefix)}${moduleBody(m, t)}`);
  const rules = [];
  for (let L = 0; L < t.layers.length - 1; L++) {
    const higher = t.layers.slice(L + 1).flat();
    if (t.layers[L].length === 0 || higher.length === 0) continue;
    rules.push({
      name: `no-upward-L${L}`,
      severity: 'error',
      comment: `Layer ${L} may import its own layer or lower, never higher.`,
      from: { path: bodies(t.layers[L]) },
      to: { path: bodies(higher) },
    });
  }
  const unmapped = `^${esc(prefix)}(?!${pat.mapped})${pat.inRoots.slice(1 + esc(prefix).length)}`;
  const unmappedComment = 'Every module under a scanned root must be in the layer table (scripts/arch/layers.cjs).';
  const tests = t.testPaths ?? [];
  rules.push(
    { name: 'unmapped-module', severity: 'error', comment: unmappedComment, from: { path: unmapped }, to: {} },
    { name: 'unmapped-module', severity: 'error', comment: unmappedComment, from: {}, to: { path: unmapped } },
    {
      name: 'not-outside-roots',
      severity: 'error',
      comment: 'Code in a scanned root may import only scanned roots, installed packages, Node core modules and data files.',
      from: { path: pat.inRoots },
      to: { pathNot: [pat.inRoots, pat.npm, pat.asset].filter(Boolean), dependencyTypesNot: ['core'], couldNotResolve: false },
    },
    {
      name: 'not-unresolvable',
      severity: 'error',
      comment: 'An import the checker cannot resolve cannot be judged.',
      from: { path: pat.inRoots },
      to: { couldNotResolve: true },
    },
  );
  if (tests.length > 0) {
    rules.push({
      name: 'not-to-test',
      severity: 'error',
      comment: 'Test files are not checked, so other code may not import them.',
      from: { path: pat.inRoots, pathNot: tests },
      to: { path: tests },
    });
  }
  return rules;
}

/** dependency-cruiser `options` for the same table. */
function cruiseOptions(prefix = '', t = TABLE) {
  const pat = patterns(prefix, t);
  return {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: t.tsConfig },
    // Test files are kept as leaves (so `not-to-test` sees edges to them) but never followed.
    // Option paths must be one string (rule paths may be arrays).
    doNotFollow: { path: [pat.npm, ...(t.testPaths ?? [])].map((x) => `(?:${x})`).join('|') },
    exclude: { path: pat.npm },
    // Packages that publish only an `exports` map (import condition) must resolve, or
    // `not-unresolvable` would flag them.
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  };
}

module.exports = { TABLE, moduleOf, layerOf, forbiddenRules, cruiseOptions };
