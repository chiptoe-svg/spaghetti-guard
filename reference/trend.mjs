// What got better or worse since an older commit. It measures that commit and the files as they are
// now with the same script (measure.mjs, next to this file) and compares the two.
//   node trend.mjs [--since <commit, tag, branch or date>] [--json] <source folders...>
// Reports and never blocks: exit 0 whatever it finds, 2 when it could not compare. Nothing is kept
// in the repo: the older commit is laid out in a temp folder, which is removed again.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MEASURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'measure.mjs');
const DEFAULT_SINCE = '1 month ago';
// Judgment, like the limits themselves: smaller changes are not worth a line.
const FILE_GREW = 20;
const FUNCTION_GREW = 10;
const ON_ITS_WAY = { lines: 300, grew: 50 };
const BUSY = 3; // commits
const SHOWN = 5; // of each kind; all of them in --json

const USAGE = `Usage: node trend.mjs [--since <commit, tag, branch or date>] [--json] [--with-tests] [--ignore <path>]... [--ts-config <file>] <source folders...>
  Run from the repo root, with the folders you give to measure.mjs.
  --since   what to compare with (default: "${DEFAULT_SINCE}"), such as v1.2, main~50, 2026-12-01 or "3 weeks ago"`;

class Fail extends Error {}

function parseArgs(argv) {
  const o = { since: DEFAULT_SINCE, json: false, help: false, tsConfig: null, pass: [], folders: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--json') o.json = true;
    else if (a === '--with-tests') o.pass.push(a);
    else if (a === '--since' || a === '--ignore' || a === '--ts-config') {
      const v = argv[++i];
      if (!v || v.startsWith('-')) throw new Fail(`${a} needs a value\n${USAGE}`);
      if (a === '--since') o.since = v;
      else if (a === '--ts-config') o.tsConfig = v;
      else o.pass.push(a, v);
    } else if (a.startsWith('-')) throw new Fail(`unknown option ${a}\n${USAGE}`);
    else o.folders.push(a);
  }
  if (!o.help && o.folders.length === 0) throw new Fail(`name the source folders\n${USAGE}`);
  return o;
}

// ---- git ----

function git(args, opts = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr || r.error?.message || '').trim() };
}

/** The commit `since` names. Git takes any word for a date, and reads one it does not know as today. */
function commitOf(since) {
  if (!git(['rev-parse', '--verify', '-q', 'HEAD']).ok) throw new Fail('this is not a git repo with commits, so there is nothing to compare with');
  const named = git(['rev-parse', '--verify', '-q', `${since}^{commit}`]);
  if (named.ok) return named.out.trim();
  const day = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?: ?(?:Z|[+-]\d{2}:?\d{2}))?)?$/.exec(since);
  const real = day && new Date(`${day[1]}T00:00:00Z`).toJSON?.()?.startsWith(day[1]);
  const words = /^yesterday$|^(?:\d+|an?|one|two|three|six) (?:day|week|month|year)s?(?: ago)?$|^last (?:week|month|year)$/i.test(since);
  if (!real && !words) {
    throw new Fail(`--since ${since}: neither a commit, a tag nor a branch, nor a date such as 2026-12-01 or "3 weeks ago"`);
  }
  const before = day && !day[2] ? `${since} 00:00:00` : since; // git would add the time of day it is now
  const found = git(['rev-list', '-1', '--first-parent', `--before=${before}`, 'HEAD']).out.trim();
  if (found) return found;
  const shallow = git(['rev-parse', '--is-shallow-repository']).out.trim() === 'true';
  const first = git(['log', '--first-parent', '--format=%cs', 'HEAD']).out.trim().split('\n').at(-1);
  throw new Fail(shallow ? `this clone holds no commit from before ${since}: it is shallow (git fetch --unshallow)` : `no commit from before ${since}: the first commit here is from ${first}`);
}

