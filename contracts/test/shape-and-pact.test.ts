/**
 * The helpers the provider tests use: the example shape check, message
 * picking, pact discovery and the Pact failure report.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeFailure, pactsFor } from '../src/pact-provider';
import type { PactFile } from '../src/pact-provider';
import { checkExample, providerExamples } from '../src/provider-examples';
import type { ExampleSubject } from '../src/provider-examples';
import { pickMessage, sameDiscriminators, shapeDifferences } from '../src/shape';
import type { Json, JsonObject } from '../src/json';
import { SchemaValidator } from '../src/validate';

/** A copy of `value` without `key`. */
function without(value: object, key: string): JsonObject {
  return Object.fromEntries<Json>(Object.entries(value as JsonObject).filter(([k]) => k !== key));
}

const tally = {
  type: 'tally',
  poll_id: 'poll-1',
  counts: { 'option-a': 1 },
  total: 1,
  version: 1,
  final: true,
};

describe('shape check', () => {
  test('same keys and types, other values: same shape', () => {
    expect(shapeDifferences(tally, { ...tally, poll_id: 'poll-9', total: 7, version: 7 })).toEqual(
      [],
    );
  });

  test('a missing, renamed or extra key is a difference', () => {
    expect(shapeDifferences(tally, without(tally, 'final'))).toEqual(['$: missing key final']);
    const { counts, ...rest } = tally;
    expect(shapeDifferences(tally, { ...rest, votes: counts })).toEqual([
      '$: missing key counts',
      '$: unexpected key votes',
    ]);
  });

  test('a different type, or a different discriminator value, is a difference', () => {
    expect(shapeDifferences(tally, { ...tally, total: '1' })).toEqual([
      '$.total: expected number, got string',
    ]);
    expect(shapeDifferences(tally, { ...tally, type: 'tallies' })).toEqual([
      '$.type: expected "tally", got "tallies"',
    ]);
    expect(shapeDifferences({ v: null }, { v: 1 })).toEqual(['$.v: expected null, got number']);
  });

  test('arrays: every real item must match the example item in its place', () => {
    const example = { options: [{ id: 'a', label: 'A' }] };
    expect(
      shapeDifferences(example, {
        options: [
          { id: 'x', label: 'X' },
          { id: 'y', label: 'Y' },
        ],
      }),
    ).toEqual([]);
    expect(shapeDifferences(example, { options: [{ id: 'x' }] })).toEqual([
      '$.options[0]: missing key label',
    ]);
    expect(shapeDifferences(example, { options: [] })).toEqual([
      '$.options: expected items, got an empty array',
    ]);
    expect(shapeDifferences({ options: [] }, { options: [{ id: 'x' }] })).toEqual([]);
  });

  test('picking a message by its discriminators, at any depth', () => {
    const goal = { type: 'event', event: { type: 'goal', seq: 2 } };
    const kickOff = { type: 'event', event: { type: 'match_start', seq: 1 } };
    expect(pickMessage({ type: 'event', event: { type: 'goal' } }, [kickOff, goal])).toBe(goal);
    expect(pickMessage({ type: 'resumed' }, [kickOff, goal])).toBeUndefined();
    expect(sameDiscriminators({ type: 'event', event: { type: 'goal' } }, { type: 'event' })).toBe(
      true,
    );
    expect(sameDiscriminators({ event: { type: 'goal' } }, { event: 'goal' })).toBe(false);
    expect(sameDiscriminators({ polls: [{ state: 'open' }] }, { polls: [] })).toBe(true);
  });
});

