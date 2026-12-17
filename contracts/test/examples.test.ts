/**
 * Every worked example validates against its schema (Ajv, JSON Schema
 * 2020-12); strict (provider-sent) schemas refuse an unknown field and the
 * loose (consumer-side) twins accept it; the examples cover every message and
 * every event type.
 */
import fs from 'node:fs';
import { EVENT_TYPES } from '@matchday/live-sim/contract';
import { allExamples, asyncApiExamples, httpExamples, schemaNameOfRef } from '../src/examples';
import { isObject } from '../src/json';
import type { Json, JsonObject } from '../src/json';
import { VERSION_FILE } from '../src/paths';
import { CONTRACTS } from '../src/registry';
import { SchemaValidator } from '../src/validate';

const validator = new SchemaValidator();
const examples = allExamples();
/** A copy of `value` without `key`. */
function without(value: object, key: string): JsonObject {
  return Object.fromEntries<Json>(Object.entries(value as JsonObject).filter(([k]) => k !== key));
}

const SENT = new Set(CONTRACTS.filter((c) => c.direction === 'sent').map((c) => c.name));

/** Adds `x_unknown: 1` to the top level and to every nested object. */
function withUnknownFields(value: Json): Json[] {
  const out: Json[] = [];
  function visit(node: Json, set: (n: Json) => Json): void {
    if (Array.isArray(node)) {
      node.forEach((item, i) => visit(item, (n) => set(node.map((x, j) => (j === i ? n : x)))));
    } else if (isObject(node)) {
      out.push(set({ ...node, x_unknown: 1 }));
      for (const [key, child] of Object.entries(node)) {
        // Records (counts, flags) take any key by design; an unknown key is not an unknown field there.
        if (key === 'counts' || key === 'flags' || key === 'headers') continue;
        visit(child, (n) => set({ ...node, [key]: n }));
      }
    }
  }
  visit(value, (n) => n);
  return out;
}

describe('worked examples', () => {
  test.each(examples.map((e) => [e.source, e] as const))(
    '%s validates against its strict schema',
    (_s, example) => {
      expect(validator.validate(example.schema, example.payload).errors).toEqual([]);
    },
  );

  test.each(examples.filter((e) => SENT.has(e.schema)).map((e) => [e.source, e] as const))(
    '%s: the strict schema refuses an unknown field at every level, the loose twin accepts it',
    (_s, example) => {
      const variants = withUnknownFields(example.payload);
      expect(variants.length).toBeGreaterThan(0);
      for (const variant of variants) {
        expect(validator.validate(example.schema, variant).valid).toBe(false);
        expect(validator.validate(`${example.schema}.loose`, variant).errors).toEqual([]);
      }
    },
  );

  test('the loose twin still refuses a wrong type or a missing field', () => {
    const goal = asyncApiExamples('live-sim').find((e) => e.name === 'goal')!.payload as JsonObject;
    const event = goal.event as JsonObject;
    expect(
      validator.validate('live-sim.ws.event.loose', { ...goal, event: { ...event, seq: '2' } })
        .valid,
    ).toBe(false);
    expect(
      validator.validate('live-sim.ws.event.loose', { ...goal, event: without(event, 'payload') })
        .valid,
    ).toBe(false);
  });

  test('the vote request refuses an unknown body field and needs the Idempotency-Key header', () => {
    const vote = httpExamples().find((e) => e.schema === 'vote-service.http.post-vote.request')!;
    const request = vote.payload as { headers: JsonObject; body: JsonObject };
    expect(
      validator.validate(vote.schema, { ...request, body: { ...request.body, weight: 2 } }).valid,
    ).toBe(false);
    expect(
      validator.validate(vote.schema, {
        ...request,
        headers: { 'content-type': 'application/json' },
      }).valid,
    ).toBe(false);
  });

  test('the live query keeps since and run together (dependentRequired survived generation)', () => {
    expect(validator.validate('live-sim.ws.query', {}).valid).toBe(true);
    expect(validator.validate('live-sim.ws.query', { since: '3', run: '1' }).valid).toBe(true);
    expect(validator.validate('live-sim.ws.query', { since: '3' }).errors).toEqual([
      '(root) must have property run when property since is present',
    ]);
    expect(validator.validate('live-sim.ws.query', { run: '0' }).valid).toBe(false);
  });

  test('the close codes are 4001 only', () => {
    expect(validator.validate('live-sim.ws.close-code', 4001).valid).toBe(true);
    expect(validator.validate('vote-service.ws.close-code', 4001).valid).toBe(true);
    expect(validator.validate('live-sim.ws.close-code', 1000).valid).toBe(false);
  });
});

describe('example coverage', () => {
  test('every live-sim event type has an event example', () => {
    const types = asyncApiExamples('live-sim')
      .filter((e) => e.schema === 'live-sim.ws.event')
      .map((e) => ((e.payload as JsonObject).event as JsonObject).type);
    expect([...types].sort()).toEqual([...EVENT_TYPES].sort());
  });

  test('every sent schema except the close codes has at least one example', () => {
    const withExamples = new Set(examples.map((e) => e.schema));
    const missing = [...SENT].filter(
      (name) => !name.endsWith('.close-code') && !withExamples.has(name),
    );
    expect(missing).toEqual([]);
  });

  test('there is a snapshot example with reset: true, a final tally and both 409 answers', () => {
    const payloads = examples.map((e) => e.payload as JsonObject);
    expect(payloads.some((p) => p.type === 'snapshot' && p.reset === true)).toBe(true);
    expect(payloads.some((p) => p.type === 'tally' && p.final === true)).toBe(true);
    expect(
      examples
        .filter((e) => e.status === 409)
        .map((e) => (e.payload as JsonObject).error)
        .sort(),
    ).toEqual(['already_voted', 'poll_closed']);
    expect(
      examples.filter((e) => e.status === 200 && e.schema.endsWith('post-vote.accepted')),
    ).toHaveLength(1);
  });

  test('every example but the client request names the provider state it comes from', () => {
    expect(examples.filter((e) => !e.providerState).map((e) => e.source)).toEqual([
      'examples/http.yaml#vote-service.http.post-vote.request/vote',
    ]);
  });

  test('the AsyncAPI documents carry the contract version', () => {
    const version = fs.readFileSync(VERSION_FILE, 'utf8').trim();
    for (const provider of ['live-sim', 'vote-service'] as const) {
      const text = fs.readFileSync(`${__dirname}/../asyncapi/${provider}.yaml`, 'utf8');
      expect(text).toMatch(new RegExp(`\\n  version: ${version.replace(/\./g, '\\.')}\\n`));
    }
  });

  test('a payload $ref must point at a generated schema file', () => {
    expect(schemaNameOfRef('../schemas/live-sim.ws.event.json')).toBe('live-sim.ws.event');
    expect(() => schemaNameOfRef('./elsewhere.json')).toThrow('not ../schemas/<name>.json');
    for (const e of examples) expect(validator.has(e.schema)).toBe(true);
  });
});