const inside = (dir, p) => p === dir || p.startsWith(dir + path.sep);
const realOf = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * Packages are those of today: links, so nothing is copied or installed. A package of this repo
 * itself (a workspace) has to lead to its old files, under the name it had then, so in a workspace
 * each package gets a link of its own. `old`: name -> folder, from each package.json of the commit.
 */
function linkPackages(top, tree, folders, old) {
  const own = (to) => to !== null && inside(top, to) && !path.relative(top, to).split(path.sep).includes('node_modules');
  const found = new Map(); // folder -> [package, where it really is]
  for (const at of folders) {
    const real = path.join(top, at, 'node_modules');
    if (!existsSync(real) || lstatSync(path.join(tree, at, 'node_modules'), { throwIfNoEntry: false })) continue;
    const entries = readdirSync(real).flatMap((e) => (e.startsWith('@') && statSync(path.join(real, e), { throwIfNoEntry: false })?.isDirectory() ? readdirSync(path.join(real, e)).map((x) => path.join(e, x)) : [e]));
    found.set(at, entries.map((e) => [e, realOf(path.join(real, e))]));
  }
  const workspace = [...found.values()].some((list) => list.some(([, to]) => own(to)));
  for (const [at, list] of found) {
    const link = path.join(tree, at, 'node_modules');
    const put = (e, goal) => {
      if (!existsSync(goal) || lstatSync(path.join(link, e), { throwIfNoEntry: false })) return;
      mkdirSync(path.dirname(path.join(link, e)), { recursive: true });
      symlinkSync(goal, path.join(link, e), statSync(goal).isDirectory() ? 'junction' : 'file');
    };
    if (!workspace) {
      symlinkSync(path.join(top, at, 'node_modules'), link, 'junction');
      continue;
    }
    for (const [e, to] of list) if (to !== null) put(e, own(to) ? path.join(tree, old.get(e.split(path.sep).join('/')) ?? path.relative(top, to)) : to);
  }
  if (!workspace) return;
  const shared = path.join(tree, 'node_modules'); // for the names that only the old commit has
  if (lstatSync(shared, { throwIfNoEntry: false })?.isDirectory() === false) return;
  for (const [name, folder] of old) {
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name) || lstatSync(path.join(shared, name), { throwIfNoEntry: false })) continue;
    mkdirSync(path.dirname(path.join(shared, name)), { recursive: true });
    symlinkSync(path.join(tree, folder), path.join(shared, name), 'junction');
  }
}

/** Lay `commit` out in `dir`, without touching the repo's own index or files. Returns where and how to measure there. */
function layOut(commit, dir) {
  const top = realpathSync(git(['rev-parse', '--show-toplevel']).out.replace(/\n$/, ''));
  const prefix = git(['rev-parse', '--show-prefix']).out.replace(/\n$/, '');
  const tree = path.join(dir, 'tree');
  mkdirSync(tree);
  // The real repo, seen with other files: `git grep` and `git ls-files` then answer for the old commit.
  const env = {
    ...process.env,
    GIT_DIR: git(['rev-parse', '--absolute-git-dir']).out.replace(/\n$/, ''),
    GIT_INDEX_FILE: path.join(dir, 'index'),
    GIT_WORK_TREE: tree,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
  };
  for (const args of [['read-tree', commit], ['checkout-index', '-a', '-f', '-q']]) {
    const r = git(['-c', 'core.hooksPath=/dev/null', '-c', 'core.sparseCheckout=false', ...args], { env, cwd: tree });
    if (!r.ok) throw new Fail(`could not lay out the older commit: ${r.err}`);
  }
  const cwd = path.join(tree, prefix);
  // Never through a link that was in the commit: it may lead out of the temp folder.
  let at = tree;
  for (const part of prefix.split('/').filter(Boolean)) {
    at = path.join(at, part);
    const there = lstatSync(at, { throwIfNoEntry: false });
    if (there && !there.isDirectory()) throw new Fail(`${prefix} was not a folder at ${commit.slice(0, 8)}; run this from the repo root`);
    if (!there) mkdirSync(at);
  }
  const packages = git(['ls-files', '-z', '--', 'package.json', '**/package.json'], { env, cwd: tree }).out.split('\0').filter(Boolean).map((f) => path.dirname(f));
  const within = (p) => {
    const folder = realOf(path.join(tree, p));
    return folder !== null && inside(tree, folder);
  };
  const old = new Map();
  for (const p of packages.filter(within)) {
    try {
      const { name } = JSON.parse(readFileSync(path.join(tree, p, 'package.json'), 'utf8'));
      if (typeof name === 'string' && p !== '.' && !old.has(name)) old.set(name, p);
    } catch {
      // a broken package.json names nothing
    }
  }
  linkPackages(top, tree, [...new Set(['.', prefix || '.', ...packages].map((p) => path.normalize(p).replace(/[\\/]$/, '')))].filter(within), old);
  return { cwd, env };
}

