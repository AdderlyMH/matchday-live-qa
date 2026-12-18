/**
 * npm run contracts:mutations
 *
 * Proof that the contract checks bite (ADR 0013, "Proof that it bites"). For
 * each mutation below: apply it to the provider source, run every check,
 * record which ones fail, then restore every file. A partner team's change is
 * modelled whole (schema, the code that sends it, the scenario files that
 * feed it), so each check is tested against a realistic change.
 *
 * Phase 5B adds client-side mutations ((f), (g): a consumer misreads a
 * field) and three more provider ones ((h), (i), (j); (j) bumps the version
 * the right way, so only the consumer pacts can stop it).
 *
 * Steps per mutation:
 *   1. drift       npm run contracts:check (the zod schemas changed, contracts/schemas did not)
 *   2.             npm run contracts:generate (what the partner does after reading the drift message)
 *   3. compat      npm run contracts:compat against the pre-mutation contracts
 *   4. consumers   every consumer's pact tests: tv-web and vote-service (Jest), android (Gradle,
 *                  :core), ios (Docker swift, MatchdayCoreTests); each rewrites its own pact files
 *   5. stale       which pact files the consumer tests rewrote differently (CI: "pacts are stale")
 *   6. pact checks contracts' pact tests: Pact V4 schema, files, provider states, same descriptions
 *   7. provider    live-sim and vote-service contract tests on those pacts: Pact verification
 *                  of every consumer, documented examples
 *   8. others      contracts' other tests, the providers' other tests, plan-check
 *
 * npm run contracts:mutations -- --only h,j   runs only those rows. Needs Docker (iOS) and a JDK (Android).
 *
 * Writes reports/contracts/mutations.md and .json. Never commits; restores
 * every file it touched, even when a step throws.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PACTS_DIR, REPO_ROOT, SCHEMAS_DIR } from '../paths';
import { readSchemaDir, writeSchemaDir } from '../schema-files';

interface Edit {
  file: string;
  find: string | RegExp;
  replace: string;
}

interface Mutation {
  id: string;
  title: string;
  edits: Edit[];
}

/** Phase 5B, (f) and (g): a client team misreads the poll_open field. */
const ANDROID_DECODER_POLL_OPEN: Edit = {
  file: 'android/core/src/main/kotlin/org/matchday/live/core/Messages.kt',
  find: '"poll_open" -> {\n            p.string("poll_id")',
  replace: '"poll_open" -> {\n            p.string("pollId")',
};

const IOS_DECODER_POLL_OPEN: Edit = {
  file: 'ios/Core/Sources/MatchdayCore/Messages.swift',
  find: 'case "poll_open":\n    return payloadString(p, "poll_id")',
  replace: 'case "poll_open":\n    return payloadString(p, "pollId")',
};

