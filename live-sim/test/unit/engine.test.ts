import { ManualClock, RealtimeClock } from '../../src/clock/clock';
import type { LiveEvent } from '../../src/domain/events';
import { arrange, MatchEngine } from '../../src/engine/engine';
import type { DeliveryKind } from '../../src/engine/engine';
import { parseScenario } from '../../src/scenario/loader';
import { events, shippedScenario, toYaml, validScenarioData } from '../helpers/fixtures';
import { FULL_MATCH, VOTE_003 } from '../helpers/server';

function recorder(engine: MatchEngine) {
  const deliveries: { kind: DeliveryKind; events: LiveEvent[] }[] = [];
  engine.onDeliver((list, kind) => deliveries.push({ kind, events: [...list] }));
  return deliveries;
}

describe('arrange', () => {
  const list = events(
    { at: 0, type: 'ad_break_end', payload: {} },
    { at: 0, type: 'poll_open', payload: { poll_id: 'poll-1' } },
    { at: 5, type: 'match_start', payload: {} },
    { at: 9, type: 'half_time', payload: {} },
    { at: 9, type: 'match_resume', payload: {} },
  );

  test('as_emitted keeps seq order', () => {
    expect(arrange(list, 'as_emitted').map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  test('R-04: reversed_within_tick reverses only events that share a virtual time', () => {
    expect(arrange(list, 'reversed_within_tick').map((e) => e.seq)).toEqual([2, 1, 3, 5, 4]);
  });

  test('handles an empty batch', () => {
    expect(arrange([], 'reversed_within_tick')).toEqual([]);
  });
});

describe('MatchEngine', () => {
  test('pollConfig returns a declared poll and undefined for any other id', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(FULL_MATCH));
    expect(engine.pollConfig('poll-half-time')).toMatchObject({
      id: 'poll-half-time',
      duration_ms: 30000,
    });
    expect(engine.pollConfig('poll-1')).toBeUndefined();
  });

  test('R-01: pollConfigs lists every declared poll, as copies, in scenario order', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(FULL_MATCH));
    const configs = engine.pollConfigs();
    expect(configs.map((p) => p.id)).toEqual(['poll-half-time']);
    configs[0]!.options.pop();
    expect(engine.pollConfigs()[0]!.options).toHaveLength(3);
    const noPolls = validScenarioData();
    delete noPolls.polls;
    engine.load(
      parseScenario(
        toYaml({ ...noPolls, timeline: [{ at: 0, type: 'match_start' }] }),
        'no-polls.yaml',
      ),
    );
    expect(engine.pollConfigs()).toEqual([]);
  });

  test('R-02: with a run clock that reads 0, run starts at 1 and goes up by one on every load and reset; the snapshot carries it', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003), {
      runClock: () => 0,
    });
    expect(engine.run).toBe(1);
    expect(engine.snapshot().run).toBe(1);
    engine.load(shippedScenario(FULL_MATCH));
    expect(engine.run).toBe(2);
    engine.reset();
    expect(engine.run).toBe(3);
    expect(engine.snapshot().run).toBe(3);
  });

  test('R-02: each run is the run clock (wall ms) at its load, or one above the last run, whichever is higher', () => {
    let wall = 1_797_000_000_000;
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003), {
      runClock: () => wall,
    });
    expect(engine.run).toBe(1_797_000_000_000);
    engine.reset(); // the same ms: one above the last run
    expect(engine.run).toBe(1_797_000_000_001);
    engine.load(shippedScenario(FULL_MATCH)); // still the same ms
    expect(engine.run).toBe(1_797_000_000_002);
    wall += 60_000; // a minute later: the clock is ahead again
    engine.reset();
    expect(engine.run).toBe(1_797_000_060_000);
    wall -= 3_600_000; // the wall clock is set back an hour: runs still only go up
    engine.reset();
    expect(engine.run).toBe(1_797_000_060_001);
    expect(engine.snapshot().run).toBe(1_797_000_060_001);
  });

  test('R-02: by default the run clock is the wall clock', () => {
    const before = Date.now();
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    expect(engine.run).toBeGreaterThanOrEqual(before);
    expect(engine.run).toBeLessThanOrEqual(Date.now());
  });

  test('R-02: two engines (a process before and after a restart) never share a run after the same load sequence', () => {
    const first = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003), {
      runClock: () => 1_797_000_000_000,
    });
    first.load(shippedScenario(FULL_MATCH));
    const second = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003), {
      runClock: () => 1_797_000_002_000, // started 2 s later
    });
    second.load(shippedScenario(FULL_MATCH));
    expect(second.run).not.toBe(first.run);
    expect(second.run).toBeGreaterThan(first.run);
  });

  test('R-02: pollStatus is derived from the current run log, for every poll', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(FULL_MATCH), {
      runClock: () => 0,
    });
    expect(engine.pollStatus('poll-1')).toBeUndefined();
    expect(engine.pollStatus('poll-half-time')).toMatchObject({
      run: 1,
      state: 'not_open',
      opened_at_ms: null,
      closed_at_ms: null,
    });
    engine.advance(2_760_000);
    expect(engine.pollStatus('poll-half-time')).toMatchObject({
      state: 'open',
      opened_at_ms: 2_760_000,
      opened_seq: 6,
    });
    engine.advance(5_000_000); // long after the poll, while another part of the match plays
    expect(engine.pollStatus('poll-half-time')).toMatchObject({
      state: 'closed',
      opened_at_ms: 2_760_000,
      closed_at_ms: 2_790_000,
      opened_seq: 6,
      closed_seq: 7,
      question: 'Who had the better first half?',
      duration_ms: 30000,
    });
  });

  test('R-04: pollStatus moves only forward: a poll_open after poll_close does not reopen it', () => {
    const data = validScenarioData() as { timeline: unknown[] };
    data.timeline = [
      { at: 0, type: 'poll_open', payload: { poll_id: 'poll-1' } },
      { at: 10, type: 'poll_close', payload: { poll_id: 'poll-1' } },
      { at: 20, type: 'poll_open', payload: { poll_id: 'poll-1' } },
    ];
    const engine = new MatchEngine(new ManualClock(), parseScenario(toYaml(data), 'reopen.yaml'));
    engine.advance(20);
    expect(engine.pollStatus('poll-1')).toMatchObject({ state: 'closed', closed_seq: 2 });
  });

  test('R-02: after load it sits just before t+0 and reading state does not start the show', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    expect(engine.snapshot().last_seq).toBe(0);
    expect(engine.time()).toEqual({ virtual_ms: 0, running: false, mode: 'manual' });
    expect(engine.tick()).toEqual([]);
    expect(engine.snapshot().ad_break.active).toBe(true);
    expect(engine.pending()).toBe(3);
  });

  test('R-01: advance(0) emits both t+0 entries in listed order with consecutive seq', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    const emitted = engine.advance(0);
    expect(emitted.map((e) => [e.id, e.seq, e.at, e.type])).toEqual([
      ['evt-0001', 1, 0, 'ad_break_end'],
      ['evt-0002', 2, 0, 'poll_open'],
    ]);
  });

  test('start emits the t+0 entries; pause keeps the clock where it is', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    expect(engine.start().map((e) => e.type)).toEqual(['ad_break_end', 'poll_open']);
    expect(engine.pause()).toEqual([]);
    expect(engine.time().running).toBe(false);
  });

  test('advance emits every entry in the advanced range, and none beyond it', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(FULL_MATCH));
    expect(engine.advance(754_000).map((e) => e.type)).toEqual(['match_start', 'goal']);
    expect(engine.advance(1_945_999)).toEqual([]);
    expect(engine.advance(1).map((e) => e.type)).toEqual(['half_time', 'ad_break_start']);
  });

  test('R-04: reversed_within_tick changes delivery order, not seq or state', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    const deliveries = recorder(engine);
    const emitted = engine.advance(0, 'reversed_within_tick');
    expect(emitted.map((e) => e.seq)).toEqual([1, 2]);
    expect(deliveries[0]?.events.map((e) => [e.seq, e.type])).toEqual([
      [2, 'poll_open'],
      [1, 'ad_break_end'],
    ]);
    expect(engine.snapshot()).toMatchObject({
      ad_break: { active: false },
      poll: { state: 'open' },
    });
  });

  test('R-06: setFlag emits flag_change at the current virtual time after any due entries', () => {
    const wall = { now: 0 };
    const engine = new MatchEngine(new RealtimeClock(() => wall.now), shippedScenario(VOTE_003));
    engine.start();
    wall.now = 40_000; // poll_close at 30000 is due but not emitted yet
    const event = engine.setFlag('polls.enabled', false);
    expect(engine.events().map((e) => [e.seq, e.at, e.type])).toEqual([
      [1, 0, 'ad_break_end'],
      [2, 0, 'poll_open'],
      [3, 30_000, 'poll_close'],
      [4, 40_000, 'flag_change'],
    ]);
    expect(event).toEqual({
      id: 'evt-0004',
      seq: 4,
      at: 40_000,
      type: 'flag_change',
      payload: { name: 'polls.enabled', enabled: false },
    });
    expect(engine.snapshot().flags['polls.enabled']).toBe(false);
  });

  test('R-04: duplicate re-delivers an emitted event unchanged and leaves state and log alone', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    engine.advance(0);
    const before = engine.snapshot();
    const deliveries = recorder(engine);
    expect(engine.duplicate('evt-0002')).toEqual(engine.events()[1]);
    expect(deliveries).toEqual([{ kind: 'duplicate', events: [engine.events()[1]] }]);
    expect(engine.duplicate('evt-0099')).toBeUndefined();
    expect(engine.snapshot()).toEqual(before);
    expect(engine.events()).toHaveLength(2);
  });

  test('reset rewinds to just before t+0 with an empty log', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    engine.advance(60_000);
    engine.reset();
    expect(engine.events()).toEqual([]);
    expect(engine.snapshot()).toMatchObject({
      virtual_ms: 0,
      last_seq: 0,
      ad_break: { active: true },
    });
    expect(engine.advance(0).map((e) => e.seq)).toEqual([1, 2]);
  });

  test('load switches scenario', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    engine.load(shippedScenario(FULL_MATCH));
    expect(engine.scenarioName).toBe(FULL_MATCH);
    expect(engine.snapshot().match.period).toBe('pre_match');
  });

  test('eventsAfter returns only events with a greater seq', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    engine.advance(30_000);
    expect(engine.eventsAfter(1).map((e) => e.seq)).toEqual([2, 3]);
    expect(engine.eventsAfter(3)).toEqual([]);
  });

  test('an unsubscribed listener gets nothing more', () => {
    const engine = new MatchEngine(new ManualClock(), shippedScenario(VOTE_003));
    const seen: LiveEvent[] = [];
    const off = engine.onDeliver((list) => seen.push(...list));
    off();
    engine.advance(0);
    expect(seen).toEqual([]);
  });
});