/** What git knows about the files here: folders that are submodules, and files a sparse checkout leaves out. */
function notHere() {
  const submodules = git(['ls-files', '-s', '-z']).out.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
  const sparse = new Set(git(['ls-files', '-v', '-z']).out.split('\0').filter((l) => /^s /i.test(l)).map((l) => l.slice(2)).filter((f) => !existsSync(f)));
  return { submodules, sparse };
}

/** Today's path of every file that was renamed since. */
function renamesSince(commit) {
  const parts = git(['-c', 'diff.renameLimit=5000', '-c', 'diff.autoRefreshIndex=false', 'diff', '-M', '--diff-filter=R', '--name-status', '--relative', '-z', commit, '--', '.']).out.split('\0');
  const out = new Map();
  for (let i = 0; i + 2 < parts.length; i += 3) out.set(parts[i + 1], parts[i + 2]);
  return out;
}

function commitsPerFile(commit) {
  const counts = new Map();
  for (const f of git(['log', '--no-merges', '--relative', '--name-only', '--format=', '-z', `${commit}..HEAD`]).out.split(/[\0\n]/)) if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
  return counts;
}

// ---- measuring ----

const running = new Set();

function measure(args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MEASURE, '--json', '--sizes', ...args], { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    running.add(child);
    const [out, err] = [[], []];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      running.delete(child);
      if (code !== 0) return resolve({ failed: Buffer.concat(err).toString().replace(/^measure: /, '').trim() || `measure.mjs stopped (exit ${code})` });
      return resolve({ report: JSON.parse(Buffer.concat(out).toString()) });
    });
  });
}

const PYTHON = 'Python';
/** language -> its part of a report */
const partsOf = (r) => new Map([[r.language, r], ...(r.python && !r.python.failed ? [[PYTHON, r.python]] : [])]);

/** What is compared, for one language; `today` turns a path into today's. */
function facts(part, today, skip = () => false) {
  if (!part) return { files: new Map(), functions: new Map(), places: new Map(), loops: [], folderLoops: [], copies: [], unused: new Map(), limits: null };
  const files = new Map();
  const functions = new Map();
  const places = new Map(); // what a function does -> where there is one that does it
  for (const [file, { lines, functions: list }] of Object.entries(part.limits.sizes)) {
    if (skip(file)) continue;
    files.set(today(file), lines);
    for (const [name, f] of Object.entries(list)) {
      const key = `${today(file)}\0${name}`;
      functions.set(key, { file: today(file), name, lines: f.lines, does: f.does, uses: f.uses, twice: f.twice });
      if (f.does) places.set(f.does, [...(places.get(f.does) ?? []), key]);
    }
  }
  // The loops that count toward the pick: those that are there when the files load.
  const cycles = part.language === PYTHON ? part.fileCycles.atLoad : part.fileCycles.withoutLazy;
  const kept = (list) => list.filter((f) => !skip(f));
  const loops = cycles.cycles.map((c) => kept(c).map(today)).filter((c) => c.length > 1);
  const empty = (folder) => ![...files.keys()].some((f) => f === folder || f.startsWith(`${folder}/`));
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  return {
    files,
    functions,
    places,
    loops,
    folderLoops: part.folderLoops.filter((l) => !l.lazyOnly && !l.throughRoot && !l.folders.some((f) => empty(today(f)))).map((l) => l.folders.map((f) => today(f))).filter((f) => !loops.some((l) => same(l, f))),
    copies: (part.duplicates?.groups ?? []).filter((g) => !g.generated).map((g) => g.places.map((p) => ({ ...p, file: today(p.file) }))),
    copiesRead: part.duplicates !== null,
    unused: new Map(part.onlyTests.list.filter((f) => !skip(f.file)).map((f) => [today(f.file), f.lines])),
    limits: { file: part.limits.maxFileLines, function: part.limits.functions?.maxFunctionLines ?? null },
    unreadable: part.unparsed?.count ?? 0,
    unresolved: part.unresolved.local.count,
  };
}

