// Step 0 of the spaghetti-guard skill ("measure, then pick") with no layer table and nothing
// installed in the repo. Run from a repo root:
//   node measure.mjs [--json] [--with-tests] [--ignore <path>]... [--ts-config <file>] [--from <graph.json>] <source folders...>
// It cruises the folders with dependency-cruiser (the repo's own node_modules/.bin/depcruise,
// else a pinned one through npx) or reads a saved `--output-type json` cruise (--from), then
// reports the numbers SKILL.md asks for and the pick from its table (first row that fits).
// Python files are read by measure_python.py, next to this file, with the machine's python3.
// Standalone on purpose: plain Node ESM, node: imports only, so it can be copied into any repo.
// Exit 0 with a report, 2 when it could not measure (no folders, a depcruise error, zero modules, no python3).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const COMPONENT = /\.(?:vue|svelte)$/;
// Test files, left out by default: the gate does not check them either.
const TEST = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:^|\/)(?:__tests__|__mocks__)\//;
const PY_TEST = /(?:^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py$|(?:^|\/)tests?\//;
const PY_GENERATED = /_pb2(?:_grpc)?\.py$/;
const FEW_FILES = 50; // "under about 50 files"
const FEW_FOLDERS = 5; // "under about 5 folders that hold code" / "5 or more code folders"
const MAX_FILE_LINES = 500; // where a file counts as long (judgment)
const DATABASES = new Set([
  'pg', 'postgres', 'mysql', 'mysql2', 'better-sqlite3', 'sqlite3', 'node:sqlite', 'mongodb', 'mongoose', 'redis', 'ioredis',
  '@prisma/client', 'drizzle-orm', 'kysely', 'knex', 'typeorm', 'sequelize', '@supabase/supabase-js', '@libsql/client',
]);
const PY_DATABASES = new Set([
  'sqlite3', 'psycopg', 'psycopg2', 'asyncpg', 'pymysql', 'MySQLdb', 'aiomysql', 'pymongo', 'motor', 'redis', 'sqlalchemy',
  'sqlmodel', 'peewee', 'aiosqlite', 'duckdb', 'supabase', 'oracledb', 'pyodbc',
]);
/** What differs between the two languages. `read` turns a file into its size and functions. */
const JS = {
  name: 'TypeScript/JavaScript',
  code: CODE,
  test: TEST,
  leaveOut: /\.min\.[cm]?js$/, // minified: somebody else's
  databases: DATABASES,
  packageOf: (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'),
  network: /(?<![\w$.])(?:(?:globalThis|window|self)\.)?fetch\(/,
  env: /\bprocess\.env\b|\bimport\.meta\.env\b/,
  networkName: 'mention fetch(',
  envName: 'process.env',
};
const PYTHON = {
  name: 'Python',
  code: /\.py$/,
  test: PY_TEST,
  leaveOut: PY_GENERATED,
  databases: PY_DATABASES,
  packageOf: (spec) => spec.split('.')[0],
  network: /\b(?:requests|httpx|aiohttp|urllib\.request)\b/,
  env: /\bos\.(?:environ|getenv)\b/,
  networkName: 'mention requests, httpx, aiohttp or urllib.request',
  envName: 'os.environ or os.getenv',
};
const MAX_FUNCTION_LINES = 100; // likewise
const RECENT_COMMITS = 500; // enough to rank files in a busy repo
const SPREAD_FILES = 3; // on a flat repo: a database package in this many files is spread (judgment)
const EDGES_SHOWN = 12; // per folder loop in the text report; --json has all
const SKIP_DIRS = new Set(['node_modules', 'site-packages', 'venv', '__pycache__', 'dist', 'build']);
// A valid npm package name (validate-npm-package-name), for telling a package subpath from an alias.
const NPM_NAME = /^(?:@[a-z0-9-*~][a-z0-9-*._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

const USAGE =
  'Usage: node measure.mjs [--json] [--with-tests] [--ignore <path>]... [--ts-config <file>] [--from graph.json] <source folders...>\n' +
  '  Run from the repo root; source folders are relative to it (e.g. src, or app lib components).\n' +
  '  --ts-config <file>  the tsconfig that holds the path aliases (default: tsconfig.json when present)\n' +
  '  --with-tests        count test files too (left out by default, like the gate)\n' +
  '  --ignore <path>     leave a folder or file out (fixtures, generated or vendored code); repeatable\n' +
  '  --from <file>       read a saved `depcruise --output-type json` result instead of cruising';

class Fail extends Error {}

// ---- input ----

function parseArgs(argv) {
  const out = { json: false, from: null, tsConfig: null, withTests: false, help: false, ignore: [], folders: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--json') out.json = true;
    else if (a === '--with-tests') out.withTests = true;
    else if (a === '--from' || a === '--ts-config' || a === '--ignore') {
      const v = argv[++i];
      if (!v || v.startsWith('-')) throw new Fail(`${a} needs a ${a === '--ignore' ? 'path' : 'file'}`);
      if (a === '--from') out.from = v;
      else if (a === '--ignore') out.ignore.push(v.replace(/^(?:\.\/)+/, '').replace(/\/+$/, ''));
      else out.tsConfig = v;
    } else if (a.startsWith('-')) throw new Fail(`unknown option ${a}\n${USAGE}`);
    else {
      const f = a.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.';
      if (path.isAbsolute(a) || f === '..' || f.startsWith('../')) {
        throw new Fail(`source folders must be relative to the repo root and inside it (got ${a}); run from the repo root`);
      }
      out.folders.push(f);
    }
  }
  if (!out.help && out.folders.length === 0) throw new Fail(`no source folders given.\n${USAGE}`);
  return out;
}

function cruise(folders, tsConfig) {
  const local = path.join(process.cwd(), 'node_modules/.bin/depcruise');
  const [cmd, pre] = existsSync(local)
    ? [local, []]
    : ['npx', ['-y', '-p', 'dependency-cruiser@18.9.1', '-p', 'typescript@5', 'depcruise']];
  const args = [...pre, ...folders, '--no-config', '--ts-pre-compilation-deps', '--do-not-follow', 'node_modules', '--output-type', 'json'];
  if (tsConfig) {
    if (!existsSync(tsConfig)) throw new Fail(`--ts-config ${tsConfig}: no such file`);
    args.push('--ts-config', tsConfig);
  } else if (existsSync('tsconfig.json')) args.push('--ts-config', 'tsconfig.json');
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.error) throw new Fail(`could not run dependency-cruiser (${cmd}): ${r.error.message}`);
  if (r.status !== 0) {
    throw new Fail(`dependency-cruiser failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(0, 8).join('\n')}`);
  }
  return parseGraph(r.stdout, 'dependency-cruiser output');
}

function parseGraph(text, what) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Fail(`${what} is not JSON: ${e.message}`);
  }
  if (!json || !Array.isArray(json.modules)) throw new Fail(`${what} has no modules list (expected --output-type json)`);
  if (json.modules.length === 0) {
    throw new Fail('dependency-cruiser cruised zero modules: wrong folders, or no TypeScript compiler for .ts files. Fix that before reading anything into the numbers');
  }
  return json;
}

function readFrom(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    throw new Fail(`cannot read ${file}: ${e.code ?? e.message}`);
  }
}

// ---- repo facts outside the graph ----

function workspaces() {
  if (existsSync('pnpm-workspace.yaml') && /^["']?packages["']?\s*:/m.test(readFileSync('pnpm-workspace.yaml', 'utf8'))) {
    return 'pnpm-workspace.yaml packages';
  }
  if (existsSync('package.json')) {
    try {
      const ws = JSON.parse(readFileSync('package.json', 'utf8')).workspaces;
      const list = Array.isArray(ws) ? ws : ws?.packages;
      if (Array.isArray(list) && list.length > 0) return 'package.json workspaces';
    } catch {
      // an unreadable package.json is not evidence of workspaces
    }
  }
  return null;
}

/** Files under `dir` with a matching name, skipping installs, builds and dot folders. */
function filesUnder(dir, wanted, ignored = () => false) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const f = path.posix.join(dir, e.name);
    if (ignored(f)) continue;
    if (e.isDirectory()) {
      if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && !['pyvenv.cfg', 'conda-meta'].some((x) => existsSync(path.join(f, x)))) out.push(...filesUnder(f, wanted, ignored));
    } else if (e.isFile() && wanted.test(e.name)) out.push(f);
  }
  return out;
}

