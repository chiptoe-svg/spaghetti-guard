// Puts the gate's own hook code into a temp repo. The repo that runs these tests may do more in its
// hooks (a linter, a formatter) that cannot work in a temp repo, so only what stands between the
// gate's markers is taken, from the repo's real hooks: a bad copy still fails the tests.
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The folder this repo keeps its hooks in. */
export const HOOKS = '.githooks';
const STAGED = "staged_all=$(git diff --cached --name-only --diff-filter=ACMRD)\n";

/** The marked block `name` of hook file `hook`, markers included. */
function block(root: string, hook: string, name: string) {
  const file = path.join(root, HOOKS, hook);
  const text = readFileSync(file, 'utf8');
  const from = text.indexOf(`# >>> ${name}`);
  const endMark = `# <<< ${name} <<<`;
  const end = text.indexOf(endMark, from);
  if (from < 0 || end < 0) throw new Error(`${HOOKS}/${hook} has no block "# >>> ${name} … ${endMark}": copy it again, markers included`);
  // Two slips that would leave the block in place and the gate off.
  if (name === 'layer-gate' && !/^\s*staged_all=/m.test(text.slice(0, from))) throw new Error(`${HOOKS}/${hook} does not set staged_all above the layer-gate block: the gate would see no staged files and pass`);
  if (HOOKS === '.githooks' && process.platform !== 'win32' && !(statSync(file).mode & 0o100)) throw new Error(`${HOOKS}/${hook} is not executable, so git skips it: chmod +x`);
  return `${text.slice(from, end + endMark.length)}\n`;
}

export function installGateHooks(root: string, dir: string) {
  const to = path.join(dir, '.githooks');
  mkdirSync(to);
  for (const f of ['layer-gate.sh', 'limits-gate.sh']) {
    if (existsSync(path.join(root, HOOKS, f))) cpSync(path.join(root, HOOKS, f), path.join(to, f));
  }
  const put = (hook: string, body: string) => writeFileSync(path.join(to, hook), `#!/bin/sh\n${body}exit 0\n`, { mode: 0o755 });
  put('pre-commit', STAGED + block(root, 'pre-commit', 'layer-gate'));
  put('pre-merge-commit', `${STAGED}[ -z "$staged_all" ] && exit 0\n${block(root, 'pre-merge-commit', 'layer-gate')}`);
  put('pre-push', block(root, 'pre-push', 'layer-gate pre-push'));
}
