import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { ALLOWABLE_FIELDS, parseAllowedDifferences } from '../../src/allowed';
import { parseTrace, traceFileName, traceKey } from '../../src/trace';
import { AD_001, AD_002, v1Trace } from '../helpers/traces';

const REAL_FILE = path.resolve(__dirname, '..', '..', 'allowed-differences.yaml');
const parse = (differences: unknown[]) =>
  parseAllowedDifferences(stringify({ differences }), 'allowed.yaml');

describe('allowed-differences.yaml', () => {
  test('R-07: the committed file is valid, names its approver, and allows exactly AD-001 to AD-004, each for its platform', () => {
    const list = parseAllowedDifferences(readFileSync(REAL_FILE, 'utf8'), REAL_FILE);
    expect(list.map((d) => [d.id, d.platform, d.field])).toEqual([
      ['AD-001', 'tv-web', 'overlayVersion'],
      ['AD-002', 'tv-web', 'elements.path'],
      ['AD-003', 'android', 'overlayVersion'],
      ['AD-004', 'ios', 'overlayVersion'],
    ]);
    for (const d of list) expect(d.approved_by).toBe('portfolio author');
  });

  test('a valid entry parses', () => {
    expect(parse([AD_001, AD_002])).toHaveLength(2);
  });

  test.each([
    ['no why', { ...AD_001, why: undefined }, /why/],
    ['no approver', { ...AD_001, approved_by: '' }, /approved_by/],
    ['a bad id', { ...AD_001, id: 'AD-1' }, /AD-<three digits>/],
    ['an unknown field', { ...AD_001, field: 'pixels' }, /field: must be one of/],
    ['the label field', { ...AD_001, field: 'label' }, /field: must be one of/],
    ['an invariant', { ...AD_001, field: 'invariants' }, /field: must be one of/],
    ['an element field without ids', { ...AD_002, ids: undefined }, /an element field needs ids/],
    ['ids on a step field', { ...AD_001, ids: ['app-root'] }, /only element fields take ids/],
    ['an unknown key', { ...AD_001, reviewer: 'x' }, /Unrecognized key/],
  ])('%s is rejected', (_case, entry, message) => {
    expect(() => parse([entry])).toThrow(message);
  });

  test('an id listed twice is rejected', () => {
    expect(() => parse([AD_001, AD_001])).toThrow('allowed.yaml: AD-001 is listed twice');
  });

  test('text that is not YAML is rejected with the file name', () => {
    expect(() => parseAllowedDifferences('differences: [', 'x.yaml')).toThrow(/^x\.yaml: not YAML/);
  });

  test('allowable fields never include label or invariants', () => {
    expect(ALLOWABLE_FIELDS).not.toContain('label');
    expect(ALLOWABLE_FIELDS).not.toContain('invariants');
    expect(ALLOWABLE_FIELDS).toContain('elements.path');
  });
});

describe('trace files', () => {
  test('a trace round-trips through JSON', () => {
    const t = v1Trace();
    expect(parseTrace(JSON.stringify(t), 't.json')).toEqual(t);
  });

  test('file names: <scenario>[-<variant>].<overlay>.json', () => {
    expect(traceFileName(v1Trace())).toBe('VOTE-003-a.v1.json');
    expect(traceKey({ scenario: 'SYNC-001', variant: null })).toBe('SYNC-001');
  });

  test('not JSON', () => {
    expect(() => parseTrace('{', 't.json')).toThrow(/^t\.json: not JSON/);
  });

  test('a wrong format or a missing field names the file and the field', () => {
    expect(() => parseTrace(JSON.stringify({ ...v1Trace(), format: 2 }), 't.json')).toThrow(
      /^t\.json: not a parity trace \(format 1\): format:/,
    );
    const t = v1Trace() as unknown as { steps: Record<string, unknown>[] };
    delete t.steps[0]!.focus;
    expect(() => parseTrace(JSON.stringify(t), 't.json')).toThrow(/steps\.0\.focus/);
  });
});
