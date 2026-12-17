/**
 * Every versioning rule (contracts/VERSIONING.md) with a before/after schema
 * pair, in both directions. The schemas are written the way zod's
 * toJSONSchema writes them.
 */
import { classify, diffSchemas, RULES } from '../src/compat/diff';
import type { ChangeKind, Classification } from '../src/compat/diff';
import type { Json, JsonObject } from '../src/json';
import type { Direction } from '../src/registry';

const str: JsonObject = { type: 'string' };
const int: JsonObject = { type: 'integer', minimum: 0, maximum: 9007199254740991 };

function obj(properties: Record<string, Json>, required = Object.keys(properties)): JsonObject {
  return { type: 'object', properties, required, additionalProperties: false };
}

function event(type: string, payload: JsonObject): JsonObject {
  return obj({ type: { type: 'string', const: type }, payload });
}

const pollOpen = event('poll_open', obj({ poll_id: str }));
const goal = event(
  'goal',
  obj({ team: { type: 'string', enum: ['home', 'away'] }, scorer: str }, ['team']),
);

interface Rule {
  name: string;
  kind: ChangeKind;
  path: string;
  before: Json;
  after: Json;
  sent: Classification;
  received: Classification;
}

const RULE_CASES: Rule[] = [
  {
    name: 'a removed property',
    kind: 'property-removed',
    path: 'scorer',
    before: obj({ team: str, scorer: str }),
    after: obj({ team: str }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a renamed property (poll_id -> pollId, same schema)',
    kind: 'property-renamed',
    path: 'payload.poll_id',
    before: obj({ payload: obj({ poll_id: str }) }),
    after: obj({ payload: obj({ pollId: str }) }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a renamed property with another name (counts -> votes)',
    kind: 'property-renamed',
    path: 'counts',
    before: obj({ poll_id: str, counts: { type: 'object', additionalProperties: int } }),
    after: obj({ poll_id: str, votes: { type: 'object', additionalProperties: int } }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a new optional property',
    kind: 'property-added-optional',
    path: 'scorer',
    before: obj({ team: str }),
    after: obj({ team: str, scorer: str }, ['team']),
    sent: 'compatible',
    received: 'compatible',
  },
  {
    name: 'a new required property',
    kind: 'property-added-required',
    path: 'minute',
    before: obj({ team: str }),
    after: obj({ team: str, minute: int }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a property that became required',
    kind: 'became-required',
    path: 'scorer',
    before: obj({ team: str, scorer: str }, ['team']),
    after: obj({ team: str, scorer: str }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a property that became optional',
    kind: 'became-optional',
    path: 'final',
    before: obj({ total: int, final: { type: 'boolean', const: true } }),
    after: obj({ total: int, final: { type: 'boolean', const: true } }, ['total']),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'a widened type (string -> string | null)',
    kind: 'type-widened',
    path: 'question',
    before: obj({ question: str }),
    after: obj({ question: { type: ['string', 'null'] } }),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'a widened type (integer -> number)',
    kind: 'type-widened',
    path: 'at',
    before: obj({ at: { type: 'integer' } }),
    after: obj({ at: { type: 'number' } }),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'a narrowed type (string | null -> string)',
    kind: 'type-narrowed',
    path: 'question',
    before: obj({ question: { type: ['string', 'null'] } }),
    after: obj({ question: str }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a changed type (string -> integer)',
    kind: 'type-changed',
    path: 'seq',
    before: obj({ seq: str }),
    after: obj({ seq: { type: 'integer' } }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a fixed value became free (const -> any string)',
    kind: 'type-widened',
    path: 'error',
    before: obj({ error: { type: 'string', const: 'poll_closed' } }),
    after: obj({ error: str }),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'a free value became fixed (any string -> enum)',
    kind: 'type-narrowed',
    path: 'mode',
    before: obj({ mode: str }),
    after: obj({ mode: { type: 'string', enum: ['manual', 'realtime'] } }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a new enum value',
    kind: 'enum-value-added',
    path: 'state',
    before: obj({ state: { type: 'string', enum: ['not_open', 'open', 'closed'] } }),
    after: obj({ state: { type: 'string', enum: ['not_open', 'open', 'closed', 'paused'] } }),
    sent: 'needs-consumer-check',
    received: 'compatible',
  },
  {
    name: 'a new event type (a new branch of a discriminated union)',
    kind: 'enum-value-added',
    path: 'event.type',
    before: obj({ event: { oneOf: [pollOpen, goal] } }),
    after: obj({ event: { oneOf: [pollOpen, goal, event('goal_disallowed', obj({}))] } }),
    sent: 'needs-consumer-check',
    received: 'compatible',
  },
  {
    name: 'a removed enum value',
    kind: 'enum-value-removed',
    path: 'state',
    before: obj({ state: { type: 'string', enum: ['none', 'open', 'closed'] } }),
    after: obj({ state: { type: 'string', enum: ['none', 'open'] } }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a removed event type',
    kind: 'enum-value-removed',
    path: 'event.type',
    before: obj({ event: { oneOf: [pollOpen, goal] } }),
    after: obj({ event: { oneOf: [pollOpen] } }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a narrowed constraint (minimum 0 -> 1)',
    kind: 'constraint-narrowed',
    path: 'run',
    before: obj({ run: { type: 'integer', minimum: 0 } }),
    after: obj({ run: { type: 'integer', minimum: 1 } }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a widened constraint (maxLength 200 -> 400)',
    kind: 'constraint-widened',
    path: 'key',
    before: obj({ key: { type: 'string', maxLength: 200 } }),
    after: obj({ key: { type: 'string', maxLength: 400 } }),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'a new pattern',
    kind: 'constraint-narrowed',
    path: 'id',
    before: obj({ id: str }),
    after: obj({ id: { type: 'string', pattern: '^evt-\\d{4,}$' } }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a changed pattern',
    kind: 'constraint-changed',
    path: 'id',
    before: obj({ id: { type: 'string', pattern: '^evt-\\d{4,}$' } }),
    after: obj({ id: { type: 'string', pattern: '^ev-\\d+$' } }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a dropped dependentRequired (since and run no longer go together)',
    kind: 'constraint-widened',
    path: '(root)',
    before: { ...obj({ since: str, run: str }, []), dependentRequired: { since: ['run'] } },
    after: obj({ since: str, run: str }, []),
    sent: 'breaking',
    received: 'compatible',
  },
  {
    name: 'unknown fields allowed',
    kind: 'additional-properties-allowed',
    path: '(root)',
    before: obj({ total: int }),
    after: { type: 'object', properties: { total: int }, required: ['total'] },
    sent: 'needs-consumer-check',
    received: 'compatible',
  },
  {
    name: 'unknown fields refused',
    kind: 'additional-properties-forbidden',
    path: '(root)',
    before: { type: 'object', properties: { member_id: str }, required: ['member_id'] },
    after: obj({ member_id: str }),
    sent: 'compatible',
    received: 'breaking',
  },
  {
    name: 'a record value type changed (counts: integer -> string)',
    kind: 'type-changed',
    path: 'counts{*}',
    before: obj({ counts: { type: 'object', additionalProperties: int } }),
    after: obj({ counts: { type: 'object', additionalProperties: str } }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'an array item lost a property',
    kind: 'property-removed',
    path: 'options[].label',
    before: obj({ options: { type: 'array', items: obj({ id: str, label: str }) } }),
    after: obj({ options: { type: 'array', items: obj({ id: str }) } }),
    sent: 'breaking',
    received: 'breaking',
  },
  {
    name: 'a keyword this check does not know',
    kind: 'unrecognised-change',
    path: '(root)',
    before: obj({ total: int }),
    after: { ...obj({ total: int }), minProperties: 1 },
    sent: 'breaking',
    received: 'breaking',
  },
];

describe('compatibility rules', () => {
  test.each(RULE_CASES)('$name: $kind (sent: $sent, received: $received)', (rule) => {
    const changes = diffSchemas(rule.before, rule.after);
    expect(changes).toEqual([expect.objectContaining({ kind: rule.kind, path: rule.path })]);
    for (const direction of ['sent', 'received'] as Direction[]) {
      expect(classify(changes[0]!, direction).classification).toBe(rule[direction]);
    }
  });

  test('every rule in the table has a case', () => {
    const covered = new Set(RULE_CASES.map((r) => r.kind));
    const perFile: ChangeKind[] = ['schema-added', 'schema-removed']; // compare.test.ts
    const missing = (Object.keys(RULES) as ChangeKind[]).filter(
      (k) => !covered.has(k) && !perFile.includes(k),
    );
    expect(missing).toEqual([]);
  });

  test('a change inside one event type is reported under that type', () => {
    const scorerRequired = event(
      'goal',
      obj({ team: { type: 'string', enum: ['home', 'away'] }, scorer: str }),
    );
    const changes = diffSchemas(
      obj({ event: { oneOf: [pollOpen, goal] } }),
      obj({ event: { oneOf: [pollOpen, scorerRequired] } }),
    );
    expect(changes).toEqual([
      expect.objectContaining({ kind: 'became-required', path: 'event[type=goal].payload.scorer' }),
    ]);
  });

  test('a rename inside one event type is reported under that type', () => {
    const renamed = event('poll_open', obj({ pollId: str }));
    const changes = diffSchemas(
      obj({ event: { oneOf: [renamed, goal] } }),
      obj({ event: { oneOf: [pollOpen, goal] } }),
    );
    expect(changes).toEqual([
      expect.objectContaining({
        kind: 'property-renamed',
        path: 'event[type=poll_open].payload.pollId',
      }),
    ]);
  });

  test('annotations (title, description, x-contract, default) are not changes', () => {
    const before = {
      ...obj({ total: int }),
      title: 'a',
      description: 'b',
      'x-contract': { variant: 'strict' },
    };
    const after = { ...obj({ total: { ...int, default: 0 } }), title: 'c', description: 'd' };
    expect(diffSchemas(before, after)).toEqual([]);
  });

  test('the same schema in another key order has no changes', () => {
    expect(
      diffSchemas(obj({ a: str, b: int }), {
        additionalProperties: false,
        required: ['b', 'a'],
        properties: { b: int, a: str },
        type: 'object',
      }),
    ).toEqual([]);
  });

  test('a union that became a single type is a changed type', () => {
    expect(diffSchemas(obj({ e: { oneOf: [pollOpen, goal] } }), obj({ e: pollOpen }))).toEqual([
      expect.objectContaining({ kind: 'type-changed', path: 'e' }),
    ]);
  });

  test('a plain union (no shared discriminator) compares its branches as a set', () => {
    const a = { anyOf: [str, int] };
    expect(
      diffSchemas(obj({ v: a }), obj({ v: { anyOf: [str, int, { type: 'boolean' }] } })),
    ).toEqual([expect.objectContaining({ kind: 'type-widened', path: 'v' })]);
    expect(diffSchemas(obj({ v: a }), obj({ v: { anyOf: [str] } }))).toEqual([
      expect.objectContaining({ kind: 'type-narrowed', path: 'v' }),
    ]);
    expect(diffSchemas(obj({ v: a }), obj({ v: { anyOf: [str, { type: 'boolean' }] } }))).toEqual([
      expect.objectContaining({ kind: 'type-changed', path: 'v' }),
    ]);
  });

  test('bounds: added, removed, lowered and raised', () => {
    const kinds = (b: JsonObject, a: JsonObject) =>
      diffSchemas(obj({ n: b }), obj({ n: a })).map((c) => c.kind);
    expect(kinds({ type: 'integer' }, { type: 'integer', maximum: 10 })).toEqual([
      'constraint-narrowed',
    ]);
    expect(kinds({ type: 'integer', maximum: 10 }, { type: 'integer' })).toEqual([
      'constraint-widened',
    ]);
    expect(kinds({ type: 'integer', maximum: 10 }, { type: 'integer', maximum: 5 })).toEqual([
      'constraint-narrowed',
    ]);
    expect(kinds({ type: 'string', minLength: 2 }, { type: 'string', minLength: 1 })).toEqual([
      'constraint-widened',
    ]);
    expect(kinds({ type: 'string', format: 'uuid' }, { type: 'string' })).toEqual([
      'constraint-widened',
    ]);
  });

  test('dependentRequired added or changed', () => {
    const base = obj({ since: str, run: str }, []);
    const one = { ...base, dependentRequired: { since: ['run'] } };
    const both = { ...base, dependentRequired: { since: ['run'], run: ['since'] } };
    expect(diffSchemas(base, one).map((c) => c.kind)).toEqual(['constraint-narrowed']);
    expect(diffSchemas(one, both).map((c) => c.kind)).toEqual(['constraint-changed']);
  });

  test('true / false / missing schemas', () => {
    expect(diffSchemas(obj({ details: {} }), obj({ details: true }))).toEqual([]);
    expect(diffSchemas(obj({ details: {} }), obj({ details: str }))).toEqual([
      expect.objectContaining({ kind: 'type-narrowed', path: 'details' }),
    ]);
    expect(diffSchemas(obj({ details: str }), obj({ details: {} }))).toEqual([
      expect.objectContaining({ kind: 'type-widened', path: 'details' }),
    ]);
  });
});
