// The helper that hands the repo's hooks to the other tests says so when a copy is plainly wrong.
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOOKS, installGateHooks } from './gate-hooks';

const ROOT = path.resolve(__dirname, '../..');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'gate-hooks-'));
  dirs.push(d);
  return d;
};
/** A repo with this repo's hooks, one of them changed. */
function repoWith(hook: string, change: (text: string) => string) {
  const dir = temp();
  cpSync(path.join(ROOT, HOOKS), path.join(dir, HOOKS), { recursive: true });
  const p = path.join(dir, HOOKS, hook);
  writeFileSync(p, change(readFileSync(p, 'utf8')));
  return dir;
}

describe('gate-hooks.ts', () => {
  it("takes the gate's block and leaves the repo's own steps", () => {
    const from = repoWith('pre-commit', (t) => t.replace(/^(#!.*\n)/, '$1npx eslint . || exit 1\n'));
    const to = temp();
    installGateHooks(from, to);
    const got = readFileSync(path.join(to, '.githooks/pre-commit'), 'utf8');
    expect(got).not.toContain('npx eslint');
    expect(got).toContain('. "$layer_gate"');
  });
  it('refuses a hook without the block', () => {
    for (const hook of ['pre-commit', 'pre-merge-commit', 'pre-push']) {
      expect(() => installGateHooks(repoWith(hook, () => '#!/bin/sh\nexit 0\n'), temp()), hook).toThrow(`${hook} has no block`);
    }
  });
  it('refuses a hook that never sets staged_all', () => {
    for (const hook of ['pre-commit', 'pre-merge-commit']) {
      expect(() => installGateHooks(repoWith(hook, (t) => t.replace(/^staged_all=.*\n/m, '# staged_all=\n')), temp()), hook).toThrow('does not set staged_all');
    }
  });
  it.each(['export staged_all=$(x)', 'readonly staged_all=$(x)', 'if true; then staged_all=$(x); fi', 'cd . && staged_all=$(x)'])('accepts %s', (line) => {
    expect(() => installGateHooks(repoWith('pre-commit', (t) => t.replace(/^staged_all=.*\n/m, () => `${line}\n`)), temp())).not.toThrow();
  });
  it('refuses a hook that always ends before the block, and accepts one that ends there only sometimes', () => {
    const above = (lines: string) => repoWith('pre-commit', (t) => t.replace(/^(#!.*\n)/, (first) => first + lines));
    expect(() => installGateHooks(above('echo done\nexit 0\n'), temp())).toThrow('ends before the layer-gate block');
    expect(() => installGateHooks(above('if [ -n "$CI" ]; then\nexit 0\nfi\n'), temp())).not.toThrow();
    expect(() => installGateHooks(above('[ -n "$CI" ] && exit 0\n'), temp())).not.toThrow();
  });
  it.skipIf(process.platform === 'win32' || HOOKS !== '.githooks')('refuses a hook git would skip', () => {
    const dir = repoWith('pre-push', (t) => t);
    chmodSync(path.join(dir, HOOKS, 'pre-push'), 0o644);
    expect(() => installGateHooks(dir, temp())).toThrow('is not executable');
  });
});