/** Read Python files with Python itself (measure_python.py parses them; it runs nothing). */
function readPythonFiles(files, folders) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'measure_python.py');
  if (!existsSync(script)) throw new Fail('measure_python.py is missing next to measure.mjs; copy both');
  let failed = 'python3 was not found';
  for (const cmd of ['python3', 'python']) {
    const r = spawnSync(cmd, ['-I', script], { encoding: 'utf8', input: JSON.stringify({ files, folders }), maxBuffer: 1 << 30 });
    if (r.error?.code === 'ENOENT') continue;
    if (r.status === 0 && r.stdout.startsWith('{')) return JSON.parse(r.stdout);
    failed = `${cmd} failed: ${(r.stderr || r.error?.message || 'no output').trim().split('\n').slice(-3).join('\n')}`;
  }
  throw new Fail(`${failed}, so the Python files were not measured (Python 3.8 or later is needed)`);
}

/**
 * Loops between neighbours: at every level, the files and folders directly in one folder. This
 * is what import-linter's `acyclic_siblings` contract checks. A circle through a package's own
 * __init__.py is not one of these.
 */
function siblingLoops(modules, files) {
  const code = new Set(files);
  const levels = new Map(); // folder -> "a\0b" -> { from, to, imports, typeOnly }
  for (const m of modules) {
    if (!code.has(m.source)) continue;
    const a = m.source.split('/');
    for (const to of new Set(m.dependencies.filter((d) => code.has(d.resolved)).map((d) => d.resolved))) {
      const b = to.split('/');
      let n = 0;
      while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
      if (a[n] === b[n] || a[n] === '__init__.py' || b[n] === '__init__.py') continue;
      const typeOnly = m.dependencies.filter((d) => d.resolved === to).every((d) => d.dependencyTypes.includes('type-only'));
      const level = a.slice(0, n).join('/');
      const [from, dest] = [a, b].map((x) => x.slice(0, n + 1).join('/'));
      if (!levels.has(level)) levels.set(level, new Map());
      const edges = levels.get(level);
      const k = `${from}\0${dest}`;
      if (!edges.has(k)) edges.set(k, { from, to: dest, imports: 0, typeOnly: 0 });
      edges.get(k).imports++;
      if (typeOnly) edges.get(k).typeOnly++;
    }
  }
  const out = [];
  for (const [, map] of [...levels].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const edges = [...map.values()].filter((e) => e.imports > e.typeOnly);
    const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
    for (const members of components(nodes, adjacencyOf(edges.map((e) => [e.from, e.to])))) {
      const inLoop = new Set(members);
      out.push({ folders: members, edges: edges.filter((e) => inLoop.has(e.from) && inLoop.has(e.to)) });
    }
  }
  return out;
}

