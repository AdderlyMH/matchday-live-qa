// Mutation runs for the Android overlay rewrite (phase 7B, R-07,
// docs/adr/0015): each mutation plants one regression in overlay v2, runs
// every check that should catch it, and reverts the file (always, in
// `finally`). The tv-web runner (tv-web/mutations/overlay-v2.mjs) is the model.
//
//   npm run compose:up; npm run net-switch; start the emulator   # as for the instrumented tests
//   node android/mutations/overlay-v2.mjs            # all six, from the repo root
//   node android/mutations/overlay-v2.mjs c e        # some, by id
//   node android/mutations/overlay-v2.mjs baseline   # the control: nothing mutated, every check passes
//
// Checks per mutation: the JVM tests of :core and :app (gradlew :core:test
// :app:testDebugUnitTest), the instrumented subset with both overlay
// versions (VOTE-003 a/b, VOTE-005, FOCUS-001, FLAG-001, PARITY-001: frame
// invariants and scenario assertions, through run-instrumented.mjs), and the
// parity comparer on the traces that run wrote. Results:
// reports/mutations/android-overlay-v2.json and .md. A mutation is caught
// when at least one check fails because of it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ANDROID = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT = path.dirname(ANDROID);
const OUT = path.join(ROOT, 'reports', 'mutations');
const CORE = 'android/core/src/main/kotlin/org/matchday/live/core/OverlayV2.kt';
const V2 = 'android/app/src/main/kotlin/org/matchday/live/ui/overlay/v2';
const windows = process.platform === 'win32';
const SCENARIOS = 'org.matchday.live.e2e.scenarios';
const SUBSET = [
  `${SCENARIOS}.Vote003Test`,
  `${SCENARIOS}.FlagAndFocusTests`,
  `${SCENARIOS}.VoteTests#VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds`,
  `${SCENARIOS}.VoteTests#VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds__overlay_v2`,
  `${SCENARIOS}.ParityTests`,
].join(',');

/** Each: exact replacements (each text must occur once in its file). */
export const MUTATIONS = [
  {
    id: 'a',
    what: 'v2 shows the poll card while the ad cover is up (the card is drawn from the candidate, not from the layer decision)',
    edits: [{ file: CORE, find: '        poll = (layer as? OverlayLayer.PollCard)?.poll,', replace: '        poll = candidate,' }],
  },
  {
    id: 'b',
    what: 'v2 changes focus: the ad cover takes focus when it appears',
    edits: [
      {
        file: `${V2}/LayeredOverlay.kt`,
        find: `private fun BoxScope.AdCover(text: String) {
    Box(
        modifier =
            Modifier
                .fillMaxSize()`,
        replace: `private fun BoxScope.AdCover(text: String) {
    val grab = androidx.compose.runtime.remember { androidx.compose.ui.focus.FocusRequester() }
    androidx.compose.runtime.LaunchedEffect(Unit) { grab.requestFocus() }
    Box(
        modifier =
            Modifier
                .focusRequester(grab)
                .focusProperties { canFocus = true }
                .focusable()
                .fillMaxSize()`,
      },
      {
        file: `${V2}/LayeredOverlay.kt`,
        find: 'import androidx.compose.foundation.border\n',
        replace: 'import androidx.compose.foundation.border\nimport androidx.compose.foundation.focusable\n',
      },
    ],
  },
  {
    id: 'c',
    what: 'v2 sends a different vote request: a choice votes when it gets focus (select on focus), so option-a is voted for as the poll opens',
    edits: [
      {
        file: `${V2}/LayeredOverlay.kt`,
        find: '                    if (state.isFocused) onFocused(tag)',
        replace: `                    if (state.isFocused) {
                        onFocused(tag)
                        onClick()
                    }`,
      },
    ],
  },
  {
    id: 'd',
    what: 'v2 forgets the "ad" player-state text (its table maps the ad cover to "playing")',
    edits: [{ file: CORE, find: 'mapOf(true to PLAYER_AD, false to PLAYER_PLAYING)', replace: 'mapOf(true to PLAYER_PLAYING, false to PLAYER_PLAYING)' }],
  },
  {
    id: 'e',
    what: 'v2 caches the flag at startup: the first overlay version read is kept for the life of the process',
    edits: [
      {
        file: CORE,
        find: 'fun overlayVersion(flags: Map<String, Boolean>): Int = if (flags[OVERLAY_V2_FLAG] == true) 2 else 1',
        replace: `private var startupVersion: Int? = null

fun overlayVersion(flags: Map<String, Boolean>): Int =
    startupVersion ?: (if (flags[OVERLAY_V2_FLAG] == true) 2 else 1).also { startupVersion = it }`,
      },
    ],
  },
  {
    id: 'f',
    what: 'a v2 text renamed: the ad cover says "Ad break. Back in a moment."',
    edits: [
      {
        file: `${V2}/OverlayModel.kt`,
        find: '    const val AD_COVER = "Ad break. The match is back soon."',
        replace: '    const val AD_COVER = "Ad break. Back in a moment."',
      },
    ],
  },
];

function run(command, args, options = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', shell: windows, maxBuffer: 1 << 28, ...options });
  return { status: result.status ?? 1, out: `${result.stdout ?? ''}${result.stderr ?? ''}`, seconds: Math.round((Date.now() - started) / 1000) };
}

