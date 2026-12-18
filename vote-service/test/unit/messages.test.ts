import { createLiveSim, DEFAULT_SCENARIOS_DIR } from '@matchday/live-sim';
import {
  ErrorBodySchema,
  HealthSchema,
  LiveSimMessageSchema,
  LiveSimPollConfigSchema,
  PollStateMessageSchema,
  PollViewSchema,
  TallyMessageSchema,
  TallySnapshotMessageSchema,
  VoteAcceptedSchema,
  VoteRequestSchema,
  VoteServiceMessageSchema,
} from '../../src/messages';

describe('messages sent by vote-service', () => {
  test('tally_snapshot', () => {
    const message = {
      type: 'tally_snapshot',
      polls: [
        { poll_id: 'poll-1', state: 'open', counts: { 'option-a': 2 }, total: 2, version: 2 },
      ],
    };
    expect(TallySnapshotMessageSchema.parse(message)).toEqual(message);
    expect(VoteServiceMessageSchema.parse(message)).toEqual(message);
  });

  test('poll_state', () => {
    const message = { type: 'poll_state', poll_id: 'poll-1', state: 'closed', version: 7 };
    expect(PollStateMessageSchema.parse(message)).toEqual(message);
  });

  test('tally, with and without final', () => {
    const tally = {
      type: 'tally',
      poll_id: 'poll-1',
      counts: { 'option-a': 1 },
      total: 1,
      version: 1,
    };
    expect(TallyMessageSchema.parse(tally)).toEqual(tally);
    expect(TallyMessageSchema.parse({ ...tally, final: true })).toEqual({ ...tally, final: true });
  });

  test.each([
    ['an unknown state', { type: 'poll_state', poll_id: 'poll-1', state: 'paused', version: 1 }],
    ['a negative version', { type: 'poll_state', poll_id: 'poll-1', state: 'open', version: -1 }],
    [
      'final: false (only true is sent)',
      { type: 'tally', poll_id: 'p', counts: {}, total: 0, version: 0, final: false },
    ],
    ['an unknown type', { type: 'tally_delta' }],
  ])('rejects %s', (_what, message) => {
    expect(VoteServiceMessageSchema.safeParse(message).success).toBe(false);
  });

  test('HTTP bodies', () => {
    expect(VoteRequestSchema.parse({ member_id: 'member-a', option_id: 'option-b' })).toBeTruthy();
    expect(
      VoteRequestSchema.safeParse({ member_id: 'member-a', option_id: 'option-b', x: 1 }).success,
    ).toBe(false);
    expect(
      VoteAcceptedSchema.parse({
        vote_id: 'vote-000001',
        poll_id: 'poll-1',
        member_id: 'member-a',
        option_id: 'option-b',
        accepted_at_seq: 2,
      }),
    ).toBeTruthy();
    expect(
      PollViewSchema.parse({
        id: 'poll-1',
        state: 'not_open',
        question: 'Q?',
        options: [{ id: 'option-a', label: 'A' }],
        counts: { 'option-a': 0 },
        total: 0,
        version: 0,
        applied_seq: 0,
      }),
    ).toBeTruthy();
    expect(
      HealthSchema.parse({ status: 'ok', live_sim: 'connecting', applied_seq: 0 }),
    ).toBeTruthy();
    expect(ErrorBodySchema.parse({ error: 'already_voted', option_id: 'option-a' })).toBeTruthy();
  });
});

describe('messages received from live-sim (consumer side, R-08)', () => {
  test('parses what a real live-sim sends: snapshot, events, resumed, poll configuration', async () => {
    const { app, engine } = await createLiveSim(
      {
        control: true,
        clock: 'manual',
        rate: 1,
        scenario: 'vote-003-poll-on-ad-break-end',
        scenariosDir: DEFAULT_SCENARIOS_DIR,
      },
      { runClock: () => 0 }, // runs count 1, 2, 3 … so the test can name them
    );
    try {
      engine.advance(30_000);
      expect(
        LiveSimMessageSchema.parse({ type: 'snapshot', snapshot: engine.snapshot() }).type,
      ).toBe('snapshot');
      expect(
        LiveSimMessageSchema.parse({ type: 'snapshot', reset: true, snapshot: engine.snapshot() }),
      ).toMatchObject({ reset: true });
      for (const event of engine.events()) {
        expect(LiveSimMessageSchema.parse({ type: 'event', event })).toEqual({
          type: 'event',
          event,
        });
      }
      expect(LiveSimMessageSchema.parse({ type: 'resumed', from_seq: 2, run: 1 })).toEqual({
        type: 'resumed',
        from_seq: 2,
        run: 1,
      });
      // What GET /polls/:id sends: configuration plus the poll's state in this run.
      expect(LiveSimPollConfigSchema.parse(engine.pollStatus('poll-1'))).toMatchObject({
        id: 'poll-1',
        run: 1,
        state: 'closed',
        opened_seq: 2,
        closed_seq: 3,
      });
    } finally {
      await app.close();
    }
  });

  test('ignores fields it does not know, so live-sim can add fields safely', () => {
    const parsed = LiveSimMessageSchema.parse({
      type: 'event',
      event: {
        id: 'evt-0001',
        seq: 1,
        at: 0,
        type: 'brand_new_type',
        payload: { x: 1 },
        extra: true,
      },
    });
    expect(parsed).toMatchObject({ event: { type: 'brand_new_type' } });
  });

  test('rejects a message without the fields it relies on', () => {
    expect(
      LiveSimMessageSchema.safeParse({ type: 'event', event: { id: 'evt-0001' } }).success,
    ).toBe(false);
    expect(LiveSimMessageSchema.safeParse({ type: 'resumed' }).success).toBe(false);
    expect(LiveSimMessageSchema.safeParse({ type: 'resumed', from_seq: 2 }).success).toBe(false);
    expect(
      LiveSimMessageSchema.safeParse({
        type: 'snapshot',
        snapshot: { last_seq: 0, poll: { id: null, question: null, options: [], state: 'none' } },
      }).success,
    ).toBe(false); // no run
    expect(
      LiveSimPollConfigSchema.safeParse({ id: 'poll-1', question: 'Q?', options: [] }).success,
    ).toBe(false); // no run or state
  });
});
