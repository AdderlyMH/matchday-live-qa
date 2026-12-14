import {
  parseErrorBody,
  parseLiveMessage,
  parsePollsResponse,
  parseTimeResponse,
  parseVoteAccepted,
  parseVoteMessage,
  toKnownEvent,
} from '../../src/logic/messages';
import { event, msg, POLL_1, snapshot, voteMsg } from '../helpers/fixtures';

describe('live-sim messages', () => {
  test('parses a snapshot from JSON text, with and without reset', () => {
    expect(parseLiveMessage(JSON.stringify(msg.snapshot()))).toEqual({
      type: 'snapshot',
      reset: false,
      snapshot: snapshot(),
    });
    expect(parseLiveMessage(JSON.stringify(msg.snapshot(snapshot(), true)))).toMatchObject({
      type: 'snapshot',
      reset: true,
    });
  });

  test('parses resumed and event messages', () => {
    expect(parseLiveMessage(JSON.stringify(msg.resumed(7, 2)))).toEqual({
      type: 'resumed',
      from_seq: 7,
      run: 2,
    });
    expect(parseLiveMessage(JSON.stringify(msg.event(event(3, 'goal', { team: 'home' }))))).toEqual(
      { type: 'event', event: event(3, 'goal', { team: 'home' }) },
    );
  });

  test('R-08: unknown fields are ignored, at every level', () => {
    const text = JSON.stringify({
      type: 'event',
      trace: 'x',
      event: { ...event(1, 'ad_break_end'), source: 'studio-2' },
    });
    expect(parseLiveMessage(text)).toEqual({ type: 'event', event: event(1, 'ad_break_end') });
    const snap = { ...snapshot(), weather: 'rain', match: { ...snapshot().match, venue: 'x' } };
    expect(parseLiveMessage(JSON.stringify({ type: 'snapshot', snapshot: snap }))).toEqual({
      type: 'snapshot',
      reset: false,
      snapshot: snapshot(),
    });
  });

  test('R-08: an event with an unknown type still parses (its seq counts), a missing payload is {}', () => {
    expect(
      parseLiveMessage(
        JSON.stringify({
          type: 'event',
          event: { id: 'evt-0009', seq: 9, at: 5, type: 'var_check' },
        }),
      ),
    ).toEqual({ type: 'event', event: event(9, 'var_check', {}, 5) });
  });

  test('R-08: a new period value or a non-boolean flag does not break the snapshot', () => {
    const snap = {
      ...snapshot(),
      match: { ...snapshot().match, period: 'extra_time' },
      flags: { 'polls.enabled': true, 'overlay.theme': 'dark' },
    };
    const parsed = parseLiveMessage(JSON.stringify({ type: 'snapshot', snapshot: snap }));
    expect(parsed).toMatchObject({
      type: 'snapshot',
      snapshot: { match: { period: 'extra_time' }, flags: { 'polls.enabled': true } },
    });
    expect(parsed?.type === 'snapshot' && parsed.snapshot.flags).toEqual({ 'polls.enabled': true });
  });

  test.each([
    ['not JSON', '{oops'],
    ['an unknown message type', JSON.stringify({ type: 'heartbeat' })],
    ['no type', JSON.stringify({ hello: 1 })],
    ['a JSON array', '[]'],
    [
      'an event without a seq',
      JSON.stringify({ type: 'event', event: { id: 'evt-1', at: 0, type: 'goal' } }),
    ],
    ['a snapshot without a run', JSON.stringify({ type: 'snapshot', snapshot: { last_seq: 0 } })],
    ['resumed with a bad run', JSON.stringify({ type: 'resumed', from_seq: 1, run: 0 })],
    ['a binary frame', new ArrayBuffer(4)],
  ])('R-08: %s is ignored (null), never thrown', (_name, data) => {
    expect(parseLiveMessage(data)).toBeNull();
  });

  test('toKnownEvent types known events and returns null for unknown types or bad payloads', () => {
    expect(toKnownEvent(event(1, 'goal', { team: 'away', scorer: 'K. Ostrander' }))).toEqual({
      ...event(1, 'goal', { team: 'away', scorer: 'K. Ostrander' }),
    });
    expect(toKnownEvent(event(1, 'goal', { team: 'away', extra: 1 }))).toMatchObject({
      payload: { team: 'away' },
    });
    expect(toKnownEvent(event(1, 'goal', { team: 'neutral' }))).toBeNull();
    expect(toKnownEvent(event(1, 'poll_open', {}))).toBeNull();
    expect(
      toKnownEvent(event(1, 'flag_change', { name: 'polls.enabled', enabled: false })),
    ).toMatchObject({ type: 'flag_change', payload: { name: 'polls.enabled', enabled: false } });
    expect(toKnownEvent(event(1, 'var_check'))).toBeNull();
  });
});