describe('provider examples', () => {
  const validator = new SchemaValidator();
  const finalTally = providerExamples('vote-service').find((e) =>
    e.source.endsWith('#tally/final'),
  )!;
  const subject = (messages: unknown[]): ExampleSubject => ({
    provider: 'vote-service',
    baseUrl: 'http://127.0.0.1:1',
    setUp: () => Promise.resolve(),
    produce: () => Promise.resolve(messages as never),
    request: () => Promise.resolve({ status: 200, body: null }),
  });

  test('each provider has examples, all with a state', () => {
    expect(providerExamples('live-sim').length).toBeGreaterThan(10);
    expect(providerExamples('vote-service').every((e) => e.providerState)).toBe(true);
  });

  test('a real message without final fails the final-tally example, naming it', async () => {
    const notFinal = without(finalTally.payload as object, 'final');
    const problems = await checkExample(
      finalTally,
      subject([{ type: 'poll_state' }, notFinal]),
      validator,
    );
    expect(problems).toEqual([
      'asyncapi/vote-service.yaml#tally/final (given "poll-1 closes after a vote"): $: missing key final',
    ]);
    expect(await checkExample(finalTally, subject([finalTally.payload]), validator)).toEqual([]);
  });

  test('no matching message at all is reported with what was sent', async () => {
    const problems = await checkExample(finalTally, subject([{ type: 'poll_state' }]), validator);
    expect(problems[0]).toContain('sent no message like this example');
  });

  test('an HTTP example checks the status and the body', async () => {
    const health = providerExamples('vote-service').find(
      (e) => e.schema === 'vote-service.http.get-health.200',
    )!;
    const wrong: ExampleSubject = {
      ...subject([]),
      request: () =>
        Promise.resolve({ status: 503, body: { status: 'ok', live_sim: 'gone', applied_seq: 2 } }),
    };
    const problems = await checkExample(health, wrong, validator);
    expect(problems).toEqual([
      expect.stringContaining('status: expected 200, got 503'),
      expect.stringContaining(
        'strict schema vote-service.http.get-health.200: /live_sim must be equal to one of the allowed values',
      ),
    ]);
  });

  test('an example with no provider state cannot be checked', async () => {
    const request = { ...finalTally, providerState: undefined } as never;
    expect(await checkExample(request, subject([]), validator)).toEqual([
      expect.stringContaining('no x-provider-state'),
    ]);
  });
});

describe('pacts', () => {
  test('pactsFor finds the pacts of one provider only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacts-'));
    try {
      const write = (name: string, provider: string) =>
        fs.writeFileSync(
          path.join(dir, name),
          JSON.stringify({
            consumer: { name: 'tv-web' },
            provider: { name: provider },
            interactions: [],
          }),
        );
      write('tv-web-live-sim.json', 'live-sim');
      write('tv-web-vote-service.json', 'vote-service');
      fs.writeFileSync(path.join(dir, 'README.txt'), 'not a pact');
      expect(pactsFor('live-sim', dir).map((p) => path.basename(p.file))).toEqual([
        'tv-web-live-sim.json',
      ]);
      expect(pactsFor('vote-service', path.join(dir, 'missing'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const pact: PactFile = {
    file: '/x/tv-web-live-sim.json',
    consumer: 'tv-web',
    provider: 'live-sim',
    interactions: [],
  };

  test('a failure names the consumer, the interaction, its state and each mismatch', () => {
    const report = JSON.stringify({
      interactionResults: [
        {
          consumer: 'tv-web',
          description: 'a goal event',
          providerStates: ['full-match-demo emits an event'],
          result: 'OK',
        },
        {
          consumer: 'tv-web',
          description: 'a poll_open event',
          providerStates: ['full-match-demo emits an event'],
          result: 'Error',
          mismatch: {
            mismatches: [
              {
                path: '$.event.payload',
                mismatch: 'Actual map is missing the following keys: poll_id',
              },
            ],
          },
        },
        {
          consumer: 'tv-web',
          description: 'the polls',
          result: 'Error',
          mismatch: { message: 'state setup failed' },
        },
      ],
    });
    expect(describeFailure(new Error(report), pact).split('\n')).toEqual([
      'live-sim does not honour the pact with tv-web (tv-web-live-sim.json):',
      '  consumer tv-web, interaction "a poll_open event" given "full-match-demo emits an event":',
      '    $.event.payload: Actual map is missing the following keys: poll_id',
      '  consumer tv-web, interaction "the polls":',
      '    state setup failed',
    ]);
  });

  test('an error that is not a Pact report is shown as it is', () => {
    expect(describeFailure(new Error('connect ECONNREFUSED'), pact)).toBe(
      'provider verification of tv-web-live-sim.json failed: connect ECONNREFUSED',
    );
    expect(describeFailure('boom', pact)).toContain('failed: boom');
  });
});
