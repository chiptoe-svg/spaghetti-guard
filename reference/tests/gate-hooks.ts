// Puts the gate's own hook code into a temp repo. The repo that runs these tests may do more in its
// hooks (a linter, a formatter) that cannot work in a temp repo, so only what stands between the
// gate's markers is taken, from the repo's real hooks. So the tests do not show that git reaches the
// block in the real hook; layers.md, Setup, says how to prove that by hand.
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
  // Slips that leave the block in place and the gate off, or half off.
  const above = text.slice(0, from);
  if (name === 'layer-gate' && !/^[^#\n]*\bstaged_all=/m.test(above)) {
    const cost = hook === 'pre-commit' ? 'changes to the gate itself would go unannounced' : 'the gate would see no staged files and pass';
    throw new Error(`${HOOKS}/${hook} does not set staged_all above the layer-gate block: ${cost}`);
  }
  // Only the certain case: a bare exit with nothing opened before it.
  const stop = above.search(/^exit\b/m);
  if (stop >= 0 && !/^\s*(?:if|case|for|while|until)\b|[{(]\s*$|<</m.test(above.slice(0, stop))) throw new Error(`${HOOKS}/${hook} ends before the ${name} block: move the block above the exit`);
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
