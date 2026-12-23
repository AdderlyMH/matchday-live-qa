# ADR 0019: an agent that turns a bug report into tests, measured before it is trusted

- **Status:** Accepted. The bar below was set on 2026-12-23, before the first call to a real model. Run 1, the same day, **failed** it (valid tests 0.50, bar 0.60); run 2, with the second prompt, **passed** (8 of 8 bugs, 18 of 18 tests valid). Its proposals are worth a reviewer's time, with the limits under "Run 2". No more evals.
- **Date:** 2026-12-23

## Context

Rule 5 asks for a failing test before every fix. After a bug, one test is written, for the case somebody saw. Other angles of the same bug, and the same risk on the other two clients, are easy to forget.

A language model can propose such tests. It can also write tests that pass whatever the code does, that fail on correct code, or that assert how the code is built. So its tests are run, by a machine, on code with and without the bug, before a person spends time on them. And the agent is measured on known bugs first, with a bar fixed before any result.

The constraints are those of ADR 0018: the owner's Claude plan, no API billing, no secrets, no retries, a CI that needs no token. One is new: the model writes **code**, and that code is untrusted.

## Decision

1. **It proposes; a person decides.** One bug report in; up to 3 Jest tests for tv-web out, each with a one-line reason, plus places on tv-web, Android and iOS where the same risk may be untested. Everything goes to `reports/bug-tests/` (ignored by git). No code here writes to a test suite.

2. **What the model sees:** the member's report, the fixed source of the files involved, and tv-web's test helpers. Never the fix, the patch, an existing test, or anything else of the eval set. A test checks this for every bug: no line that only a patch has, no name of an existing test, none of the set's notes.

3. **The call is ADR 0018's:** Claude Code headless, no tools, no settings, one request, the answer through `--json-schema`, no `ANTHROPIC_API_KEY`. Only the schema and the time limit (10 minutes) differ. `npm run bugtests:check-cli` checks the request against a local stub. A broken answer is rejected whole.

4. **Generated code runs only in Docker** (`agents/sandbox`, `src/bug-tests/sandbox.ts`), a new container for every run:
   - `--network none`, no mount, no variable of the host, `--cap-drop ALL`, `no-new-privileges`, not root, limits on memory, CPU, processes and time;
   - the image holds a copy of tv-web and what its tests read, chosen by an allow-list: no `.git`, no `.env`, no `agents/` (the patches);
   - files go in on stdin; one line comes out, marked with a random value the test cannot see, so printed text cannot pass for a result;
   - `agents/sandbox/isolation.test.ts` runs in it before every eval and tries to reach the network, variables, secrets and the host. If it can, no call is made.
   - On the host, generated code is only text: ESLint and tsc also run in the container.

5. **When a test counts (valid).** All of:
   - it passes on the fixed code 3 times, in 3 containers;
   - it fails on the code with the bug, and a Jest matcher reports the failure. A thrown error, a query that finds nothing, a compile error or a timeout does not count, whatever its message says;
   - it meets the test rules: the repo's ESLint (sleeps, skips; comments cannot switch a rule off) and strict tsc, only allowed imports (tv-web's test helpers, `react`, `@testing-library/react` and `user-event`; see run 1 about `src`), no `jest.mock`, retries, longer timeouts or snapshots, one test per file, and no scenario id (it does not implement a shared scenario).
   - Rule 1 (invented names) is left to the reviewer: a list of real names would break the rule itself.

6. **The eval set** (`agents/bug-tests`): eight tv-web bugs, each a patch that puts the bug back into today's source.

   | bug | from | split |
   |---|---|---|
   | spoken-name | history, fixed in 1a4fb88 | tune |
   | early-connected | history, fixed in 1a4fb88 | **holdout** |
   | ad-lingers | ADR 0015, row a | tune |
   | focus-stays-behind | ADR 0015, row b2 | tune |
   | vote-on-focus | ADR 0015, row c | **holdout** |
   | ad-state-playing | ADR 0015, row d | tune |
   | flag-latched | ADR 0015, row e | tune |
   | new-key-on-retry | mobile tables (ADR 0010, 0012), written for tv-web | **holdout** |

   Left out: row b, which no member can notice, and row f, a changed sentence. The holdout has one bug per source. tv-web's history holds only these two fixed product bugs, which is why most of the set is planted.