/** Everything about the Python files in `folders`, in the same shape as the TS/JS part. */
function measurePython(files, folders, opts) {
  const got = readPythonFiles(files, folders);
  const m = measureGraph(got, folders, { ...opts, lang: PYTHON, read: (f) => ({ lines: got.files[f].lines, functions: got.files[f].functions.map((x) => ({ file: f, ...x })) }) });
  const measured = got.modules.map((x) => x.source).filter((f) => !opts.ignored(f) && !PY_GENERATED.test(f) && (opts.withTests || !PY_TEST.test(f)));
  m.folderLoops = siblingLoops(got.modules, measured);
  const broken = measured.filter((f) => got.files[f].error);
  const unparsed = { version: got.version, count: broken.length, examples: broken.slice(0, 3) };
  return { language: PYTHON.name, ...m, unparsed, pick: pickPython(m, unparsed) };
}

/** Would import-linter see a loop between these? Only when all of them sit in one regular package. */
function linterSees(members) {
  const has = (dir) => existsSync(path.join(dir, '__init__.py'));
  const topPackage = (f) => {
    let dir = f.endsWith('.py') ? path.posix.dirname(f) : f;
    let top = null;
    while (has(dir)) {
      top = dir;
      if (dir === '.') break;
      dir = path.posix.dirname(dir);
    }
    return top;
  };
  const tops = new Set(members.map(topPackage));
  return tops.size === 1 && !tops.has(null) && !members.some((f) => tops.has(f));
}

/** The Python rows of the table in SKILL.md. */
function pickPython(m, unparsed) {
  const loops = m.folderLoops.length;
  const circles = m.fileCycles.withoutTypeOnly.count;
  const seen = m.folderLoops.filter((l) => linterSees(l.folders)).length;
  if (seen > 0) {
    return { pick: 'import-linter', row: 'Python with a loop', reason: `${plural(seen, 'loop')} between neighbours in a package: break ${seen === 1 ? 'it' : 'them'} first (cleanup.md); "Python: import-linter" in SKILL.md can keep them out after that` };
  }
  if (loops > 0) {
    return { pick: 'none', row: 'Python without a loop a tool can guard', reason: `${plural(loops, 'loop')} to break with cleanup.md, but import-linter would not see ${loops === 1 ? 'it' : 'them'}: it checks one package at a time and skips folders without an __init__.py` };
  }
  if (unparsed.count > 0) {
    return { pick: 'undecided', row: 'not measured', reason: `no loop seen, but the imports of ${plural(unparsed.count, 'file')} could not be read, so one may be missing` };
  }
  if (circles > 0) {
    return { pick: 'none', row: 'Python without a loop', reason: `the only circles go through a package's own __init__.py, which import-linter does not check. Most are harmless; if one breaks a start-up, import from the file itself instead of from the package` };
  }
  return { pick: 'none', row: 'Python without a loop', reason: 'no import loop. import-linter still fits if the owner can name layers that must hold' };
}

/**
 * Is an import that did not resolve a local one (an alias, a relative path, a baseUrl path)
 * rather than a package subpath? Relative/absolute paths, `#` and `~` prefixes and names that
 * are not valid package names are local; so is a bare name whose first segment is a file or
 * folder in the repo root or in a source folder (baseUrl-style imports).
 */
