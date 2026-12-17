/**
 * The contract entry point (src/contract.ts): every schema it exports must
 * accept what live-sim really sends, and reject what it never sends. The
 * JSON Schema contracts in contracts/schemas are generated from these.
 */
import * as contract from '../../src/contract';
import { EVENT_TYPES } from '../../src/domain/events';
import { FULL_MATCH, startServer } from '../helpers/server';
import type { TestServer } from '../helpers/server';

describe('contract entry point', () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await startServer({ scenario: FULL_MATCH });
  });

  afterEach(async () => {
    await server.close();
  });

  test('exports one event schema per event type, in EVENT_TYPES order', () => {
    expect(Object.keys(contract.EventSchemas)).toEqual([...EVENT_TYPES]);
    expect(contract.EVENT_TYPES).toBe(EVENT_TYPES);
  });

  test('every /live message of a whole match parses with the strict schemas', async () => {
    const client = await server.connect();
    await client.waitForSnapshot();
    await server.post('/control/advance', { ms: 6_300_000 });
    const events = await client.waitForEvents(11);

    for (const message of client.messages) {
      expect(contract.LiveMessageSchema.parse(message)).toEqual(message);
    }
    expect(contract.SnapshotMessageSchema.parse(client.messages[0])).toEqual(client.messages[0]);
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(EVENT_TYPES));
    for (const event of events) {
      expect(contract.EventSchemas[event.type].parse(event)).toEqual(event);
    }
  });

  test('resumed and the reset snapshot parse with the strict schemas', async () => {
    await server.post('/control/advance', { ms: 754_000 });
    const resumed = await server.connect('?since=1&run=1');
    const [first] = await resumed.waitForMessages(2);
    expect(contract.ResumedMessageSchema.parse(first)).toEqual({
      type: 'resumed',
      from_seq: 1,
      run: 1,
    });

    const reset = await server.connect('?since=1&run=9');
    const [snapshot] = await reset.waitForMessages(1);
    expect(contract.SnapshotMessageSchema.parse(snapshot)).toMatchObject({ reset: true });
  });

  test('the HTTP responses clients read parse with the strict schemas', async () => {
    await server.post('/control/advance', { ms: 2_760_000 });

    const polls = await server.get('/polls');
    expect(contract.PollsResponseSchema.parse(polls.body)).toEqual(polls.body);

    const poll = await server.get('/polls/poll-half-time');
    expect(contract.PollStatusSchema.parse(poll.body)).toEqual(poll.body);
    expect(poll.body).toMatchObject({ state: 'open', opened_seq: 6, closed_seq: null });

    const time = await server.get('/time');
    expect(contract.TimeResponseSchema.parse(time.body)).toEqual(time.body);

    const missing = await server.get('/polls/no-such-poll');
    expect(missing.status).toBe(404);
    expect(contract.ErrorBodySchema.parse(missing.body)).toEqual(missing.body);
  });

  test('the strict schemas reject a field live-sim never sends', () => {
    const goal = {
      id: 'evt-0002',
      seq: 2,
      at: 754_000,
      type: 'goal',
      payload: { team: 'home', scorer: 'A. Brightwater' },
    };
    expect(contract.LiveEventSchema.safeParse(goal).success).toBe(true);
    expect(
      contract.LiveEventSchema.safeParse({ ...goal, payload: { ...goal.payload, minute: 12 } })
        .success,
    ).toBe(false);
    expect(contract.LiveEventSchema.safeParse({ ...goal, type: 'goal_disallowed' }).success).toBe(
      false,
    );
  });

  test('the live query keeps since and run together, and says so in its metadata', () => {
    expect(contract.LiveQuerySchema.safeParse({ since: '3', run: '1' }).success).toBe(true);
    expect(contract.LiveQuerySchema.safeParse({}).success).toBe(true);
    expect(contract.LiveQuerySchema.safeParse({ since: '3' }).success).toBe(false);
    expect(contract.LiveQuerySchema.safeParse({ run: '1' }).success).toBe(false);
    expect(contract.LiveQuerySchema.meta()).toEqual({
      dependentRequired: { since: ['run'], run: ['since'] },
    });
  });

  test('close code 4001 is the only custom close code', () => {
    expect(contract.LiveCloseCodeSchema.parse(4001)).toBe(4001);
    expect(contract.LiveCloseCodeSchema.safeParse(4000).success).toBe(false);
  });
});