// ---- comparing ----

function compare(then, now, commits) {
  const worse = [];
  const better = [];
  const limits = now.limits ?? then.limits;
  const byName = (a, b) => (a < b ? -1 : 1);

  const long = { more: [], grew: [], near: [], less: [], gone: [] };
  for (const [file, lines] of now.files) {
    const was = then.files.get(file) ?? null;
    if (lines > limits.file && (was === null || was <= limits.file)) long.more.push({ kind: 'long-file', file, then: was, now: lines });
    else if (lines > limits.file && lines - was >= FILE_GREW) long.grew.push({ kind: 'long-file-grew', file, then: was, now: lines });
    else if (was > limits.file && lines <= limits.file) long.less.push({ kind: 'long-file-shrunk', file, then: was, now: lines });
    else if (was > limits.file && was - lines >= FILE_GREW) long.less.push({ kind: 'long-file-smaller', file, then: was, now: lines });
    else if (was !== null && lines <= limits.file && lines >= ON_ITS_WAY.lines && lines - was >= ON_ITS_WAY.grew) long.near.push({ kind: 'file-near-limit', file, then: was, now: lines });
  }
  for (const [file, lines] of then.files) if (lines > limits.file && !now.files.has(file)) long.gone.push({ kind: 'long-file-gone', file, then: lines, now: null });

  const fn = { more: [], grew: [], less: [], gone: [] };
  const max = limits.function;
  const moved = new Map(); // a long function that is gone from one file and there in another under the same name
  for (const [key, f] of then.functions) if (f.lines > max && !now.functions.has(key)) moved.set(f.name, moved.has(f.name) ? null : f);
  for (const [key, f] of max === null ? [] : now.functions) {
    let was = then.functions.get(key) ?? null;
    if (!was && f.lines > max && moved.get(f.name)) {
      was = moved.get(f.name);
      moved.delete(f.name);
    }
    const entry = { file: f.file, name: f.name, then: was?.lines ?? null, now: f.lines };
    if (f.lines > max && (!was || was.lines <= max)) fn.more.push({ kind: 'long-function', ...entry });
    else if (f.lines > max && f.lines - was.lines >= FUNCTION_GREW) fn.grew.push({ kind: 'long-function-grew', ...entry });
    else if (was?.lines > max && f.lines <= max) fn.less.push({ kind: 'long-function-shrunk', ...entry });
    else if (was?.lines > max && was.lines - f.lines >= FUNCTION_GREW) fn.less.push({ kind: 'long-function-smaller', ...entry });
  }
  for (const f of moved.values()) if (f) fn.gone.push({ kind: 'long-function-gone', file: f.file, name: f.name, then: f.lines, now: null });

  const most = (list) => list.sort((a, b) => (b.now ?? b.then) - (a.now ?? a.then) || byName(a.file, b.file));
  const grown = (list) => list.sort((a, b) => b.now - b.then - (a.now - a.then) || byName(a.file, b.file));
  worse.push(...most(long.more), ...grown(long.grew), ...grown(long.near), ...most(fn.more), ...grown(fn.grew));
  better.push(...most(long.less), ...most(long.gone), ...most(fn.less), ...most(fn.gone));

  for (const [what, a, b] of [['loop', then.loops, now.loops], ['folder-loop', then.folderLoops, now.folderLoops]]) {
    const touches = (x, y) => x.some((f) => y.includes(f));
    for (const n of b) {
      const before = a.filter((t) => touches(t, n));
      const added = n.filter((f) => !before.some((t) => t.includes(f)));
      if (before.length === 0) worse.push({ kind: what, members: n });
      else if (added.length > 0 || before.length > 1) worse.push({ kind: `${what}-grew`, then: Math.max(...before.map((t) => t.length)), now: n.length, added, members: n });
    }
    for (const t of a) {
      const after = b.filter((n) => touches(t, n));
      const left = t.filter((f) => !after.some((n) => n.includes(f)));
      if (after.length === 0) better.push({ kind: `${what}-gone`, members: t });
      else if (after.length > 1) better.push({ kind: `${what}-split`, then: t.length, into: after.length, members: t });
      else if (left.length > 0) better.push({ kind: `${what}-shrunk`, then: t.length, now: t.length - left.length, left, members: t });
    }
  }

  const at = (p) => `${p.file}\0${p.name}`;
  if (then.copiesRead !== false && now.copiesRead !== false) {
    // By what the functions do, not by the list they were in: a list also depends on their size and number.
    const clear = (x, p) => x.functions.get(at(p))?.does && !x.functions.get(at(p)).twice;
    /** Places that did this in `x` and are not in `other` at all: what was moved or renamed between the two. */
    const only = (x, other, does) => does.flatMap((d) => x.places.get(d) ?? []).filter((k) => !other.functions.has(k));
    for (const g of now.copies) {
      const classes = new Map(); // what they did then -> places
      const added = [];
      for (const p of g) {
        const was = then.functions.get(at(p));
        if (!was) added.push(p);
        else classes.set(was.does, [...(classes.get(was.does) ?? []), p]);
      }
      const old = [...classes.values()].sort((a, b) => b.length - a.length);
      const did = new Set([...classes.keys(), now.functions.get(at(g[0]))?.does].filter(Boolean));
      const moved = only(then, now, [...did]).length;
      const places = [...old.slice(1).flat(), ...added.slice(moved)];
      if (places.length === g.length) places.shift(); // one of them is the original
      if (places.length > 0) worse.push({ kind: 'copy', places, sameAs: g.find((p) => !places.includes(p)) });
    }
    for (const g of then.copies) {
      const does = then.functions.get(at(g[0]))?.does;
      if (!does) continue;
      const left = g.filter((p) => now.functions.has(at(p)));
      const gone = g.filter((p) => !left.includes(p)).slice(only(now, then, [does]).length);
      // One that calls another of them now, or became a line or two, was merged.
      const merged = left.filter((p) => {
        const f = now.functions.get(at(p));
        const others = g.filter((o) => o !== p).map((o) => o.name.split('.').at(-1));
        return f.does !== does && ((f.uses ?? []).some((u) => others.includes(u)) || (f.lines <= 3 && f.lines < then.functions.get(at(p)).lines));
      });
      const apart = left.filter((p) => !merged.includes(p));
      if (apart.length > 1 && apart.every((p) => clear(now, p)) && new Set(apart.map((p) => now.functions.get(at(p)).does)).size > 1) {
        worse.unshift({ kind: 'copies-drifted', places: apart }); // first: a fix that missed one of them is a bug
      }
      if (gone.length + merged.length > 0) better.push({ kind: 'copy-gone', places: [...gone, ...merged] });
    }
  }

  for (const [file, lines] of now.unused) if (!then.unused.has(file)) worse.push({ kind: 'only-tests', file, lines });
  for (const [file, lines] of then.unused) if (!now.unused.has(file)) better.push({ kind: now.files.has(file) ? 'in-use-again' : 'unused-gone', file, lines });

  const named = new Set(worse.concat(better).map((x) => x.file));
  const busy = [...now.files]
    .filter(([f, lines]) => lines > limits.file && !named.has(f) && (commits.get(f) ?? 0) >= BUSY)
    .map(([file, lines]) => ({ file, lines, commits: commits.get(file) }))
    .sort((a, b) => b.commits - a.commits || b.lines - a.lines);

  const sum = (m) => [...m.values()].reduce((n, x) => n + x, 0);
  const over = (m, limit) => [...m.values()].filter((x) => (x.lines ?? x) > limit).length;
  const row = (label, f) => ({ label, then: f(then), now: f(now) });
  const counts = [
    row('files', (x) => x.files.size),
    row('lines of code', (x) => sum(x.files)),
    row(`files over ${limits.file} lines`, (x) => over(x.files, limits.file)),
    ...(max === null ? [] : [row(`functions over ${max} lines`, (x) => over(x.functions, max))]),
    row('files in import loops', (x) => x.loops.flat().length),
    row('loops between folders', (x) => x.folderLoops.length),
    ...(then.copiesRead === false || now.copiesRead === false ? [] : [row('copied functions', (x) => x.copies.flat().length)]),
    row('files only tests import', (x) => x.unused.size),
  ];
  return { counts, worse, better, busy };
}

