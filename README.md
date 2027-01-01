# spaghetti-guard

An [agent skill](https://agentskills.io) for codebases that are turning into spaghetti code, or that you want to keep clean. It does two things. **It checks:** it measures the mess, names the files, loops and copied functions that cost you most, says what got worse since last time, and guides cleaning them up in small safe steps. **And it can guard:** where a rule is worth holding, it installs git hooks or a lint rule that stop new mess at commit. Every repo can use the check; only some need a guard.

- **Start with the check,** before a large feature or once a month: ask your coding agent to "do a full checkup of this repo with spaghetti-guard". It changes nothing.
- **For any coding agent that reads `SKILL.md`,** such as Claude Code, Codex or Cursor. The scripts are plain Node and Python, so you can also run them by hand. So far it has only been tried with Claude Code; reports from other agents are welcome.
- **It reports and proposes.** Nothing is changed or installed without your yes, and "nothing needed" is an answer it can give.
- **Install a guard** when the check points to one and you want to be held to it.
- **How it was tested:** the reports from trying it on real repos are public issues, with their problems as well as their finds: [trial reports](https://github.com/chiptoe-svg/spaghetti-guard/issues?q=label%3A%22trial+report%22).

## Full checkup

Ask for one thing: **"do a full checkup of this repo with spaghetti-guard"**.

| | What it looks at | When |
|---|---|---|
| **Measure** | Long files and functions, import loops, copied functions, files only tests use, database access all over | Always |
| **Trend** | What got worse or better since last month, copies that drifted apart first | Always |
| **Duplicate search** | The same job, written differently | Slower, so offered only when something points to it |
| **Test audit** | Slow, useless and missing tests | Slower, so offered only when something points to it |
| **Guard** | Keeps a rule from being broken again | Offered when the repo has a rule worth holding |

You get a one-page report with at most three things worth fixing, each checked in the code first. "Nothing needs fixing" is a real answer. Each part can also be asked for on its own; the sections below say what it does.

## Two kinds of spaghetti

"Spaghetti code" means code that is tangled, so that you cannot change one part without breaking something far away. The tangle comes in two kinds, and each needs a different tool.

| | Spaghetti between files | Spaghetti inside a function |
|---|---|---|
| **What it looks like** | Files and folders import each other in every direction. The database code reaches up into a feature, a feature reaches into the screens, and two areas each need the other. | One function is hundreds of lines long, with `if` inside `if` five levels deep, callbacks inside callbacks, and shared variables changed from anywhere. |
| **Why it hurts** | Nothing can be changed, tested or reused alone, because everything drags everything else along. | The function is hard to read and hard to test, and a fix in one branch breaks another. |
| **Is it clear-cut?** | Yes. Each import either breaks the rules or it doesn't, so a check can block it. | No. Whether a function is "too complex" is a judgment call: a long function can be clear, and a short one can be a mess. |
| **Tool** | This skill: measure, clean up, and a guard where it is worth it. | This skill finds long files and functions and guides splitting them (`splitting.md`). For a standing check, size limits (`limits.md`, off unless you ask for them) or ESLint's own rules (below). |

## Which guard, if any

The skill measures the repo first, then offers the lightest guard that catches the tangles it actually has. The full guard earns its keep in a single-package app with real layers (data, services, features, screens); elsewhere it is overhead.

| Repo | What the skill offers to install |
|---|---|
| Tiny, no circles; a monorepo; or a boundary that is a process call, not an import | Nothing (it says why) |
| One boundary that must hold ("core never imports ui") | One stock lint rule |
| One package that only one folder may use ("only `src/db` talks to the database") | The same lint rule, or the lighter guard in `limits.md` when today's exceptions must not grow or the repo mixes JavaScript and Python |
| Flat or small, with circular imports between files | dependency-cruiser's stock circular-import rule, with today's circles grandfathered |
| Python with layers or an import loop | import-linter's layer and loop contracts, with today's violations grandfathered |
| Single-package TS/JS with real layers | The full guard below |

## Files that only grow

In many AI-written apps the mess is not the imports. It is a few files that only ever get longer. The measuring step (TypeScript, JavaScript and Python) lists the longest files and functions and how often each changes, so you know which one is worth splitting: the long file that changes all the time, not the long file nobody touches.

`splitting.md` is the step-by-step guide: map the file, find the groups that belong together, move them out one at a time without changing what the program does, and know when to stop.

## Tests that only pile up

Agents add tests with almost every change, and nothing pushes them to remove any. `tests.md` is a guide for an audit: where the time goes, code that only its own tests keep alive, tests that cannot fail, and, by breaking the code on purpose, faults that no test notices.

## The same helper, written again

Agents often write a helper that already exists. The copies then drift apart: one gets the fix, the others do not. The measuring step lists functions that stand in more than one place, even with other variable names. `duplicates.md` goes on to the ones no text comparison can find: the same job, written differently. It has you run them side by side on awkward input and look at where they disagree. Ask your agent to "look for duplicate functions with spaghetti-guard".

## Is it getting better or worse?

Ask your agent "what got worse since last month? Use spaghetti-guard". The trend report measures an older commit and today's files with the same script, and lists what changed: new long files, new import loops, new copies, and what was cleaned up. Nothing is saved in the repo, and it never blocks.

## What the full guard does (spaghetti between files)

1. **Puts the code in floors, like a building.** For example: 0 basic types and rules, 1 database, 2 outside services, 3 features, 4 screens. Code may use its own floor or the floors below, never a floor above. Separate areas also may not depend on each other in a circle, where A needs B and B needs A. You decide the floors once, in one table.
2. **Puts a guard at the door.** A check runs on every commit, merge and push. It refuses a change that adds an upward import or a circle, names the import, and says how to fix it: move the shared code down a floor, or pass the dependency in from above. The check catches imports that try to route around it, through test files, folders it doesn't scan, or paths it can't resolve. It also catches renames, and edits left behind by other sessions.
3. **Grandfathers the existing mess, then shrinks it.** On day one the code already breaks the rules in places. Those spots go on a list of exceptions that may only get shorter: nobody can add to it. `cleanup.md` explains how to remove the exceptions one at a time by moving code, without changing what the program does.

It is a guard against honest mistakes by people and AI agents, not a security control. Someone determined to get around it can, for example with `git commit --no-verify`. `layers.md` lists exactly what it stops and what it doesn't.

## Cleaning up an existing mess

Setting up the guard stops new spaghetti; it doesn't remove the old. `cleanup.md` is the step-by-step guide for that. Every change is a pure move of code that makes the list of exceptions shorter and changes nothing about what the program does.

1. **Before touching anything.** Find out whether the repo's tests or build write to a live database or call paid services; if they do, use only the safe checks. Work in a separate copy of the repo (a git worktree). Record the starting counts. List every exception by kind, and by how many files pass through it.
2. **Fix the cheapest kinds first:**
   - types borrowed from screen files;
   - type-only imports;
   - small pure functions and constants;
   - validation schemas;
   - database query pieces, which move down to the database floor;
   - database code that calls services or features, which moves up to the feature that uses it most.
3. **Break the circles.** First find the single imports that hold a whole circle together; removing one of those often frees many areas at once. The order among the remaining features is the owner's decision.
4. **Avoid the traps:**
   - moved code can drag server-only code into the browser;
   - server-action markers change meaning when code moves;
   - guard tests are policy and are never edited to make a move pass;
   - test mocks must follow moved files;
   - never hide an import or change the floor table just to make a count drop.
5. **Every step:** move the code unchanged, run the type check and the safe tests, update the exception lists (they can only shrink), confirm the move was verbatim, and commit with the before and after counts.
6. **At the end:** write down each remaining exception and why it stays, report the counts, and get an independent review before merging.

`cleanup.md` covers the tangle between files. For breaking up long files and functions, see `splitting.md`.

## What other tools do (spaghetti inside a function)

ESLint, which most TypeScript and JavaScript projects already have, ships rules for this:

| Rule | What it limits |
|---|---|
| `complexity` | The number of paths through a function (each `if`, loop, `&&`, `case` adds one) |
| `max-depth` | How deeply blocks may nest |
| `max-lines-per-function` | Function length |
| `max-nested-callbacks` | Callbacks inside callbacks |
| `max-params` | The number of parameters |

The `eslint-plugin-sonarjs` plugin adds `cognitive-complexity`, a score that tracks how hard code is to read more closely than the raw path count.

Because these are judgment calls, turn them on as **warnings** at first, and tune the limits to the codebase. To make them blocking without fixing every old function first, use a "no worse than today" list, the same idea this skill uses for imports:

- **ESLint bulk suppressions** (built into recent ESLint 9 releases: `eslint --suppress-rule complexity`) record today's count of violations per rule per file in `eslint-suppressions.json`. A file whose count goes up fails, and entries that are no longer needed fail until pruned.
- **eslint-seatbelt** does the same with a line-per-entry file that merges more easily, and freezes the counts in CI.

Both count per file, not per function, so a new complex function can hide behind an old one that was fixed in the same file. Neither checks whether the list itself was edited to grow. This skill does not set these complexity rules up; it uses the same suppressions list only when you freeze the violations of one import rule (`SKILL.md`, "One rule").

## Related tools (spaghetti between files)

| Tool | What it does | How it differs from this skill |
|---|---|---|
| [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | Import rules and graphs for JS/TS | This skill is built on it. Its own known-violations list can shrink-only, but it does not notice a list that was grown and committed, and does not handle renames. |
| [eslint-plugin-boundaries](https://github.com/javierbrea/eslint-plugin-boundaries), Nx `enforce-module-boundaries`, Sheriff | Boundary rules between folders or packages | No grandfathering of today's violations, so they suit new code or code that is already clean. |
| Madge, `import/no-cycle` | Find import circles | File-level circles, not circles between areas. |
| ArchUnitTS, ts-arch | Architecture rules written as tests | No built-in grandfathering. Java's ArchUnit has one (`FreezingArchRule`), a direct ancestor of this idea. |
| import-linter (Python) | Layer and loop contracts for Python | The skill uses it as it is for Python repos. Its exception list fails when an entry goes stale, but nothing blocks adding one, so changes to it need review. |

What this skill adds is the protection around the list of exceptions: it is checked against the remote branch, on exactly what is staged, on merges and on every pushed commit, across renames, and against imports that route around the check.

## Credit

The core idea, a package graph in strict layers that never invert, generated from the real code and used to block violations, comes from [a post](https://x.com/tantaman/status/2135392044642365885) by Matt ([@tantaman](https://x.com/tantaman)) and his [sqlite-mvcc](https://github.com/tantaman/sqlite-mvcc) project, where the compiler itself rejects undeclared or forbidden package dependencies and prints the shortest chain that causes them. The shortest-chain message in this skill's loop check is borrowed from there.

Also drawn on: [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) (the import analysis underneath), ArchUnit's `FreezingArchRule`, the idea of looking for copied functions ([another post](https://x.com/tantaman/status/2135425710621917184) by Matt), and the ratchet approach behind ESLint bulk suppressions and [eslint-seatbelt](https://github.com/justjake/eslint-seatbelt).

## What's in the box

- `SKILL.md`: the measuring step, what to pick, and what to do when a commit is blocked.
- `splitting.md`: how to break up a file that has grown too long.
- `layers.md`: the full guard: what it stops and doesn't, and how to set it up.
- `tests.md`: how to audit a test suite: slow, useless and missing tests.
- `duplicates.md`: how to find the same function written more than once, and when to merge.
- `limits.md`: an optional, lighter guard: packages that only one folder may import, for TypeScript, JavaScript and Python. Size limits can be added. Each rule blocks or only warns, as you choose.
- `cleanup.md`: how to remove the existing exceptions safely, cheapest first.
- `reference/`: the working implementation to copy into a repo. It includes:
  - the measuring script (`measure.mjs`, with `measure_python.py` for Python) and the trend report (`trend.mjs`);
  - the full guard: the checker (dependency-cruiser 18.9.1 plus a check for circles between areas), its git hooks (a pre-commit snippet, pre-merge-commit and pre-push) and a layer graph generator (`pnpm lint:deps --graph`);
  - the lighter guard: `limits.mjs`, its hook script `limits-gate.sh` and sample settings;
  - the tests.

The full guard supports single-package TypeScript or JavaScript repos; in a monorepo with workspace packages the hook refuses to run rather than guess. The lighter guard works on flat repos and on Python, and has not been tried on a monorepo. "Which guard, if any" says what fits where.

## Install

**The skill,** once per machine. Clone it into the folder where your agent looks for skills:

```sh
# Claude Code
git clone https://github.com/chiptoe-svg/spaghetti-guard.git ~/.claude/skills/spaghetti-guard

# Codex, Cursor
git clone https://github.com/chiptoe-svg/spaghetti-guard.git ~/.agents/skills/spaghetti-guard
```

For another agent, look up its skills folder in its own documentation. Name the skill when you ask for it: some agents do not pick one by themselves. It needs `git` and Node, and `python3` (3.8 or later) for Python code.

**A guard,** per repo and only if you want one. Ask your agent to "check this repo with spaghetti-guard", look at the pick, and say yes to installing it. The steps it follows are in `SKILL.md` (one rule, circular imports, Python), `limits.md` (the lighter guard) and `layers.md` (the full guard).

## Versions

Releases are git tags (`v1.0`, `v1.1`, ...). A repo that adopts the guard should record the version it copied in its agent instructions (for example a "Layers" section in `AGENTS.md` or `CLAUDE.md`), so later fixes can be carried over. See `CHANGELOG.md`.

To run the tests from this repo: `npm ci`, then `npm test`. That lays `reference/` out in a temporary folder as a repo that has adopted the guard has it, and runs the tests there. In an adopting repo they run in place, as a `test:gate` script of their own (`layers.md`, Setup step 4 has the config).
