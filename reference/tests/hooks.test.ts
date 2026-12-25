// The git hooks end to end: a temp repo with this repo's gate files, driven through real
// `git commit` / `git push`. The child env keeps VITEST on purpose: the hooks must unset it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// These tests start git and node processes; under a parallel run they can pass vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const ROOT = path.resolve(__dirname, '../..');
const VIOLATION = "import { m } from '@/lib/capture/m';\nexport const x = m;\n";

function sh(dir: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function gatedRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'hooks-'));
  const git = (...a: string[]) => sh(dir, 'git', a);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  cpSync(path.join(ROOT, 'scripts/arch'), path.join(dir, 'scripts/arch'), { recursive: true });
  cpSync(path.join(ROOT, '.githooks'), path.join(dir, '.githooks'), { recursive: true });
  cpSync(path.join(ROOT, '.dependency-cruiser.cjs'), path.join(dir, '.dependency-cruiser.cjs'));
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    '.gitignore': 'node_modules\n',
    'package.json': '{ "name": "t", "private": true, "scripts": { "lint:deps": "node scripts/arch/check-deps.mjs" } }\n',
    'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }\n',
    'lib/domain/d.ts': 'export const d = 1;\n',
    'lib/db/q.ts': "import { d } from '@/lib/domain/d';\nexport const q = d;\n",
    'lib/capture/m.ts': 'export const m = 1;\n',
    'app/p.ts': "import { m } from '@/lib/capture/m';\nexport const p = m;\n",
  };
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), c);
  }
  git('config', 'core.hooksPath', '.githooks');
  const { VITEST: _v, ...noVitest } = process.env;
  const init = spawnSync('node', ['scripts/arch/check-deps.mjs', '--update', '--init'], { cwd: dir, encoding: 'utf8', env: noVitest });
  expect(init.status).toBe(0);
  git('add', '-A');
  const c = git('commit', '-q', '-m', 'init');
  expect(c.code, c.out).toBe(0);
  return { dir, git };
}

describe('pre-commit layer block', () => {
  it('an unstaged edit to the checker cannot rescue a commit (checker comes from the index)', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', 'lib/db/x.ts');
    writeFileSync(path.join(dir, 'scripts/arch/check-deps.mjs'), 'process.exit(0);\n');
    const r = git('commit', '-q', '-m', 'x');
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
    expect(r.code).not.toBe(0);
  });

  it('ARCH_* overrides in the environment are unset (VITEST is set here too)', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', 'lib/db/x.ts');
    const r = sh(dir, 'git', ['commit', '-q', '-m', 'x'], { VITEST: 'true', ARCH_TARGETS: 'lib/domain' });
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
    expect(r.code).not.toBe(0);
  });

  it('a package.json-only or tsconfig-only commit runs the check', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', 'lib/db/x.ts');
    git('commit', '-q', '--no-verify', '-m', 'sneaked in');
    writeFileSync(path.join(dir, 'package.json'), '{ "name": "t2", "private": true, "scripts": { "lint:deps": "node scripts/arch/check-deps.mjs" } }\n');
    git('add', 'package.json');
    expect(git('commit', '-q', '-m', 'pkg').code).not.toBe(0);
    git('reset', '-q', 'HEAD', 'package.json');
    writeFileSync(path.join(dir, 'tsconfig.base.json'), '{}\n');
    git('add', 'tsconfig.base.json');
    expect(git('commit', '-q', '-m', 'ts').code).not.toBe(0);
  });

  it('prints a loud notice when the gate machinery is staged, without blocking', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'scripts/arch/layers.cjs'), `// touched\n${readFileSync(path.join(dir, 'scripts/arch/layers.cjs'), 'utf8')}`);
    writeFileSync(path.join(dir, 'package.json'), '{ "name": "t", "private": true, "scripts": { "lint:deps": "true" } }\n');
    git('add', '-A');
    const r = git('commit', '-q', '-m', 'machinery');
    expect(r.out).toContain('layer-gate machinery changed in this commit');
    expect(r.out).toContain('scripts/arch/layers.cjs');
    expect(r.out).toContain('package.json (lint:deps)');
    expect(r.out).toContain('the owner must approve this');
    expect(r.code).toBe(0);
  });
});

