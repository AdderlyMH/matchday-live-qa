/**
 * npm run contracts:mutations
 *
 * Proof that the contract checks bite (ADR 0013, "Proof that it bites"). For
 * each mutation below: apply it to the provider source, run every check,
 * record which ones fail, then restore every file. A partner team's change is
 * modelled whole (schema, the code that sends it, the scenario files that
 * feed it), so each check is tested against a realistic change.
 *
 * Steps per mutation:
 *   1. drift      npm run contracts:check (the zod schemas changed, contracts/schemas did not)
 *   2.            npm run contracts:generate (what the partner does after reading the drift message)
 *   3. compat     npm run contracts:compat against the pre-mutation contracts (no version bump)
 *   4. consumer   tv-web's consumer pact tests (and whether the pact files changed)
 *   5. provider   live-sim and vote-service contract tests: Pact verification, documented examples
 *   6. others     contracts' own tests, the providers' other tests, plan-check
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

interface Result {
  id: string;
  title: string;
  drift: boolean;
  compat: boolean;
  compatLines: string[];
  consumer: boolean;
  pactsChanged: boolean;
  providerPact: string[];
  providerExamples: string[];
  others: string[];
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

    const pactsBefore = new Map(
      fs.readdirSync(PACTS_DIR).map((f) => [f, fs.readFileSync(path.join(PACTS_DIR, f), 'utf8')]),
    );
    const consumer = jestFailures('tv-web', '-c jest.config.cjs test/contract', scratch);
    const pactsChanged = [...pactsBefore].some(
      ([f, text]) => fs.readFileSync(path.join(PACTS_DIR, f), 'utf8') !== text,
    );

    const provider = [
      ...jestFailures('live-sim', 'test/contract', scratch),
      ...jestFailures('vote-service', 'test/contract', scratch),
    ];
    const others = [
      ...jestFailures('contracts', '', scratch).map((t) => `contracts: ${t}`),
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
      consumer: consumer.length > 0,
      pactsChanged,
      providerPact: provider.filter((t) => t.includes('honours the pact') || t.startsWith('(')),
      providerExamples: provider.filter((t) => t.includes('produces the documented example')),
      others,
    };
  } finally {
    for (const [file, text] of originals) fs.writeFileSync(file, text);
  }
}

function cell(caught: boolean): string {
  return caught ? '**FAILS** (caught)' : 'passes';
}

function render(results: readonly Result[]): string {
  const lines = [
    '| Mutation | drift | compat | consumer pact (tv-web) | provider: Pact verification | provider: documented examples |',
    '|---|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| (${r.id}) ${r.title} | ${cell(r.drift)} | ${cell(r.compat)} | ${cell(r.consumer)}${r.pactsChanged ? ' (pact changed)' : ''} | ${cell(r.providerPact.length > 0)} | ${cell(r.providerExamples.length > 0)} |`,
    ),
    '',
  ];
  for (const r of results) {
    lines.push(`### (${r.id}) ${r.title}`, '');
    lines.push(`- compat: ${r.compatLines.length ? r.compatLines.join('; ') : 'no findings'}`);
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

function main(): number {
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
    for (const mutation of MUTATIONS) {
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
  const missed = results.filter(
    (r) =>
      !r.drift && !r.compat && !r.consumer && !r.providerPact.length && !r.providerExamples.length,
  );
  for (const r of missed) console.error(`(${r.id}) was not caught by any contract check.`);
  return missed.length === 0 && clean ? 0 : 1;
}

process.exitCode = main();