function isLocalSpecifier(spec, folders) {
  if (/^[./#~]/.test(spec)) return true;
  const seg = spec.split('/');
  const name = spec.startsWith('@') ? seg.slice(0, 2).join('/') : seg[0];
  if (!NPM_NAME.test(name)) return true;
  return ['.', ...folders].some((f) => existsSync(path.join(f, seg[0])) || existsSync(path.join(f, `${seg[0]}.ts`)));
}

// ---- graph ----

/** The given source folder that holds `file` (longest match), or null. */
function rootOf(file, folders) {
  let best = null;
  for (const f of folders) {
    if ((f === '.' || file.startsWith(`${f}/`)) && (best === null || f.length > best.length)) best = f;
  }
  return best;
}

const under = (root, file) => (root === '.' ? file : file.slice(root.length + 1));
const join = (root, seg) => (root === '.' ? seg : `${root}/${seg}`);

/** Top-level folder of a file: the first path segment under its grouping root, or the root itself. */
function folderOf(file, root) {
  const seg = under(root, file).split('/');
  return seg.length === 1 ? root : join(root, seg[0]);
}

/**
 * Grouping root per source folder: the folder itself, or, while it holds no code file directly
 * and all its code sits in one child folder, that child (src -> src/app).
 */
function groupingRoots(filesByRoot) {
  const out = new Map();
  for (const [root, files] of filesByRoot) {
    let g = root;
    for (;;) {
      const segs = files.map((f) => under(g, f).split('/'));
      if (segs.some((s) => s.length === 1)) break;
      const kids = new Set(segs.map((s) => s[0]));
      if (kids.size !== 1) break;
      g = join(g, [...kids][0]);
    }
    out.set(root, g);
  }
  return out;
}

/** Strongly connected components with more than one member (iterative Tarjan), members sorted. */
function components(nodes, adj) {
  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const out = [];
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1];
      const [v, i] = top;
      const succ = adj.get(v) ?? [];
      if (i < succ.length) {
        top[1]++;
        const w = succ[i];
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
      if (low.get(v) === index.get(v)) {
        const comp = [];
        let w;
        do {
          w = stack.pop();
          onStack.delete(w);
          comp.push(w);
        } while (w !== v);
        if (comp.length > 1) out.push(comp.sort());
      }
    }
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

const adjacencyOf = (pairs) => {
  const adj = new Map();
  for (const [a, b] of pairs) {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  }
  for (const list of adj.values()) list.sort();
  return adj;
};

function measureGraph(json, folders, { withTests = false, ignored = () => false, lang = JS, read = null } = {}) {
  const byRoot = new Map(); // source folder -> code files
  let testFilesLeftOut = 0;
  let skippedComponentFiles = 0;
  for (const m of json.modules) {
    if (m.coreModule || typeof m.source !== 'string') continue;
    if (m.source.split('/').includes('node_modules') || ignored(m.source)) continue;
    const root = rootOf(m.source, folders);
    if (root === null) continue;
    if (COMPONENT.test(m.source)) {
      skippedComponentFiles++;
      continue;
    }
    if (!lang.code.test(m.source) || lang.leaveOut.test(m.source)) continue;
    if (!withTests && lang.test.test(m.source)) {
      testFilesLeftOut++;
      continue;
    }
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(m.source);
  }
  if (byRoot.size === 0) {
    throw new Fail(`no ${lang === JS ? 'TS/JS file was cruised' : 'Python file to measure'} inside ${folders.join(', ')}: ${lang === JS ? 'not a TS/JS repo, or ' : 'only tests or generated files, or '}the wrong folders`);
  }
  const roots = groupingRoots(byRoot);
  const code = new Map(); // file -> top-level folder
  for (const [root, list] of byRoot) for (const f of list) code.set(f, folderOf(f, roots.get(root)));

  // One entry per file pair; a pair is type-only only when every import behind it is.
  const pairs = new Map(); // `${from}\0${to}` -> { from, to, typeOnly }
  const unresolvedLocal = [];
  let unresolvedPackages = 0;
  for (const m of json.modules) {
    if (!code.has(m.source)) continue;
    for (const d of m.dependencies ?? []) {
      if (d.coreModule) continue;
      if (d.couldNotResolve) {
        const spec = d.module ?? d.resolved ?? '';
        if (d.local || isLocalSpecifier(spec, folders)) unresolvedLocal.push(`${m.source} -> ${spec}`);
        else unresolvedPackages++;
        continue;
      }
      if (!code.has(d.resolved) || d.resolved === m.source) continue;
      const typeOnly = (d.dependencyTypes ?? []).includes('type-only');
      const k = `${m.source}\u0000${d.resolved}`;
      const cur = pairs.get(k);
      if (cur) cur.typeOnly = cur.typeOnly && typeOnly;
      else pairs.set(k, { from: m.source, to: d.resolved, typeOnly });
    }
  }
  unresolvedLocal.sort();
  const files = [...code.keys()].sort();
  const all = [...pairs.values()];
  const cyclesAll = components(files, adjacencyOf(all.map((p) => [p.from, p.to])));
  const cyclesRuntime = components(files, adjacencyOf(all.filter((p) => !p.typeOnly).map((p) => [p.from, p.to])));

  const perDir = new Map();
  for (const f of files) {
    const d = path.posix.dirname(f);
    perDir.set(d, (perDir.get(d) ?? 0) + 1);
  }
  let flattest = null;
  for (const [folder, n] of [...perDir].sort()) if (!flattest || n > flattest.files) flattest = { folder, files: n };
  flattest.share = flattest.files / files.length;

  const folderEdges = new Map(); // `${a}\0${b}` -> { from, to, imports, typeOnly }
  for (const p of all) {
    const a = code.get(p.from);
    const b = code.get(p.to);
    if (a === b) continue;
    const k = `${a}\u0000${b}`;
    if (!folderEdges.has(k)) folderEdges.set(k, { from: a, to: b, imports: 0, typeOnly: 0 });
    const e = folderEdges.get(k);
    e.imports++;
    if (p.typeOnly) e.typeOnly++;
  }
  const edgeList = [...folderEdges.values()].sort((x, y) => (`${x.from}\0${x.to}` < `${y.from}\0${y.to}` ? -1 : 1));
  const topFolders = [...new Set(code.values())].sort();
  const folderLoops = components(topFolders, adjacencyOf(edgeList.map((e) => [e.from, e.to]))).map((members) => {
    const inLoop = new Set(members);
    return { folders: members, edges: edgeList.filter((e) => inLoop.has(e.from) && inLoop.has(e.to)) };
  });

  return {
    files: files.length,
    limits: measureLimits(json, files, flattest.share > 0.5, lang, read),
    testFilesLeftOut,
    skippedComponentFiles,
    unresolved: { local: { count: unresolvedLocal.length, examples: unresolvedLocal.slice(0, 5) }, packages: unresolvedPackages },
    codeFolders: perDir.size,
    flattest,
    grouping: [...roots].filter(([r, g]) => r !== g).map(([folder, groupedBy]) => ({ folder, groupedBy })),
    topFolders: topFolders.length,
    fileCycles: {
      all: { count: cyclesAll.length, cycles: cyclesAll },
      withoutTypeOnly: { count: cyclesRuntime.length, cycles: cyclesRuntime },
    },
    folderLoops,
  };
}

/**
 * Lines that hold code: not blank, not only a comment, as ESLint's max-lines counts them. A small
 * scanner, since nothing need be installed here; whether a `/` opens a regex is a guess from
 * the character before it. `literals` are [start, end) spans TypeScript found (strings, regexes,
 * JSX text); with them there is nothing to guess.
 */
function codeLines(text, literals = []) {
  let k = 0; // next literal
  const lines = new Set();
  const open = []; // brace depth inside each open template's ${ }
  let line = 0;
  let last = ''; // last code character
  let word = ''; // the word it ends, for `return /x/`
  let mode = text.startsWith('#!') ? '//' : 'code'; // ESLint takes a #! line for a comment
  for (let i = 0; i < text.length; i++) {
    while (k < literals.length && literals[k][0] < i) k++;
    if (mode === 'code' && k < literals.length && literals[k][0] === i && literals[k][1] > i) {
      for (const end = literals[k][1]; i < end; i++) {
        if (text[i] === '\n') line++;
        else if (!/\s/.test(text[i])) lines.add(line);
      }
      i--;
      last = 'x';
      word = '';
      continue;
    }
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') {
      line++;
      if (mode === '//' || mode === "'" || mode === '"' || mode === 'regex' || mode === 'class') mode = 'code';
      continue;
    }
    if (mode === '//') continue;
    if (mode === '/*') {
      if (c === '*' && next === '/') {
        mode = 'code';
        i++;
      }
      continue;
    }
    if (/\s/.test(c)) {
      if (mode === 'code') word += ' ';
      continue;
    }
    if (mode === 'code' && c === '/' && (next === '/' || next === '*')) {
      mode = `/${next}`;
      i++;
      continue;
    }
    lines.add(line);
    if (mode === 'code') {
      if (c === "'" || c === '"' || c === '`') mode = c;
      else if (c === '/' && (last === '' || /[(,=:[!&|?{};+\-*%~^>]/.test(last) || /(?:^|[^\w$.])(?:return|typeof|case|in|of|do|else|void|await|yield)\s*$/.test(word))) mode = 'regex';
      else if (open.length > 0 && c === '{') open[open.length - 1]++;
      else if (open.length > 0 && c === '}' && open[open.length - 1]-- === 0) {
        open.pop();
        mode = '`';
      }
      last = c;
      word = `${word}${c}`.slice(-12);
    } else if (c === '\\') {
      if (next !== '\n') i++;
    } else if (mode === 'regex' || mode === 'class') {
      if (c === '[') mode = 'class';
      else if (c === ']') mode = 'regex';
      else if (c === '/' && mode === 'regex') mode = 'code';
    } else if (c === mode) mode = 'code';
    else if (mode === '`' && c === '$' && next === '{') {
      open.push(0);
      mode = 'code';
      last = '{';
      i++;
    }
  }
  return lines;
}

/** The repo's own TypeScript, or null: without it function sizes are not read. */
function loadTypescript() {
  try {
    const ts = createRequire(path.resolve('package.json'))('typescript');
    return typeof ts.createSourceFile === 'function' ? ts : null;
  } catch {
    return null;
  }
}

/** A file read with TypeScript: its code lines, and every function with its own (template text left out). */
function readWithTypescript(ts, file, text) {
  const jsx = /\.(?:tsx|jsx|[cm]?js)$/.test(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line;
  const K = ts.SyntaxKind;
  const inText = new Set();
  const literals = [];
  const found = [];
  const visit = (n) => {
    const template = n.kind === K.NoSubstitutionTemplateLiteral || (n.kind >= K.TemplateHead && n.kind <= K.TemplateTail);
    if (template) for (let l = lineOf(n.getStart(sf)) + 1; l < lineOf(n.getEnd()); l++) inText.add(l);
    if (n.kind === K.JsxText) literals.push([n.pos, n.end]);
    else if (template || n.kind === K.StringLiteral || n.kind === K.RegularExpressionLiteral) literals.push([n.getStart(sf), n.getEnd()]);
    if (ts.isFunctionLike(n) && n.body) {
      const name = n.name?.getText(sf) ?? (n.parent && n.parent.name && n.parent.initializer === n ? n.parent.name.getText(sf) : 'unnamed');
      found.push({ name, from: lineOf(n.getStart(sf)), to: lineOf(n.getEnd()) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const code = codeLines(text, literals.sort((a, b) => a[0] - b[0]));
  const functions = found.map(({ name, from, to }) => {
    let lines = 0;
    for (let l = from; l <= to; l++) if (code.has(l) && !inText.has(l)) lines++;
    return { file, line: from + 1, name, lines };
  });
  return { code, functions };
}

/**
 * The mess that is not in the imports: files and functions that have grown long, and
 * how far database packages, fetch and process.env are spread (the last two by a text search).
 * `flat`: most files sit in one folder, so a folder count says nothing and files are counted.
 */
function measureLimits(json, files, flat, lang, readPython) {
  const code = new Set(files);
  const spreadOf = (list) => ({ files: list.length, folders: new Set(list.map((f) => path.posix.dirname(f))).size });
  const sizes = [];
  const ts = lang === JS ? loadTypescript() : null;
  const functions = [];
  const text = { fetch: [], env: [] };
  for (const file of files) {
    let t;
    try {
      t = readFileSync(file, 'utf8');
    } catch {
      continue; // a saved cruise (--from) of files that are not here
    }
    const read = readPython ? readPython(file) : ts ? readWithTypescript(ts, file, t) : { code: codeLines(t), functions: [] };
    sizes.push({ file, lines: read.lines ?? read.code.size });
    functions.push(...read.functions.filter((f) => f.lines > MAX_FUNCTION_LINES));
    if (lang.network.test(t)) text.fetch.push(file);
    if (lang.env.test(t)) text.env.push(file);
  }
  const users = new Map(); // database package -> files with a value import of it
  for (const m of json.modules) {
    if (!code.has(m.source)) continue;
    for (const d of m.dependencies ?? []) {
      if ((d.dependencyTypes ?? []).includes('type-only') || typeof d.module !== 'string') continue;
      const name = lang.packageOf(d.module);
      if (!lang.databases.has(name)) continue;
      if (!users.has(name)) users.set(name, new Set());
      users.get(name).add(m.source);
    }
  }
  const databases = [...users].map(([name, set]) => ({ package: name, ...spreadOf([...set]) })).sort((a, b) => b.files - a.files);
  sizes.sort((a, b) => b.lines - a.lines || (a.file < b.file ? -1 : 1));
  const over = sizes.length === 0 ? null : sizes.filter((x) => x.lines > MAX_FILE_LINES).length;
  functions.sort((a, b) => b.lines - a.lines || (a.file < b.file ? -1 : 1));
  const suggest = [];
  if (over > 0) suggest.push('split');
  // Several folders, but all inside one that holds less than half the code (src/db and
  // src/db/migrations): already contained.
  const contained = (name) => {
    const dirs = [...users.get(name)].map((f) => path.posix.dirname(f).split('/'));
    let n = 0;
    while (dirs.every((d) => d[n] !== undefined && d[n] === dirs[0][n])) n++;
    const common = `${dirs[0].slice(0, n).join('/')}/`;
    return n > 0 && files.filter((f) => f.startsWith(common)).length < files.length / 2;
  };
  const isSpread = (d) => (flat ? d.files >= SPREAD_FILES : d.folders > 1 && !contained(d.package));
  if (databases.some(isSpread)) suggest.push('one rule');
  for (const d of databases) d.spread = isSpread(d);
  const recent = recentChanges();
  const withChanges = (x) => (recent?.counts ? { ...x, changes: recent.counts.get(x.file) ?? 0 } : x);
  const largest = sizes.slice(0, 5).map(withChanges);
  const overLimit = sizes.filter((x) => x.lines > MAX_FILE_LINES).map(withChanges);
  return { maxFileLines: MAX_FILE_LINES, flat, over, commits: recent?.commits ?? null, shallow: recent?.shallow ?? false, largest, overLimit, functions: (ts || readPython) && sizes.length > 0 ? { maxFunctionLines: MAX_FUNCTION_LINES, over: functions.length, largest: functions.slice(0, 5) } : null, spread: { databases, fetch: spreadOf(text.fetch), env: spreadOf(text.env) }, suggest };
}

/** How many of the last commits touched each file, or null outside a git repo. Merges are left out. */
function recentChanges() {
  const r = spawnSync('git', ['log', `-${RECENT_COMMITS}`, '--no-merges', '--relative', '--name-only', '--format=%x00', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) return null;
  const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).stdout.trim() === 'true';
  if (shallow) return { shallow, commits: null, counts: null }; // most of the history is not here
  const counts = new Map();
  for (const chunk of r.stdout.split('\0')) {
    const f = chunk.replace(/^\n/, '');
    if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return { commits: spawnSync('git', ['rev-list', '--count', '--no-merges', `--max-count=${RECENT_COMMITS}`, 'HEAD'], { encoding: 'utf8' }).stdout.trim() * 1, counts };
}

function limitsText(l, lang) {
  const at = (s) => plural(s.files, 'file') + (l.flat ? '' : ` in ${plural(s.folders, 'folder')}`);
  const lines = [];
  if (l.over === null) lines.push('file sizes: not read (the files are not here)');
  else {
    lines.push(`files over ${l.maxFileLines} lines of code (blank lines and comments left out): ${l.over}; largest:`);
    for (const f of l.largest) lines.push(`  ${f.file}: ${f.lines} lines${l.commits ? `, changed in ${f.changes} of the last ${l.commits} commits` : ''}`);
    const busy = l.overLimit.filter((f) => f.changes > 0).sort((a, b) => b.changes - a.changes).slice(0, 3);
    if (busy.length > 0) lines.push(`changed most often among them: ${busy.map((f) => `${f.file} (${f.changes} of the last ${l.commits} commits)`).join(', ')}`);
    if (l.shallow) lines.push('how often each file changed: not counted in a shallow clone (git fetch --unshallow)');
  }
  if (l.functions) {
    lines.push(`functions over ${l.functions.maxFunctionLines} lines of code: ${l.functions.over}${l.functions.over > 0 ? '; largest:' : ''}`);
    for (const f of l.functions.largest) lines.push(`  ${f.file}:${f.line} ${f.name}: ${f.lines}`);
  } else if (l.over !== null) lines.push('function sizes: not read (typescript is not installed here, or this version cannot be used); without it, line counts can be off in JSX');
  for (const d of l.spread.databases) lines.push(`database package ${d.package}: imported by ${at(d)}`);
  lines.push(`files that ${lang.networkName}: ${at(l.spread.fetch)}; ${lang.envName}: ${at(l.spread.env)} (a text search, for information: not used for "also:")`);
  const long = l.functions?.over ? `${plural(l.functions.over, 'function')} over ${l.functions.maxFunctionLines} lines` : '';
  const why = [];
  if (l.suggest.includes('split')) why.push(`long files — ${l.over} over ${l.maxFileLines} lines${long ? ` (and ${long})` : ''}; splitting.md says which to split and how, starting with the ones changed most often`);
  if (l.suggest.includes('one rule')) {
    why.push(`database access — ${l.spread.databases.filter((d) => d.spread).map((d) => `${d.package} in ${l.flat ? plural(d.files, 'file') : plural(d.folders, 'folder')}`).join(', ')}; ${lang === JS ? '"One rule"' : '"Python"'} in SKILL.md can keep it in one place`);
  }
  let also;
  if (why.length > 0) also = `also: ${why.join('. Also: ')}`; // on top of any pick above
  else if (l.over === null) also = 'also: not measured — the files are not here, only a saved graph';
  // Long functions alone are a weak sign: in the trials about half were route lists or templates.
  else if (long) also = `also: nothing pressing; no long file or spread database package seen, but ${long}. Read them: one that does several jobs is worth splitting, a list of routes is not`;
  else also = 'also: nothing more; no long file seen and no database package spread around';
  return { lines, also };
}

/** SKILL.md Step 0 table, top to bottom; the first row that fits. */
function pick(m, ws) {
  const circles = m.fileCycles.all.count;
  const loops = m.folderLoops.length;
  if (ws) {
    return {
      pick: 'none',
      row: 'a monorepo with workspace packages',
      reason: `a monorepo with workspace packages (${ws}): none from this skill; use the package manager's strict mode plus Nx enforce-module-boundaries or eslint-plugin-boundaries`,
    };
  }
  if (m.unresolved.local.count > 0) {
    return {
      pick: 'undecided',
      row: 'not measured',
      reason: `${m.unresolved.local.count} local imports could not be resolved, so circles and loops may be missing; pass the tsconfig that holds the path aliases with --ts-config <file> (or fix the paths) and measure again`,
    };
  }
  if (m.files < FEW_FILES && circles === 0 && loops === 0) {
    return {
      pick: 'none',
      row: 'under about 50 files, no circular imports, no folder loops',
      reason: `under about 50 files (${m.files}), no circular imports, no folder loops: none, or one rule if there is one boundary worth naming`,
    };
  }
  // Folder counts for rows 7 and 8 are top-level folders, the unit the loops are measured in.
  const flat = m.flattest.share > 0.5;
  if (flat || m.topFolders < FEW_FOLDERS) {
    const why = flat
      ? `mostly one flat folder (${m.flattest.files} of ${m.files} code files directly in ${m.flattest.folder})`
      : `under about 5 top-level folders that hold code (${m.topFolders})`;
    const noted = loops > 0 ? ' (folder loop noted above)' : '';
    const row = 'mostly one flat folder, or under about 5 code folders';
    return circles > 0
      ? { pick: 'cycles', row, reason: `${why}, and ${circles} file-level circle(s)${noted}` }
      : { pick: 'none', row, reason: `${why}, and no file-level circle${noted}` };
  }
  if (loops > 0) {
    return {
      pick: 'layers',
      row: '5 or more code folders with a folder loop or upward imports',
      reason: `${m.topFolders} top-level code folders and ${loops} loop(s) between them: the full gate`,
    };
  }
  // No row fits: upward imports cannot be seen without a layer table.
  return {
    pick: 'undecided',
    row: 'no row fits',
    reason:
      `no row fits: ${m.topFolders} top-level code folders but no folder loop, and upward imports need a layer table; ` +
      (circles > 0
        ? `${circles} file-level circle(s), so install nothing heavier than cycles until the owner names layers`
        : 'no file circle either, so install nothing until the owner names upward imports to stop'),
  };
}

const HAND_CHECK =
  'Not judged here, check by hand: whether the real boundary is a process call (subprocess or HTTP) rather than an import (then: none); ' +
  'whether Python has layers worth naming; and whether there is one boundary that must hold (then: one rule).';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function text(r) {
  const lines = [];
  if (r.javascriptFailed) lines.push(`TypeScript/JavaScript: not measured: ${r.javascriptFailed.split('\n').join(' ')}`, '');
  for (const p of r.ignoredNothing) lines.push(`--ignore ${p} matched nothing: give the path from the repo root, such as src/generated`);
  if (r.python) lines.push('== TypeScript/JavaScript ==');
  lines.push(...partText(r, r));
  if (r.python) lines.push('', '== Python ==', ...(r.python.failed ? [`not measured: ${r.python.failed}`] : partText(r.python, r)));
  if (r.pythonOutside > 0) lines.push(`${plural(r.pythonOutside, 'Python file')} outside the given folders: not measured; add their folder to include them`);
  lines.push(HAND_CHECK);
  return `${lines.join('\n')}\n`;
}

/** The report for one language. */
function partText(r, whole) {
  const lines = [];
  const python = r.language === PYTHON.name;
  const pct = (x) => `${Math.round(x * 100)}%`;
  if (python) lines.push(`Python files: ${r.files}`);
  else lines.push(`TS/JS files: ${r.files}${r.workspaces ? `; workspace packages: yes (${r.workspaces})` : '; workspace packages: none'}; Python files: ${whole.pythonFiles}`);
  if (r.unparsed?.count > 0) lines.push(`files that could not be parsed by Python ${r.unparsed.version} (lines counted roughly, imports not read): ${r.unparsed.count}, e.g. ${r.unparsed.examples.join(', ')}`);
  lines.push(`test files left out: ${r.testFilesLeftOut}${r.testFilesLeftOut > 0 ? ' (the gate does not check them; --with-tests counts them)' : ''}`);
  if (r.skippedComponentFiles > 0) lines.push(`.vue/.svelte files not measured: ${r.skippedComponentFiles}`);
  lines.push(`local imports ${python ? 'whose file is not among those measured (left out, compiled, or made at build time)' : 'that could not be resolved'}: ${r.unresolved.local.count}${r.unresolved.packages > 0 ? ` (plus ${r.unresolved.packages} package subpath(s), left out)` : ''}`);
  for (const e of r.unresolved.local.examples) lines.push(`  ${e}`);
  lines.push(`folders that hold code: ${r.codeFolders} (${r.topFolders} top-level)`);
  for (const g of r.grouping) lines.push(`  ${g.folder} grouped by the folders under ${g.groupedBy} (all its code sits there)`);
  lines.push(`most-populated folder: ${r.flattest.folder}, ${r.flattest.files} of ${r.files} code files directly in it (${pct(r.flattest.share)})`);
  const circles = (label, c) => {
    lines.push(`file-level circular imports ${label}: ${c.count}`);
    for (const members of c.cycles.slice(0, 10)) lines.push(`  ${members.join(', ')}`);
    if (c.cycles.length > 10) lines.push(`  ... and ${c.cycles.length - 10} more`);
  };
  circles('(type-only imports included)', r.fileCycles.all);
  circles('(type-only imports left out)', r.fileCycles.withoutTypeOnly);
  if (python) lines.push(`loops between neighbours (files and folders side by side, at any level; type-only imports left out): ${r.folderLoops.length}`);
  else {
    lines.push(
      `loops between top-level folders: ${r.folderLoops.length} — a pre-table estimate, grouped by the first folder ` +
        'under each source folder; a gate with a layer table groups modules differently and will report different loops',
    );
  }
  for (const loop of r.folderLoops) {
    lines.push(`  loop of ${loop.folders.length}: ${loop.folders.join(', ')}`);
    const byWeight = [...loop.edges].sort((a, b) => b.imports - a.imports);
    for (const e of byWeight.slice(0, EDGES_SHOWN)) {
      lines.push(`    ${e.from} → ${e.to}: ${plural(e.imports, 'import')}, ${e.typeOnly} declared type-only`);
    }
    if (byWeight.length > EDGES_SHOWN) lines.push(`    ... and ${byWeight.length - EDGES_SHOWN} more edges (full list in --json)`);
  }
  lines.push('upward imports: not measured (they need a layer table; none is invented here)');
  const limits = limitsText(r.limits, python ? PYTHON : JS);
  lines.push(...limits.lines);
  lines.push('');
  lines.push(`pick: ${r.pick.pick} — ${r.pick.reason}`);
  lines.push(limits.also);
  return lines;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const hit = new Set();
  const ignored = (f) => {
    const p = opts.ignore.find((x) => f === x || f.startsWith(`${x}/`));
    if (p !== undefined) hit.add(p);
    return p !== undefined;
  };
  const allPython = filesUnder('.', PYTHON.code, ignored);
  const inside = allPython.filter((f) => rootOf(f, opts.folders) !== null);
  const hasJs = opts.from !== null || opts.folders.some((f) => filesUnder(f, CODE, ignored).some((x) => !JS.leaveOut.test(x)));
  const how = { withTests: opts.withTests, ignored };
  if (opts.tsConfig && !existsSync(opts.tsConfig)) throw new Fail(`--ts-config ${opts.tsConfig}: no such file`);
  const measureJs = () => {
    const json = opts.from ? parseGraph(readFrom(opts.from), opts.from) : cruise(opts.folders, opts.tsConfig);
    const ws = workspaces();
    const m = measureGraph(json, opts.folders, how);
    return { language: JS.name, ...m, workspaces: ws, pick: pick(m, ws) };
  };
  const attempt = (f) => {
    try {
      return f();
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      return { failed: e.message };
    }
  };
  // One language that cannot be measured does not take the other one down with it.
  const js = opts.from ? measureJs() : hasJs || inside.length === 0 ? attempt(measureJs) : null;
  const py = inside.length > 0 ? attempt(() => measurePython(inside, opts.folders, how)) : null;
  const jsStands = js && !js.failed;
  if (!jsStands && (!py || py.failed)) throw new Fail([js?.failed, py?.failed].filter(Boolean).join('\n'));
  const part = jsStands ? js : py;
  const python = jsStands ? py : null;
  const report = {
    sourceFolders: opts.folders,
    ignoredNothing: opts.ignore.filter((p) => !hit.has(p)),
    ...part,
    pythonFiles: allPython.length,
    pythonOutside: allPython.length - inside.length,
    python,
    ...(js?.failed ? { javascriptFailed: js.failed } : {}),
    handCheck: HAND_CHECK,
  };
  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : text(report));
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`measure: ${e instanceof Fail ? e.message : `could not measure: ${e?.stack ?? e}`}`);
  process.exit(2);
}