// ---- report ----

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const some = (list, n = 6) => `${list.slice(0, n).join(', ')}${list.length > n ? `, ... (${list.length})` : ''}`;
const place = (p) => `${p.file}:${p.line} ${p.name}`;
const change = (x) => (x.then === null ? `${x.now} lines` : x.now === null ? `${x.then} lines` : `${x.then} to ${x.now} lines`);

function say(x, limit) {
  const inFile = `${x.name} in ${x.file}, ${change(x)}`;
  switch (x.kind) {
    case 'long-file': return `now a long file: ${x.file}, ${change(x)}${x.then === null ? ' (new file)' : ''}`;
    case 'long-file-grew': return `long file grew: ${x.file}, ${change(x)}`;
    case 'file-near-limit': return `on its way to ${limit} lines: ${x.file}, ${change(x)}`;
    case 'long-file-shrunk': return `no longer a long file: ${x.file}, ${change(x)}`;
    case 'long-file-smaller': return `long file shrank: ${x.file}, ${change(x)}`;
    case 'long-file-gone': return `long file gone: ${x.file}, ${change(x)}`;
    case 'long-function': return `now a long function: ${inFile}`;
    case 'long-function-grew': return `long function grew: ${inFile}`;
    case 'long-function-shrunk': return `no longer a long function: ${inFile}`;
    case 'long-function-smaller': return `long function shrank: ${inFile}`;
    case 'long-function-gone': return `long function gone: ${inFile}`;
    case 'loop': return `new import loop: ${some(x.members)}`;
    case 'loop-grew': return `import loop ${x.now > x.then ? 'grew' : 'changed'}: ${x.then} to ${x.now} files${x.added.length > 0 ? `, new in it: ${some(x.added)}` : ', two loops became one'}`;
    case 'loop-gone': return `import loop gone: ${some(x.members)}`;
    case 'loop-shrunk': return `import loop shrank: ${x.then} to ${x.now} files, out of it: ${some(x.left)}`;
    case 'loop-split': return `import loop fell apart: ${x.then} files, now in ${x.into} loops`;
    case 'folder-loop-split': return `loop between folders fell apart: ${x.then} folders, now in ${x.into} loops`;
    case 'folder-loop': return `new loop between folders: ${some(x.members)}`;
    case 'folder-loop-grew': return `loop between folders ${x.now > x.then ? 'grew' : 'changed'}: ${x.then} to ${x.now}${x.added.length > 0 ? `, new in it: ${some(x.added)}` : ', two loops became one'}`;
    case 'folder-loop-gone': return `loop between folders gone: ${some(x.members)}`;
    case 'folder-loop-shrunk': return `loop between folders shrank: ${x.then} to ${x.now}, out of it: ${some(x.left)}`;
    case 'copy': return `new copy: ${some(x.places.map(place))}, same as ${place(x.sameAs)}`;
    case 'copies-drifted': return `copies drifted apart: ${some(x.places.map((p) => `${p.name} in ${p.file}`))}; did the others need that change too?`;
    case 'copy-gone': return `copy gone: ${some(x.places.map((p) => `${p.name} in ${p.file}`))}`;
    case 'only-tests': return `now imported only by tests: ${x.file}`;
    case 'in-use-again': return `no longer imported only by tests: ${x.file}`;
    case 'unused-gone': return `gone: ${x.file}, which only tests imported`;
    default: return JSON.stringify(x);
  }
}