const MUTATIONS: Mutation[] = [
  {
    id: 'a',
    title: 'live-sim: rename payload.poll_id to payload.pollId in poll_open',
    edits: [
      {
        file: 'live-sim/src/domain/events.ts',
        find: 'poll_open: z.strictObject({ poll_id: KeySchema }),',
        replace: 'poll_open: z.strictObject({ pollId: KeySchema }),',
      },
      ...['full-match-demo', 'poll-during-ad-break', 'vote-003-poll-on-ad-break-end'].map(
        (name) => ({
          file: `live-sim/scenarios/${name}.yaml`,
          find: /(type: poll_open\r?\n\s+payload: \{ )poll_id:/,
          replace: '$1pollId:',
        }),
      ),
      {
        file: 'live-sim/src/scenario/schema.ts',
        find: '!pollIds.has(entry.payload.poll_id)',
        replace:
          "!pollIds.has('pollId' in entry.payload ? entry.payload.pollId : entry.payload.poll_id)",
      },
      {
        file: 'live-sim/src/domain/state.ts',
        find: 'const poll = polls.get(event.payload.poll_id);',
        replace: 'const poll = polls.get(event.payload.pollId);',
      },
      {
        file: 'live-sim/src/engine/engine.ts',
        find: "if (closed || !('poll_id' in event.payload) || event.payload.poll_id !== id) continue;",
        replace:
          "const pollId = 'pollId' in event.payload ? event.payload.pollId : 'poll_id' in event.payload ? event.payload.poll_id : undefined;\n      if (closed || pollId !== id) continue;",
      },
    ],
  },
  {
    id: 'b',
    title: 'vote-service: rename counts to votes in tally',
    edits: [
      {
        file: 'vote-service/src/messages.ts',
        find: "type: z.literal('tally'),\n  poll_id: z.string(),\n  counts: CountsSchema,",
        replace: "type: z.literal('tally'),\n  poll_id: z.string(),\n  votes: CountsSchema,",
      },
      {
        file: 'vote-service/src/server/tally-hub.ts',
        find: "this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId), final: true });",
        replace:
          "const { counts: votes, ...rest } = this.source.tally(pollId);\n    this.broadcast({ type: 'tally', poll_id: pollId, votes, ...rest, final: true });",
      },
      {
        file: 'vote-service/src/server/tally-hub.ts',
        find: "this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId) });",
        replace:
          "const { counts: votes, ...rest } = this.source.tally(pollId);\n      this.broadcast({ type: 'tally', poll_id: pollId, votes, ...rest });",
      },
    ],
  },
  {
    id: 'c',
    title: 'live-sim: add a new event type goal_disallowed',
    edits: [
      {
        file: 'live-sim/src/domain/events.ts',
        find: "  'flag_change',\n] as const;",
        replace: "  'flag_change',\n  'goal_disallowed',\n] as const;",
      },
      {
        file: 'live-sim/src/domain/events.ts',
        find: '  flag_change: z.strictObject({ name: FlagNameSchema, enabled: z.boolean() }),\n',
        replace:
          "  flag_change: z.strictObject({ name: FlagNameSchema, enabled: z.boolean() }),\n  goal_disallowed: z.strictObject({ team: z.enum(['home', 'away']) }),\n",
      },
      {
        file: 'live-sim/src/server/wire.ts',
        find: "  flag_change: eventSchema('flag_change'),\n",
        replace:
          "  flag_change: eventSchema('flag_change'),\n  goal_disallowed: eventSchema('goal_disallowed'),\n",
      },
      {
        file: 'live-sim/src/server/wire.ts',
        find: '  EventSchemas.flag_change,\n',
        replace: '  EventSchemas.flag_change,\n  EventSchemas.goal_disallowed,\n',
      },
      {
        file: 'live-sim/src/scenario/schema.ts',
        find: "    withPayload('flag_change'),\n",
        replace:
          "    withPayload('flag_change'),\n    z.strictObject({ at: AtSchema, type: z.literal('goal_disallowed'), payload: PayloadSchemas.goal_disallowed }),\n",
      },
      {
        file: 'live-sim/src/domain/state.ts',
        find: "      case 'flag_change':",
        replace:
          "      case 'goal_disallowed': {\n        const side = event.payload.team;\n        const score = { ...state.match.score, [side]: Math.max(0, state.match.score[side] - 1) };\n        return { ...state, match: { ...state.match, score } };\n      }\n      case 'flag_change':",
      },
    ],
  },
  {
    id: 'd',
    title: 'live-sim: make scorer required in goal',
    edits: [
      {
        file: 'live-sim/src/domain/events.ts',
        find: 'scorer: z.string().min(1).optional(),',
        replace: 'scorer: z.string().min(1),',
      },
    ],
  },
  {
    id: 'e',
    title: 'vote-service: remove final from the last tally',
    edits: [
      {
        file: 'vote-service/src/server/tally-hub.ts',
        find: "this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId), final: true });",
        replace:
          "this.broadcast({ type: 'tally', poll_id: pollId, ...this.source.tally(pollId) });",
      },
    ],
  },
  // ---------------------------------------------------------------- phase 5B
  {
    id: 'f',
    title: 'android: the decoder reads payload.pollId instead of poll_id in poll_open',
    edits: [ANDROID_DECODER_POLL_OPEN],
  },
  {
    id: 'f2',
    title: "android: the same, and Android's pact test says pollId too (its own tests pass)",
    edits: [
      ANDROID_DECODER_POLL_OPEN,
      {
        file: 'android/core/src/test/kotlin/org/matchday/live/core/pact/LiveSimPactTest.kt',
        find: 'EventCase("poll_open", 6, 2_760_000, { it.stringType("poll_id", POLL) }',
        replace: 'EventCase("poll_open", 6, 2_760_000, { it.stringType("pollId", POLL) }',
      },
    ],
  },
  {
    id: 'g',
    title: 'ios: the decoder reads payload.pollId instead of poll_id in poll_open',
    edits: [IOS_DECODER_POLL_OPEN],
  },
  {
    id: 'g2',
    title: "ios: the same, and iOS's pact test says pollId too (its own tests pass)",
    edits: [
      IOS_DECODER_POLL_OPEN,
      {
        file: 'ios/Core/Tests/MatchdayCoreTests/Pact/LiveSimPactTests.swift',
        find: 'type: "poll_open", seq: 6, at: 2_760_000, payload: ["poll_id": .string(pollId)]',
        replace: 'type: "poll_open", seq: 6, at: 2_760_000, payload: ["pollId": .string(pollId)]',
      },
    ],
  },
  {
    id: 'h',
    title: 'live-sim: remove run from resumed (schema and hub)',
    edits: [
      {
        file: 'live-sim/src/server/wire.ts',
        find: "  type: z.literal('resumed'),\n  from_seq: z.int().min(0),\n  run: RunSchema,\n",
        replace: "  type: z.literal('resumed'),\n  from_seq: z.int().min(0),\n",
      },
      {
        file: 'live-sim/src/server/live-hub.ts',
        find: "| { type: 'resumed'; from_seq: number; run: number }",
        replace: "| { type: 'resumed'; from_seq: number }",
      },
      {
        file: 'live-sim/src/server/live-hub.ts',
        find: "send(socket, { type: 'resumed', from_seq: since, run });",
        replace: "send(socket, { type: 'resumed', from_seq: since });",
      },
    ],
  },
  {
    id: 'i',
    title: 'vote-service: drop option_id from the 409 already_voted body (schema and engine)',
    edits: [
      {
        file: 'vote-service/src/contract.ts',
        find: "  error: z.literal('already_voted'),\n  option_id: z.string(),\n",
        replace: "  error: z.literal('already_voted'),\n",
      },
      {
        file: 'vote-service/src/engine/vote-engine.ts',
        find: "reject(409, { error: 'already_voted', option_id: earlier.option_id })",
        replace: "reject(409, { error: 'already_voted' })",
      },
    ],
  },
  {
    id: 'j',
    title:
      'vote-service: rename poll_id to pollId in poll_state, with a major bump (2.0.0), a changelog entry and updated examples',
    edits: [
      {
        file: 'vote-service/src/messages.ts',
        find: "  type: z.literal('poll_state'),\n  poll_id: z.string(),\n",
        replace: "  type: z.literal('poll_state'),\n  pollId: z.string(),\n",
      },
      {
        file: 'vote-service/src/server/tally-hub.ts',
        find: "      type: 'poll_state',\n      poll_id: pollId,\n",
        replace: "      type: 'poll_state',\n      pollId,\n",
      },
      { file: 'contracts/CONTRACT_VERSION', find: /^1\.0\.0/, replace: '2.0.0' },
      {
        file: 'contracts/CHANGELOG.md',
        find: '## 1.0.0\n',
        replace:
          '## 2.0.0\n\nBreaking: vote-service renames `poll_id` to `pollId` in `poll_state` (a mutation run, ADR 0013).\n\n## 1.0.0\n',
      },
      {
        file: 'contracts/asyncapi/live-sim.yaml',
        find: /^ {2}version: 1\.0\.0$/m,
        replace: '  version: 2.0.0',
      },
      {
        file: 'contracts/asyncapi/vote-service.yaml',
        find: /^ {2}version: 1\.0\.0$/m,
        replace: '  version: 2.0.0',
      },
      {
        file: 'contracts/asyncapi/vote-service.yaml',
        find: 'payload: { type: poll_state, poll_id: poll-1, state: open, version: 0 }',
        replace: 'payload: { type: poll_state, pollId: poll-1, state: open, version: 0 }',
      },
      {
        file: 'contracts/asyncapi/vote-service.yaml',
        find: 'payload: { type: poll_state, poll_id: poll-1, state: closed, version: 1 }',
        replace: 'payload: { type: poll_state, pollId: poll-1, state: closed, version: 1 }',
      },
    ],
  },
];

interface Run {
  exitCode: number;
  output: string;
}

function sh(command: string, cwd = REPO_ROOT): Run {
  // shell: npm is npm.cmd on Windows, which Node only spawns through a shell.
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return { exitCode: result.status ?? 1, output: `${result.stdout}${result.stderr}` };
}

interface JestReport {
  testResults: { assertionResults: { fullName: string; status: string }[] }[];
}

/** Runs Jest in a workspace; returns the names of the failed tests (and a note if the run itself failed). */
function jestFailures(workspace: string, args: string, scratch: string): string[] {
  const out = path.join(scratch, `${workspace.replace(/\W/g, '-')}-${Date.now()}.json`);
  const run = sh(`npx jest ${args} --json --outputFile="${out}"`, path.join(REPO_ROOT, workspace));
  if (!fs.existsSync(out)) return [`(jest did not run: exit ${run.exitCode})`];
  const report = JSON.parse(fs.readFileSync(out, 'utf8')) as JestReport;
  const failed = report.testResults.flatMap((f) =>
    f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.fullName),
  );
  if (failed.length === 0 && run.exitCode !== 0)
    return [`(suite failed to run: exit ${run.exitCode})`];
  return failed.sort(); // Jest's file order varies between runs
}

