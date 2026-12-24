// Blocking layer check.
//   node scripts/arch/check-deps.mjs                 check the working tree
//   node scripts/arch/check-deps.mjs --staged        check the index (the pre-commit hook)
//   node scripts/arch/check-deps.mjs --update        rewrite both baselines (may only shrink)
//   node scripts/arch/check-deps.mjs --base <ref> [--head <sha>]
//                                                    committed baselines may not grow versus
//                                                    `git merge-base <ref> <head>` (pre-push, CI)
//   node scripts/arch/check-deps.mjs --tree <dir>    check an exported commit (pre-push)
//   node scripts/arch/check-deps.mjs --graph [file]  write a Mermaid module graph (default
//                                                    arch-graph.md); read-only, never fails on violations
// Rule violations come from dependency-cruiser (.dependency-cruiser.cjs); module loops come
// from module-graph.mjs. A baseline entry is identified by {rule name, from, to}. A rename in
// the commit being made carries its entries along, and that commit must rewrite the baselines.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import layers from './layers.cjs';
import { adjacency, cycleEdges, fileCycleWithin, moduleEdgeFiles, moduleEdges, shortestPath } from './module-graph.mjs';

// ARCH_ROOT / ARCH_TARGETS / ARCH_CONFIG / ARCH_DEPCRUISE_BIN aim the gate at a test fixture.
// They are honored only under vitest, so they cannot switch the real gate off.
const testEnv = (name) => (process.env.VITEST ? (process.env[name] ?? '').trim() || undefined : undefined);
const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function repoRoot() {
  if (testEnv('ARCH_ROOT')) return path.resolve(testEnv('ARCH_ROOT'));
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : process.cwd();
}
const ROOT = repoRoot();
const KNOWN = '.dependency-cruiser-known-violations.json';
const CYCLES = '.module-cycles-baseline.json';
const CONFIG = testEnv('ARCH_CONFIG') ?? '.dependency-cruiser.cjs';
// The hook runs this file from a temp copy of the index, so look for the binary in the repo first.
const DEPCRUISE =
  testEnv('ARCH_DEPCRUISE_BIN') ??
  [ROOT, SCRIPT_ROOT].map((d) => path.join(d, 'node_modules/.bin/depcruise')).find((p) => existsSync(p)) ??
  path.join(ROOT, 'node_modules/.bin/depcruise');
// Where depcruise runs and where check mode reads baselines: ROOT, or an index snapshot (--staged).
let cruiseRoot = ROOT;
const HINT = 'move the code down a layer or pass the dependency in from above; never add to the baseline';
const RULE_HINTS = {
  'not-outside-roots': 'import only from the scanned roots, installed packages, Node core or JSON data; move shared code into a module in a scanned root',
  'not-to-test': 'test files are not checked, so production code may not import them; move the helper out of the test path',
  'not-unresolvable': 'the checker cannot resolve this import; fix the path or install the package',
  'unmapped-module': 'add the module to the layer table in scripts/arch/layers.cjs (the owner must approve)',
};
const UPDATE_HINT = 'run node scripts/arch/check-deps.mjs --update and stage both baselines';

// Temp dirs to remove on exit, also when the process is interrupted (SIGINT/SIGTERM/SIGHUP).
// With a handler installed, node finishes the synchronous check (whose finally blocks remove
// them) before acting on the signal; without one, the default action kills it mid-way.
const TEMP_DIRS = new Set();
function makeTemp(prefix) {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  TEMP_DIRS.add(d);
  return d;
}
function removeTemp(d) {
  rmSync(d, { recursive: true, force: true });
  TEMP_DIRS.delete(d);
}
for (const [sig, n] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) {
  process.on(sig, () => {
    for (const d of TEMP_DIRS) rmSync(d, { recursive: true, force: true });
    process.exit(128 + n);
  });
}