describe('vote-service messages', () => {
  test('parses tally_snapshot, poll_state and tally', () => {
    const tallies = [
      { poll_id: 'poll-1', state: 'open', counts: { 'option-a': 1 }, total: 1, version: 1 },
    ];
    expect(parseVoteMessage(JSON.stringify(voteMsg.tallySnapshot(tallies)))).toEqual({
      type: 'tally_snapshot',
      polls: tallies,
    });
    expect(parseVoteMessage(JSON.stringify(voteMsg.pollState('poll-1', 'closed', 4)))).toEqual({
      type: 'poll_state',
      poll_id: 'poll-1',
      state: 'closed',
      version: 4,
    });
    expect(
      parseVoteMessage(JSON.stringify(voteMsg.tally('poll-1', { 'option-b': 2 }, 2, true))),
    ).toEqual({
      type: 'tally',
      poll_id: 'poll-1',
      counts: { 'option-b': 2 },
      total: 2,
      version: 2,
      final: true,
    });
  });

  test('R-08: unknown message types, unknown fields and garbage are handled without throwing', () => {
    expect(parseVoteMessage(JSON.stringify({ type: 'leaderboard', rows: [] }))).toBeNull();
    expect(parseVoteMessage('nope')).toBeNull();
    expect(parseVoteMessage(JSON.stringify({ type: 'tally', poll_id: 'p' }))).toBeNull();
    expect(
      parseVoteMessage(
        JSON.stringify({ ...voteMsg.tally('poll-1', { 'option-a': 1 }, 1), region: 'eu' }),
      ),
    ).toEqual(voteMsg.tally('poll-1', { 'option-a': 1 }, 1));
  });
});

describe('HTTP responses', () => {
  test('GET /polls: every valid poll; a poll with a bad shape is dropped, not fatal (R-08)', () => {
    expect(parsePollsResponse({ polls: [POLL_1] })).toEqual([POLL_1]);
    expect(parsePollsResponse({ polls: [{ ...POLL_1, colour: 'red' }, { id: 'poll-2' }] })).toEqual(
      [POLL_1],
    );
    expect(parsePollsResponse({ nope: true })).toBeNull();
  });

  test('GET /time', () => {
    expect(parseTimeResponse({ virtual_ms: 5, running: true, mode: 'realtime', x: 1 })).toEqual({
      virtual_ms: 5,
      running: true,
      mode: 'realtime',
    });
    expect(parseTimeResponse({ virtual_ms: 'soon' })).toBeNull();
  });

  test('vote accepted and error bodies', () => {
    const accepted = {
      vote_id: 'v1',
      poll_id: 'poll-1',
      member_id: 'member-a',
      option_id: 'option-b',
      accepted_at_seq: 2,
    };
    expect(parseVoteAccepted({ ...accepted, extra: true })).toEqual(accepted);
    expect(parseVoteAccepted({})).toBeNull();
    expect(parseErrorBody({ error: 'already_voted', option_id: 'option-a' })).toEqual({
      error: 'already_voted',
      option_id: 'option-a',
    });
    expect(parseErrorBody('boom')).toBeNull();
  });
});