describe('a .husky/ hook folder counts as gate machinery (v1.7)', () => {
  it('a staged .husky/pre-commit change prints the machinery notice', () => {
    const { dir, git } = gatedRepo();
    mkdirSync(path.join(dir, '.husky'));
    writeFileSync(path.join(dir, '.husky/pre-commit'), '#!/bin/sh\nnode scripts/arch/check-deps.mjs --staged\n');
    git('add', '.husky/pre-commit');
    const r = git('commit', '-q', '-m', 'husky');
    expect(r.out).toContain('layer-gate machinery changed in this commit: .husky/pre-commit');
    expect(r.code, r.out).toBe(0);
  });
  it('a .husky/pre-commit-only commit runs the check', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', 'lib/db/x.ts');
    git('commit', '-q', '--no-verify', '-m', 'sneaked in');
    mkdirSync(path.join(dir, '.husky'));
    writeFileSync(path.join(dir, '.husky/pre-commit'), '#!/bin/sh\n');
    git('add', '.husky/pre-commit');
    const r = git('commit', '-q', '-m', 'husky');
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
    expect(r.code).not.toBe(0);
  });
});

describe('the hooks under sh -e (review I5)', () => {
  it('an ordinary commit passes: a grep that matches nothing does not abort the hook', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 5;\n');
    git('add', 'lib/domain/d.ts');
    const r = sh(dir, 'sh', ['-e', '.githooks/pre-commit']);
    expect(r.code, r.out).toBe(0);
  });
  it('a violation is still refused, with its message', () => {
    const { dir, git } = gatedRepo();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', 'lib/db/x.ts');
    const r = sh(dir, 'sh', ['-e', '.githooks/pre-commit']);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
  });
});

describe('pre-push layer block', () => {
  it('a laundered baseline committed with --no-verify cannot be pushed', () => {
    const { dir, git } = gatedRepo();
    const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
    sh(remote, 'git', ['init', '-q', '--bare']);
    git('remote', 'add', 'origin', remote);
    expect(git('push', '-q', '--no-verify', '-u', 'origin', 'main').code).toBe(0); // first push: nothing to compare with
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    rmSync(path.join(dir, '.dependency-cruiser-known-violations.json'));
    rmSync(path.join(dir, '.module-cycles-baseline.json'));
    const { VITEST: _v, ...noVitest } = process.env;
    spawnSync('node', ['scripts/arch/check-deps.mjs', '--update', '--init'], { cwd: dir, env: noVitest });
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'launder');
    const r = git('push', '-q', 'origin', 'main');
    expect(r.out).toContain('baseline grown since');
    expect(r.code).not.toBe(0);
    // an honest commit on top of the remote pushes fine
    git('reset', '-q', '--hard', 'origin/main');
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 2;\n');
    git('commit', '-q', '-am', 'honest');
    expect(git('push', '-q', 'origin', 'main').code).toBe(0);
  });
});

// ---- N3: pre-push checks every pushed ref in full; pre-merge-commit checks merges ----
function withRemote() {
  const repo = gatedRepo();
  const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
  sh(remote, 'git', ['init', '-q', '--bare']);
  repo.git('remote', 'add', 'origin', remote);
  expect(repo.git('push', '-q', '--no-verify', '-u', 'origin', 'main').code).toBe(0);
  return repo;
}

