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
import { createHash } from 'node:crypto';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const COMPONENT = /\.(?:vue|svelte)$/;
// Test files, left out by default: the gate does not check them either.
const TEST = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:^|\/)(?:__tests__|__mocks__)\//;
const PY_TEST = /(?:^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py$|(?:^|\/)tests?\//;
// This gate's own broken examples, where layers.md has its tests copied: not the repo's code.
const GATE_FIXTURES = /(?:^|\/)tests\/arch\/fixtures(?:\/|$)/;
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
// From what size a copied function counts, in tokens (JS/TS) or syntax nodes (Python); a smaller one
// only when there are many of it. Set by reading the results on four repos.
const COPY_SIZE = 18;
const SMALL_COPY = { size: 12, places: 4 };
const RECENT_COMMITS = 100; // what is being worked on now: the first number
const MORE_COMMITS = 500; // the longer view behind it
const SPREAD_FILES = 3; // on a flat repo: a database package in this many files is spread (judgment)
const EDGES_SHOWN = 12; // per folder loop in the text report; --json has all
// Reached without an import: a framework or a config loads these by name. Only used to not call them unused.
const STARTED_BY_NAME = new RegExp(
  [
    String.raw`(?:^|\/)app\/(?:.*\/)?(?:page|layout|route|loading|error|global-error|not-found|template|default|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.[jt]sx?$`,
    String.raw`(?:^|\/)(?:pages|routes|migrations|commands|management|templatetags)\/`,
    String.raw`(?:^|\/)(?:middleware|instrumentation|proxy)\.[jt]s$`,
    String.raw`\.(?:config|stories|entity|model|subscriber|migration|seed|command|job|task|worker|handler|plugin)\.[cm]?[jt]sx?$`,
    String.raw`(?:^|\/)(?:__init__|__main__|conftest|setup|manage|wsgi|asgi|models|signals|tasks|admin|apps|urls|settings|celery)\.py$`,
  ].join('|'),
);
// Helpers for tests, by folder or by name: not the app's code, so neither unused nor a user of it.
const TEST_HELPER = /(?:^|\/)(?:tests?|testing|test-utils?|test-helpers?|e2e|cypress|(?:__)?(?:fixtures?|mocks?)(?:__)?)\/|(?:^|[/._-])(?:fakes?|mocks?|stubs?|fixtures?)(?:[._-][^/]*)?$/i;
const SKIP_DIRS = new Set(['node_modules', 'site-packages', 'venv', '__pycache__', 'dist', 'build']);
// A valid npm package name (validate-npm-package-name), for telling a package subpath from an alias.
const NPM_NAME = /^(?:@[a-z0-9-*~][a-z0-9-*._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

const USAGE =
  'Usage: node measure.mjs [--json] [--with-tests] [--ignore <path>]... [--ts-config <file>] [--functions] [--from graph.json] <source folders...>\n' +
  '  Run from the repo root; source folders are relative to it (e.g. src, or app lib components).\n' +
  '  --ts-config <file>  the tsconfig that holds the path aliases (default: tsconfig.json when present)\n' +
  '  --with-tests        count test files too (left out by default, like the gate)\n' +
  '  --ignore <path>     leave a folder or file out (fixtures, generated or vendored code); repeatable\n' +
  '  --functions         only list every named function with its arguments (duplicates.md, section 2)\n' +
  '  --from <file>       read a saved `depcruise --output-type json` result instead of cruising';

class Fail extends Error {}

// ---- input ----

function parseArgs(argv) {
  const out = { json: false, from: null, tsConfig: null, withTests: false, functions: false, sizes: false, help: false, ignore: [], folders: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--json') out.json = true;
    else if (a === '--with-tests') out.withTests = true;
    else if (a === '--functions') out.functions = true;
    else if (a === '--sizes') out.sizes = true; // for trend.mjs: every file and function in --json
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

/** A test for "git ignores this file"; a tracked file never is. Nothing is, outside a git repo. */
function gitIgnore() {
  // Asked for as a list: `git check-ignore` gives up altogether on one path in a submodule.
  const r = spawnSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const listed = new Set(r.status === 0 ? r.stdout.split('\0').filter(Boolean) : []); // folders end in /
  return (file) => {
    if (listed.has(file)) return true;
    for (let at = file.indexOf('/'); at !== -1; at = file.indexOf('/', at + 1)) if (listed.has(file.slice(0, at + 1))) return true;
    return false;
  };
}

/** A workspace of any kind, the ones this script has no pick for included. */
const anyWorkspace = () =>
  Boolean(workspaces()) || ['lerna.json', 'nx.json'].some((f) => existsSync(f)) || (existsSync('pyproject.toml') && /^\[tool\.uv\.workspace\]/m.test(readFileSync('pyproject.toml', 'utf8')));

/** Folders with a package of their own, when no workspace ties them together. */
function packageFolders(files) {
  const named = files.filter((f) => {
    if (/(?:^|\/)(?:docs?|examples?|samples?|demos?|templates?|fixtures?|tests?)\//.test(f)) return false;
    if (f.endsWith('.toml')) return true;
    try {
      return Boolean(JSON.parse(readFileSync(f, 'utf8')).name); // without a name it only marks a folder as ESM, for example
    } catch {
      return false;
    }
  });
  return [...new Set(named.map((f) => path.posix.dirname(f)))].sort();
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

const isTypeOnly = (d) => (d.dependencyTypes ?? []).includes('type-only');
/** Loaded when the line runs, not when the file loads: `import()`, or a Python import inside a function. */
const isLazy = (d) => d.dynamic === true || (d.dependencyTypes ?? []).includes('dynamic-import');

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
      const how = m.dependencies.filter((d) => d.resolved === to);
      const typeOnly = how.every(isTypeOnly);
      const lazy = !typeOnly && how.every((d) => isTypeOnly(d) || isLazy(d));
      const level = a.slice(0, n).join('/');
      const [from, dest] = [a, b].map((x) => x.slice(0, n + 1).join('/'));
      if (!levels.has(level)) levels.set(level, new Map());
      const edges = levels.get(level);
      const k = `${from}\0${dest}`;
      if (!edges.has(k)) edges.set(k, { from, to: dest, imports: 0, typeOnly: 0, lazy: 0 });
      edges.get(k).imports++;
      if (typeOnly) edges.get(k).typeOnly++;
      if (lazy) edges.get(k).lazy++;
    }
  }
  const out = [];
  for (const [, map] of [...levels].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const edges = [...map.values()].filter((e) => e.imports > e.typeOnly);
    const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
    for (const members of components(nodes, adjacencyOf(edges.map((e) => [e.from, e.to])))) {
      const inLoop = new Set(members);
      const own = edges.filter((e) => inLoop.has(e.from) && inLoop.has(e.to));
      const atLoad = own.filter((e) => e.imports > e.typeOnly + e.lazy).map((e) => [e.from, e.to]);
      out.push({ folders: members, edges: own, ...(components(members, adjacencyOf(atLoad)).length === 0 ? { lazyOnly: true } : {}) });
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
  const atLoad = m.folderLoops.filter((l) => !l.lazyOnly);
  const loops = atLoad.length;
  const circles = m.fileCycles.atLoad.count;
  const seen = atLoad.filter((l) => linterSees(l.folders)).length;
  if (seen > 0) {
    return { pick: 'import-linter', row: 'Python with a loop', reason: `${plural(seen, 'loop')} between neighbours in a package: break ${seen === 1 ? 'it' : 'them'} first (cleanup.md); "Python: import-linter" in SKILL.md can keep them out after that` };
  }
  if (loops > 0) {
    return { pick: 'none', row: 'Python without a loop a tool can guard', reason: `${plural(loops, 'loop')} to break with cleanup.md, but import-linter would not see ${loops === 1 ? 'it' : 'them'}: it checks one package at a time and skips folders without an __init__.py` };
  }
  if (unparsed.count > 0) {
    return { pick: 'undecided', row: 'not measured', reason: `no loop seen, but the imports of ${plural(unparsed.count, 'file')} could not be read, so one may be missing` };
  }
  if (m.folderLoops.length > 0) {
    return { pick: 'none', row: 'Python without a loop', reason: `the only ${m.folderLoops.length === 1 ? 'loop is' : 'loops are'} closed by an import inside a function. That is usually harmless: it breaks only if something calls the function while the files are still loading. Leave it, or move that one function (cleanup.md). import-linter would count it` };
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

function measureGraph(json, folders, { withTests = false, ignored = () => false, gitIgnored = () => false, tsConfig = null, lang = JS, read = null, withSizes = false } = {}) {
  const byRoot = new Map(); // source folder -> code files
  let testFilesLeftOut = 0;
  let skippedComponentFiles = 0;
  let gateFixturesLeftOut = 0;
  let gitIgnoredLeftOut = 0;
  for (const m of json.modules) {
    if (m.coreModule || typeof m.source !== 'string') continue;
    if (m.source.split('/').includes('node_modules')) continue;
    const root = rootOf(m.source, folders);
    if (ignored(m.source)) {
      if (root !== null && lang.code.test(m.source) && GATE_FIXTURES.test(m.source)) gateFixturesLeftOut++;
      continue;
    }
    if (root === null) continue;
    if (COMPONENT.test(m.source)) {
      skippedComponentFiles++;
      continue;
    }
    if (!lang.code.test(m.source) || lang.leaveOut.test(m.source)) continue;
    if (gitIgnored(m.source)) {
      gitIgnoredLeftOut++;
      continue;
    }
    if (!withTests && lang.test.test(m.source)) {
      testFilesLeftOut++;
      continue;
    }
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(m.source);
  }
  if (byRoot.size === 0) {
    throw new Fail(`no ${lang === JS ? 'TS/JS file was cruised' : 'Python file to measure'} inside ${folders.join(', ')}: ${lang === JS ? 'not a TS/JS repo, or ' : 'only tests or generated files, or '}the wrong folders${gitIgnoredLeftOut > 0 ? ` (${plural(gitIgnoredLeftOut, 'git-ignored file')} left out)` : ''}`);
  }
  const roots = groupingRoots(byRoot);
  const code = new Map(); // file -> top-level folder
  for (const [root, list] of byRoot) for (const f of list) code.set(f, folderOf(f, roots.get(root)));

  // One entry per file pair; a pair is type-only only when every import behind it is.
  // `hard`: at least one import that runs when the file loads. `types`: at least one type-only import.
  const pairs = new Map(); // `${from}\0${to}` -> { from, to, typeOnly, hard, types }
  const unresolvedLocal = [];
  const nowhere = [];
  const exists = finder(code, folders, tsConfig);
  let unresolvedPackages = 0;
  for (const m of json.modules) {
    if (!code.has(m.source)) continue;
    for (const d of m.dependencies ?? []) {
      if (d.coreModule) continue;
      if (d.couldNotResolve) {
        const spec = d.module ?? d.resolved ?? '';
        if (!d.local && !exists(m.source, spec)) nowhere.push(`${m.source} -> ${spec}`);
        else if (d.local || isLocalSpecifier(spec, folders)) unresolvedLocal.push(`${m.source} -> ${spec}`);
        else unresolvedPackages++;
        continue;
      }
      if (!code.has(d.resolved) || d.resolved === m.source) continue;
      const typeOnly = isTypeOnly(d);
      const k = `${m.source}\u0000${d.resolved}`;
      if (!pairs.has(k)) pairs.set(k, { from: m.source, to: d.resolved, typeOnly: true, hard: false, types: false });
      const cur = pairs.get(k);
      cur.typeOnly &&= typeOnly;
      cur.types ||= typeOnly;
      cur.hard ||= !typeOnly && !isLazy(d);
    }
  }
  unresolvedLocal.sort();
  nowhere.sort();
  const files = [...code.keys()].sort();
  const all = [...pairs.values()];
  const ts = lang === JS && all.some((p) => !p.hard && !p.typeOnly) ? loadTypescript() : null;
  const waits = new Map();
  const waitsAtTop = (f) => {
    if (!waits.has(f)) waits.set(f, awaitsAnImport(ts, f));
    return waits.get(f);
  };
  if (lang === JS) for (const p of all) if (!p.hard && !p.typeOnly && waitsAtTop(p.from)) p.hard = true;
  const cyclesAll = components(files, adjacencyOf(all.map((p) => [p.from, p.to])));
  const circlesOf = (keep) => components(files, adjacencyOf(all.filter(keep).map((p) => [p.from, p.to])));
  const cyclesRuntime = circlesOf((p) => !p.typeOnly);
  const cyclesAtLoad = circlesOf((p) => p.hard);
  const cyclesNotLazy = circlesOf((p) => p.hard || p.types);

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
    else if (!p.hard && !p.types) e.lazy = (e.lazy ?? 0) + 1;
  }
  const edgeList = [...folderEdges.values()].sort((x, y) => (`${x.from}\0${x.to}` < `${y.from}\0${y.to}` ? -1 : 1));
  const topFolders = [...new Set(code.values())].sort();
  const folderLoops = components(topFolders, adjacencyOf(edgeList.map((e) => [e.from, e.to]))).map((members) => {
    const inLoop = new Set(members);
    const edges = edgeList.filter((e) => inLoop.has(e.from) && inLoop.has(e.to));
    // The files directly in a source folder count as one folder. When a loop falls apart without
    // them, and all the rest of it lies below them, the grouping made it: helpers at the top that
    // everything uses, and a main file that uses everything.
    const root = members.find((f) => [...roots.values()].includes(f) && members.every((x) => x === f || f === '.' || x.startsWith(`${f}/`)));
    const firm = edges.filter((e) => e.imports > (e.lazy ?? 0));
    const lazyOnly = components(members, adjacencyOf(firm.map((e) => [e.from, e.to]))).length === 0;
    const rest = root === undefined ? [] : firm.filter((e) => e.from !== root && e.to !== root).map((e) => [e.from, e.to]);
    // With one file up there nothing was grouped, and the loop is what it looks like.
    const throughRoot = root !== undefined && perDir.get(root) > 1 && components(members, adjacencyOf(rest)).length === 0;
    return { folders: members, edges, ...(lazyOnly ? { lazyOnly } : throughRoot ? { throughRoot: { folder: root, files: perDir.get(root) } } : {}) };
  });

  const sizes = new Map();
  const { copied, ...limits } = measureLimits(json, files, flattest.share > 0.5, lang, read, sizes, withSizes);
  const alone = onlyTests(json, files, lang, (f) => ignored(f) || gitIgnored(f));
  const found = alone.files.map((x) => ({ file: x.file, lines: sizes.get(x.file) ?? 0, namedIn: x.namedIn }));
  const unused = found.filter((x) => !x.namedIn).map(({ file, lines }) => ({ file, lines }));
  return {
    files: files.length,
    limits,
    duplicates: copied && countCopies(copied),
    onlyTests: { files: unused.length, lines: unused.reduce((n, f) => n + f.lines, 0), list: unused, named: found.filter((x) => x.namedIn), ...(alone.skipped > 0 ? { notJudged: alone.skipped } : {}), ...(alone.searched ? {} : { searched: false }) },
    gitIgnoredLeftOut,
    testFilesLeftOut,
    gateFixturesLeftOut,
    skippedComponentFiles,
    unresolved: { local: { count: unresolvedLocal.length, examples: unresolvedLocal.slice(0, 5) }, nowhere: { count: nowhere.length, examples: nowhere.slice(0, 5) }, packages: unresolvedPackages },
    codeFolders: perDir.size,
    flattest,
    grouping: [...roots].filter(([r, g]) => r !== g).map(([folder, groupedBy]) => ({ folder, groupedBy })),
    topFolders: topFolders.length,
    fileCycles: {
      all: { count: cyclesAll.length, cycles: cyclesAll },
      withoutTypeOnly: { count: cyclesRuntime.length, cycles: cyclesRuntime },
      atLoad: { count: cyclesAtLoad.length, cycles: cyclesAtLoad },
      withoutLazy: { count: cyclesNotLazy.length, cycles: cyclesNotLazy },
    },
    folderLoops,
  };
}

/**
 * Does the file wait for an import() while it loads, outside any function? Without TypeScript only
 * the plain form is seen: one line that starts at the margin.
 */
function awaitsAnImport(ts, file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return false; // a saved graph of files that are not here
  }
  if (!/\bawait\b/.test(text)) return false;
  if (!ts) return text.split('\n').some((l) => /^\S.*\bawait\s+import\(|^await\s+import\(/.test(l) && !/=>|\bfunction\b/.test(l.slice(0, l.indexOf('await'))));
  const visit = (n, waiting) => {
    if (ts.isFunctionLike(n)) return false;
    if (waiting && n.kind === ts.SyntaxKind.ImportKeyword && n.parent.kind === ts.SyntaxKind.CallExpression) return true;
    const now = waiting || n.kind === ts.SyntaxKind.AwaitExpression;
    return ts.forEachChild(n, (c) => visit(c, now) || undefined) ?? false;
  };
  return visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.(?:tsx|jsx|[cm]?js)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS), false);
}

/**
 * Could an import that did not resolve be a file that matters here? A relative or absolute path
 * says exactly where the file should be. When nothing is there (a URL the browser asks for, say),
 * it cannot be part of a circle. An alias can point anywhere, so for those the answer is yes.
 */
function finder(code, folders, tsConfig) {
  // Compared without case: a wrong one works on a Mac and fails here.
  const bare = (f) => f.replace(/\.[^./]+$/, '');
  const stems = new Set([...code.keys()].flatMap((f) => [f, bare(f)].map((x) => x.toLowerCase())));
  const configs = [tsConfig, ...readdirSync('.').filter((f) => /^[tj]sconfig.*\.json$/.test(f))].filter(Boolean);
  const loose = configs.some((f) => bendsRelativePaths(f));
  const there = (path_) => {
    const p = path_.toLowerCase();
    if (stems.has(p) || stems.has(bare(p)) || stems.has(`${p}/index`)) return true;
    if (existsSync(path_)) return true;
    try {
      const name = path.posix.basename(p);
      return readdirSync(path.posix.dirname(path_)).some((n) => [name, bare(name)].includes(bare(n.toLowerCase())) || n.toLowerCase() === name);
    } catch {
      return false;
    }
  };
  return (source, spec) => {
    // A path that starts with /@ or /~ is an alias by custom, not a place.
    if (loose || !/^(?:\.{0,2}\/|\.{1,2}$)/.test(spec) || /^\/[@~]/.test(spec)) return true;
    const p = spec.replace(/[?#].*$/, '');
    if (p.startsWith('/')) return ['.', ...folders].some((f) => there(path.posix.join(f, p)));
    return there(path.posix.join(path.posix.dirname(source), p));
  };
}

/** Does this tsconfig, or one it extends, let a relative or absolute path point somewhere else? */
function bendsRelativePaths(file, seen = new Set()) {
  if (seen.has(file)) return false;
  seen.add(file);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  text = text.replace(/"(?:\\.|[^"\\])*"|\/\/.*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ' ')); // comments out, strings kept
  if (/"rootDirs"/.test(text) || /"[./][^"]*\*"\s*:\s*\[/.test(text)) return true; // rootDirs, or a "paths" key such as "/x/*"
  const parents = [...(text.match(/"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")/)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return parents.some((x) => {
    const at = x.startsWith('.') ? path.join(path.dirname(file), x) : path.join('node_modules', x);
    return [at, `${at}.json`, path.join(at, 'tsconfig.json')].some((f) => bendsRelativePaths(f, seen));
  });
}

/** Files that only tests import, with everything only those use. A file nobody imports is a start, not unused. */
function onlyTests(json, files, lang, ignored) {
  const importers = new Map(files.map((f) => [f, new Set()]));
  const uses = new Map();
  const helpers = new Set();
  const usedBy = new Map(); // helper -> importers
  for (const m of json.modules) {
    if (m.source.split('/').includes('node_modules') || ignored(m.source)) continue;
    if (!lang.test.test(m.source) && TEST_HELPER.test(m.source)) helpers.add(m.source);
    for (const d of m.dependencies ?? []) {
      if (d.resolved === m.source) continue;
      if (!usedBy.has(d.resolved)) usedBy.set(d.resolved, new Set());
      usedBy.get(d.resolved).add(m.source);
      if (!importers.has(d.resolved)) continue;
      importers.get(d.resolved).add(m.source);
      if (!uses.has(m.source)) uses.set(m.source, new Set());
      uses.get(m.source).add(d.resolved);
    }
  }
  // A folder called fixtures, or a file called stub, is only a test's when no app code imports it.
  const isTest = (f) => lang.test.test(f) || helpers.has(f);
  for (let before = -1; before !== helpers.size; ) {
    before = helpers.size;
    for (const h of [...helpers]) if ([...(usedBy.get(h) ?? [])].some((i) => !isTest(i))) helpers.delete(h);
  }
  const read = (f) => {
    try {
      return readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  const [pkg, pyproject] = ['package.json', 'pyproject.toml'].map(read);
  const manifest = `${pkg}\n${pyproject}`;
  const mentions = (name) => {
    for (let at = manifest.indexOf(name); at !== -1; at = manifest.indexOf(name, at + 1)) if (!/[\w/-]/.test(manifest[at + name.length] ?? '')) return true;
    return false;
  };
  const byPlace = []; // [start of the path, ending or '']
  if (/"expo(?:-router)?"/.test(pkg)) byPlace.push(['app/', ''], ['src/app/', '']);
  if (/"(?:nuxt|nitro|nitropack)"/.test(pkg)) for (const top of ['', 'src/', 'app/']) for (const d of ['server/api/', 'server/routes/', 'server/middleware/', 'server/plugins/', 'composables/', 'plugins/', 'middleware/', 'utils/']) byPlace.push([top + d, '']);
  byPlace.push(['api/', ''], ['functions/', ''], ['netlify/functions/', '']); // serverless functions, at the top only
  const byPath = new Set();
  let looked = false;
  /** Places the code builds a path to: a dynamic import with a variable in it, new URL('./worker.ts', ...), pkgutil in a package. */
  const lookForPaths = () => {
    looked = true;
    for (const f of files) {
      const text = read(f);
      if (lang === PYTHON) {
        if (/\biter_modules\(|\bwalk_packages\(|\bimport_module\((?!\s*["'][^"'{]*["']\s*[,)])/.test(text)) byPlace.push([path.posix.dirname(f) === '.' ? '' : `${path.posix.dirname(f)}/`, '']);
        continue;
      }
      for (const [, spec] of text.matchAll(/(?:\bimport|\brequire|\bnew URL|\bglob|\bresolve)\(\s*[`'"](\.{1,2}\/[^`'"\n]*)/g)) {
        const at = path.posix.join(path.posix.dirname(f), spec.replace(/[$*{].*$/, ''));
        const ending = spec.match(/[}*](\.\w+)$/)?.[1] ?? '';
        if (/[$*{]/.test(spec)) byPlace.push([spec.replace(/[$*{].*$/, '').endsWith('/') ? `${at.replace(/\/$/, '')}/` : at, ending]);
        else byPath.add(at.replace(/\.[^./]+$/, ''));
      }
    }
  };
  const started = (f) => {
    if (STARTED_BY_NAME.test(f)) return true;
    if (!looked) lookForPaths();
    const stem = f.replace(/\.[^./]+$/, '');
    if (byPath.has(stem) || byPlace.some(([p, ending]) => f.startsWith(p) && (!ending || f.endsWith(ending) || (/^\.[cm]?jsx?$/.test(ending) && /\.[cm]?[jt]sx?$/.test(f))))) return true;
    if (mentions(stem) || mentions(stem.split('/').join('.'))) return true;
    // Published from a build folder: "main": "dist/index.js" is src/index.ts.
    if (lang === JS && stem.includes('/') && mentions(stem.slice(stem.indexOf('/')))) return true;
    return /^#!|^if __name__ ==/m.test(read(f));
  };
  const dead = new Set(files.filter((f) => !isTest(f) && importers.get(f).size > 0));
  // Only tests import it, but something else may well start it. __init__.py is part of every package.
  const skipped = [...dead].filter((f) => !f.endsWith('__init__.py') && [...importers.get(f)].every(isTest) && started(f)).length;
  const inUse = [...dead].filter((f) => started(f) || [...importers.get(f)].some((i) => !isTest(i) && !dead.has(i)));
  while (inUse.length > 0) {
    const f = inUse.pop();
    if (!dead.delete(f)) continue;
    inUse.push(...(uses.get(f) ?? []));
  }
  // What is left and hangs off a test; two files that only import each other prove nothing.
  const out = new Set();
  const todo = [...dead].filter((f) => [...importers.get(f)].some(isTest));
  while (todo.length > 0) {
    const f = todo.pop();
    if (out.has(f) || !dead.has(f)) continue;
    out.add(f);
    todo.push(...(uses.get(f) ?? []));
  }
  const places = namedElsewhere([...out], (f) => out.has(f) || isTest(f));
  const namedIn = (f) => places?.get(f);
  const named = new Map([...out].map((f) => [f, namedIn(f)]).filter(([, where]) => where));
  // What a file that is probably used needs is used as well.
  const kept = new Set();
  const next = [...named.keys()].flatMap((f) => [...(uses.get(f) ?? [])]);
  while (next.length > 0) {
    const f = next.pop();
    if (kept.has(f)) continue;
    kept.add(f);
    next.push(...(uses.get(f) ?? []));
  }
  return { searched: places !== null, skipped, files: [...out].filter((f) => named.has(f) || !kept.has(f)).sort().map((file) => ({ file, namedIn: named.get(file) })) };
}

/**
 * file -> another file of the repo that names it: a folder that was not measured, a shell script,
 * the docs. Looks from the top of the repo; null outside git.
 */
function namedElsewhere(files, skip) {
  const top = spawnSync('git', ['rev-parse', '--show-cdup', '--show-prefix'], { encoding: 'utf8' });
  if (top.status !== 0) return null;
  const [up, prefix] = top.stdout.split('\n');
  const out = new Map();
  if (files.length === 0) return out;
  const names = new Map(); // name -> files called that
  for (const f of files) {
    const parts = f.replace(/\.[^./]+$/, '').split('/');
    const name = parts.at(-1) === 'index' && parts.length > 1 ? parts.at(-2) : parts.at(-1);
    names.set(name, [...(names.get(name) ?? []), f]);
  }
  const cwd = up || '.';
  const r = spawnSync('git', ['grep', '-lzIF', '-f', '-'], { cwd, encoding: 'utf8', input: `${[...names.keys()].join('\n')}\n`, maxBuffer: 1 << 28 });
  const odd = [...names.keys()].filter((n) => !/^[\w-]+$/.test(n));
  for (const g of r.stdout.split('\0')) {
    const own = g.startsWith(prefix) ? g.slice(prefix.length) : `/${g}`;
    if (!g || skip(own) || /(?:^|\/)CHANGELOG/i.test(g) || (JS.test.test(g) || PY_TEST.test(g))) continue;
    let text;
    try {
      text = readFileSync(path.join(cwd, g), 'utf8');
    } catch {
      continue;
    }
    const found = new Set([...text.matchAll(/(?<=[/."'`])[\w-]+/g)].map((m) => m[0]).filter((w) => names.has(w)));
    for (const n of odd) if (text.includes(n)) found.add(n);
    for (const n of found) for (const f of names.get(n)) if (!out.has(f)) out.set(f, g);
  }
  return out;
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
  // The repo's own, or else one next to this script: a plain JavaScript repo has none.
  for (const from of [path.resolve('package.json'), fileURLToPath(import.meta.url)]) {
    try {
      const ts = createRequire(from)('typescript');
      if (typeof ts.createSourceFile === 'function') return ts;
    } catch {
      // try the next
    }
  }
  return null;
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
      found.push({ name: functionName(ts, n, sf), node: n, from: lineOf(n.getStart(sf)), to: lineOf(n.getEnd()) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const code = codeLines(text, literals.sort((a, b) => a[0] - b[0]));
  const shape = shapes(ts, sf);
  const listed = new Set(sf.statements.filter((n) => ts.isExportDeclaration(n) && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)).flatMap((n) => n.exportClause.elements.map((e) => (e.propertyName ?? e.name).text)));
  for (const n of sf.statements) if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression)) listed.add(n.expression.text);
  const isExported = (n, name) => {
    const p = n.parent;
    if (ts.isExportAssignment(p) || n.modifiers?.some((m) => m.kind === K.ExportKeyword)) return true;
    if (ts.isBinaryExpression(p)) return /^(?:module\.)?exports\b/.test(p.left.getText(sf));
    const statement = ts.isVariableDeclaration(p) ? p.parent.parent : n;
    if (statement.parent !== sf) return false;
    return listed.has(name) || inExports.has(name) || !!statement.modifiers?.some((m) => m.kind === K.ExportKeyword);
  };
  const inExports = new Set(); // module.exports = { a, b: c }
  for (const n of sf.statements) {
    const e = ts.isExpressionStatement(n) && ts.isBinaryExpression(n.expression) ? n.expression : null;
    if (!e || !/^(?:module\.)?exports\b/.test(e.left.getText(sf))) continue;
    if (ts.isIdentifier(e.right)) inExports.add(e.right.text);
    if (ts.isObjectLiteralExpression(e.right)) for (const x of e.right.properties) if (ts.isShorthandPropertyAssignment(x)) inExports.add(x.name.text);
      else if (ts.isPropertyAssignment(x) && ts.isIdentifier(x.initializer)) inExports.add(x.initializer.text);
  }
  const functions = found.map(({ name, node, from, to }) => {
    let lines = 0;
    for (let l = from; l <= to; l++) if (code.has(l) && !inText.has(l)) lines++;
    const args = name === 'unnamed' ? null : node.parameters.map((p) => `${p.dotDotDotToken ? '...' : ''}${p.name.getText(sf).replace(/\s+/g, ' ')}`);
    return { file, line: from + 1, name, lines, span: [node.getStart(sf), node.getEnd()], args, exported: isExported(node, name), ...(args && name !== 'constructor' ? shape(node) : {}) };
  });
  return { code, functions };
}

/**
 * What a function does, as text that is the same for a copy of it: no comments, formatting or type
 * annotations, and its own variables numbered instead of named. A name from outside stays, so two
 * functions that call different helpers, or read different tables, are not copies.
 */
function shapes(ts, sf) {
  const K = ts.SyntaxKind;
  const tokens = []; // the whole file once; each function takes its stretch
  const declared = new Map(); // name -> where it is declared, and the stretch it holds in
  const put = (at, text, name = null, of = null) => tokens.push({ at, text, name, of });
  const isBlock = (n) => ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseBlock(n) || ts.isForStatement(n) || ts.isForInStatement(n) || ts.isForOfStatement(n) || ts.isCatchClause(n) || ts.isModuleBlock(n);
  /** The node a declared name holds in, or null when `id` does not declare a variable. */
  const scopeOf = (id) => {
    let d = id.parent;
    if (d.name !== id) return null;
    if (ts.isFunctionExpression(d)) return d;
    const hoisted = ts.isFunctionDeclaration(d);
    while (ts.isBindingElement(d)) d = d.parent.parent;
    if (ts.isParameter(d)) return d.parent;
    if (!hoisted && !ts.isVariableDeclaration(d)) return null;
    const whole = !hoisted && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.BlockScoped) === 0;
    let n = d.parent;
    while (n && !ts.isFunctionLike(n) && !ts.isSourceFile(n) && (whole || !isBlock(n))) n = n.parent;
    return n;
  };
  const identifier = (n, at) => {
    const parent = n.parent;
    const scope = scopeOf(n);
    if (scope) {
      if (!declared.has(n.text)) declared.set(n.text, []);
      declared.get(n.text).push({ id: n, from: scope.getStart(sf), to: scope.getEnd() });
    }
    const both = ts.isShorthandPropertyAssignment(parent) || (ts.isBindingElement(parent) && parent.name === n && !parent.propertyName && !parent.dotDotDotToken && ts.isObjectBindingPattern(parent.parent));
    const tag = (ts.isJsxOpeningElement(parent) || ts.isJsxClosingElement(parent) || ts.isJsxSelfClosingElement(parent)) && /^[a-z]/.test(n.text);
    const fixed = (parent.name === n && !scope && !both) || parent.propertyName === n || tag || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent);
    if (fixed) put(at, n.text);
    else put(at, both ? `${n.text}:` : '', n.text);
  };
  const plain = (n) => ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n) || n.kind === K.ThisKeyword;
  const visit = (n) => {
    if (n.kind >= K.FirstJSDocNode && n.kind <= K.LastJSDocNode) return;
    if (ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression?.(n)) return visit(n.expression);
    if (ts.isParenthesizedExpression(n)) {
      let inner = n.expression; // (a as any).b is a.b
      while (ts.isAsExpression(inner) || ts.isNonNullExpression(inner) || ts.isTypeAssertionExpression(inner) || ts.isSatisfiesExpression?.(inner)) inner = inner.expression;
      // Not where the brackets mean something: (a?.b as any).c fails on a missing a, a?.b.c does not.
      let [called, part] = [n.parent, n]; // new (a.b() as any).C() is not new a.b().C()
      while ((ts.isPropertyAccessExpression(called) || ts.isElementAccessExpression(called) || ts.isNonNullExpression(called)) && called.expression === part) [called, part] = [called.parent, called];
      const needed = (inner.flags & ts.NodeFlags.OptionalChain) !== 0 || (ts.isNewExpression(called) && called.expression === part);
      if (inner !== n.expression && plain(inner) && !needed) return visit(inner);
    }
    const at = n.getStart(sf);
    if (ts.isIdentifier(n) && n.text !== '') return identifier(n, at);
    const children = n.getChildren(sf);
    if (children.length === 0) {
      if (n.kind === K.OmittedExpression) put(at, 'no item'); // a space, so no name can be equal to it
      else if (n.kind === K.JsxText) {
        // As JSX reads it: a line break and the blanks around it do not show, other blanks do.
        const shown = n.text.replace(/[ \t]*[\r\n][ \t\r\n]*/g, '\n').replace(/^\n|\n$/g, '').replace(/[ \t\n]+/g, ' ');
        if (shown !== '') put(n.pos, `text ${shown}`);
      } else if (n.kind === K.SemicolonToken) {
        if (ts.isForStatement(n.parent)) put(at, ';');
      } else if (n.kind === K.EmptyStatement) put(at, ';');
      else if (n.kind !== K.SyntaxList) put(at, n.kind === K.StringLiteral ? JSON.stringify(n.text) : n.getText(sf).replace(/\r\n/g, '\n'));
      return;
    }
    const typed = ts.isFunctionLike(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isPropertyDeclaration(n);
    const generic = ts.isFunctionLike(n) ? n.typeParameters : ts.isCallExpression(n) || ts.isNewExpression(n) ? n.typeArguments : undefined;
    const bare = ts.isArrowFunction(n) && !children.some((c) => c.kind === K.OpenParenToken); // x => y is (x) => y
    children.forEach((c, i) => {
      if (typed && n.type && (c === n.type || (c.kind === K.ColonToken && children[i + 1] === n.type))) return;
      if ((typed && c === n.exclamationToken) || (ts.isParameter(n) && c === n.questionToken)) return;
      if (generic && (c.pos === generic.pos || (c.kind === K.LessThanToken && children[i + 1]?.pos === generic.pos) || (c.kind === K.GreaterThanToken && children[i - 1]?.pos === generic.pos))) return;
      const list = bare && c.kind === K.SyntaxList && children[i + 1]?.kind === K.EqualsGreaterThanToken;
      if (list) put(c.getStart(sf), '(', null, n);
      visit(c);
      if (list) put(c.getEnd(), ')', null, n);
    });
    // Where a statement ends matters (`return; go()` is not `return go()`), how that is written does not.
    if (n.kind >= K.Block && n.kind <= K.LastStatement) put(n.getEnd(), ';');
  };
  visit(sf);
  const from = (pos) => {
    let [low, high] = [0, tokens.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tokens[mid].at < pos) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const between = (n) => tokens.slice(from(n.getStart(sf)), from(n.getEnd()));
  for (const list of declared.values()) {
    list.sort((a, b) => a.from - b.from || b.to - a.to);
    // Stretches lie inside each other or apart, so each needs only the next one around it.
    const open = [];
    for (const d of list) {
      while (open.length > 0 && open[open.length - 1].to <= d.from) open.pop();
      d.around = open[open.length - 1] ?? null;
      open.push(d);
    }
  }
  /** The declaration inside [start, end] that a name stands for at a place: the nearest one around it. */
  const meant = (name, at, start, end) => {
    const list = declared.get(name) ?? [];
    let [low, high] = [0, list.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid].from <= at) low = mid + 1;
      else high = mid;
    }
    for (let d = list[low - 1]; d && d.from >= start; d = d.around) if (at < d.to && d.to <= end) return d;
    return null;
  };
  const atTop = new Map(); // names that stand for an import, a class or an enum
  for (const n of sf.statements) {
    if (ts.isImportDeclaration(n) && n.importClause) {
      const spec = n.moduleSpecifier.text;
      const add = (id, what) => atTop.set(id.text, { spec, what });
      if (n.importClause.name) add(n.importClause.name, 'default');
      const named = n.importClause.namedBindings;
      if (named && ts.isNamespaceImport(named)) add(named.name, '*');
      else for (const e of named?.elements ?? []) add(e.name, (e.propertyName ?? e.name).text);
    } else if ((ts.isClassDeclaration(n) || ts.isEnumDeclaration(n)) && n.name) atTop.set(n.name.text, { node: n });
  }
  const origins = new Map();
  /** What a name from outside a function stands for: an import, or the text that defines it in this file. */
  const origin = (name, at) => {
    const d = meant(name, at, 0, Infinity);
    const known = atTop.get(name);
    if (!d && !known) return null; // a global
    const key = d ?? known;
    if (!origins.has(key)) {
      let node = d ? d.id.parent : known.node;
      const element = node && ts.isBindingElement(node) ? node : null;
      while (node && ts.isBindingElement(node)) node = node.parent.parent;
      const call = node?.initializer;
      const required = call && ts.isCallExpression(call) && call.expression.getText(sf) === 'require' && call.arguments[0] && ts.isStringLiteralLike(call.arguments[0]);
      const value = node && ts.isFunctionLike(node) ? node : node?.initializer && ts.isFunctionLike(node.initializer) ? node.initializer : null;
      if (known && !d && known.spec !== undefined) origins.set(key, known);
      else if (required) origins.set(key, { spec: call.arguments[0].text, what: element ? (element.propertyName ?? element.name).getText(sf) : '*' });
      else if (value?.body) origins.set(key, { text: shapeOf(value, false).shape });
      else {
        // Its value, not how it is declared: `export const A: T = 1` is `const A = 1`.
        const what = node.initializer ?? node;
        origins.set(key, { text: between(what).map((t) => `${t.text}${t.name ?? ''}`).filter((t) => t !== 'export').join(' ') });
      }
    }
    return origins.get(key);
  };
  const shapeOf = (f, deep = true) => {
    const [start, end] = [f.getStart(sf), f.getEnd()];
    const self = ts.isFunctionDeclaration(f) ? f.name?.text : ts.isVariableDeclaration(f.parent) ? f.parent.name.text : null; // it may call itself
    const home = ts.isClassLike(f.parent) ? f.parent.name?.text : null; // its own class is not a helper
    const numbers = new Map();
    const outside = {};
    const write = (list) =>
      list
        .filter((t, i) => !(t.text === ',' && /^[)\]}]$/.test(list[i + 1]?.text ?? ')')))
        .map(({ at, text, name }) => {
          if (name === null) return text;
          const d = meant(name, at, start, end);
          if (!d && name !== self) {
            const o = deep && name !== home ? origin(name, at) : null;
            if (o) outside[name] = o;
            return `${text}${name}`;
          }
          // Two declarations of one variable (`var x` twice, a function and its overloads) are one.
          const key = d ? `${d.from} ${d.to} ${name}` : 'self';
          if (!numbers.has(key)) numbers.set(key, numbers.size);
          return `${text}#${numbers.get(key)}`;
        });
    const params = f.parameters.map((p) => write(between(p).filter((t) => t.of !== f)).join(' '));
    const inside = between(f.body);
    const body = write(inside);
    const kinds = (f.modifiers ?? []).filter((m) => m.kind === K.AsyncKeyword || m.kind === K.StaticKeyword || m.kind === K.Decorator).map((m) => m.getText(sf));
    if (f.asteriskToken) kinds.push('*');
    if (ts.isGetAccessor(f) || ts.isSetAccessor(f)) kinds.push(ts.isGetAccessor(f) ? 'get' : 'set');
    // An arrow function takes `this` from where it stands.
    if (ts.isArrowFunction(f) && inside.some((t) => t.text === 'this' || t.name === 'arguments')) kinds.push('arrow');
    return { size: body.filter((t) => t !== ';').length, shape: [...kinds, ...params, '=>', ...body].join('\n'), outside };
  };
  return shapeOf;
}

/** The name of a function, as somebody reading the file would give it. */
function functionName(ts, n, sf) {
  if (n.name) return n.name.getText(sf);
  const p = n.parent;
  if (ts.isConstructorDeclaration(n)) return 'constructor';
  if (ts.isFunctionDeclaration(n) || ts.isExportAssignment(p)) return 'default';
  if (p.name && p.initializer === n) return p.name.getText(sf);
  const set = ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === n;
  return set && ts.isPropertyAccessExpression(p.left) ? p.left.name.text : 'unnamed';
}

/** Is function b inside function a of the same file? */
const holds = (a, b) => a !== b && a.span[0] <= b.span[0] && a.span[1] >= b.span[1];

/**
 * file -> its lines, and each function in it (the longest, where a name stands there twice). `does`
 * is the same for functions that do the same; `uses` are names from the top of the file.
 */
function everySize(sizes, functions) {
  const out = Object.fromEntries(sizes.map(({ file, lines }) => [file, { lines, functions: {} }]));
  for (const { file, name, lines, line, shape, outside } of functions) {
    if (name === 'unnamed') continue;
    const list = out[file].functions;
    const known = Object.hasOwn(list, name) ? list[name] : null;
    const does = shape ? createHash('sha256').update(shape).digest('hex').slice(0, 16) : null;
    list[name] = { ...(known && known.lines >= lines ? known : { lines, line, does, uses: Object.keys(outside ?? {}) }), ...(known ? { twice: true } : {}) };
  }
  return out;
}

/** file -> its import paths -> the file each leads to */
const importsOf = (json) => new Map(json.modules.map((m) => [m.source, new Map((m.dependencies ?? []).filter((d) => d.resolved && !d.couldNotResolve).map((d) => [d.module ?? d.resolved, d.resolved]))]));

const countCopies = (groups) => {
  const own = groups.filter((g) => !g.generated);
  return { functions: own.reduce((n, g) => n + g.places.length, 0), extraLines: own.reduce((n, g) => n + g.extraLines, 0), generated: groups.length - own.length, groups };
};

/**
 * A file some program writes: by its name, or by a note that says so in its first lines. Strict on
 * purpose, because copies in such a file are not shown.
 */
const isGenerated = (file, text) => {
  if (/\.(?:generated|gen)\.[^/]+$|(?:^|\/)(?:__)?generated(?:__)?\//i.test(file)) return true;
  const notes = text.split('\n', 6).map((l) => /^\s*(?:\/\/|\/?\*+|#)\s*(.*)/.exec(l)?.[1] ?? '');
  const says = notes.some((l) => /^@generated\b|^(?:this (?:file|code) (?:is|was) |code )?(?:auto(?:matically)?[- ]?)?generated (?:by|from|file)\b/i.test(l));
  return says || (notes.some((l) => /generated/i.test(l)) && notes.some((l) => /\bdo not (?:edit|modify|change)(?:\s*[.!*]|\s*$|\s+(?:this file|by hand|manually|directly))/i.test(l)));
};

/**
 * Functions that are copies of each other, the longest first. `imports`: file -> what each of its
 * import paths leads to. `generated`: files written by a program.
 */
function copies(functions, imports, generated) {
  const groups = new Map();
  for (const f of functions) {
    if (!f.shape || f.size < SMALL_COPY.size) continue;
    if (!groups.has(f.shape)) groups.set(f.shape, []);
    groups.get(f.shape).push(f);
  }
  const copied = [...groups.values()].filter((g) => g.length > 1 && (g[0].size >= COPY_SIZE || g.length >= SMALL_COPY.places));
  const all = copied.flat();
  // A function inside a copied one is a copy too; the outer one says it.
  const inner = (f) => all.some((g) => g.file === f.file && holds(g, f));
  const bare = (f) => f.replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '');
  const meaning = (f, name, g) => {
    const o = f.outside?.[name];
    if (!o) return '';
    if (o.spec === undefined) return o.text;
    const to = imports.get(f.file)?.get(o.spec) ?? (o.spec.startsWith('.') ? path.posix.join(path.posix.dirname(f.file), o.spec) : o.spec);
    const source = g.find((x) => x.file === to && x.file !== f.file); // one file takes it from the other
    if (source && o.what === name) return meaning(source, name, []);
    const plain = to.replace(/^node:/, '');
    return `import ${bare(plain)} ${isBuiltin(plain) && o.what === 'default' ? '*' : o.what}`;
  };
  return copied
    .filter((g) => !g.every(inner))
    .map((found) => {
      // A generated place does not count while two others are left.
      const byHand = found.filter((f) => !generated.has(f.file));
      const g = byHand.length > 1 ? byHand : found;
      g.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
      const names = [...new Set(g.flatMap((f) => Object.keys(f.outside ?? {})))].sort();
      const differs = names.filter((n) => new Set(g.map((f) => meaning(f, n, g))).size > 1);
      const places = g.map(({ file, line, name, lines, exported }) => {
        const others = [...new Set(g.map((o) => o.file))].filter((o) => o !== file && [...(imports.get(file)?.values() ?? [])].includes(o));
        return { file, line, name, lines, ...(exported === undefined ? {} : { exported }), ...(others.length > 0 ? { imports: others } : {}) };
      });
      return {
        size: g[0].size,
        lines: g[0].lines,
        extraLines: places.slice(1).reduce((n, p) => n + p.lines, 0),
        ...(differs.length > 0 ? { differs } : {}),
        ...(g.some((f) => generated.has(f.file)) ? { generated: true } : {}),
        places,
      };
    })
    .sort((a, b) => b.lines - a.lines || b.places.length - a.places.length || (a.places[0].file < b.places[0].file ? -1 : 1));
}

/** The copies for the report: what the same files share is one line. */
function copiesText(d) {
  const groups = d.groups.filter((g) => !g.generated);
  const shared = new Map();
  for (const g of groups) {
    const files = [...new Set(g.places.map((p) => p.file))].join(', ');
    if (!shared.has(files)) shared.set(files, []);
    shared.get(files).push(g);
  }
  const entries = [...shared].flatMap(([files, list]) => (list.length > 1 && files.includes(', ') ? [{ files, list }] : list.map((g) => ({ list: [g] }))));
  const size = (e) => e.list.reduce((n, g) => n + g.lines, 0);
  entries.sort((a, b) => size(b) - size(a));
  const differs = (list) => {
    const names = [...new Set(list.flatMap((g) => g.differs ?? []))];
    return names.length > 0 ? `; not the same in each file: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', ...' : ''}` : '';
  };
  const more = (list, n) => (list.length > n ? ', ...' : '');
  const lines = entries.slice(0, 5).map(({ files, list }) => {
    if (files) return `  ${list.length} functions, ${plural(size({ list }), 'line')}, in the same files: ${files} (${list.slice(0, 5).map((g) => g.places[0].name).join(', ')}${more(list, 5)})${differs(list)}`;
    const { places, lines: long } = list[0];
    const note = (p) => [p.name === places[0].name ? '' : p.name, p.exported ? 'exported' : ''].filter(Boolean).join(', ');
    const where = places.slice(0, 4).map((p) => `${p.file}:${p.line}${note(p) ? ` (${note(p)})` : ''}`).join(', ');
    const near = places.find((p) => p.imports);
    return `  ${places[0].name}: ${places.length} places, ${plural(long, 'line')}: ${where}${more(places, 4)}${near ? `; ${near.file} already imports ${near.imports[0]}` : ''}${differs(list)}`;
  });
  const count = groups.length > 0 ? `, ${d.functions} copies in all, ${plural(d.extraLines, 'line')} more than needed; not all are worth merging: see duplicates.md${entries.length > 5 ? '; the longest (all in --json)' : ''}` : '';
  const made = d.generated > 0 ? `; ${d.generated} more ${d.generated === 1 ? 'has' : 'have'} a copy in a generated file` : '';
  return [`same function in more than one place: ${groups.length}${count}${made}`, ...lines];
}

/**
 * The mess that is not in the imports: files and functions that have grown long, and
 * how far database packages, fetch and process.env are spread (the last two by a text search).
 * `flat`: most files sit in one folder, so a folder count says nothing and files are counted.
 */
function measureLimits(json, files, flat, lang, readPython, sizeOf, withSizes) {
  const code = new Set(files);
  const spreadOf = (list) => ({ files: list.length, folders: new Set(list.map((f) => path.posix.dirname(f))).size });
  const sizes = [];
  const ts = lang === JS ? loadTypescript() : null;
  const functions = [];
  const everyFunction = [];
  const generated = new Set();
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
    everyFunction.push(...read.functions);
    if (isGenerated(file, t)) generated.add(file);
    functions.push(...read.functions.filter((f) => f.lines > MAX_FUNCTION_LINES).map(({ file: at, line, name, lines }) => ({ file: at, line, name, lines })));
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
  for (const s of sizes) sizeOf.set(s.file, s.lines);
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
  const withChanges = (x) => {
    if (!recent?.counts) return x;
    const y = { ...x, changes: recent.counts.get(x.file) ?? 0 };
    if (recent.recentCommits) y.recent = recent.recentCounts.get(x.file) ?? 0;
    if (recent.added.has(x.file)) y.isNew = true;
    return y;
  };
  const largest = sizes.slice(0, 5).map(withChanges);
  const overLimit = sizes.filter((x) => x.lines > MAX_FILE_LINES).map(withChanges);
  return { maxFileLines: MAX_FILE_LINES, flat, over, commits: recent?.commits ?? null, recentCommits: recent?.recentCommits ?? null, shallow: recent?.shallow ?? false, largest, overLimit, functions: (ts || readPython) && sizes.length > 0 ? { maxFunctionLines: MAX_FUNCTION_LINES, over: functions.length, largest: functions.slice(0, 5) } : null, spread: { databases, fetch: spreadOf(text.fetch), env: spreadOf(text.env) }, suggest, ...(withSizes ? { sizes: everySize(sizes, everyFunction) } : {}), copied: (ts || readPython) && sizes.length > 0 ? copies(everyFunction, importsOf(json), generated) : null };
}

/**
 * How many of the last commits touched each file, over the long and the short stretch, or null
 * outside a git repo. Merges are left out. `added`: files that are new in the short one.
 */
function recentChanges() {
  const log = (n, what) => spawnSync('git', ['log', `-${n}`, '--no-merges', '--relative', what, '--format=%x00', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const count = (r) => {
    const counts = new Map();
    for (const chunk of r.stdout.split('\0')) {
      const f = chunk.replace(/^\n/, '');
      if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return counts;
  };
  // --diff-filter would look further back for commits that match, so the status is read here.
  const added = (r, wanted = 'ARC') => {
    const parts = r.stdout.split('\0').map((x) => x.replace(/^\n/, '')).filter(Boolean);
    const out = new Set();
    for (let i = 0; i < parts.length; i += 2) {
      const status = parts[i][0];
      if (status === 'R' || status === 'C') i++; // the old name comes first
      if (wanted.includes(status)) out.add(parts[i + 1]);
    }
    return out;
  };
  const r = log(MORE_COMMITS, '--name-only');
  if (r.status !== 0) return null;
  const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).stdout.trim() === 'true';
  if (shallow) return { shallow, commits: null, counts: null }; // most of the history is not here
  const commits = Number(spawnSync('git', ['rev-list', '--count', '--no-merges', `--max-count=${MORE_COMMITS}`, 'HEAD'], { encoding: 'utf8' }).stdout.trim());
  // In a short history nearly every file is new; only a rename says that something is missing.
  if (commits <= RECENT_COMMITS) return { commits, counts: count(r), added: added(log(RECENT_COMMITS, '--name-status'), 'R') };
  return { commits, counts: count(r), recentCommits: RECENT_COMMITS, recentCounts: count(log(RECENT_COMMITS, '--name-only')), added: added(log(RECENT_COMMITS, '--name-status')) };
}

function limitsText(l, lang) {
  const at = (s) => plural(s.files, 'file') + (l.flat ? '' : ` in ${plural(s.folders, 'folder')}`);
  const changed = (f) => {
    if (!l.commits) return '';
    const moved = f.isNew ? '; new here, so changes from before a move are not counted' : '';
    if (!l.recentCommits) return `, changed in ${f.changes} of the last ${l.commits} commits${moved}`;
    return `, changed in ${f.recent} of the last ${l.recentCommits} commits (${f.changes} of the last ${l.commits})${moved}`;
  };
  const lines = [];
  if (l.over === null) lines.push('file sizes: not read (the files are not here)');
  else {
    lines.push(`files over ${l.maxFileLines} lines of code (blank lines and comments left out): ${l.over}; largest:`);
    for (const f of l.largest) lines.push(`  ${f.file}: ${f.lines} lines${changed(f)}`);
    // What is being worked on now comes first; the longer view only when nothing long was touched lately.
    const now = l.overLimit.some((f) => f.recent > 0);
    const times = (f) => (now ? f.recent : f.changes);
    const busy = l.overLimit.filter((f) => times(f) > 0).sort((a, b) => times(b) - times(a) || b.changes - a.changes).slice(0, 3);
    if (busy.length > 0) lines.push(`changed most often among them: ${busy.map((f) => `${f.file} (${times(f)} of the last ${now ? l.recentCommits : l.commits} commits)`).join(', ')}`);
    if (l.shallow) lines.push('how often each file changed: not counted in a shallow clone (git fetch --unshallow)');
  }
  if (l.functions) {
    lines.push(`functions over ${l.functions.maxFunctionLines} lines of code: ${l.functions.over}${l.functions.over > 0 ? '; largest:' : ''}`);
    for (const f of l.functions.largest) lines.push(`  ${f.file}:${f.line} ${f.name}: ${f.lines}`);
  } else if (l.over !== null) lines.push('function sizes: not read (typescript is not installed here, or this version cannot be used); without it, line counts can be off in JSX, and copied functions are not looked for. Run `npm ci` in the folder of this skill, or install typescript here');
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
  const circles = m.fileCycles.withoutLazy.count;
  const allLoops = m.folderLoops.length;
  const throughRoot = m.folderLoops.filter((l) => l.throughRoot);
  const loops = m.folderLoops.filter((l) => !l.throughRoot && !l.lazyOnly).length;
  const noLoops = allLoops > 0 ? 'no folder loop that matters (see above)' : 'no folder loops';
  const noCircles = m.fileCycles.all.count > 0 ? 'no circular import that matters (see above)' : 'no circular imports';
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
      reason: `under about 50 files (${m.files}), ${noCircles}, ${noLoops}: none, or one rule if there is one boundary worth naming`,
    };
  }
  // Folder counts for rows 7 and 8 are top-level folders, the unit the loops are measured in.
  const flat = m.flattest.share > 0.5;
  if (flat || m.topFolders < FEW_FOLDERS) {
    const why = flat
      ? `mostly one flat folder (${m.flattest.files} of ${m.files} code files directly in ${m.flattest.folder})`
      : `under about 5 top-level folders that hold code (${m.topFolders})`;
    const noted = allLoops > 0 ? ' (folder loop noted above)' : '';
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
  if (throughRoot.length > 0) {
    const { folder, files } = throughRoot[0].throughRoot;
    const why = `${throughRoot.length === 1 ? 'the only folder loop that matters runs' : `the ${throughRoot.length} folder loops that matter run`} through the files directly in a source folder (${files} files directly in ${folder}), counted as one folder; the folders below do not loop among themselves`;
    const caveat = '. Upward imports between them are not measured; if the owner can name layers that must hold, that speaks for the full gate';
    const row = 'a folder loop made only by the files directly in a source folder';
    return circles > 0
      ? { pick: 'cycles', row, reason: `${why}. There are ${circles} file-level circle(s)${caveat}` }
      : { pick: 'none', row, reason: `${why}, and there is no file-level circle that matters${caveat}` };
  }
  if (allLoops > 0) {
    return circles > 0
      ? { pick: 'cycles', row: 'a folder loop closed only by lazy imports', reason: `the folder loop is closed only by a lazy import(), but there are ${circles} file-level circle(s)` }
      : { pick: 'none', row: 'a folder loop closed only by lazy imports', reason: 'the folder loop is closed only by a lazy import(), and there is no file-level circle that matters' };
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
  if (r.packages.length > 1) lines.push(`${r.packages.length} packages and no workspace (${r.packages.slice(0, 5).join(', ')}${r.packages.length > 5 ? ', ...' : ''}): if they are separate apps, measure each on its own, with its own source folder`);
  if (r.gitIgnored > 0) lines.push(`git-ignored files left out: ${r.gitIgnored}`);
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
  if (r.gateFixturesLeftOut > 0) lines.push(`this gate's own test examples (tests/arch/fixtures) left out: ${plural(r.gateFixturesLeftOut, 'file')}`);
  if (r.skippedComponentFiles > 0) lines.push(`.vue/.svelte files not measured: ${r.skippedComponentFiles}`);
  lines.push(`local imports ${python ? 'whose file is not among those measured (left out, compiled, or made at build time)' : 'that could not be resolved'}: ${r.unresolved.local.count}${r.unresolved.packages > 0 ? ` (plus ${r.unresolved.packages} package subpath(s), left out)` : ''}`);
  for (const e of r.unresolved.local.examples) lines.push(`  ${e}`);
  if (r.unresolved.nowhere.count > 0) {
    lines.push(`imports of a file that is not there (a browser URL, or a file made at build time; they cannot change the counts below): ${r.unresolved.nowhere.count}`);
    for (const e of r.unresolved.nowhere.examples) lines.push(`  ${e}`);
  }
  lines.push(`folders that hold code: ${r.codeFolders} (${r.topFolders} top-level)`);
  for (const g of r.grouping) lines.push(`  ${g.folder} grouped by the folders under ${g.groupedBy} (all its code sits there)`);
  lines.push(`most-populated folder: ${r.flattest.folder}, ${r.flattest.files} of ${r.files} code files directly in it (${pct(r.flattest.share)})`);
  const lazyWord = python ? 'an import inside a function' : 'a lazy import()';
  const circles = (label, c) => {
    lines.push(`file-level circular imports ${label}: ${c.count}`);
    const closedLazily = (members) => c === r.fileCycles.withoutTypeOnly && !r.fileCycles.atLoad.cycles.some((x) => x.every((f) => members.includes(f)));
    for (const members of c.cycles.slice(0, 10)) lines.push(`  ${members.join(', ')}${closedLazily(members) ? ` (closed only by ${lazyWord}; usually harmless: loaded when it is needed)` : ''}`);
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
    if (loop.lazyOnly) lines.push(`    closed only by ${lazyWord}; usually harmless: loaded when it is needed`);
    if (loop.throughRoot) lines.push(`    runs through the ${loop.throughRoot.files} files directly in ${loop.throughRoot.folder}, counted as one folder; without them there is no loop`);
    const byWeight = [...loop.edges].sort((a, b) => b.imports - a.imports);
    for (const e of byWeight.slice(0, EDGES_SHOWN)) {
      lines.push(`    ${e.from} → ${e.to}: ${plural(e.imports, 'import')}, ${e.typeOnly} declared type-only`);
    }
    if (byWeight.length > EDGES_SHOWN) lines.push(`    ... and ${byWeight.length - EDGES_SHOWN} more edges (full list in --json)`);
  }
  lines.push('upward imports: not measured (they need a layer table; none is invented here)');
  const limits = limitsText(r.limits, python ? PYTHON : JS);
  lines.push(...limits.lines);
  if (r.duplicates) lines.push(...copiesText(r.duplicates));
  else if (r.limits.over !== null) lines.push('same function in more than one place: not checked (see "function sizes" above)');
  const { files: count, lines: size, list, named, searched, notJudged = 0 } = r.onlyTests;
  if (count + named.length + notJudged > 0) {
    const shown = count > 0 ? `, ${plural(size, 'line')} of code: ${list.slice(0, 5).map((f) => f.file).join(', ')}${count > 5 ? ', ... (all in --json)' : ''}; one may still be loaded by its name or path${python ? ', or by users of a library' : ''}${searched === false ? ' (not a git repo, so other uses were not looked for)' : ''}: see tests.md before deleting` : '';
    const more = named.length > 0 ? `; ${named.length} more ${named.length === 1 ? 'is' : 'are'} named elsewhere in the repo, so probably used (${named.slice(0, 2).map((f) => `${f.file} in ${f.namedIn}`).join(', ')}${named.length > 2 ? ', ...' : ''})` : '';
    const placed = notJudged > 0 ? `; ${notJudged} more ${notJudged === 1 ? 'is' : 'are'} where a framework or a loader looks, so not judged` : '';
    lines.push(`imported only by tests: ${plural(count, 'file')}${shown}${more}${placed}`);
  }
  lines.push('');
  lines.push(`pick: ${r.pick.pick} — ${r.pick.reason}`);
  lines.push(limits.also);
  return lines;
}

/**
 * --functions: what there is, in little room, for grouping by what functions do. Functions inside
 * others are left out: they are part of how the outer one works.
 */
function listFunctions(jsFiles, pythonFiles, folders) {
  const ts = jsFiles.length > 0 ? loadTypescript() : null;
  if (jsFiles.length > 0 && !ts) {
    const why = 'typescript is not installed here, so TS/JS functions cannot be listed: run `npm ci` in the folder of this skill, or install typescript here';
    if (pythonFiles.length === 0) throw new Fail(why);
    console.error(`measure: ${why}`);
  }
  const python = pythonFiles.length > 0 ? readPythonFiles(pythonFiles, folders).files : {};
  for (const [f, x] of Object.entries(python)) if (x.error) console.error(`measure: could not be read: ${f} (${x.error})`);
  const lines = [];
  for (const [file, functions] of [
    ...(ts ? jsFiles.map((f) => [f, readWithTypescript(ts, f, readFileSync(f, 'utf8')).functions]) : []),
    ...Object.entries(python).map(([f, x]) => [f, x.functions]),
  ]) {
    const top = functions.filter((f) => f.args && !functions.some((o) => o.args && holds(o, f)));
    for (const f of top) lines.push(`${file}:${f.line} ${f.name}(${f.args.join(', ')})  ${plural(f.lines, 'line')}${f.exported ? ', exported' : ''}`);
  }
  if (lines.length === 0) throw new Fail(`no function found in ${folders.join(', ')}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const hit = new Set();
  const wantFixtures = opts.folders.some((f) => GATE_FIXTURES.test(f)); // asked for by name
  const ignored = (f) => {
    const p = opts.ignore.find((x) => f === x || f.startsWith(`${x}/`));
    if (p !== undefined) hit.add(p);
    return p !== undefined || (!wantFixtures && GATE_FIXTURES.test(f));
  };
  const seenPython = filesUnder('.', PYTHON.code, ignored);
  const jsFiles = opts.from !== null && !opts.functions ? [] : opts.folders.flatMap((f) => filesUnder(f, CODE, ignored)).filter((f) => !JS.leaveOut.test(f));
  const manifests = filesUnder('.', /^(?:package\.json|pyproject\.toml)$/, ignored);
  const notInGit = gitIgnore();
  const allPython = seenPython.filter((f) => !notInGit(f));
  const inside = allPython.filter((f) => rootOf(f, opts.folders) !== null);
  if (opts.functions) {
    const wanted = (list, test) => [...new Set(list)].filter((f) => !notInGit(f) && (opts.withTests || !test.test(f))).sort();
    return listFunctions(wanted(jsFiles, TEST), wanted(inside, PY_TEST).filter((f) => !PY_GENERATED.test(f)), opts.folders);
  }
  const hasJs = opts.from !== null || jsFiles.some((f) => !notInGit(f));
  const how = { withTests: opts.withTests, ignored, withSizes: opts.sizes };
  if (opts.tsConfig && !existsSync(opts.tsConfig)) throw new Fail(`--ts-config ${opts.tsConfig}: no such file`);
  const measureJs = () => {
    const json = opts.from ? parseGraph(readFrom(opts.from), opts.from) : cruise(opts.folders, opts.tsConfig);
    const ws = workspaces();
    const m = measureGraph(json, opts.folders, { ...how, tsConfig: opts.tsConfig, gitIgnored: notInGit });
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
    gitIgnored: (js?.gitIgnoredLeftOut ?? 0) + seenPython.filter((f) => notInGit(f) && rootOf(f, opts.folders) !== null).length,
    packages: anyWorkspace() ? [] : packageFolders(manifests.filter((f) => !notInGit(f))),
    pythonFiles: allPython.length,
    pythonOutside: allPython.length - inside.length,
    python,
    ...(js?.failed ? { javascriptFailed: js.failed } : {}),
    handCheck: HAND_CHECK,
  };
  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : text(report));
}

// `| head` closes the pipe early; that is no fault.
process.stdout.on('error', (e) => process.exit(e.code === 'EPIPE' ? 0 : 2));

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`measure: ${e instanceof Fail ? e.message : `could not measure: ${e?.stack ?? e}`}`);
  process.exit(2);
}