function block(title, list, limit) {
  const lines = [`${title}:`];
  const seen = new Map();
  for (const x of list) {
    const n = (seen.get(x.kind) ?? 0) + 1;
    seen.set(x.kind, n);
    if (n <= SHOWN) lines.push(`  ${say(x, limit)}`);
    if (n === SHOWN + 1) lines.push(`  ... and ${list.filter((y) => y.kind === x.kind).length - SHOWN} more like that (all in --json)`);
  }
  return [...lines, ''];
}

function text(r) {
  const lines = [`compared with ${r.since.commit.slice(0, 8)} of ${r.since.date} (${r.since.asked}), ${plural(r.since.commits, 'commit')} since; now is the files as they are on disk`];
  lines.push(...r.notes, '');
  for (const p of r.parts) {
    if (r.parts.length > 1) lines.push(`== ${p.language} ==`);
    const width = Math.max(...p.counts.map((c) => c.label.length));
    lines.push(`${''.padEnd(width)} ${'then'.padStart(8)} ${'now'.padStart(8)}`);
    for (const c of p.counts) lines.push(`${c.label.padEnd(width)} ${String(c.then).padStart(8)} ${String(c.now).padStart(8)}`);
    lines.push('');
    if (p.worse.length > 0) lines.push(...block('worse', p.worse, p.limit));
    if (p.better.length > 0) lines.push(...block('better', p.better, p.limit));
    if (p.worse.length + p.better.length === 0) lines.push('nothing got better or worse that is worth a line', '');
    for (const b of p.busy.slice(0, 3)) lines.push(`still long and busy: ${b.file}, ${b.lines} lines, changed in ${plural(b.commits, 'commit')} since then`);
    if (p.busy.length > 0) lines.push('');
  }
  lines.push('A report, not a verdict: a long file can be fine, and a loop can be worth it. What to do about each: splitting.md, cleanup.md, duplicates.md and tests.md.');
  return `${lines.join('\n')}\n`;
}

