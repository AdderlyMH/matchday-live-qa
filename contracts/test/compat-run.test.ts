/**
 * The compatibility check end to end (base and head sets in, report and exit
 * code out), the version rule, and reading a base from git.
 */
import { compareSchemaSets, directionOf, formatReports } from '../src/compat/compare';
import { BaseRefError, readContractsAt } from '../src/compat/git';
import type { GitRunner } from '../src/compat/git';
import { runCompat } from '../src/compat/run';
import {
  bumpBetween,
  changelogEntry,
  checkVersion,
  parseVersion,
  requiredBump,
} from '../src/compat/version';
import { stableStringify } from '../src/json';
import type { JsonObject } from '../src/json';

function schema(
  direction: 'sent' | 'received',
  properties: JsonObject,
  required = Object.keys(properties),
): string {
  return stableStringify({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
    'x-contract': { direction, provider: 'vote-service', transport: 'ws', variant: 'strict' },
  });
}

const str = { type: 'string' };
const tally = schema('sent', {
  type: { type: 'string', const: 'tally' },
  counts: { type: 'object' },
});
const tallyRenamed = schema('sent', {
  type: { type: 'string', const: 'tally' },
  votes: { type: 'object' },
});
const tallyWithTotal = schema(
  'sent',
  {
    type: { type: 'string', const: 'tally' },
    counts: { type: 'object' },
    total: { type: 'integer' },
  },
  ['type', 'counts'],
);
const state = schema('sent', { state: { type: 'string', enum: ['open', 'closed'] } });
const stateWithPaused = schema('sent', {
  state: { type: 'string', enum: ['open', 'closed', 'paused'] },
});

const CHANGELOG = `# Contracts changelog

## 2.0.0

Renamed counts to votes in tally: tv-web, android and ios read votes since release 42.

## 1.1.0

Added total to tally.

## 1.0.0

First version.
`;