7. **A patch that stops applying fails CI:** `agents/test/bug-tests/bugs.test.ts`, in the Node job. `npm run bugtests:check` (Docker, about a minute, not in CI) also proves that each bug is really there: its hand-written tests pass on the fixed code and fail on the bug. Every eval runs it before the first call.

8. **Does it catch something the hand-written test misses?** On the bug itself both fail, which answers nothing. So each bug has two **sibling faults**: the same kind of fault in another place. The report lists those that a valid generated test catches and the bug's own hand-written tests do not, and whether the whole jsdom suite misses them too. They are reported, and are not in the bar.

## The pass bar

Set before the first real call. All of these, in one full eval with one model and one prompt:

| check | bar |
|---|---|
| bugs caught | at least 6 of 8 |
| held-out bugs caught | at least 2 of 3 |
| valid tests, of those generated | at least 0.60 |
| tests that fail on the fixed code | at most 0.20 |
| flaky tests | at most 0 |

- A bug is **caught** when at least one of its tests is valid. A rejected answer catches nothing.
- The last two are about the reviewer's time. A test that fails on correct code sends somebody looking for a bug that is not there.
- **At most 2 full evals.** The command refuses a third. The second may use a changed prompt, tuned on the five tune bugs only, with no clause that answers a held-out one (the mistake of ADR 0018). The bar does not move.
- **What passing means:** the proposals are worth a reviewer's time. It never means that a test is added without a person.
- **What failing means:** it is written down in agents/README.md, and the agent is described as not trusted.

## Prompts and runs

The bar, the judge, the rules and the eval set are the same for both runs.

| prompt | hash | used in |
|---|---|---|
| first | `4aeaecb07199` | run 1 |
| second | `be54955bd4a4` | run 2 |

**Run 1** (2026-12-23, `claude-sonnet-5-6`, 8 calls, `reports/bug-tests/eval-2026-12-23T17-29-13-798Z`): **failed**.

| check | bar | run 1 |
|---|---|---|
| bugs caught | at least 6 of 8 | 6 of 8 |
| held-out bugs caught | at least 2 of 3 | 2 of 3 |
| valid tests, of those generated | at least 0.60 | **0.50** (9 of 18) |
| tests that fail on the fixed code | at most 0.20 | 0.00 (0 of 18) |
| flaky tests | at most 0 | 0 |

The tuning bugs: 4 of 5 caught, 7 of 11 tests valid. Their four tests that did not count:

| test | why | cause |
|---|---|---|
| ad-state-playing-3 | imports `../../src/components/overlay` | the prompt contradicted the judge |
| flag-latched-1, flag-latched-2 | pass on the bug | they read `data-overlay-version`, which repeats the flag, not the overlay that is drawn |
| focus-stays-behind-2 | passes on the bug | it presses a key first, and that puts the focus right |

- **The import rule was stated wrong.** The prompt told the model to import the source from `../../src/...`. The judge rejects every such import: its check against stepping out of a folder (`/../`) also matches the start of `../../src/`. That is a mistake in the judge, made and missed before run 1: its allow-list means to accept `src`. **It is not corrected,** because that would loosen the judge after a result. The prompt now states the rule as it is applied, and a test compares the two.
- **The second prompt** also asks to follow each test through the source with the bug, to assert on what is drawn and not on an attribute that repeats a setting, and to look at the highlight before the first key press. It allows an assertion on an element that only one of two versions draws, when that is the bug: the first prompt forbade the only way to catch flag-latched. "The module alone" went, because it needs an import from `src`.
- **The holdout:** the second prompt was written from the tuning bugs' results and run 1's totals. The held-out bugs' tests and verdicts were not read. The import rule and "follow each test through" are general and can help them too.
- **Run 2 is the last one,** pass or fail.

**Run 2** (2026-12-23, `claude-sonnet-5-6`, 8 calls, `reports/bug-tests/eval-2026-12-23T17-41-57-645Z`): **passed**.

