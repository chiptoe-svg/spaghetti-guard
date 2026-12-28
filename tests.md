# Auditing a test suite

For a repo whose tests have piled up: slow to run, or added with every change and never removed. The result is a report, and small commits after the owner's yes. **Never a check that blocks:** whether a test is needed is a judgment, and an agent rewarded for fewer tests deletes the inconvenient ones.

Look for gaps as well as waste. In the first two audits (below) few tests were useless; the bigger finds were slow setup, code that only its own tests used, and faults that no test noticed.

## Rules

- Report first. Change nothing until the owner has seen it.
- **Never propose removing a test because it fails, or one that was added for a past bug.** Look it up: `git log -S'<test name>' -- <file>`.
- Check that the suite is safe to run before running it: live databases, paid services, scripts that install or delete.
- Break code only in a throwaway copy (`git worktree add --detach /tmp/audit`), never in the working tree. The copy has no installed packages: install them there, or link `node_modules` or the virtual environment.
- Nothing else running on the machine: a busy one makes tests time out, which looks like a finding. Agree on a time limit first. The breaking step took over an hour in a suite of 8 minutes.

## 1. Where the time goes

Cheapest, and often the largest gain. Run the suite once with a report per test (`vitest run --reporter=json`, `pytest --durations=0 -vv`) and list:

- total time, tests per file, the ten slowest;
- **cores used:** some runners leave one free, which on two cores means one file at a time;
- **the same expensive setup made again for every case** (a repo, a database, a server). Cases that only read the result can share one;
- **tests of code that was copied in** and changes only when a new version is copied. Give them their own script, run after an update;
- tests skipped for more than a month.

## 2. Code that only its tests use

Tests can keep dead code looking alive. `measure.mjs` lists files that only tests import, with everything only those use. Give it the test folder too, if that is a separate one: `measure.mjs src tests`. (This gate's own broken examples, `tests/arch/fixtures`, are left out by itself; for others like them, `--ignore <path>`.)

Before proposing to delete one, check what the import graph cannot see: a framework or a script that starts it by name, a string that builds its path, another package, and in a library the users. The script leaves out files that are named elsewhere in the repo and says so. Delete the file and its tests together, then measure again: removing one can uncover the next.

## 3. Tests that cannot fail

Candidates: no assertion, an assertion only about the test's own mock, an expected value computed by the code under test.

For code run as a command or behind one function there is a quick proof. Make two stand-ins, one that always reports success and one that always fails, and run the suite against each. **A test that passes against both cannot fail.** Make the stand-in's success look exactly like the real one, or the setup fails and the result says nothing. A test that passes only with "always success" is fine: it guards against false alarms.

## 4. Break the code and see who notices

The core of the audit. Do not only break code behind tests that look removable: break it **everywhere that matters**, because the breaks nobody notices are worth more than the tests nobody needs.

1. Write small breaks, one at a time: a condition turned round, a check removed, a list left empty, a setting switched off, a sort dropped. Include every setting that ships with the product. Twenty by hand, on the parts that would hurt; add automatic ones where a test file runs in seconds.
2. For each, run the test files that could notice, and write down **which tests fail**.
3. **No test failed:** read it before calling it a gap. Many breaks change nothing (`<` against `<=` on values that are never equal), and some are covered by a slower file that was not run. What is left is a missing test, or code that no longer does anything. Find out which.
4. **A test that never fails alone** is a candidate for removal, but only as good as the breaks tried. A test whose own fault goes unnoticed (named "finds the shortest", passes when it does not) needs mending, not removing.

Mutation testing tools automate this (Stryker for JavaScript and TypeScript, mutmut for Python). Not tried here; when tests start other processes, as a command-line tool's do, check first that the tool's changes reach them.

## 5. Report

One table, with the evidence for each row, sorted by what it gains:

| | |
|---|---|
| **Fix** | Faults found, and breaks nobody noticed |
| **Speed up** | Cores, shared setup, tests moved out of the everyday run |
| **Delete with its tests** | Code only tests use |
| **Remove** | Tests where another one caught every break they did: name the other one |
| **Mend or merge** | Tests that miss their own fault, near-copies |
| **Unsure** | Say what would settle it |

Give the expected gain in run time and lines, and say which of those numbers are estimates.

## 6. After the owner's yes

1. Add the missing tests first, each seen failing against its break.
2. When cases share a setup, each keeps its own assertion on its own part of the result. A case about "refused" that shares a run with other refused ones no longer proves anything about the exit code: leave one of each kind alone.
3. Remove and merge.
4. **Repeat the same breaks.** Everything that was noticed before must still be noticed. If not, put the test back.
5. Compare the time with the old suite on the same machine, one after the other.

## What the first two audits found

- **This repo's own suite (377 tests, 8 minutes):** 7 tests to remove and 2 to merge. More useful: a push that was wrongly refused, a shipped setting no test protected, a test that missed the fault it was named for, one that failed on a busy machine, and one core left idle. Afterwards, everything noticed before was still noticed, and three breaks more.
- **An app with 924 files:** nine unused modules (953 lines of code) kept alive by 27 tests of their own, and copied tests that took half of every run (123 to 58 seconds once moved out).

Two repos are examples, not proof.
