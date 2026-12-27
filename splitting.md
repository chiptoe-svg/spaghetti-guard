# Splitting a file that has grown too long

For files `measure.mjs` lists as long. The commands are for TypeScript and JavaScript; [Python](#python) has its own at the end. `cleanup.md` is for tangled imports; this is for one file that does too much. Every step is a pure move: the program does the same thing before and after.

## 1. Pick the file

- **Take the long file that changes most often now.** `measure.mjs` prints both numbers, and names the busiest long files, by the last 100 commits. A file it calls **new here** has lost its history: code moved out of a busy file starts again at 1, so look at the file it came from. A long file nobody touches costs little; leave it.
- **Leave it alone** when it is long but simple: a table of data, a list of routes, generated code, one page template. Say so in the agent instructions, so nobody "fixes" it later.
- One file at a time, on its own branch, with no feature work mixed in. Ask the owner first if other sessions have open work in it: a split conflicts with everything.

## 2. Before touching it

1. Find its tests and run them. Check first whether they write to a live database, call paid services, or run the repo's own install, update or uninstall scripts (in one trial the full suite emptied `node_modules`). If so, run only the safe ones.
2. If the part you will move has no test, write a few that pin down what it does now, wrong or not. If that is not possible, move only declarations with no state (step 4, rows 1 to 3).
3. Record the starting point: lines, tests passing, and file-level circles from `measure.mjs`.

## 3. Draw the map

List the top-level declarations with their line ranges, and for each: which others it uses, who uses it, and whether it is exported. Then mark:

- **State:** every top-level `let`, `Map`, `Set`, cache, timer or handler slot, and which functions touch it. A piece of state and everything that touches it moves **together**, to one file. Two copies of a module variable is the classic way a split breaks a program.
- **Groups:** declarations that use each other and little else. Usually there are comments or a shared word in the names (`splitCard`, `splitForLimit`, `SplitStore`). Each group is a candidate file.
- **The core:** what is left once the groups are out. It keeps the old file name.

Show the owner the groups with a name for each, and the order. A good name says what the code is about (`card-text`, `membership`). If the only name that fits is `utils`, `helpers` or `part2`, it is not a group yet.

## 4. Move the groups, easiest first

| | Move | Watch for |
|---|---|---|
| 1 | Types and constants used in several places | Values that are computed when the file loads |
| 2 | Pure functions (output depends only on input) | |
| 3 | A group with no state | |
| 4 | A group with its own state | All of the state, and everything that touches it, in one move |
| 5 | A step out of a long function (section 5) | |

One group per commit:

1. Create the new file and move the code **unchanged**: same names, same comments, same order. Add only imports and `export`. **If the old file starts with a directive** (`'use client'`, `'use server'` in Next.js), decide whether the new one needs it: without `'use server'`, a moved function is no longer a server action, so there it almost always does.
2. **The new file must not import the old one, not even a type.** If it needs something from there, that thing belongs in the new file, in a third one, or in a parameter. Otherwise you have made a circle. Settings types are the usual trap: instead of importing the old file's `Config`, name the two or three fields the code reads.
3. Callers elsewhere keep working: in the old file, re-export what it used to export (`export { x } from './new-file.js'`). That line does not make `x` usable inside the old file; where it is still used there, import it too. Do not re-export things that were private.
4. Tests that mock or import the old path: a mock must point at the file where the code now lives. Never change what a test expects.
5. Run the type check **and** the file's tests: each catches mistakes the other misses. Use the repo's own type check script. If there is none, `npx tsc --noEmit --noUnusedLocals`, which also lists the imports the old file no longer needs; remove them in the same commit. **Make sure it checks something:** with a `tsconfig.json` that only has `references` (a stock Vite app), that command checks no file and passes. Name the real one (`-p tsconfig.app.json`). Put in a wrong type once and see it fail.
6. Check that it was a pure move. `git add` the new file first, or git does not see it, then:

   ```sh
   git diff --cached --color=always --color-moved=dimmed-zebra --color-moved-ws=ignore-all-space | grep $'^\e\\[3[12]m'
   ```

   It prints only the lines that were **not** just moved (bash or zsh). Those should be imports, exports and re-exports, nothing else.
7. Commit, with the line counts before and after in the message.

## 5. A function that is too long

Moving top-level code does not shorten a 500-line function. Take steps out of it, one at a time:

1. Find a run of lines with one purpose, often under its own comment. List what it reads from outside itself and what it changes.
2. **If it reads a few things and gives back one,** make it a function that takes them as parameters and returns the result.
3. **If it changes variables the rest of the function also uses,** stop. Either move those variables and everything that touches them out together, or leave it. Do not pass setters around to force it.
4. **For a function that returns many closures over shared variables** (a factory), start with the inner functions that read only its parameters: they come out with those as arguments. Then group the shared variables by who uses them. A variable used by only two or three closures moves out with them, into its own smaller factory. What they all share stays, or is passed in as one named object.
5. More than about four parameters means the cut is in the wrong place.
6. Watch early `return`, `await`, `this`, `break` and `try`/`catch`: a step that contains one of these does not mean the same thing once it is its own function.

These are not pure moves, so each needs a test that covers it, and a commit of its own.

## 6. A worked example

A 1,724-line chat adapter (1,141 lines of code) with 344 tests around it, split in seven commits: message splitting, retry progress, a cache with its own state, card building, a logger, turning a message into the host's format, and redrawing a finished card. The last two came out of its 507-line main function.

- The file went to 764 lines of code and the function to 424. The new files hold 45 to 78 each.
- All 344 tests passed after the last step, and no test was edited.
- It made two mistakes, both caught by step 5 and `measure.mjs`: a type borrowed from the old file closed a circle, and a function was re-exported but no longer imported where it was still used.
- It is still over 500. What is left is one subject, the adapter itself, with state shared by most of its functions. That is a fair place to stop for a day, and the next piece needs the owner.

## 7. When to stop

Stop when each file has one subject you can name, even if one is still over the limit. Do not cut in the middle of a subject to reach a number: two files that must always be changed together are worse than one long one.

Then:
- Run the whole test suite and `measure.mjs` again. There should be no new circles.
- Add a line for each new file to the repo's agent instructions ("card text and message splitting: `src/channels/card-text.ts`"). Without it, the next feature goes back into the old file.
- Report: lines before and after, files, tests, circles, and what you left alone and why.

## Python

The same steps, with these in place of the commands in section 4:

- **Keep old names working:** `from .new_module import name` in the old file. Mark a name that is only passed on, `# noqa: F401`.
- **Check:** `ruff check --select F401,F811,F821` finds names the new file still needs (F821) and imports the old file no longer needs (F401). Do not add `--fix`: it deletes the names you pass on. Then the repo's own type checker, if it has one, and the tests.
- **Pure-move check:** the same `git diff` command works.

What goes wrong in Python only:

- **A mock at the old path stops working without an error.** `mock.patch("app.old.now")` no longer reaches a function that moved and calls `now` in its new file. Point the mock at the new file, and check that the test still fails when the code is broken.
- **A module variable that is reassigned does not follow.** `from .new_module import count` copies the value once; after `global count; count += 1` the old file still shows the first value. Leave the old name out, and have callers read `new_module.count`.
- **Names saved outside the code:** pickles, Celery task names, Django models and entry points in `pyproject.toml` hold the module path. Search for the old path as text before moving a class or a task.
- **Circles show up when the program starts,** not in a type check. Import each one **in a process of its own**, because the first import can hide a circle from the second: `python -c "import app.old"`, then `python -c "import app.new_module"`.

Tried on one group in a 637-line module: four functions out, 216 tests passing before and after. The check found the two imports the new file lacked, and named one passed-on name that `--fix` would have deleted.
