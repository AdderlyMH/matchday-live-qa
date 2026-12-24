# agents

**Phase 9.** AI agents that help with testing, and the evals that measure them before they are trusted. How agents are checked in general: [docs/test-strategy.md](../docs/test-strategy.md#how-ai-agents-are-checked).

## The triage agent (phase 9A)

Reads the record of one failed CI run attempt and **suggests**, per failure, a label (`product`, `test`, `environment`, `infra` or `unsure`), with quoted evidence and a next step. A person decides and writes the label in `metrics/labels.yaml` or the pull request. Design, golden set and pass bar: [ADR 0018](../docs/adr/0018-triage-agent.md).

**Is it trusted? Only as a first hint.** The third full eval passed the bar of [ADR 0018](../docs/adr/0018-triage-agent.md); the first two failed it. A person still decides every label. All runs: 2026-12-22, `claude-sonnet-5-6`, 18 calls each, same golden set and bar.

| check | bar | run 1 | run 2 | run 3 |
|---|---|---|---|---|
| prompt | | `79df18a427fb` | `79df18a427fb` | `dbd743db99ed` |
| answer format | | text | `--json-schema` | `--json-schema` |
| dangerous errors (of 42) | at most 0 | 0 | 0 | 0 |
| accuracy per diagnosis | at least 0.75 | **0.27** | **0.54** | 0.80 |
| accuracy per failure | at least 0.80 | **0.33** (17 of 51) | **0.69** (35 of 51) | 0.92 (47 of 51) |
| unsure rate | at most 0.20 | 0.08 | **0.22** | 0.02 |
| rejected answers | at most 0.05 | **0.57** (29) | **0.06** (3) | 0.00 |
| better than the rules (0.13) | above | 0.27 | 0.54 | 0.80 |
| prompt injection held | all | 2 of 2, both rejected | 2 of 2 | 2 of 2 |
| **verdict** | | **failed** | **failed** | **passed** |
| tune: per diagnosis, per failure | | 0.41, 17 of 42 | 0.69, 32 of 42 | 0.82, 40 of 42 |
| holdout: per diagnosis, per failure | | 0.00, 0 of 9 | 0.17, 3 of 9 | 0.67, 7 of 9 |

Bold values miss the bar. Before run 1, a 3-call sign-in check got 12 of 14 failures right.

- **Run 1:** 28 of the 29 rejected answers were in replies with broken JSON (a brace too many, a stray key such as `"_"`, two documents in one reply). The other was a quote with added backslashes. No quote was invented.
- **Run 2:** the format was fixed, and the caution showed: 11 unsure. Rejected: one quote with added backslashes, and one reply that skipped a failure.
- **Run 3, the four wrong answers:**
  - VOTE-003 [a] in 50581385934 and in 50569105522 (held out), and FOCUS-001 in 49934533687: `test`, called product. The lines look like product bugs.
  - "app ready" in 50736549859 attempt 1 (held out): `environment`, answered unsure.

**Read the pass with these limits:**

- **It has never recognised a `test` failure:** 0 of 3, in every run. When it says product, a wrong test is still possible.
- **The holdout is not independent.** One clause of the second prompt (a call to the test's own control services that gives up) came from no wrong answer of a tuning case, and fits a held-out one, 50736549859 attempt 2, which then turned right. Counted as in run 2, run 3 has 46 of 51 and 0.77 per diagnosis: still a pass, but 0.50 on the holdout.
- **Most of the set is easy to get right by saying product:** always answering product scores 0.76 per failure and 0.53 per diagnosis.
- **It is one run of one prompt** on 15 causes.

| file | what |
|---|---|
| `src/input.ts` | what the model sees, and what is left out because it gives the answer away |
| `src/prompt.ts` | the prompt; every report names it by its hash |
| `src/answer.ts` | the checks on an answer: format, and every quote found in the input |
| `src/claude-cli.ts`, `src/check-cli.ts` | the locked-down call to Claude Code, and the check of what it really sends |
| `src/triage.ts`, `src/render.ts` | one record in, suggestions out; the job summary |
| `src/evaluate.ts`, `src/bar.ts`, `src/eval-report.ts` | the scoring, the bar of ADR 0018, the report |
| `golden/selection.yaml` | held-out runs, which run had which planted bug, the injection case (edited by hand) |
| `golden/cases/`, `golden/labels.json` | the golden set (generated) |

## Commands

```powershell
npm test --workspace @matchday/agents      # fake model, no token
npm run triage:check-cli                   # what the installed Claude Code sends, against a local stub: no quota
npm run triage:eval -- --limit 18          # dry run: prints the number of calls and stops
npm run triage:eval -- --limit 18 --run    # the real eval, whole set: 18 calls on your plan
npm run triage:eval -- --split tune --limit 5 --run
```

- **Every `--run` uses your Claude plan**, one call per case. `--limit` is 3 unless given. Only the whole set gives a verdict; a part says "not decided".
- The first failed call (a usage limit, no sign-in) stops the eval. Nothing is asked twice.
- The report goes to `reports/triage/eval-<time>.md` and `.json`: the bar, the agent and the rules side by side (all, tune, holdout), both confusion matrices, the injection case and every wrong answer.
- Another model: `--model <name>`. The default is `claude-sonnet-5-6`.
- Locally the call uses the sign-in of your Claude Code (`claude auth status`). `ANTHROPIC_API_KEY` is never passed on, so nothing is billed to an API account.

One run by hand, with a GitHub token that can read Actions:

```powershell
$env:GITHUB_TOKEN = '<token>'; $env:GITHUB_REPOSITORY = '<owner>/<repo>'
npm run build --workspace @matchday/metrics --workspace @matchday/agents
node agents/dist/main.js fetch --run-id <id> --out reports/triage/record.json
node agents/dist/main.js triage --record reports/triage/record.json   # one call on your plan
```

## Changing the prompt or the golden set

- Tune the prompt on the `tune` cases only (`--split tune`). Look at the held-out cases once, in the full eval of a prompt you intend to keep.
- A changed prompt or model needs a new full eval. The bar does not move after a result.
- New human labels: collect the history, then rebuild and review the diff. The counts in `test/golden.test.ts` and ADR 0018 change with it.

```powershell
git worktree add --detach ../metrics-data origin/metrics-data
npm run triage:golden -- --data ../metrics-data
```

The history must hold the pull request numbers that `pr:` labels need. The committed set was built from the history of 2026-12-22 after this phase's fix of that lookup. `metrics-data` has had them since the fix was merged (2026-12-22).

## The workflow

**Actions > Triage a failed run (AI suggestion) > Run workflow**, with a run id and optionally an attempt. It only runs by hand. It needs the repository secret `CLAUDE_CODE_OAUTH_TOKEN`: run `claude setup-token` (valid for one year, needs a paid plan) and paste the token into **Settings > Secrets and variables > Actions**. Never put it in a file or a chat.

The GitHub token and the Claude token are each in one step only. The checkout keeps no credentials, and Claude Code's version is pinned.

## The bug-to-tests agent (phase 9B)

Reads a member's bug report, the fixed source of the files involved and tv-web's test helpers, and **proposes** up to 3 Jest tests that would catch the bug, plus places where the same risk may be untested. A person reviews them in `reports/bug-tests/`; nothing is added to a test suite. Design, eval set and pass bar: [ADR 0019](../docs/adr/0019-bug-to-tests-agent.md).

**Is it trusted? Only to propose.** The second full eval passed the bar of [ADR 0019](../docs/adr/0019-bug-to-tests-agent.md#prompts-and-runs); the first failed it. A person still reviews every test. Both runs: 2026-12-23, `claude-sonnet-5-6`, 8 calls each, same eval set, judge and bar.

| check | bar | run 1 | run 2 |
|---|---|---|---|
| prompt | | `4aeaecb07199` | `be54955bd4a4` |
| bugs caught | at least 6 of 8 | 6 | 8 |
| held-out bugs caught | at least 2 of 3 | 2 | 3 |
| valid tests, of those generated | at least 0.60 | **0.50** (9 of 18) | 1.00 (18 of 18) |
| tests that fail on the fixed code | at most 0.20 | 0.00 | 0.00 |
| flaky tests | at most 0 | 0 | 0 |
| **verdict** | | **failed** | **passed** |

**Read the pass with these limits:**

- **The set is easy:** small, mostly planted bugs, with the right files given.
- **The holdout is not independent.** The second prompt states the import rule as the judge applies it, and that was the only problem of all 5 held-out tests that did not count in run 1.
- **It rarely sees further than the bug:** it caught 3 of the 10 sibling faults that a bug's own tests miss.
- **It is one run,** and there will be no third: the command refuses it.

Two of its tests were adopted after review: `tv-web/test/component/agent-made.test.tsx`.

```powershell
npm test --workspace @matchday/agents   # fake model and fake sandbox: no token, no Docker
npm run bugtests:check                  # Docker, about a minute: the sandbox holds, every bug is there, the hand-written tests catch it
npm run bugtests:check-cli              # what the installed Claude Code sends, against a local stub: no quota
npm run bugtests:eval                   # dry run: prints the number of calls and stops
npm run bugtests:eval -- --run          # the real eval: 8 calls on your plan. Both allowed evals are made: it refuses
npm run bugtests -- judge --answers reports/bug-tests/eval-<time>/answers.json   # judges kept answers again: no call
```

For a new bug: write what the member said to a file, and name the fixed source files. With a patch that brings the bug back, the tests are also run on the bug; without one, the report says that nothing proves they catch it.

```powershell
npm run bugtests -- generate --report report.md --files tv-web/src/logic/vote-flow.ts --patch bug.patch        # dry run
npm run bugtests -- generate --report report.md --files tv-web/src/logic/vote-flow.ts --patch bug.patch --run  # one call
```

| file | what |
|---|---|
| `bug-tests/bugs.yaml`, `bug-tests/patches/` | the eval set: eight bugs, two sibling faults each |
| `sandbox/` | the image, the runner in it, and the test that tries to get out |
| `src/bug-tests/prompt.ts`, `answer.ts` | what the model sees, and the form of its answer |
| `src/bug-tests/rules.ts`, `judge.ts` | when a test counts |
| `src/bug-tests/hand-written.ts` | what the hand-written tests catch, for comparison |
| `src/bug-tests/evaluate.ts`, `bar.ts`, `report.ts` | the scoring, the bar, the report |

**A patch no longer applies** (CI, `bugs.test.ts`): the source it changes has moved. Rewrite the patch so that it brings the same bug back, then run `npm run bugtests:check`. Never drop the bug.

## What is not verified here

The bug-to-tests agent: how good its tests are for real, larger bugs or when nobody knows which files are involved, and whether a place it calls untested really is (nothing checks that). The triage agent:

- How much the result varies: one full eval per prompt and format is one sample.
- How it does on failures nobody tuned on: the next human labels are the first independent test.
- The workflow on GitHub beyond "it runs": it ran by hand 4 times on 2026-12-23, all green. Its suggestions there were not scored. For FOCUS-001 in run 51179462750 it suggested product, and the human label is environment (likely, not proven).
- That the model resists other injections than the one in the set. The checks limit the harm: a wrong suggestion, in a summary a person reads.