describe('pre-push checks what is pushed', () => {
  it('P2: a violation committed with --no-verify and no baseline change cannot be pushed', () => {
    const { dir, git } = withRemote();
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'v');
    const r = git('push', '-q', 'origin', 'main');
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
    expect(r.code).not.toBe(0);
  });

  it('P4: pushing a dirty non-HEAD branch from a clean HEAD is blocked', () => {
    const { dir, git } = withRemote();
    git('checkout', '-q', '-b', 'dirty');
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'v');
    git('checkout', '-q', 'main');
    const r = git('push', '-q', 'origin', 'dirty');
    expect(r.out).toContain('no-upward-L1 lib/db/x.ts');
    expect(r.code).not.toBe(0);
  });

  it('P5: a dirty HEAD does not block pushing a clean branch', () => {
    const { dir, git } = withRemote();
    git('branch', 'clean');
    git('checkout', '-q', '-b', 'dirty');
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    rmSync(path.join(dir, '.dependency-cruiser-known-violations.json'));
    const { VITEST: _v, ...noVitest } = process.env;
    spawnSync('node', ['scripts/arch/check-deps.mjs', '--update', '--init'], { cwd: dir, env: noVitest });
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'v + laundered baseline');
    const r = git('push', '-q', 'origin', 'clean:refs/heads/clean2');
    expect(r.code, r.out).toBe(0);
  });

  it.each([['origin', 'master'], ['upstream', 'main']])('P8: the first push of a branch is compared with the main branch of its remote (%s/%s)', (name, main) => {
    const { dir, git } = gatedRepo();
    const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
    sh(remote, 'git', ['init', '-q', '--bare']);
    git('remote', 'add', name, remote);
    expect(git('push', '-q', '--no-verify', name, `main:${main}`).code).toBe(0);
    git('fetch', '-q', name);
    git('checkout', '-q', '-b', 'feat');
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    rmSync(path.join(dir, '.dependency-cruiser-known-violations.json'));
    const { VITEST: _v, ...noVitest } = process.env;
    spawnSync('node', ['scripts/arch/check-deps.mjs', '--update', '--init'], { cwd: dir, env: noVitest });
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'v + laundered baseline');
    const r = git('push', '-q', name, 'feat');
    expect(r.out).toContain('baseline grown');
    expect(r.code).not.toBe(0);
  });

  it.each(['fork/main is behind', 'origin/HEAD is a branch that is behind'])('P9: a clean branch cut from the newest main is not blocked when %s', (which) => {
    const { dir, git } = gatedRepo();
    const add = (name: string) => {
      const r = mkdtempSync(path.join(tmpdir(), 'remote-'));
      sh(r, 'git', ['init', '-q', '--bare']);
      git('remote', 'add', name, r);
    };
    add('origin');
    add('fork');
    git('push', '-q', '--no-verify', 'fork', 'main');
    git('push', '-q', '--no-verify', 'origin', 'main:develop');
    // origin/main moves on, with an entry its owner approved
    writeFileSync(path.join(dir, 'lib/db/x.ts'), VIOLATION);
    rmSync(path.join(dir, '.dependency-cruiser-known-violations.json'));
    const { VITEST: _v, ...noVitest } = process.env;
    spawnSync('node', ['scripts/arch/check-deps.mjs', '--update', '--init'], { cwd: dir, env: noVitest });
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'approved');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('fetch', '-q', '--all');
    const fork = which.startsWith('fork');
    if (!fork) git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    git('checkout', '-q', '-b', 'feat');
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 9;\n');
    git('commit', '-q', '-am', 'fine');
    const r = git('push', '-q', fork ? 'fork' : 'origin', 'feat');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('skipped');
  });

  it('P10: a branch that deletes the gate is blocked, even when the fork it goes to never had it', () => {
    const { dir, git } = gatedRepo();
    for (const name of ['origin', 'fork']) {
      const r = mkdtempSync(path.join(tmpdir(), 'remote-'));
      sh(r, 'git', ['init', '-q', '--bare']);
      git('remote', 'add', name, r);
    }
    const gated = git('rev-parse', 'HEAD').out.trim();
    // the same history with an older commit from before the gate
    git('checkout', '-q', '--orphan', 'old');
    git('rm', '-rq', '--cached', '.');
    git('add', 'package.json');
    git('commit', '-q', '--no-verify', '-m', 'before the gate');
    git('push', '-q', '--no-verify', 'fork', 'old:main');
    const tree = git('rev-parse', `${gated}^{tree}`).out.trim();
    const adopted = git('commit-tree', tree, '-p', 'old', '-m', 'adopt').out.trim();
    git('push', '-q', '--no-verify', 'origin', `${adopted}:refs/heads/main`);
    git('fetch', '-q', '--all');
    git('checkout', '-q', '-f', '-b', 'feat', adopted);
    git('rm', '-rq', 'scripts/arch');
    git('commit', '-q', '--no-verify', '-m', 'gone');
    const r = git('push', '-q', 'fork', 'feat');
    expect(r.out).toContain('the gate was deleted');
    expect(r.code).not.toBe(0);
  });

  it('P7: no upstream and no origin/main: the full check runs, the ratchet is skipped with a note', () => {
    const { dir, git } = gatedRepo();
    const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
    sh(remote, 'git', ['init', '-q', '--bare']);
    git('remote', 'add', 'backup', remote);
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 3;\n');
    git('commit', '-q', '-am', 'docs');
    const r = git('push', 'backup', 'main');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('ratchet skipped');
  });
});