/** Scan targets: ARCH_TARGETS under vitest, else the table's roots that exist where depcruise runs. */
function targets() {
  if (testEnv('ARCH_TARGETS')) return testEnv('ARCH_TARGETS').split(',');
  return layers.TABLE.roots.map((r) => r.path).filter((p) => existsSync(path.join(cruiseRoot, p)));
}

// ---- baseline write/compare ----
// Why this is ours and not dependency-cruiser's `--baseline --baseline-mode shrink-only`
// (checked by running depcruise 18.9.1 on a fixture, 2026-12-24). Plain check mode already
// uses its `--ignore-known`; the write/compare side cannot be delegated because:
//  - shrink-only with a NEW violation exits 0. It rewrites the file with identical bytes and
//    reports the growth only on stderr, as
//    "new     : 1 (running in 'shrink-only' mode => not added to the baseline)".
//    `--update` must exit 1 and leave both files untouched.
//  - No rename handling: after `git mv` of a file holding a baselined import, check fails
//    (old entry stale, renamed import a new error) and shrink-only DROPS the entry, so the
//    import can never be re-baselined. We carry entries through renames.
//  - A missing baseline is silently created (empty) by shrink-only; we refuse without --init.
//  - It compares one file with the tree being cruised only: no HEAD/index/working-copy
//    comparison, no `--base <ref>`, so the git ratchet and the multiset counting of entries
//    across those versions (a hand-added duplicate is growth) stay ours either way.
//  - `options.baseline.staleEntriesSeverity: 'error'` would make stale entries fail check,
//    which contradicts the gate's rule that a fixed violation never blocks a commit.
// Delegating would remove only update()'s ~15-line growth diff and need all of the above rebuilt
// around it by parsing its stderr summary, so it was not done.

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Rename an entry's file paths through `renames` (Map old -> new). Loop edges hold module ids and are left alone. */
function renameEntry(e, renames) {
  if (!renames || renames.size === 0 || !e || typeof e.from !== 'string' || typeof e.to !== 'string') return e;
  return { ...e, from: renames.get(e.from) ?? e.from, to: renames.get(e.to) ?? e.to };
}

/** Identity of a baseline entry: {rule name, from, to} for a rule violation, the entry itself otherwise. */
function identity(e) {
  if (e && !Array.isArray(e) && typeof e.from === 'string' && typeof e.to === 'string') {
    return stable({ rule: typeof e.rule === 'object' && e.rule ? e.rule.name : e.rule, from: e.from, to: e.to });
  }
  return stable(e);
}

/**
 * Entries in newList not vouched for by oldList. Only oldList's paths are renamed, and the
 * lists are compared as multisets: one old entry vouches for at most one new entry, so a
 * hand-added duplicate is always growth.
 */
export function addedEntries(oldList, newList, renames) {
  const budget = new Map();
  for (const e of oldList) {
    const k = identity(renameEntry(e, renames));
    budget.set(k, (budget.get(k) ?? 0) + 1);
  }
  return newList.filter((e) => {
    const k = identity(e);
    const n = budget.get(k) ?? 0;
    if (n > 0) budget.set(k, n - 1);
    return n === 0;
  });
}