| check | bar | run 1 | run 2 |
|---|---|---|---|
| bugs caught | at least 6 of 8 | 6 of 8 | 8 of 8 |
| held-out bugs caught | at least 2 of 3 | 2 of 3 | 3 of 3 |
| valid tests, of those generated | at least 0.60 | **0.50** (9 of 18) | 1.00 (18 of 18) |
| tests that fail on the fixed code | at most 0.20 | 0.00 | 0.00 |
| flaky tests | at most 0 | 0 | 0 |

Read the pass with these limits:

- **The set is easy.** Six of the eight bugs are planted, each is one small change, and the model is given the right files, whose comments often state the broken rule. 18 of 18 says that the set no longer tells a good prompt from a better one. It does not say that the agent is always right.
- **The holdout is not independent evidence for the new prompt.** Read after run 2: all 5 held-out tests that did not count in run 1 failed only the import rule. So the import-rule fix alone can explain the whole gain on the held-out bugs.
- **Most of run 1's failure was the judge's mistake, not the model's.** 6 of its 9 invalid tests had no other problem. With `src` allowed, as intended, 15 of 18 (0.83) would have counted and run 1 would have passed. It stays recorded as failed. The mistake in the judge is still there.
- **It rarely sees further than the bug.** Of the 10 sibling faults that a bug's own hand-written tests miss, its valid tests caught 3; of the 5 that the whole jsdom suite missed, 2. Its flag-latched tests caught neither of theirs.
- **One run** of one prompt and one model.

## What was adopted

The five sibling faults that no hand-written jsdom test caught are closed. Each new test was run in the sandbox: it passes on the fixed code and fails on its fault with an assertion, and no older test of the same files fails on it.

| fault (`agents/bug-tests/patches`) | test | by |
|---|---|---|
| early-connected.sibling-1 | `agent-made.test.tsx`: the connection message stays until the new score is shown | agent (early-connected-2); only the name changed |
| vote-on-focus.sibling-2 | `agent-made.test.tsx`: only a click on a team casts the vote | agent (vote-on-focus-3); changed in review: no real timers, no silent early return, the whole vote compared |
| ad-lingers.sibling-1 | `app.test.tsx`: the results of a closed poll leave the screen when an ad break starts (v1 and v2) | hand-written |
| flag-latched.sibling-1 | `overlay-flag.test.tsx`: while a poll is on screen, a flip changes the overlay that is drawn at once | hand-written |
| flag-latched.sibling-2 | `flags.test.ts`: a new match whose snapshot does not mention the flag starts from the default | hand-written |

The review mattered: vote-on-focus-3 was valid for the judge and still had three weaknesses. Since then the suite that `bugtests:check` and `judge` compare with holds these tests, so judging run 2's answers again gives another "missed by the whole suite" column. The numbers above are the run's own.

## Consequences

- **Eight bugs are few,** and one eval is one sample.
- **The set is easier than real life.** The fixed source explains itself: its comments often state the rule that the bug breaks. The files involved were chosen by somebody who knew the answer. So were the reports' words.
- **The siblings were written by somebody who knows the tests.** They show that a generated test can add something, not how often it would.
- Building the set already found gaps in the hand-written jsdom tests: 5 of the 16 sibling faults pass all of them (`npm run bugtests:check` lists them). The end-to-end suites were not run on them. They are closed since: see "What was adopted".
- A generated test runs in the same process as Jest. One written to deceive could change its own result. The model has no reason to, and a person reads every test.
- An eval needs Docker and 8 calls of the owner's plan.
- Changing a file that a patch touches means repairing the patch.

## Alternatives considered

- **Running the tests on the host, or in `node:vm`:** not a security boundary. Rejected.
- **Mounting the repository read-only:** faster, but it shows the container `.git`, the patches and local files. Rejected.
- **Counting any failure on the bug:** a test that cannot find an element for its own reasons would count. Rejected.
- **Letting the agent see the test's result and try again:** more valid tests, more calls, and it hides how good the first answer is. Not in this phase.
- **Opening a pull request with the tests:** makes agreeing easier than checking. Rejected, as in ADR 0018.
- **A mutation-testing tool instead of siblings:** many more faults, but hours of containers. Possible later.