describe('pre-merge-commit', () => {
  it('a merge of two branches that loop only when combined is blocked', () => {
    const { dir, git } = gatedRepo();
    mkdirSync(path.join(dir, 'lib/catalog'), { recursive: true });
    mkdirSync(path.join(dir, 'lib/careers'), { recursive: true });
    writeFileSync(path.join(dir, 'lib/catalog/c.ts'), 'export const c = 1;\n');
    writeFileSync(path.join(dir, 'lib/careers/k.ts'), 'export const k = 1;\n');
    git('add', '-A');
    expect(git('commit', '-q', '-m', 'two features').code).toBe(0);
    git('checkout', '-q', '-b', 'a');
    writeFileSync(path.join(dir, 'lib/catalog/a.ts'), "import { k } from '@/lib/careers/k';\nexport const a = k;\n");
    git('add', '-A');
    expect(git('commit', '-q', '-m', 'catalog uses careers').code).toBe(0);
    git('checkout', '-q', '-b', 'b', 'main');
    writeFileSync(path.join(dir, 'lib/careers/b.ts'), "import { c } from '@/lib/catalog/c';\nexport const b = c;\n");
    git('add', '-A');
    expect(git('commit', '-q', '-m', 'careers uses catalog').code).toBe(0);
    const r = git('merge', '--no-ff', '-q', '-m', 'merge a', 'a');
    expect(r.out).toContain('module-loop');
    expect(r.code).not.toBe(0);
  });
});

describe('pre-push and branches that predate the gate', () => {
  // main: P0 (no scripts/arch) -> G1 (gate arrives); pushed as origin/main.
  function preGateHistory() {
    const { dir, git } = gatedRepo();
    const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
    sh(remote, 'git', ['init', '-q', '--bare']);
    git('remote', 'add', 'origin', remote);
    git('checkout', '-q', '--orphan', 'pre');
    git('rm', '-r', '-q', '--cached', 'scripts/arch');
    expect(git('commit', '-q', '--no-verify', '-m', 'pre-gate').code).toBe(0);
    git('checkout', '-q', '-b', 'gated');
    git('add', 'scripts/arch');
    expect(git('commit', '-q', '--no-verify', '-m', 'gate arrives').code).toBe(0);
    expect(git('push', '-q', '--no-verify', 'origin', 'gated:main').code).toBe(0);
    return { dir, git };
  }
  it('a branch forked before the gate existed pushes with a note', () => {
    const { dir, git } = preGateHistory();
    git('checkout', '-q', '-b', 'feat', 'pre');
    writeFileSync(path.join(dir, 'lib/domain/d.ts'), 'export const d = 4;\n');
    git('commit', '-q', '--no-verify', '-am', 'old feature work');
    const r = git('push', 'origin', 'feat');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('branch predates the layer gate; not checked');
  });
  it('a branch that deleted the gate is still blocked', () => {
    const { git } = preGateHistory();
    git('checkout', '-q', '-b', 'del', 'gated');
    git('rm', '-r', '-q', 'scripts/arch');
    git('commit', '-q', '--no-verify', '-m', 'drop the gate');
    const r = git('push', 'origin', 'del');
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('push blocked');
  });
});
