// Runs the bundled tests from this repo: `npm test [-- <vitest args>]`.
// The tests and the gate are written for the layout they have in an adopting repo, so this
// builds that layout in a temp folder the way layers.md "Setup" steps 3 and 5 describe, and
// runs vitest there. Nothing in reference/ needs to know it is being tested here.
//   --keep   leave the temp repo in place and print its path
// The assembled repo's own hooks do more than the gate, as many repos' do: the bundled tests must
// take only the gate's part of them (#18).
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REF = path.join(REPO, 'reference');
const args = process.argv.slice(2).filter((a) => a !== '--keep');
const keep = process.argv.includes('--keep');
// Vitest leaves one core free by default, which on two cores means one test file at a time.
const workers = args.some((a) => a.startsWith('--maxWorkers')) ? [] : [`--maxWorkers=${availableParallelism()}`];

const missing = ['vitest', 'depcruise', 'tsc', 'eslint'].filter((b) => !existsSync(path.join(REPO, 'node_modules/.bin', b)));
if (missing.length > 0) {
  console.error(`not installed: ${missing.join(', ')}. Run npm ci first.`);
  process.exit(2);
}

const OWN_STEP = "[ -f eslint.config.mjs ] || { echo 'a step of this repo itself: no eslint.config.mjs' >&2; exit 1; }\n";

/** Lay reference/ out in `dir` as an adopting repo has it. */
function assemble(dir) {
  const put = (from, to) => cpSync(path.join(REF, from), path.join(dir, to), { recursive: true });
  for (const f of ['layers.cjs', 'module-graph.mjs', 'check-deps.mjs', 'graph.mjs', 'measure.mjs', 'measure_python.py', 'trend.mjs', 'limits.mjs']) put(f, `scripts/arch/${f}`);
  put('dependency-cruiser.cjs', '.dependency-cruiser.cjs');
  put('tests', 'tests/arch');
  mkdirSync(path.join(dir, '.githooks'));
  for (const f of ['layer-gate.sh', 'limits-gate.sh', 'pre-merge-commit', 'pre-push']) put(`hooks/${f}`, `.githooks/${f}`);
  const snippet = readFileSync(path.join(REF, 'hooks/pre-commit-snippet.sh'), 'utf8');
  writeFileSync(
    path.join(dir, '.githooks/pre-commit'),
    `#!/bin/sh\n${OWN_STEP}staged_all=$(git diff --cached --name-only --diff-filter=ACMRD)\n${snippet}${OWN_STEP}`,
  );
  for (const f of ['pre-merge-commit', 'pre-push']) {
    const p = path.join(dir, '.githooks', f);
    writeFileSync(p, readFileSync(p, 'utf8').replace('#!/bin/sh\n', (first) => first + OWN_STEP));
  }
  for (const f of ['pre-commit', 'pre-merge-commit', 'pre-push']) chmodSync(path.join(dir, '.githooks', f), 0o755);
  writeFileSync(path.join(dir, 'package.json'), '{ "name": "adopting-repo", "private": true }\n');
  symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
}

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'spaghetti-guard-test-')));
let code = 1;
try {
  assemble(dir);
  // An outer git hook or a caller's settings must not leak into the repos the tests create.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|ARCH_)/.test(k)));
  const r = spawnSync(process.execPath, [path.join(REPO, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir, '--exclude', '**/fixtures/**', ...workers, ...args], {
    cwd: dir,
    env,
    stdio: 'inherit',
  });
  if (r.error) console.error(`could not start vitest: ${r.error.message}`);
  code = r.status ?? 1;
} finally {
  if (keep) console.log(`kept: ${dir}`);
  else rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