/** Android's consumer pact tests (Gradle, JUnit XML); the names of the failed tests. */
function androidFailures(): string[] {
  const results = path.join(REPO_ROOT, 'android', 'core', 'build', 'test-results', 'test');
  fs.rmSync(results, { recursive: true, force: true });
  const run = sh(
    'node android/run-gradle.mjs :core:test --tests "org.matchday.live.core.pact.*" --rerun --console=plain',
  );
  const files = fs.existsSync(results)
    ? fs.readdirSync(results).filter((f) => f.startsWith('TEST-') && f.endsWith('.xml'))
    : [];
  const failed: string[] = [];
  for (const file of files) {
    const xml = fs.readFileSync(path.join(results, file), 'utf8');
    for (const m of xml.matchAll(
      /<testcase name="([^"]+)" classname="([^"]+)"[^>]*>\s*<failure/g,
    )) {
      failed.push(`${m[2]!.split('.').at(-1)}: ${m[1]}`);
    }
  }
  if (failed.length === 0 && run.exitCode !== 0) {
    return [`(gradle failed: exit ${run.exitCode}${files.length ? '' : ', no test results'})`];
  }
  return failed.sort();
}

/** iOS's consumer pact tests (Docker swift); the failed test cases and their first assertion messages. */
function iosFailures(): string[] {
  const run = sh('node ios/run-swift.mjs test:pacts');
  const failed = [
    ...new Set([...run.output.matchAll(/Test Case '([^']+)' failed/g)].map((m) => m[1]!)),
  ];
  const errors = [...run.output.matchAll(/error: [^:]+ : (.+)/g)].map((m) => m[1]!.slice(0, 160));
  if (failed.length === 0 && run.exitCode !== 0)
    return [`(swift test failed: exit ${run.exitCode})`];
  return [...failed.sort(), ...errors.slice(0, 3).map((e) => `  ${e}`)];
}

function applyEdit(text: string, edit: Edit): string {
  const matches =
    typeof edit.find === 'string'
      ? text.split(edit.find).length - 1
      : (text.match(new RegExp(edit.find.source, `${edit.find.flags.replace('g', '')}g`)) ?? [])
          .length;
  if (matches !== 1)
    throw new Error(
      `${edit.file}: the mutation matches ${matches} times, not once: ${String(edit.find)}`,
    );
  return typeof edit.find === 'string'
    ? text.split(edit.find).join(edit.replace)
    : text.replace(edit.find, edit.replace);
}

function copyDir(from: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

const CONSUMERS = ['tv-web', 'vote-service', 'android', 'ios'] as const;
type Consumer = (typeof CONSUMERS)[number];

interface Result {
  id: string;
  title: string;
  drift: boolean;
  compat: boolean;
  compatLines: string[];
  /** Failed consumer pact tests, per consumer. */
  consumers: Record<Consumer, string[]>;
  /** Pact files the consumer tests rewrote differently: CI's "pacts are stale" step fails. */
  stalePacts: string[];
  /** contracts' pact checks (Pact V4 schema, files, provider states, same descriptions). */
  pactChecks: string[];
  providerPact: string[];
  providerExamples: string[];
  others: string[];
}

function readPactDir(): Map<string, string> {
  return new Map(
    fs.readdirSync(PACTS_DIR).map((f) => [f, fs.readFileSync(path.join(PACTS_DIR, f), 'utf8')]),
  );
}

function runMutation(mutation: Mutation, baseline: string, scratch: string): Result {
  const originals = new Map<string, string>();
  try {
    for (const edit of mutation.edits) {
      const file = path.join(REPO_ROOT, edit.file);
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, applyEdit(fs.readFileSync(file, 'utf8'), edit));
    }

    const drift = sh('npm run contracts:check').exitCode !== 0;
    sh('npm run contracts:generate');
    const compat = sh(`npm run contracts:compat -- --base-dir "${baseline}"`);
    const compatLines = compat.output
      .split('\n')
      .filter(
        (l) => /^\s+(BREAKING|NEEDS CONSUMER CHECK|compatible)\s/.test(l) || l.includes('need a'),
      )
      .map((l) => l.trim().replace(/\s+/g, ' '));

    // Every consumer's pact tests, each rewriting its own pact files (as each CI job does).
    const pactsBefore = readPactDir();
    const consumers: Record<Consumer, string[]> = {
      'tv-web': jestFailures('tv-web', '-c jest.config.cjs test/contract', scratch),
      'vote-service': jestFailures('vote-service', 'test/contract/live-sim.pact.test.ts', scratch),
      android: androidFailures(),
      ios: iosFailures(),
    };
    const pactsAfter = readPactDir();
    const stalePacts = [...new Set([...pactsBefore.keys(), ...pactsAfter.keys()])]
      .filter((f) => pactsBefore.get(f) !== pactsAfter.get(f))
      .sort();

    // What the contracts CI job runs, on the pacts as the consumers just wrote them.
    const pactChecks = jestFailures('contracts', 'test/pact-files.test.ts', scratch);
    const provider = [
      ...jestFailures('live-sim', 'test/contract', scratch).map((t) => `live-sim: ${t}`),
      ...jestFailures('vote-service', 'test/contract/provider.test.ts', scratch).map(
        (t) => `vote-service: ${t}`,
      ),
    ];
    const others = [
      ...jestFailures('contracts', '--testPathIgnorePatterns test/pact-files.test.ts', scratch).map(
        (t) => `contracts: ${t}`,
      ),
      ...jestFailures('live-sim', '--testPathIgnorePatterns test/contract', scratch).map(
        (t) => `live-sim: ${t}`,
      ),
      // Keep the config's own ignores (the smoke suite needs a running stack).
      ...jestFailures(
        'vote-service',
        '--testPathIgnorePatterns test/contract /test/smoke/ /node_modules/',
        scratch,
      ).map((t) => `vote-service: ${t}`),
      ...jestFailures('test-plan/plan-check', '', scratch).map((t) => `plan-check: ${t}`),
    ];

    return {
      id: mutation.id,
      title: mutation.title,
      drift,
      compat: compat.exitCode !== 0,
      compatLines,
      consumers,
      stalePacts,
      pactChecks,
      providerPact: provider.filter(
        (t) => t.includes('honours the pact') || t.includes('verifies a pact') || t.includes(': ('),
      ),
      providerExamples: provider.filter((t) => t.includes('produces the documented example')),
      others,
    };
  } finally {
    for (const [file, text] of originals) fs.writeFileSync(file, text);
  }
}

function cell(caught: boolean): string {
  return caught ? '**FAILS**' : 'passes';
}

/** "live-sim: tv-web, android" from the failed "honours the pact with <consumer>" tests. */
function pactConsumers(failed: readonly string[]): string {
  const by = new Map<string, string[]>();
  for (const t of failed) {
    const provider = t.split(':')[0]!;
    const consumer = /honours the pact with (\S+)/.exec(t)?.[1] ?? t.slice(provider.length + 2);
    by.set(provider, [...(by.get(provider) ?? []), consumer]);
  }
  return [...by].map(([p, c]) => `${p}: ${c.join(', ')}`).join('; ');
}

function render(results: readonly Result[]): string {
  const lines = [
    '| Mutation | drift | compat | consumer tests: tv-web / vote-service / android / ios | pacts stale | pact checks | provider: Pact verification | provider: documented examples |',
    '|---|---|---|---|---|---|---|---|',
    ...results.map((r) => {
      const consumerCells = CONSUMERS.map((c) => cell(r.consumers[c].length > 0)).join(' / ');
      const provider = r.providerPact.length
        ? `**FAILS** (${pactConsumers(r.providerPact)})`
        : 'passes';
      return `| (${r.id}) ${r.title} | ${cell(r.drift)} | ${cell(r.compat)} | ${consumerCells} | ${r.stalePacts.length ? `**FAILS** (${r.stalePacts.join(', ')})` : 'passes'} | ${cell(r.pactChecks.length > 0)} | ${provider} | ${cell(r.providerExamples.length > 0)} |`;
    }),
    '',
  ];
  for (const r of results) {
    lines.push(`### (${r.id}) ${r.title}`, '');
    lines.push(`- compat: ${r.compatLines.length ? r.compatLines.join('; ') : 'no findings'}`);
    for (const c of CONSUMERS) {
      lines.push(
        `- consumer tests ${c}: ${r.consumers[c].length ? r.consumers[c].join('; ') : 'pass'}`,
      );
    }
    lines.push(`- pacts changed: ${r.stalePacts.length ? r.stalePacts.join(', ') : 'none'}`);
    lines.push(`- pact checks: ${r.pactChecks.length ? r.pactChecks.join('; ') : 'pass'}`);
    lines.push(
      `- provider Pact verification: ${r.providerPact.length ? r.providerPact.join('; ') : 'passes'}`,
    );
    lines.push(
      `- provider examples: ${r.providerExamples.length ? r.providerExamples.join('; ') : 'pass'}`,
    );
    lines.push(`- other suites: ${r.others.length ? r.others.join('; ') : 'pass'}`, '');
  }
  return lines.join('\n');
}

function caught(r: Result): boolean {
  return (
    r.drift ||
    r.compat ||
    CONSUMERS.some((c) => r.consumers[c].length > 0) ||
    r.stalePacts.length > 0 ||
    r.pactChecks.length > 0 ||
    r.providerPact.length > 0 ||
    r.providerExamples.length > 0
  );
}

/** `--only a,f2`: run only these mutations (for working on one row). */
function selected(argv: readonly string[]): Mutation[] {
  const at = argv.indexOf('--only');
  if (at < 0) return MUTATIONS;
  const ids = (argv[at + 1] ?? '').split(',').filter(Boolean);
  const unknown = ids.filter((id) => !MUTATIONS.some((m) => m.id === id));
  if (ids.length === 0 || unknown.length > 0) {
    throw new Error(`--only takes mutation ids (${MUTATIONS.map((m) => m.id).join(', ')})`);
  }
  return MUTATIONS.filter((m) => ids.includes(m.id));
}

function main(): number {
  const mutations = selected(process.argv.slice(2));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-mutations-'));
  const baseline = path.join(scratch, 'baseline');
  if (sh('npm run contracts:check').exitCode !== 0) {
    console.error(
      'contracts/schemas is out of date before any mutation: run npm run contracts:generate first.',
    );
    return 2;
  }
  // The pre-mutation contracts, as compat's base, and a backup of everything a run rewrites.
  fs.mkdirSync(baseline);
  copyDir(SCHEMAS_DIR, path.join(baseline, 'schemas'));
  for (const f of ['CONTRACT_VERSION', 'CHANGELOG.md'])
    fs.copyFileSync(path.join(SCHEMAS_DIR, '..', f), path.join(baseline, f));
  copyDir(PACTS_DIR, path.join(scratch, 'pacts'));
  console.log(`backups in ${scratch}`);

  const results: Result[] = [];
  try {
    for (const mutation of mutations) {
      console.log(`(${mutation.id}) ${mutation.title} ...`);
      try {
        results.push(runMutation(mutation, baseline, scratch));
      } finally {
        writeSchemaDir(readSchemaDir(path.join(baseline, 'schemas')));
        copyDir(path.join(scratch, 'pacts'), PACTS_DIR);
      }
    }
  } finally {
    writeSchemaDir(readSchemaDir(path.join(baseline, 'schemas')));
    copyDir(path.join(scratch, 'pacts'), PACTS_DIR);
  }

  const report = render(results);
  const outDir = path.join(REPO_ROOT, 'reports', 'contracts');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'mutations.md'), `${report}\n`);
  fs.writeFileSync(path.join(outDir, 'mutations.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(report);
  const clean = sh('npm run contracts:check').exitCode === 0;
  console.log(
    clean
      ? 'Restored: contracts/schemas is up to date again.'
      : 'WARNING: contracts/schemas differs after restore.',
  );
  // Every mutation must be caught by at least one contract check.
  const missed = results.filter((r) => !caught(r));
  for (const r of missed) console.error(`(${r.id}) was not caught by any contract check.`);
  return missed.length === 0 && clean ? 0 : 1;
}

process.exitCode = main();
