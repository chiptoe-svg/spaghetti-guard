# Finding the same function written more than once

Agents often write a helper that already exists, because they did not know it was there. The harm is not the extra lines. It is that the copies drift apart: one gets the fix, the others do not. The result here is a report, and small commits after the owner's yes. **Never a check that blocks:** whether two functions should be one is a judgment.

Work down the list and stop when it stops paying.

## 1. Copies

`measure.mjs` lists them under "same function in more than one place" (all of them in `--json`, under `duplicates`). It reads TypeScript, JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`) and Python; not `.vue` or `.svelte`. It compares whole functions that have a name (in JavaScript not constructors, which depend on their class), and leaves out formatting, comments, type annotations and the names of a function's own variables. Names from outside must be the same, so functions that differ in the helper they call or the table they read are not listed. Short ones, of about one line, are listed only when there are four or more, and the very shortest never.

**A plain JavaScript repo without `typescript`:** the script needs it to read functions, and says so when it finds none. Run `npm ci --ignore-scripts` in the skill's own folder; nothing has to be installed in the repo.

Same text is not always same meaning. Look up every name the function takes from outside: two files can each have their own `read` or `LIMIT`.

## 2. The same job, written differently

No text comparison finds these. In the trial below step 1 found none of the nine. One folder or area at a time:

1. **List the functions:** `node ~/.claude/skills/spaghetti-guard/reference/measure.mjs --functions <folders>`. Names and arguments only, so about 2,500 functions fit in 100 KB.
2. **Group them by the job they seem to do.** Look for the same verb and thing under different names (`openBrowser`, `openUrl`, `openInBrowser`), and for the usual suspects: reading settings, running a command, opening a link, retrying, formatting a date, a size or a time, turning an error into text, walking a folder. Where a name says nothing, read the function and write one line: what it takes, what it gives back, what it changes.
3. **Read the code of every function in a group.** A group made from names is a lead, nothing more.
4. **Say how they differ.** Run them on the same awkward input where that is safe: empty, quoted, twice, missing. A difference nobody chose is the real find, often a bug in one of them.
5. **Check whether the shared version already exists.** Often it does, and the others are strays.

## 3. Copied blocks inside functions

For a run of lines repeated within longer functions, [jscpd](https://github.com/kucherenko/jscpd): `npx jscpd@5.4.4 <folders> --min-tokens 50`. Expect noise, and do not use it in place of step 1: of the 17 groups that step found in the trial, it caught 3 at 50 tokens, and 12 at 30 tokens in a list of 304 pairs.

## Merge, or leave alone

**Merge** when a fix in one would be wanted in all. Differences that matter become a parameter, or stay in the caller.

**Leave alone,** and say why in the report:
- a copy made on purpose: a database migration, which must not change when the helper does; a script that has to run without the rest installed; a stricter version for a risky spot;
- one or two lines that say what they do (`sleep`, a one-line wrapper);
- functions that look alike today but answer to different people: one adapter per outside service;
- a merge that needs a flag for every caller, or an import that goes up a layer or closes a circle.

## The report

One table, the groups with a difference nobody chose first:

| Job | Where | How they differ | Keep | Advice |
|---|---|---|---|---|

Then the groups you left alone, with the reason, so the next run does not raise them again.

## After the owner's yes

One group per commit:

1. Pick the one to keep: the one with tests, the fixes and the comments, in the lowest place that all callers may import.
2. **Write a test for each difference first,** and let the owner choose which behavior wins. Replacing a copy that behaved differently is a change, not a move: say so in the commit.
3. Point the callers at it and delete the copies. Mocks of the old path must follow ([splitting.md](splitting.md), section 4).
4. Run the type check, the tests and `measure.mjs`: fewer groups, no new circle.
5. Add a line to the agent instructions on where the helper lives ("reading `.env`: `src/env.ts`"). Without it, the next session writes it again.

## What the trial found

NanoClaw, 435 TypeScript and JavaScript files without tests (2026-12-25 state), read by one Claude session:

- **Copies:** 17 groups, 46 functions. The largest is a 21-line helper, twice. One of them is a migration, and right to be a copy.
- **Same job** (`setup` and `scripts`, 879 functions at the top level of their files): 17 groups by name. After reading the code, 9 were the same job, 4 a matter of taste, and 4 not the same after all.
- **The best find:** several readers of `.env`. Three were run on one test file and disagreed on all three cases tried: a value in quotes, a key that stands there twice, and spaces around a name. The shared reader exists, and its own comment says it is there so that nobody writes a second parser.

On docling (361 Python files) the first step found 41 groups, among them most methods of one model class that stands in two files. Those groups were not read one by one. Two repos are examples, not proof.
