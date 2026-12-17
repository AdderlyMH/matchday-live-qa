/**
 * The generator and the drift check: contracts/schemas must be exactly what
 * the providers' zod schemas generate today.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  describeDrift,
  findDrift,
  generateSchemas,
  hasDrift,
  loosen,
  REGENERATE_HINT,
} from '../src/generate';
import { canonical, sortKeys, stableStringify } from '../src/json';
import type { Json } from '../src/json';
import { CONTRACTS } from '../src/registry';
import { readSchemaDir, writeSchemaDir } from '../src/schema-files';

describe('drift check', () => {
  test('contracts/schemas is what the providers’ zod schemas generate (else run npm run contracts:generate)', () => {
    const report = findDrift(generateSchemas(), readSchemaDir());
    // The message is the failure output: it names every file and the command to run.
    expect(hasDrift(report) ? describeDrift(report) : 'up to date').toBe('up to date');
  });

  test('the drift message names each file and the command to run', () => {
    const report = findDrift(
      new Map([
        ['a.json', '{}\n'],
        ['b.json', '{}\n'],
      ]),
      new Map([
        ['a.json', '{"x":1}\n'],
        ['c.json', '{}\n'],
      ]),
    );
    expect(report).toEqual({ changed: ['a.json'], missing: ['b.json'], extra: ['c.json'] });
    const message = describeDrift(report);
    expect(message).toContain('changed: a.json');
    expect(message).toContain('missing: b.json');
    expect(message).toContain('not generated any more: c.json');
    expect(message).toContain(REGENERATE_HINT);
    expect(REGENERATE_HINT).toContain('run npm run contracts:generate');
  });

  test('a file checked out with CRLF line ends is not drift', () => {
    const report = findDrift(new Map([['a.json', '{\n}\n']]), new Map([['a.json', '{\r\n}\r\n']]));
    expect(hasDrift(report)).toBe(false);
  });
});

describe('generator', () => {
  const generated = generateSchemas();

  test('is deterministic, with sorted keys', () => {
    expect([...generateSchemas()]).toEqual([...generated]);
    for (const [name, text] of generated) {
      expect(stableStringify(JSON.parse(text) as Json)).toBe(text);
      expect(name).toMatch(/^(live-sim|vote-service)\.(ws|http)\.[a-z0-9.-]+\.json$/);
    }
  });

  test('writes a strict file for every contract and a loose twin for every sent object', () => {
    for (const entry of CONTRACTS) {
      expect(generated.has(`${entry.name}.json`)).toBe(true);
      expect(generated.has(`${entry.name}.loose.json`)).toBe(entry.loose);
    }
    expect(CONTRACTS.filter((e) => e.direction === 'received').every((e) => !e.loose)).toBe(true);
  });

  test('every file says who provides it, which way it travels and its variant', () => {
    const tally = JSON.parse(generated.get('vote-service.ws.tally.loose.json')!) as Record<
      string,
      unknown
    >;
    expect(tally['x-contract']).toEqual({
      provider: 'vote-service',
      transport: 'ws',
      direction: 'sent',
      variant: 'loose',
    });
    const request = JSON.parse(
      generated.get('vote-service.http.post-vote.request.json')!,
    ) as Record<string, unknown>;
    expect(request['x-contract']).toMatchObject({ direction: 'received', variant: 'strict' });
  });

  test('the loose twin differs from the strict file only by additionalProperties: false', () => {
    for (const [name, text] of generated) {
      if (!name.endsWith('.loose.json')) continue;
      const strict = JSON.parse(generated.get(name.replace('.loose.json', '.json'))!) as never;
      const loose = JSON.parse(text) as Record<string, unknown>;
      const strip = (s: Record<string, unknown>) => ({
        ...s,
        title: '',
        description: '',
        'x-contract': '',
      });
      expect(canonical(strip(loose) as never)).toBe(
        canonical(strip(loosen(strict) as never) as never),
      );
      expect(text).not.toContain('"additionalProperties": false');
    }
  });

  test('requests are generated as the client sends them (before transforms)', () => {
    const query = JSON.parse(generated.get('live-sim.ws.query.json')!) as Record<string, unknown>;
    expect(query.properties).toEqual({
      since: { type: 'string', pattern: '^\\d+$' },
      run: { type: 'string', pattern: '^[1-9]\\d*$' },
    });
    expect(query.dependentRequired).toEqual({ since: ['run'], run: ['since'] });
  });

  test('the event schema has one branch per live-sim event type', () => {
    const event = JSON.parse(generated.get('live-sim.ws.event.json')!) as {
      properties: { event: { oneOf: { properties: { type: { const: string } } }[] } };
    };
    expect(event.properties.event.oneOf.map((b) => b.properties.type.const)).toEqual([
      'match_start',
      'goal',
      'half_time',
      'match_resume',
      'match_end',
      'ad_break_start',
      'ad_break_end',
      'poll_open',
      'poll_close',
      'flag_change',
    ]);
  });
});

describe('json helpers', () => {
  test('sortKeys sorts object keys and required, and keeps other arrays in order', () => {
    expect(
      sortKeys({ b: 1, a: { d: [3, 1], c: 0 }, required: ['z', 'a'], enum: ['z', 'a'] }),
    ).toEqual({
      a: { c: 0, d: [3, 1] },
      b: 1,
      enum: ['z', 'a'],
      required: ['a', 'z'],
    });
    expect(JSON.stringify(sortKeys({ b: 1, a: 2 }))).toBe('{"a":2,"b":1}');
  });

  test('stableStringify ends with one newline; canonical ignores key order', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe('{\n  "a": 2,\n  "b": 1\n}\n');
    expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
    expect(canonical(undefined)).toBe('undefined');
  });
});

describe('schema files', () => {
  test('writing removes stale files and reports only what changed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contracts-'));
    try {
      expect(readSchemaDir(path.join(dir, 'none'))).toEqual(new Map());
      fs.writeFileSync(path.join(dir, 'stale.json'), '{}\n');
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept');
      const first = writeSchemaDir(new Map([['a.json', '{}\n']]), dir);
      expect(first).toEqual({ written: ['a.json'], removed: ['stale.json'] });
      expect(writeSchemaDir(new Map([['a.json', '{}\n']]), dir)).toEqual({
        written: [],
        removed: [],
      });
      expect(fs.readdirSync(dir).sort()).toEqual(['a.json', 'notes.txt']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