function files(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

const base = (schemas: Record<string, string>, version = '1.0.0') => ({
  label: 'origin/main',
  schemas: files(schemas),
  version,
});
const head = (schemas: Record<string, string>, version: string, changelog = CHANGELOG) => ({
  label: 'working tree',
  schemas: files(schemas),
  version,
  changelog,
});

describe('contracts:compat', () => {
  test('a base without contracts is the initial version, and says so', () => {
    const result = runCompat(
      { label: 'origin/main', schemas: new Map(), version: undefined },
      head({ 'a.json': tally, 'a.loose.json': tally }, '1.0.0'),
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('Initial version 1.0.0: origin/main has no contracts/schemas');
    expect(result.output).toContain('1 strict schemas');
  });

  test('the initial version still needs its changelog section', () => {
    const result = runCompat(
      { label: 'origin/main', schemas: new Map(), version: undefined },
      head({ 'a.json': tally }, '1.0.0', '# Contracts changelog\n'),
    );
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('needs a "## 1.0.0" section');
  });

  test('no changes pass at the same version', () => {
    const result = runCompat(base({ 'a.json': tally }), head({ 'a.json': tally }, '1.0.0'));
    expect(result).toEqual({
      exitCode: 0,
      output: expect.stringContaining('No contract changes.'),
    });
  });

  test('a breaking change without a major bump fails, and names the field', () => {
    const result = runCompat(base({ 'a.json': tally }), head({ 'a.json': tallyRenamed }, '1.1.0'));
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/BREAKING\s+property-renamed\s+counts: renamed counts -> votes/);
    expect(result.output).toContain('need a major bump');
  });

  test('a breaking change with a major bump and a changelog section passes', () => {
    const result = runCompat(base({ 'a.json': tally }), head({ 'a.json': tallyRenamed }, '2.0.0'));
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('1 breaking, 0 needing a consumer check, 0 compatible.');
  });

  test('a compatible change needs at least a minor bump', () => {
    expect(
      runCompat(base({ 'a.json': tally }), head({ 'a.json': tallyWithTotal }, '1.0.0')).exitCode,
    ).toBe(1);
    expect(
      runCompat(base({ 'a.json': tally }), head({ 'a.json': tallyWithTotal }, '1.0.1')).exitCode,
    ).toBe(1);
    expect(
      runCompat(base({ 'a.json': tally }), head({ 'a.json': tallyWithTotal }, '1.1.0')).exitCode,
    ).toBe(0);
  });

  test('a new enum value on a sent message needs a consumer check and a major bump', () => {
    const minor = runCompat(
      base({ 'a.json': state }),
      head({ 'a.json': stateWithPaused }, '1.1.0'),
    );
    expect(minor.exitCode).toBe(1);
    expect(minor.output).toMatch(
      /NEEDS CONSUMER CHECK\s+enum-value-added\s+state: new value "paused"/,
    );
    expect(minor.output).toContain('check every consumer ignores values it does not know');
    expect(
      runCompat(base({ 'a.json': state }), head({ 'a.json': stateWithPaused }, '2.0.0')).exitCode,
    ).toBe(0);
  });

  test('a bump without its changelog section fails', () => {
    const result = runCompat(
      base({ 'a.json': tally }),
      head({ 'a.json': tallyWithTotal }, '1.2.0'),
    );
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('no "## 1.2.0" section');
  });

  test('a version that goes back fails', () => {
    const result = runCompat(
      base({ 'a.json': tally }, '2.0.0'),
      head({ 'a.json': tally }, '1.1.0'),
    );
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('went back from 2.0.0 to 1.1.0');
  });

  test('a base with schemas but no version cannot be compared', () => {
    const result = runCompat(
      { label: 'origin/main', schemas: files({ 'a.json': tally }), version: undefined },
      head({ 'a.json': tally }, '1.0.0'),
    );
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('no contracts/CONTRACT_VERSION');
  });

  test('a missing head version fails', () => {
    const result = runCompat(base({ 'a.json': tally }), {
      ...head({}, '1.0.0'),
      version: undefined,
    });
    expect(result).toEqual({ exitCode: 1, output: 'contracts/CONTRACT_VERSION is missing.' });
  });
});

describe('comparing schema sets', () => {
  test('a new schema is compatible, a removed one breaking; loose twins are skipped', () => {
    const reports = compareSchemaSets(
      files({ 'old.json': tally, 'old.loose.json': tally }),
      files({ 'new.json': tally, 'new.loose.json': tally }),
    );
    expect(reports.map((r) => [r.file, r.changes.map((c) => [c.kind, c.classification])])).toEqual([
      ['new.json', [['schema-added', 'compatible']]],
      ['old.json', [['schema-removed', 'breaking']]],
    ]);
  });

  test('the direction comes from the file: a new required field breaks a request only', () => {
    const request = (props: JsonObject) => schema('received', props);
    const reports = compareSchemaSets(
      files({ 'req.json': request({ member_id: str }) }),
      files({ 'req.json': request({ member_id: str, weight: { type: 'integer' } }) }),
    );
    expect(reports[0]!.changes[0]).toMatchObject({
      kind: 'property-added-required',
      classification: 'breaking',
    });
  });

  test('a file without x-contract or with bad JSON is an error', () => {
    expect(() => directionOf({ type: 'object' }, 'x.json')).toThrow('no x-contract.direction');
    expect(() => compareSchemaSets(files({ 'x.json': '{' }), files({ 'x.json': '{' }))).toThrow(
      'x.json: not JSON',
    );
  });

  test('the report lists one line per change', () => {
    expect(formatReports([])).toBe('No contract changes.');
    const text = formatReports(
      compareSchemaSets(files({ 'a.json': tally }), files({ 'a.json': tallyRenamed })),
    );
    expect(text.split('\n')).toEqual([
      'a.json (sent)',
      expect.stringMatching(/^ {2}BREAKING +property-renamed +counts: renamed counts -> votes$/),
    ]);
  });
});

describe('the version rule', () => {
  test('parses MAJOR.MINOR.PATCH only', () => {
    expect(parseVersion('1.2.3\n')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(() => parseVersion('v1.2')).toThrow('MAJOR.MINOR.PATCH');
  });

  test('bumps between versions', () => {
    const v = parseVersion;
    expect(bumpBetween(v('1.0.0'), v('2.0.0'))).toBe('major');
    expect(bumpBetween(v('1.0.0'), v('1.1.0'))).toBe('minor');
    expect(bumpBetween(v('1.0.0'), v('1.0.1'))).toBe('patch');
    expect(bumpBetween(v('1.0.0'), v('1.0.0'))).toBe('none');
    expect(bumpBetween(v('1.1.0'), v('1.0.9'))).toBe('downgrade');
    expect(bumpBetween(v('1.0.1'), v('1.0.0'))).toBe('downgrade');
    expect(bumpBetween(v('2.0.0'), v('1.9.9'))).toBe('downgrade');
  });

  test('the required bump is the worst change', () => {
    expect(requiredBump([])).toBe('none');
    expect(requiredBump(['compatible'])).toBe('minor');
    expect(requiredBump(['compatible', 'needs-consumer-check'])).toBe('major');
    expect(requiredBump(['breaking'])).toBe('major');
  });

  test('a changelog section ends at the next one', () => {
    expect(changelogEntry(CHANGELOG, parseVersion('1.1.0'))).toBe('Added total to tally.');
    expect(changelogEntry(CHANGELOG, parseVersion('1.0.0'))).toBe('First version.');
    expect(changelogEntry('## [3.0.0] - 2026-12-17\r\nWhy.\r\n', parseVersion('3.0.0'))).toBe(
      'Why.',
    );
    expect(changelogEntry(CHANGELOG, parseVersion('9.0.0'))).toBeUndefined();
    expect(changelogEntry('## 1.0.0\n\n## 0.9.0\nx', parseVersion('1.0.0'))).toBe('');
  });

  test('an empty changelog section does not count', () => {
    const verdict = checkVersion({
      base: parseVersion('1.0.0'),
      head: parseVersion('1.1.0'),
      classifications: ['compatible'],
      changelog: '## 1.1.0\n\n## 1.0.0\nFirst.',
    });
    expect(verdict.ok).toBe(false);
  });
});

describe('reading the base from git', () => {
  /** A fake repo: one ref with these files under contracts/. */
  function fakeGit(ref: string, contracts: Record<string, string>): GitRunner {
    return (args) => {
      const [command, ...rest] = args;
      if (command === 'rev-parse') {
        if (rest.at(-1) !== `${ref}^{commit}`) throw new Error('unknown revision');
        return 'abc123\n';
      }
      if (command === 'ls-tree') {
        return Object.keys(contracts)
          .filter((f) => f.startsWith('schemas/'))
          .map((f) => `contracts/${f}\n`)
          .join('');
      }
      if (command === 'show') {
        const file = rest[0]!.slice(`${ref}:contracts/`.length);
        const text = contracts[file];
        if (text === undefined) throw new Error(`path not in ${ref}`);
        return text;
      }
      throw new Error(`unexpected git ${args.join(' ')}`);
    };
  }

  test('a ref without contracts gives an empty set and no version (the initial version)', () => {
    expect(readContractsAt('origin/main', fakeGit('origin/main', {}))).toEqual({
      schemas: new Map(),
      version: undefined,
    });
  });

  test('a ref with contracts gives every schema and the version', () => {
    const git = fakeGit('origin/main', {
      'schemas/a.json': tally,
      'schemas/a.loose.json': tally,
      CONTRACT_VERSION: '1.0.0\n',
    });
    const atRef = readContractsAt('origin/main', git);
    expect([...atRef.schemas.keys()]).toEqual(['a.json', 'a.loose.json']);
    expect(atRef.schemas.get('a.json')).toBe(tally);
    expect(atRef.version).toBe('1.0.0\n');
  });

  test('an unknown ref is a clear error', () => {
    const git = fakeGit('origin/main', {});
    expect(() => readContractsAt('no-such-ref', git)).toThrow(BaseRefError);
    expect(() => readContractsAt('no-such-ref', git)).toThrow('git fetch origin main');
  });

  test('the real git runs in this repo', () => {
    expect(() => readContractsAt('HEAD')).not.toThrow();
    expect(() => readContractsAt('no-such-ref-5a')).toThrow(BaseRefError);
  });
});