/** Deterministic order by stable JSON. */
export function sortEntries(list) {
  return [...list].sort((a, b) => {
    const sa = stable(a);
    const sb = stable(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
}

const gitIn = (dir, args, opts = {}) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
const git = (args, opts) => gitIn(ROOT, args, opts);

/** Renames git detects (-M) between two trees, as Map old -> new. `to`: a commit, 'index' or 'worktree'. */
export function gitRenames(repoDir, fromRef, to) {
  const args = ['diff', '-M', '--name-status', '--diff-filter=R', '-z'];
  if (to === 'index') args.push('--cached', fromRef);
  else if (to === 'worktree') args.push(fromRef);
  else args.push(fromRef, to);
  const r = gitIn(repoDir, args);
  const map = new Map();
  if (r.status !== 0) return map;
  const parts = r.stdout.split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i].startsWith('R')) map.set(parts[i + 1], parts[i + 2]);
  return map;
}

/**
 * Renames in the commit being made only (HEAD -> index, or HEAD -> working tree). That commit
 * must rewrite the baselines (`--update`), so nothing is ever re-derived from older history.
 */
const pendingRenames = (repoDir, to) => gitRenames(repoDir, 'HEAD', to);

/**
 * Compare each file at HEAD with BOTH the index version and the working copy; files absent
 * at HEAD are skipped (first run). One entry per file: `added` is the union of entries that
 * grew in either, `source` names where ("index", "working copy", or both), and `deleted`
 * is set when a baseline present at HEAD is gone from the working copy. HEAD's entries are
 * renamed through the renames pending in the commit being made.
 */
export function checkBaselineGrowth(repoDir, files) {
  const out = [];
  const show = (spec) => gitIn(repoDir, ['show', spec]);
  for (const file of files) {
    const headShow = show(`HEAD:${file}`);
    if (headShow.status !== 0) continue; // absent at HEAD (first run)
    const head = JSON.parse(headShow.stdout);
    const sources = [];
    const added = [];
    const collect = (label, list, renames) => {
      const grew = addedEntries(head, list, renames);
      if (grew.length > 0) sources.push(label);
      for (const e of grew) if (!added.some((x) => identity(x) === identity(e))) added.push(e);
    };
    const idx = show(`:${file}`);
    if (idx.status === 0) collect('index', JSON.parse(idx.stdout), pendingRenames(repoDir, 'index'));
    const wp = path.join(repoDir, file);
    const entry = { file, added, source: '' };
    if (existsSync(wp)) collect('working copy', JSON.parse(readFileSync(wp, 'utf8')), pendingRenames(repoDir, 'worktree'));
    else entry.deleted = true;
    entry.source = sources.join(' and ');
    out.push(entry);
  }
  return out;
}

function depcruise(args) {
  if (!existsSync(DEPCRUISE)) {
    throw new Error('dependency-cruiser not installed — install the dependencies (pnpm install / npm install)');
  }
  const scan = targets();
  if (scan.length === 0) throw new Error('none of the scanned roots exists (scripts/arch/layers.cjs TABLE.roots)');
  const r = spawnSync(DEPCRUISE, [...scan, '--config', CONFIG, ...args], {
    cwd: cruiseRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 29,
  });
  if (r.error?.code === 'ENOENT') throw new Error('dependency-cruiser not installed — install the dependencies (pnpm install / npm install)');
  if (r.error || r.signal || r.status === null || r.stdout.trim() === '') {
    throw new Error(`dependency-cruiser failed (exit ${r.status}): ${r.error ?? (r.stderr.trim() || 'no output')}`);
  }
  return r;
}

function readList(file) {
  const p = path.join(cruiseRoot, file);
  if (!existsSync(p)) return null;
  const bad = (why) => new Error(`${file} is malformed: ${why}; restore it from git (git checkout -- ${file})`);
  let list;
  try {
    list = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    throw bad(`not JSON (${e.message})`);
  }
  if (!Array.isArray(list)) throw bad('expected a JSON list');
  if (file === CYCLES && !list.every((e) => Array.isArray(e) && e.length === 2 && e.every((m) => typeof m === 'string'))) {
    throw bad('expected a list of [from, to] module pairs');
  }
  return list;
}

function parseCruise(r) {
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch (e) {
    throw new Error(`dependency-cruiser output is not JSON: ${e.message}`);
  }
  if (!json.summary || !Array.isArray(json.modules)) throw new Error('dependency-cruiser output has no summary/modules');
  if (json.modules.length === 0) {
    const warn = (r.stderr || '').trim().split('\n').slice(0, 5).join('\n');
    throw new Error(
      'dependency-cruiser cruised zero modules: wrong scan roots in the table, or no compatible typescript ' +
        'installed (add typescript as a devDependency)' + (warn ? `\n${warn}` : ''),
    );
  }
  return json;
}

function cruiseForModules() {
  return parseCruise(depcruise(['--output-type', 'json']));
}

function update(init) {
  const missing = [KNOWN, CYCLES].filter((f) => !existsSync(path.join(ROOT, f)));
  if (missing.length > 0 && !init) {
    console.error(`baseline missing: ${missing.join(', ')}. Restore it (git checkout), or pass --init to create it deliberately`);
    return 1;
  }
  const newKnown = sortEntries(JSON.parse(depcruise(['--output-type', 'baseline']).stdout));
  const newCycles = sortEntries(cycleEdges(moduleEdges(cruiseForModules())));
  let failed = false;
  for (const [file, next] of [[KNOWN, newKnown], [CYCLES, newCycles]]) {
    const cur = readList(file);
    if (cur === null) continue;
    for (const e of addedEntries(cur, next, pendingRenames(ROOT, 'worktree'))) {
      failed = true;
      console.error(`new entry in ${file}: ${stable(e)}`);
    }
  }
  if (failed) {
    console.error(`baseline would grow; files untouched. ${HINT}`);
    console.error(
      'If a file holding a baselined import was renamed AND heavily edited, git no longer sees a rename: ' +
        'commit the git mv with --update first, then the edit in a later commit.',
    );
    return 1;
  }
  writeFileSync(path.join(ROOT, KNOWN), `${JSON.stringify(newKnown, null, 2)}\n`);
  writeFileSync(path.join(ROOT, CYCLES), `${JSON.stringify(newCycles, null, 2)}\n`);
  console.log(`wrote ${newKnown.length} rule violations, ${newCycles.length} module-loop edges`);
  return 0;
}

/**
 * Copy the whole index into a temp dir, so the snapshot resolves imports exactly as the
 * working tree would: every package.json and tsconfig*.json (and what they extend),
 * tracked symlinks, and files outside the scanned roots are all there.
 */
function snapshotIndex() {
  const snap = makeTemp('layer-index-');
  try {
    const co = git(['checkout-index', '-a', `--prefix=${snap}/`]);
    if (co.status !== 0) throw new Error(`git checkout-index failed: ${co.stderr.trim()}`);
    // Workspace packages resolve through node_modules links into the working tree, not the index.
    const ws = path.join(snap, 'pnpm-workspace.yaml');
    const pkg = path.join(snap, 'package.json');
    if (
      (existsSync(ws) && /^["']?packages["']?\s*:/m.test(readFileSync(ws, 'utf8'))) ||
      (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).workspaces)
    ) {
      throw new Error('workspace repos (packages/*) are not supported by --staged');
    }
    if (existsSync(path.join(ROOT, 'node_modules'))) symlinkSync(path.join(ROOT, 'node_modules'), path.join(snap, 'node_modules'));
  } catch (e) {
    removeTemp(snap);
    throw e;
  }
  return snap;
}

// Staged paths outside the roots that can still change how imports resolve, or the gate itself.
const GATE_PATHS = /^(scripts\/arch\/|\.dependency-cruiser|\.module-cycles-baseline|\.githooks\/|\.husky\/|pnpm-workspace\.yaml$)|(^|\/)package\.json$|(^|\/)tsconfig[^/]*\.json$/;

/** --staged: is anything staged that can change the import graph or the gate? */
function stagedIsRelevant() {
  const names = git(['diff', '--cached', '--name-only', '--no-renames', '-z']);
  const raw = git(['diff', '--cached', '--raw', '--no-renames']);
  if (names.status !== 0 || raw.status !== 0) throw new Error(`git diff --cached failed: ${names.stderr}${raw.stderr}`.trim());
  const files = names.stdout.split('\0').filter(Boolean);
  // A symlink (mode 120000) anywhere can redirect an import that resolves through it.
  const symlink = raw.stdout.split('\n').some((l) => /^:(120000 \S+|\S+ 120000) /.test(l));
  return symlink || files.some((f) => layers.moduleOf(f) !== null || GATE_PATHS.test(f) || f === KNOWN || f === CYCLES);
}

function check(staged) {
  if (staged && !stagedIsRelevant()) {
    console.log('lint:deps ok (nothing staged can change the import graph)');
    return 0;
  }
  let failed = false;
  const fail = (line) => {
    failed = true;
    console.error(line);
  };
  // A baseline must exist in the working copy, and in the index when it is at HEAD (or in hook mode).
  for (const file of [KNOWN, CYCLES]) {
    const inWorking = existsSync(path.join(ROOT, file));
    const inIndex = git(['cat-file', '-e', `:${file}`]).status === 0;
    const atHead = git(['cat-file', '-e', `HEAD:${file}`]).status === 0;
    if (!inWorking) fail(`baseline missing: ${file} is not in the working copy; restore it  (${HINT})`);
    else if (!inIndex && (atHead || staged)) fail(`baseline missing: ${file} is not in the index; restore it with git add  (${HINT})`);
  }
  if (failed) return 1;
  const tracked = git(['ls-files', '-z', '--', 'node_modules']);
  if (tracked.status === 0 && tracked.stdout !== '') {
    throw new Error('node_modules is tracked in git; remove it from the index (git rm -r --cached node_modules)');
  }
  if (staged) cruiseRoot = snapshotIndex();
  try {
    return checkGraph(fail, () => failed, staged ? 'index' : 'worktree');
  } finally {
    if (staged) removeTemp(cruiseRoot);
  }
}

/** --tree <dir>: check a plain directory (an exported commit), with no git state at all. */
function checkTree(dir) {
  if (!dir || dir.startsWith('--')) throw new Error('--tree needs a directory');
  cruiseRoot = path.resolve(dir);
  if (existsSync(path.join(cruiseRoot, 'node_modules')) && !lstatSync(path.join(cruiseRoot, 'node_modules')).isSymbolicLink()) {
    throw new Error('node_modules is tracked in git; remove it from the index (git rm -r --cached node_modules)');
  }
  let failed = false;
  const fail = (line) => {
    failed = true;
    console.error(line);
  };
  for (const file of [KNOWN, CYCLES]) if (!existsSync(path.join(cruiseRoot, file))) fail(`baseline missing: ${file}  (${HINT})`);
  if (failed) return 1;
  return checkGraph(fail, () => failed, null);
}

const hintFor = (rule) => RULE_HINTS[rule] ?? HINT;

/** `renamesTo`: 'index' or 'worktree' (renames pending in the commit), or null (no git). */
function checkGraph(fail, hasFailed, renamesTo) {
  const args = ['--output-type', 'json'];
  const known = readList(KNOWN);
  if (known !== null) {
    // An entry must name files that exist where depcruise runs. A renamed or deleted file's
    // entry would otherwise vouch for whatever later appears at that path.
    const renames = renamesTo ? pendingRenames(ROOT, renamesTo) : new Map();
    const reported = new Set();
    for (const e of known) {
      for (const p of [e.from, e.to]) {
        if (typeof p !== 'string' || reported.has(p)) continue;
        if (renames.has(p)) fail(`file renamed: ${UPDATE_HINT}  (${p} -> ${renames.get(p)})`);
        else if (!existsSync(path.join(cruiseRoot, p))) fail(`baseline names a missing file: ${p}; ${UPDATE_HINT}`);
        else continue;
        reported.add(p);
      }
    }
    args.unshift('--ignore-known', path.join(cruiseRoot, KNOWN));
  }
  const json = parseCruise(depcruise(args));
  let ruleViolations = 0;
  for (const v of json.summary.violations) {
    if (v.rule.severity !== 'error') continue;
    ruleViolations++;
    fail(`${v.rule.name} ${v.from}${v.to && v.to !== v.from ? ` -> ${v.to}` : ''}  (${hintFor(v.rule.name)})`);
  }
  const base = readList(CYCLES) ?? [];
  const edges = moduleEdges(json);
  const loops = addedEntries(base, cycleEdges(edges));
  // With rule violations present, a long loop list mostly repeats them; show the first few.
  const shown = ruleViolations > 0 ? loops.slice(0, 5) : loops;
  if (shown.length > 0) {
    const adj = adjacency(edges);
    const files = moduleEdgeFiles(json);
    const key = (a, b) => `${a}\u0000${b}`;
    const isNew = new Set(loops.map(([a, b]) => key(a, b)));
    const explained = new Set();
    for (const [from, to] of shown) {
      // Print each loop once: a new edge already on a printed chain is the same loop.
      if (explained.has(key(from, to))) {
        fail(`module-loop ${from} -> ${to}  (same loop as above)`);
        continue;
      }
      fail(`module-loop ${from} -> ${to}  (${HINT})`);
      // The shortest chain back from `to` to `from` is the loop this edge closes. A hop not
      // new to the cycles baseline was an accepted loop that this change made larger.
      const back = shortestPath(adj, to, from);
      if (!back) continue;
      const chain = [from, ...back];
      fail(`  loop: ${chain.join(' → ')}`);
      for (let i = 0; i + 1 < chain.length; i++) {
        const k = key(chain[i], chain[i + 1]);
        explained.add(k);
        const edge = files.get(k);
        const tag = isNew.has(k) ? 'new' : 'in the cycles baseline, now part of a larger loop';
        // Counts cover every file import on the module edge, not just the example.
        const n = edge?.count ?? 0;
        const counts = `${n} import${n === 1 ? '' : 's'}, ${edge?.typeOnly ?? 0} declared type-only`;
        if (edge) fail(`    ${chain[i]} → ${chain[i + 1]}: ${edge.example[0]} imports ${edge.example[1]}  (${tag}); ${counts}`);
      }
      // Only the positive case is said: most module loops have no file circle under them, so
      // its absence says nothing about whether the loop is just how modules are grouped.
      const circle = fileCycleWithin(json, chain);
      if (circle) fail(`  a file-level circle sits under this loop: ${circle.join(' → ')}`);
    }
  }
  if (loops.length > shown.length) fail(`... and ${loops.length - shown.length} more module-loop edges`);
  if (renamesTo) {
    for (const { file, added, source, deleted } of checkBaselineGrowth(ROOT, [KNOWN, CYCLES])) {
      if (deleted) fail(`baseline deleted: ${file} exists at HEAD but not in the working copy; restore it  (${HINT})`);
      for (const e of added) fail(`baseline grown (${source}): ${file} gained ${stable(e)}  (${HINT})`);
    }
  }
  if (!hasFailed()) console.log('lint:deps ok');
  return hasFailed() ? 1 : 0;
}

/** Committed baselines at HEAD may not hold entries absent at `git merge-base <ref> HEAD`. */
function checkBase(ref, head = 'HEAD') {
  if (!ref || ref.startsWith('--')) throw new Error('--base needs a ref, e.g. --base origin/main');
  if (!head || head.startsWith('--')) throw new Error('--head needs a commit');
  const mb = git(['merge-base', ref, head]);
  if (mb.status !== 0 || !mb.stdout.trim()) throw new Error(`no merge base between ${ref} and ${head}`);
  const base = mb.stdout.trim();
  const renames = gitRenames(ROOT, base, head);
  let failed = false;
  for (const file of [KNOWN, CYCLES]) {
    const atHead = git(['show', `${head}:${file}`]);
    if (atHead.status !== 0) {
      failed = true;
      console.error(`baseline missing: ${file} is not committed at ${head}  (${HINT})`);
      continue;
    }
    const atBase = git(['show', `${base}:${file}`]);
    if (atBase.status !== 0) {
      console.log(`note: ${file} is not in the merge base ${base.slice(0, 12)}; nothing to ratchet it against`);
      continue;
    }
    for (const e of addedEntries(JSON.parse(atBase.stdout), JSON.parse(atHead.stdout), renames)) {
      failed = true;
      console.error(`baseline grown since ${ref} (merge base ${base.slice(0, 12)}): ${file} gained ${stable(e)}  (${HINT})`);
    }
  }
  if (!failed) console.log(`lint:deps --base ${ref} ok`);
  return failed ? 1 : 0;
}

const GRAPH_DEFAULT = 'arch-graph.md';
// Paths --graph never writes, even when missing: the gate's code, hooks and baselines.
const GRAPH_FORBIDDEN = /^(scripts\/arch\/|\.githooks\/|\.husky\/)/;

/** Real path of `p`, or of its nearest existing parent joined with the rest when it is missing. */
function realish(p) {
  const rest = [];
  let cur = p;
  while (!existsSync(cur) && path.dirname(cur) !== cur) {
    rest.unshift(path.basename(cur));
    cur = path.dirname(cur);
  }
  return path.join(realpathSync(cur), ...rest);
}

/**
 * --graph [file]: write the module graph as Mermaid. Reads the baselines, never writes or
 * judges them, and overwrites only a graph file it wrote itself.
 * graph.mjs is loaded only here: the hooks copy just the checker's own three files.
 */
async function writeGraph(file) {
  const { GRAPH_HEADER, mermaidGraph } = await import('./graph.mjs');
  const out = file ? path.resolve(file) : path.join(ROOT, GRAPH_DEFAULT);
  const rel = path.relative(realpathSync(ROOT), realish(out)).split(path.sep).join('/');
  if (GRAPH_FORBIDDEN.test(rel) || rel === KNOWN || rel === CYCLES) {
    console.error(`refusing to write the graph to ${rel}: the gate's own files and baselines are never written by --graph`);
    return 1;
  }
  if (existsSync(out)) {
    const ours = lstatSync(out).isFile() && readFileSync(out, 'utf8').split('\n', 1)[0] === GRAPH_HEADER;
    if (!ours) {
      console.error(`refusing to overwrite ${out}: it is not a graph written by --graph (first line is not "${GRAPH_HEADER}")`);
      return 1;
    }
  }
  const json = cruiseForModules();
  const key = (a, b) => `${a}\u0000${b}`;
  const baselined = new Map();
  for (const e of readList(KNOWN) ?? []) {
    const rule = typeof e?.rule === 'object' && e.rule ? e.rule.name : e?.rule;
    if (typeof rule !== 'string' || !rule.startsWith('no-upward')) continue;
    const from = layers.moduleOf(e.from);
    const to = layers.moduleOf(e.to);
    if (from === null || to === null || from === to) continue;
    baselined.set(key(from, to), (baselined.get(key(from, to)) ?? 0) + 1);
  }
  const loops = new Set(cycleEdges(moduleEdges(json)).map(([a, b]) => key(a, b)));
  writeFileSync(out, mermaidGraph(moduleEdgeFiles(json), { baselined, loops }));
  console.log(`wrote ${out}`);
  return 0;
}

// Compare real paths: the hook runs a copy under $TMPDIR, and /var -> /private/var on macOS
// made a plain comparison skip the whole check silently (exit 0).
const isMain = () => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  let code;
  try {
    const argv = process.argv.slice(2);
    const has = (f) => argv.includes(f);
    const val = (f) => argv[argv.indexOf(f) + 1];
    const modes = ['--update', '--init', '--staged', '--tree', '--base', '--head'].filter(has);
    if (has('--graph') && modes.length > 0) {
      console.error(`--graph cannot be combined with ${modes.join(', ')}: it only draws the working tree; run the check separately`);
      code = 1;
    } else if (has('--graph')) code = await writeGraph(val('--graph')?.startsWith('--') ? undefined : val('--graph'));
    else if (has('--tree')) code = checkTree(val('--tree'));
    else if (has('--base')) code = checkBase(val('--base'), has('--head') ? val('--head') : 'HEAD');
    else code = has('--update') ? update(has('--init')) : check(has('--staged'));
  } catch (e) {
    console.error(`layer check could not run: ${e.message}`);
    code = 1;
  }
  process.exit(code);
}