/** Failing test names in the JUnit XML files of [dirs]. */
function failures(dirs) {
  const names = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.xml'))) {
      const xml = readFileSync(path.join(dir, file), 'utf8');
      for (const m of xml.matchAll(/<testcase name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
        if (m[2]?.includes('<failure')) {
          const reason = /<failure message="([^"]{0,160})/.exec(m[2])?.[1] ?? '';
          names.push(`${m[1]}: ${reason.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')}`);
        }
      }
    }
  }
  return names;
}

function check(id) {
  const gradle = windows ? `"${path.join(ANDROID, 'gradlew.bat')}"` : path.join(ANDROID, 'gradlew');
  const jvm = run(gradle, [':core:test', ':app:testDebugUnitTest', '--continue', '--console=plain', '-q'], { cwd: ANDROID });
  const jvmFailed = failures([
    path.join(ANDROID, 'core', 'build', 'test-results', 'test'),
    path.join(ANDROID, 'app', 'build', 'test-results', 'testDebugUnitTest'),
  ]);
  // A mutation that does not compile is not a caught mutation: report it as broken.
  const compiled = !/Compilation error|e: file:/.test(jvm.out);
  // A failed Gradle run with no failed test is the runner, not the mutation: stop.
  if (compiled && jvm.status !== 0 && jvmFailed.length === 0) throw new Error(`mutation ${id}: gradle failed without a failed test:
${jvm.out.slice(-2000)}`);
  const e2e = compiled
    ? run('node', ['android/run-instrumented.mjs', `-Pandroid.testInstrumentationRunnerArguments.class=${SUBSET}`])
    : { status: 1, out: '', seconds: 0 };
  const e2eFailed = compiled ? failures([path.join(ROOT, 'reports', 'junit', 'android')]) : [];
  const parity = compiled ? run('npm', ['run', 'parity', '--silent', '--', '--platform', 'android']) : { status: 1, out: '' };
  const parityLines = parity.out.split('\n').filter((l) => /DIFFERENT|differs|:\s.*\| v2|problem|stale|holds|unexplained/i.test(l)).slice(0, 6);
  return {
    id,
    compiled,
    jvm: { failed: jvm.status !== 0, tests: jvmFailed },
    e2e: { failed: e2e.status !== 0, tests: e2eFailed, seconds: e2e.seconds },
    parity: { failed: parity.status !== 0, lines: parityLines },
  };
}

function apply(m) {
  const saved = new Map();
  for (const e of m.edits) {
    const file = path.join(ROOT, e.file);
    const text = saved.get(file) ?? readFileSync(file, 'utf8');
    if (!saved.has(file)) saved.set(file, text);
    const current = readFileSync(file, 'utf8');
    const count = current.split(e.find).length - 1;
    if (count !== 1) throw new Error(`mutation ${m.id}: expected the text once in ${e.file}, found it ${count} times`);
    writeFileSync(file, current.replace(e.find, e.replace));
  }
  return saved;
}

const wanted = process.argv.slice(2);
const list = wanted.includes('baseline')
  ? [{ id: 'baseline', what: 'control: nothing mutated', edits: [] }]
  : MUTATIONS.filter((m) => wanted.length === 0 || wanted.includes(m.id));
const results = [];
for (const m of list) {
  console.log(`== mutation ${m.id}: ${m.what}`);
  const saved = apply(m);
  try {
    results.push({ what: m.what, ...check(m.id) });
  } finally {
    for (const [file, text] of saved) writeFileSync(file, text);
  }
  const r = results.at(-1);
  console.log(`   jvm ${r.jvm.failed ? `FAIL (${r.jvm.tests.length})` : 'pass'} | e2e ${r.e2e.failed ? `FAIL (${r.e2e.tests.length})` : 'pass'} | parity ${r.parity.failed ? 'FAIL' : 'pass'}`);
}

mkdirSync(OUT, { recursive: true });
const suffix = wanted.includes('baseline') ? '-baseline' : '';
writeFileSync(path.join(OUT, `android-overlay-v2${suffix}.json`), `${JSON.stringify(results, null, 2)}\n`);
const cell = (c, list) => (c.failed ? `fail (${list.length})` : 'pass');
const md = [
  '# Android overlay v2 mutations (phase 7B, docs/adr/0015)',
  '',
  '| id | regression | JVM (:core, :app) | instrumented subset | parity comparer |',
  '| --- | --- | --- | --- | --- |',
  ...results.map(
    (r) =>
      `| ${r.id} | ${r.what} | ${cell(r.jvm, r.jvm.tests)} | ${r.compiled ? cell(r.e2e, r.e2e.tests) : 'did not compile'} | ${r.parity.failed ? 'fail' : 'pass'} |`,
  ),
  '',
  ...results.flatMap((r) => [
    `## ${r.id}`,
    '',
    ...r.jvm.tests.slice(0, 8).map((t) => `- JVM: ${t}`),
    ...r.e2e.tests.slice(0, 12).map((t) => `- e2e: ${t}`),
    ...r.parity.lines.map((l) => `- parity: ${l.trim()}`),
    '',
  ]),
].join('\n');
writeFileSync(path.join(OUT, `android-overlay-v2${suffix}.md`), md);
console.log(`results: reports/mutations/android-overlay-v2${suffix}.md`);