async function main(argv) {
  const o = parseArgs(argv);
  if (o.help) return void process.stdout.write(`${USAGE}\n`);
  const commit = commitOf(o.since);
  let dir;
  try {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'trend-')));
  } catch (e) {
    throw new Fail(`no temp folder to lay the older commit out in: ${e.message}`);
  }
  const clean = () => rmSync(dir, { recursive: true, force: true }); // removes the link to node_modules, not what is behind it
  for (const [s, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(s, () => {
      for (const child of running) child.kill();
      clean();
      process.exit(code);
    });
  }
  try {
    const old = layOut(commit, dir);
    const notes = [];
    if (!git(['merge-base', '--is-ancestor', commit, 'HEAD']).ok) notes.push(`${o.since} is not part of this branch, so what only that one has is shown as gone`);
    const { submodules, sparse } = notHere();
    const leftOut = submodules.filter((s) => o.folders.some((f) => f === '.' || inside(path.normalize(f).replace(/[\\/]+$/, ''), s)));
    const whole = o.folders.find((f) => submodules.some((s) => inside(s, path.normalize(f).replace(/[\\/]+$/, ''))));
    if (whole) throw new Fail(`${whole} is a submodule or lies in one, with a history of its own: run this inside it`);
    if (leftOut.length > 0) notes.push(`submodules are left out: ${leftOut.join(', ')}`);
    if (sparse.size > 0) notes.push(`${plural(sparse.size, 'file')} ${sparse.size === 1 ? 'is' : 'are'} outside this sparse checkout and left out`);
    const there = o.folders.filter((f) => existsSync(path.join(old.cwd, f)));
    if (there.length === 0) throw new Fail(`none of the folders (${o.folders.join(', ')}) existed at ${commit.slice(0, 8)}; compare with a later commit`);
    const missing = o.folders.filter((f) => !there.includes(f));
    if (missing.length > 0) notes.push(`not there yet then: ${missing.join(', ')}`);
    const gone = o.folders.filter((f) => !existsSync(f));
    if (gone.length === o.folders.length) throw new Fail(`none of the folders (${o.folders.join(', ')}) is here now; run this from the repo root`);
    if (gone.length > 0) notes.push(`no longer there: ${gone.join(', ')}`);
    const config = o.tsConfig ? ['--ts-config', o.tsConfig] : [];
    const configThen = o.tsConfig && existsSync(path.join(old.cwd, o.tsConfig)) ? config : [];
    if (config.length !== configThen.length) notes.push(`${o.tsConfig} was not there yet then, so imports through aliases may be missing in the old numbers`);
    const [a, b] = await Promise.all([measure([...o.pass, ...configThen, ...there], old), measure([...o.pass, ...leftOut.flatMap((s) => ['--ignore', s]), ...config, ...o.folders.filter((f) => !gone.includes(f))], {})]);
    if (b.failed) throw new Fail(b.failed);
    if (a.failed) throw new Fail(`the older commit could not be measured: ${a.failed}`);
    const renames = renamesSince(commit);
    const filesNow = [...partsOf(b.report).values()].flatMap((p) => Object.keys(p.limits.sizes));
    const today = (f) => {
      if (renames.has(f)) return renames.get(f);
      // A folder: renamed when a file in it was, and no file is left under the old name.
      if (filesNow.some((x) => x === f || x.startsWith(`${f}/`))) return f;
      const to = new Set([...renames].filter(([a]) => a.startsWith(`${f}/`)).map(([a, b]) => (b.endsWith(a.slice(f.length)) ? b.slice(0, f.length - a.length) : null)));
      if (to.size === 1 && !to.has(null)) return [...to][0];
      return f;
    };
    const [then, now] = [partsOf(a.report), partsOf(b.report)];
    for (const [when, r] of [['then', a.report], ['now', b.report]]) {
      const why = r.javascriptFailed ?? r.python?.failed;
      if (why) notes.push(`one language could not be measured ${when}: ${why.split('\n')[0]}`);
    }
    const commits = commitsPerFile(commit);
    const parts = [...new Set([...now.keys(), ...then.keys()])].map((language) => {
      const [x, y] = [facts(then.get(language), today, (f) => sparse.has(f)), facts(now.get(language), (f) => f)];
      for (const [when, f] of [['then', x], ['now', y]]) {
        if (f.unreadable > 0) notes.push(`${plural(f.unreadable, 'file')} could not be read ${when}, so its functions and imports are missing from those numbers`);
        if (f.unresolved > 0) notes.push(`${plural(f.unresolved, 'local import')} could not be resolved ${when}, so a loop may be missing from those numbers`);
      }
      return { language, limit: (y.limits ?? x.limits).file, ...compare(x, y, commits) };
    });
    const since = { asked: o.since, commit, date: git(['log', '-1', '--format=%cs', commit]).out.trim(), commits: Number(git(['rev-list', '--count', `${commit}..HEAD`]).out.trim()) };
    const report = { since, folders: o.folders, notes, parts };
    process.stdout.write(o.json ? `${JSON.stringify(report, null, 2)}\n` : text(report));
  } finally {
    clean();
  }
}

process.stdout.on('error', (e) => process.exit(e.code === 'EPIPE' ? 0 : 2)); // `| head` is no fault

main(process.argv.slice(2)).catch((e) => {
  console.error(`trend: ${e instanceof Fail ? e.message : `could not compare: ${e?.stack ?? e}`}`);
  process.exitCode = 2;
});
