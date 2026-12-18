# Migration parity

**Phase 7A: tv-web.** When a part of a client is rewritten, the same scenarios run against the old and the new version, every step is recorded as a **parity trace**, and the two traces are compared field by field. The first case is the player overlay rewrite (risk R-07, [ADR 0015](../../docs/adr/0015-overlay-migration-parity.md)): `overlay.v2` selects overlay v2, v1 is the default and the kill switch. Android and iOS follow in phase 7B with the same trace format and the same comparer.

| what                                                                   | where                                                                                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| The trace format and the comparer (this workspace, `@matchday/parity`) | [src/trace.ts](src/trace.ts), [src/compare.ts](src/compare.ts), [src/cli.ts](src/cli.ts)                                        |
| The only differences allowed                                           | [allowed-differences.yaml](allowed-differences.yaml)                                                                            |
| Which scenarios run twice                                              | `parity_flags: [overlay.v2]` in [../scenarios](../scenarios) ([FORMAT.md](../FORMAT.md#parity-runs))                            |
| tv-web's trace recorder                                                | [tv-web/e2e/harness/parity.ts](../../tv-web/e2e/harness/parity.ts) (with `dom-contract.ts`, `trace-requests.ts`, `recorder.ts`) |
| The mid-show flip scenario                                             | [PARITY-001](../scenarios/PARITY-001.yaml)                                                                                      |

## Run it

From the repo root, in PowerShell, with the stack up (`npm run compose:up`):

```powershell
npm run e2e        # every scenario with parity_flags runs twice: "<title>" and "<title> [overlay.v2]"
npm run parity     # compares reports/parity/tv-web/<scenario>.v1.json with .v2.json
```

`npm run parity` prints one line per scenario and every unexplained difference, writes `reports/parity/tv-web-summary.md` and `tv-web-result.json`, and appends the summary to `$GITHUB_STEP_SUMMARY` in CI. Exit codes: 0 parity holds; 1 a difference that `allowed-differences.yaml` does not explain, a scenario with only one of its two traces, or a stale allowed difference; 2 bad arguments, no traces or an unreadable file. Options: `--platform`, `--traces <dir>`, `--allowed <file>`, `--out <dir>`, `--root <dir>`, and `--partial` for a run of some scenarios only (`-t` in Jest, or `E2E_OVERLAY=v1|v2` to run one version): it skips the staleness check, which needs every scenario.

Global setup empties `reports/parity/tv-web` at the start of each e2e run, so traces of two runs are never paired. In CI the `e2e-tv-web` job runs both, uploads the traces as the `parity-traces` artifact and writes the per-scenario result to the job summary.

## The trace

One JSON file per scenario run: `reports/parity/<platform>/<scenario>[-<variant>].<v1|v2>.json`, for example `VOTE-003-a.v2.json` (VOTE-003, arrival `[a]`, overlay v2). Other files in the folder are ignored (PARITY-001 writes `PARITY-001.trace.json`, which it checks itself). Schema: [src/trace.ts](src/trace.ts), format `1`.

```jsonc
{
  "format": 1,
  "platform": "tv-web",
  "scenario": "VOTE-003",
  "variant": "a",
  "overlay": "v2",
  "test": "VOTE-003: Poll opens exactly as the ad break ends [a] [overlay.v2]",
  "steps": [/* one per step, below */],
}
```

**A step** is what the test did between two actions: the launch, an advance of live-sim's virtual clock (`advance t+0ms: ad_break_end, poll_open`), a flag change (`flag polls.enabled=false`), the network going down or up (`net down`, `net up`), a key press (`press ArrowDown`). The harness closes a step just before the next action and at the end of the test, after the page has **settled**: while the network is up, it waits (on conditions, never a timer) until the page received live-sim's latest seq, its last `GET /time` answer is the current virtual time (so the countdown and the match clock are final), and it received vote-service's latest tally version of every poll it knows; then two painted frames. Each step records:

| field            | what it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index`, `label` | Position and what the step did. Both runs must take the same steps (a different label is a difference that can never be allowed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `overlayVersion` | `data-overlay-version` of `app-root`: `"1"` or `"2"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `order`          | The shared ids present, in DOM order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `elements`       | For each shared id present ([element-ids.md](../element-ids.md): exact ids and the `--<key>` families, nothing else): `tag`; `path`, the nearest ancestor with a shared id then the tags down to the parent (`app-root/main`, `poll-panel/ul>li`); `visible` (a non-empty box, not hidden by CSS); `text`, its own text with each descendant that has a shared id written `{id}` (it has its own entry) and whitespace collapsed, so `"Ironvale Foxes {poll-count--option-b} votes"`; `attrs`, the attributes that change what assistive technology or the D-pad sees (`role`, `aria-label`, `aria-labelledby`, `aria-describedby`, `aria-pressed`, `aria-live`, `aria-atomic`, `aria-hidden`, `aria-disabled`, `tabindex`, `type`, `disabled`, `hidden`). |
| `focus`          | Shared id of `document.activeElement` at the end of the step (its tag name if it has none).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `focusPath`      | The focus at the start of the step, then every change the recorder saw during it, repeats collapsed. A focus that moves twice, or goes through `body`, shows here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `announcer`      | The announcer's text at the end of the step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `announced`      | Every new announcer text during the step: a re-announcement shows here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `invariants`     | New recorder violations during the step by code, `I1`-`I4` ([tv-web/e2e/README.md](../../tv-web/e2e/README.md#the-recorder-invariants)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `requests`       | Every request the page sent during the step to `/live-sim/...` or `/vote/...`: `method`, `path`, `query` (keys sorted), `headers` (only `content-type`, `idempotency-key`, `accept`, `authorization`, lowercase), `body` (parsed JSON). An `Idempotency-Key` becomes `<key-N>`, N counting distinct keys in order of first use: a retry with the same key stays `<key-1>`, a new key shows as `<key-2>`. Sorted into a canonical order within the step.                                                                                                                                                                                                                                                                                                    |
| `connections`    | Every WebSocket the page opened during the step: `path`, `since`, and `run` written `<run>` for the session's run (run ids differ between runs) or `<other-run>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Two things are left out on purpose: `GET /live-sim/time` (tv-web polls it every second, so its count per step depends on wall time, not on the overlay), and the number of attempts while the member's network is down: in a step during which the network was down, requests and connections are kept **once each** (a backoff's attempt count depends on wall time). Both are listed in [docs/not-tested.md](../../docs/not-tested.md).

## The comparer

`comparePairs` pairs each `<key>.v1.json` with `<key>.v2.json` and diffs them step by step: trace-level (`platform`, `scenario`, `variant`, number of `steps`), then for each step every field above, element by element and attribute by attribute (`elements.present`, `elements.tag`, `elements.path`, `elements.visible`, `elements.text`, `elements.attrs`). Each difference is named by scenario, step and field:

```
VOTE-003-a step 0 (launch): elements["player-state"].text: v1 "ad" | v2 "playing"
```

A difference passes only if exactly one entry of `allowed-differences.yaml` explains it.

## Allowed differences

`allowed-differences.yaml` lists every difference a correct v2 may show. The rule:

1. **Nothing else may differ.** A difference that no entry explains fails the run.
2. **Entries are exact.** Each names one `field` (`overlayVersion`, `order`, `focus`, `focusPath`, `announcer`, `announced`, `requests`, `connections`, or `elements.<present|tag|path|visible|text|attrs>`), for an element field the shared `ids` it applies to, and the exact `v1` and `v2` values. `label` (the steps taken) and `invariants` can never be allowed.
3. **Entries must stay true.** In a full run, an entry that explained no difference, or an id it lists that never differed, fails as stale: remove or correct it.
4. **Each entry says why and who approved it** (`what`, `why`, `approved_by`). Adding one is a product decision, reviewed in the PR like code.

Today there are two, both approved by the portfolio author:

| id     | field                                                              | v1              | v2                  | what                                                                                                     |
| ------ | ------------------------------------------------------------------ | --------------- | ------------------- | -------------------------------------------------------------------------------------------------------- |
| AD-001 | `overlayVersion`                                                   | `"1"`           | `"2"`               | `app-root` carries `data-overlay-version`: not visible, not read by assistive technology.                |
| AD-002 | `elements.path` of `ad-overlay`, `poll-panel`, `connection-banner` | `app-root/main` | `app-root/main>div` | v2 draws its parts inside one layer element (`div.overlay-layer`, `display: contents`: no box, no role). |

## The same rules in jsdom and in PARITY-001

tv-web's component tests use the same DOM capture and the same comparer and `allowed-differences.yaml` (`tv-web/e2e/harness/parity-rules.ts`): `overlay-parity.test.tsx` plays ten scripted shows with the flag off and on and compares the traces in seconds; `overlay-flag.test.tsx` and PARITY-001 compare the state before and after each mid-show flip. So a difference is judged the same way at every layer.

## Tests

`npm test --workspace @matchday/parity`: the comparer on before/after trace pairs (a correct rewrite, and each regression R-07 names: the poll panel with the ad, a focus change, a different or second vote request, a new Idempotency-Key, the ad text gone, a renamed text, an aria attribute, a re-announcement, a resume parameter, a missing step), allowed differences that do not quite match, stale entries, pairs that cannot be compared, the YAML and trace parsers, and the CLI.
