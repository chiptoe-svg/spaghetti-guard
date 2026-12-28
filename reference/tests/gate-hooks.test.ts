// The helper that hands the repo's hooks to the other tests must not hide a bad copy of them.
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
  it('refuses a pre-commit that never sets staged_all', () => {
    expect(() => installGateHooks(repoWith('pre-commit', (t) => t.replace(/^staged_all=.*\n/m, '')), temp())).toThrow('does not set staged_all');
  });
  it.skipIf(process.platform === 'win32' || HOOKS !== '.githooks')('refuses a hook git would skip', () => {
    const dir = repoWith('pre-push', (t) => t);
    chmodSync(path.join(dir, HOOKS, 'pre-push'), 0o644);
    expect(() => installGateHooks(dir, temp())).toThrow('is not executable');
  });
});
