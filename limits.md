# Limits: package boundaries, and size if you ask for it

**A guard you can install, not a step everyone takes.** Use it when there is one clear-cut rule the owner wants held on every commit, usually "only this folder talks to the database". With only that rule and a linter in place, "One rule" in [SKILL.md](SKILL.md) is lighter; take this when the list of today's violations must not grow, or the repo has both JavaScript and Python.

**Leave size out unless the owner asks for it.** Size is better read from `measure.mjs` now and then: on every commit it fired on a third to a half of all changes until the big files were split, and after that there was little left to guard. A trial of the warnings found no repo that suited it (#12), so whether agents act on them is not known.

For TypeScript, JavaScript and Python. Needs no layer table, works on a flat repo, and stacks with any pick above, **none** included. It fits when `measure.mjs` reports a database package used in several places.

- **Boundaries:** only the named folders may import a package, use a global such as `fetch`, or read `process.env` (`os.environ` in Python).
- **Size, off in the sample settings:** files and functions over a limit, and listed ones that keep growing. Blank lines, comments and docstrings do not count, nor, for functions, lines that hold only template text or the inside of a long string.
- **A "where things go" section** in `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`, written from the same settings, so an agent knows the rules before it writes.

ESLint's stock rules detect, and Python's own parser for Python files; `limits.mjs` keeps the list of what is there today. The repo's own ESLint config is neither read nor changed.

## How firm: a level for each rule

| Preset | Boundaries | New oversized file | New oversized function | Growth of a listed one |
|---|---|---|---|---|
| `advise` | warn | warn | warn | warn |
| `balanced` (default) | block | warn | warn | warn |
| `strict` | block | block | block | warning at commit, refused at push |

`levels` in the settings takes a preset name, or an object such as `{ "newFile": "block" }` for single rules (`boundaries`, `newFile`, `newFunction`, `growth`; the rest stay as in `balanced`). A boundary can have its own `level`. If one rule gets in the way, turn down that rule, not the preset. Loosening a level prints a notice, because the owner must approve it.

Boundaries are clear-cut and fired seldom in the trials, so they block. Size is a judgment: in the trials, growth of files that were already huge fired on a third to two thirds of all changes, and a gate like that gets bad splits or `--no-verify`.

## Set it up

1. **Agree on the settings with the owner.** Copy `reference/limits.config.json` to the repo root and edit it:
   - `languages`: `js` (TypeScript too), `python` or both. Name only what the repo has: one stray `.js` file in a Python repo would ask for ESLint. Left out, it means `js` only.
   - `folders`: where the code is (`.` for the whole repo). `ignore`: generated or vendored code, by path.
   - `boundaries`: the sample has one, the database. Make it true here, and **keep it to one** at first. Each needs `name`, `only` (folders or files) and at least one of `packages`, `globals`, `env: true`. `why` ends up in the message. For Python, `packages` takes the name in the `import` line (`psycopg2`, `google.cloud.storage`), not the one pip uses, and `globals` does nothing: name `requests` or `httpx` instead. `env: true` was too noisy in the first trial app. `only` takes files as well as folders: a file that imports the driver just to recognize its errors belongs there (`"only": ["src/db", "src/retry.ts"]`), or it will be the first wrong block.
   - `maxFileLines`, `maxFunctionLines`: not in the sample; each is off when left out. 500 and 100 are judgment, not measured optima. Split the worst file first ([splitting.md](splitting.md)). `noFunctionLimit`: files where long functions are normal, such as route lists.
   - `growthAllowance`: how far a listed file or function may stand above its listed number before it counts as growth. The number never rises, so this is spent once.
   - `places`: one line per folder on what belongs there.
2. **Copy** `reference/limits.mjs` and `reference/measure_python.py` to `scripts/arch/` and `reference/hooks/limits-gate.sh` to the hook folder (`chmod +x`). Add `eslint` (9 or later) and `typescript-eslint` as devDependencies if the repo lacks them; with pnpm, add `typescript-eslint` even when a shared config such as `eslint-config-next` brings it in, because pnpm does not make it reachable. A repo with only Python needs neither: it needs `node` and Python 3.8 or later. The repo's `.venv` or `venv` is tried first, then `python3`; a file one of them cannot read goes to the next. Add `scripts/arch/` to the repo's own ESLint (or Ruff) ignores: it is a copy, not the repo's code.
3. **Forecast, then choose:** `node scripts/arch/limits.mjs --replay` runs the last 100 changes on the main line through the rules and prints how often each would have fired and what each preset would have refused. It needs only the settings, and takes a minute or so. Show the owner. A rule that fires often should warn. A rule that never fired is harmless to block, but nothing in this repo shows it is needed. With fewer than 50 changes it does not judge.
4. **Create the list:** `node scripts/arch/limits.mjs --update --init`. If nearly everything is listed, the settings are wrong: change them and run it again (allowed until the list is committed).
5. **Write the section:** `node scripts/arch/limits.mjs --guide AGENTS.md`, or `CLAUDE.md` (the default) or `GEMINI.md`: the file that the agents in this repo read.
6. **Call it from the hooks,** right after the `#!` line and before anything that can `exit 0` (a hook that does nothing unless it is on a certain branch, say). If `core.hooksPath` is set already, that folder is the place:
   - `pre-commit` and `pre-merge-commit`: `"$(dirname "$0")/limits-gate.sh" commit || exit 1`
   - `pre-push`, which has to hand git's input on to whatever follows:

     ```sh
     refs=$(cat)
     printf '%s\n' "$refs" | "$(dirname "$0")/limits-gate.sh" push "$1" || exit 1
     exec <<REFS
     $refs
     REFS
     ```
   - Before setting `core.hooksPath` in a repo that did not use it, look in `.git/hooks`: hooks there (pre-commit framework, Git LFS) stop running, without a word. Call them from the new hook files.
   - If a hook does not exist, create it with `#!/bin/sh` and that line, and `chmod +x` it. `core.hooksPath` must point at the folder in every clone ([layers.md](layers.md), Setup, step 5). With `ignore-scripts=true` in `.npmrc`, npm skips the `prepare` script that sets it: run `git config core.hooksPath <folder>` by hand in each clone. `limits.mjs`, run by hand, says so when a clone does not call the hook.
7. **Commit** the settings, list, script, hooks and section together.
8. **Prove it:** add a forbidden import, commit, and see it refused. Undo it.
9. **CI, if any:** `node scripts/arch/limits.mjs --commit HEAD --base origin/main`, with enough history for a merge base.

## Working with it

- After making something smaller, run `node scripts/arch/limits.mjs --update` and stage the list, which locks the gain in.
- Changing settings: edit, run `--update`, commit both. For a rule that blocks, only code that was already committed can enter the list, so new code and the settings that would excuse it cannot arrive together. For a push, "committed" means already on a remote: push the older code first, then the settings.
- Undoing a change that made something smaller counts as growth once the smaller number is on the remote. For a rule that blocks, that is the owner's call: `--no-verify` once, or that rule on `warn`.
- A Python file that this machine's Python cannot read stops only the changes that touch it, or that change a boundary it is listed under. Otherwise it is a warning.
- A new entry in the list of a rule that only warns is let through, with a warning.
- `node scripts/arch/limits.mjs --log` says what the hooks warned about and refused in this clone, and how much of it was fixed since. The log is in the `.git` folder and is never committed.
- A warning is printed when a commit or push touches the file. Run by hand, the check shows all of them.
- It took 1 to 2 seconds a commit in the trial apps (90 and 133 files) and about 5 on 385 files. 361 Python files took 5 seconds, 5,000 took 32, at each commit and again at push: too slow for a repo that size.

## What it does not stop

`--no-verify` on push, `core.hooksPath` overrides and an unstaged edit to the hook file, as for the layer gate ([layers.md](layers.md)). Also:
- whatever only warns;
- a list that was grown by hand and reached any remote without the hook (`--no-verify`, a clone without hooks): from then on its entries count as approved, on every branch that has them;
- a commit that changes `limits.mjs` or the settings: it is judged by the changed version, with a notice at commit and at push;
- access through a wrapper: if `src/db` exports a raw connection, anyone may use it;
- network calls inside a package that is not named; aliases (`const p = process`, `import * as p from 'node:process'`); a `createRequire` result under an unusual name; package.json `imports` and npm aliases; paths built at run time;
- in Python: `from google import cloud` and then `cloud.storage`, `from os import *`, `os.environ` through a second name (`e = os.environ` counts once, uses of `e` do not), packages reached through relative imports, and imports under `if TYPE_CHECKING:`, which are let through on purpose;
- tests (in Python `test_*.py`, `*_test.py`, `conftest.py` and `tests/` folders), `_pb2.py`, `.pyi`, `.pyw`, scripts without an ending, notebooks, `.d.ts`, `.min.js`, `.vue` and `.svelte` files. Renaming a listed file to a test name takes it out, with a notice;
- code written as text inside a template or a long f-string, and long lambdas in Python: only the file limit sees them;
- a function that shrank making room for a renamed or unnamed one in the same file, until `--update`;
- code split badly, or lines joined, to get under a limit. Read the change.

Not tried on a monorepo.

## When it speaks

| Message | What to do |
|---|---|
| `warning:` before any of these | It did not stop the commit. Act on it now, or tell the owner why not. |
| `file-too-long` / `function-too-long` | Put the new code in its own file or function, or move something out first. Split where the subject changes, not where the count runs out ([splitting.md](splitting.md)). |
| `boundary <name>` | Put the call in a folder the message names and import that. |
| `list grown` / `listed file renamed` / `is gone` | Never add to the list by hand. After a rename or deletion, stage it, run `node scripts/arch/limits.mjs --update` and stage the list. |
| `!!! ... the owner must approve this` | Not a block. Tell the owner. |
