# xcresult-to-junit

**Phase 4C.** Turns the iOS UI test results into JUnit XML, so [plan-check](../../test-plan/plan-check/README.md) can read them from `reports/junit/ios/` like tv-web's and Android's. Design: [ADR 0012](../../docs/adr/0012-ios-ui-tests.md).

Input: the JSON that `xcrun xcresulttool get test-results tests --path <bundle>` prints (Xcode 16 and later; the deprecated `xcresulttool get --format json` is not used), and optionally `xcrun xcresulttool get test-results summary` to cross-check the counts. Output: one JUnit file with one `<testcase>` per test:

- `classname`: the test suite (nested suites joined with a dot);
- `name`: the bare method name: `test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a()` becomes `test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a` (no parentheses, no arguments, no device: plan-check looks for `__a` / `__b` at the end);
- `time`: seconds (`durationInSeconds`, else the `duration` text such as `1m 52s`);
- `<failure>` with every failure message (the assertion text, the repetition or argument set it came from, the source location when Xcode gives one); `<skipped>` with the skip reason; an expected failure (XCTExpectFailure) counts as passed;
- a failure outside any test (the runner crashed, the app never launched) becomes a failed `bundleFailure` case: it is never dropped.

## Strict on purpose

No real `.xcresult` can be made on Windows, so the fixtures in `test/fixtures/` were first written by hand from the published schema facts (the node types, Xcode 27's `sourceLocation`, `nodeIdentifierURL`, "Skip Message" and "Expected Failure"). The first real run (Xcode 26.6, iOS 26.5 simulator) converted under `--strict` unchanged: its JSON is now `xcode-26.6-run.json` and `xcode-26.6-run-summary.json` (the device id replaced), with `xcode-26.6-run.junit.xml`, the JUnit CI produced from it, and the hand-written fixtures follow its shape (`durationInSeconds` and `nodeIdentifierURL` on every test case, no duration on suites, no attachment nodes; a failure's location at the start of its message). Instead of guessing, the converter stops on anything it does not know, with the path of the node and its first 40 lines: an unknown `nodeType` or `result`, a node with no `name`, a duration it cannot read, a test case outside a suite, a suite inside a test case, the same test twice, no test at all. With `--strict` (what CI uses) an unknown property stops it too. CI saves the raw JSON before converting, so the first real run shows exactly what to correct.

## Commands

```powershell
# Any OS: a saved JSON file to JUnit (exit 0 converted, 1 failed, 2 bad usage)
npm run xcresult-to-junit -- convert tests.json reports/junit/ios/MatchdayLiveUITests.xml --summary summary.json --strict

# macOS only (CI job ios-e2e): runs xcresulttool, saves tests.json and summary.json, then converts
npm run ios:junit -- reports/ios-e2e/MatchdayLiveUITests.xcresult reports/junit/ios --raw-dir reports/ios-e2e/xcresult-json --strict
```

Without `--raw-dir`, the raw JSON goes into the output folder.

## Tests

`npm test --workspace @matchday/xcresult-to-junit` (`test:ci` with coverage, threshold 85 % lines and branches; JUnit in `reports/junit/xcresult-to-junit/`): the name and duration rules, the first real run (the exact JUnit CI produced), each fixture (a UI run with a failure, skipped and expected-failure tests, repetitions and devices, parameterised tests and nested suites, a runner crash), every loud failure, `--strict`, the summary cross-check, the XML (escaping, characters XML cannot carry), and the command line with a fake `xcrun`.
