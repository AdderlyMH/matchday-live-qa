/**
 * The comparer on before/after trace pairs: a correct v2 passes with only the
 * allowed differences; each regression R-07 names (a state missed, focus
 * order changed, a different request) and each phase 7 mutation is reported
 * with its scenario, step and field.
 */
import type { AllowedDifference } from '../../src/allowed';
import { comparePairs, diffTraces, formatDifference, stableJson } from '../../src/compare';
import type { Trace } from '../../src/trace';
import { AD_001, AD_002, ALLOWED, v1Trace, v2Trace, v2With } from '../helpers/traces';

const pair = (v2: Trace, v1: Trace = v1Trace()) => ({ key: 'VOTE-003-a', v1, v2 });
const run = (v2: Trace, allowed: AllowedDifference[] = ALLOWED, checkUnused = true) =>
  comparePairs([pair(v2)], allowed, { platform: 'tv-web', checkUnused });
const lines = (v2: Trace) => run(v2).pairs[0]!.unexplained.map(formatDifference);

describe('a correct rewrite', () => {
  test('R-07: only the allowed differences: parity holds, and each one is reported as used', () => {
    const result = run(v2Trace());
    expect(result.ok).toBe(true);
    expect(result.unused).toEqual([]);
    const p = result.pairs[0]!;
    expect(p.unexplained).toEqual([]);
    expect(p.problem).toBeNull();
    expect(p.steps).toBe(3);
    expect(new Set(p.allowed.map((d) => d.allowedBy))).toEqual(new Set(['AD-001', 'AD-002']));
  });

  test('identical traces have no differences at all', () => {
    expect(diffTraces(v1Trace(), v1Trace())).toEqual([]);
  });
});

describe('regressions are caught and named (scenario, step, field)', () => {
  test('(a) the poll panel is present while the ad overlay is (R-01)', () => {
    const v2 = v2With((t) => {
      t.steps[0]!.elements['poll-panel'] = {
        tag: 'section',
        path: 'app-root/main>div',
        visible: true,
        text: '',
        attrs: {},
      };
      t.steps[0]!.order.splice(3, 0, 'poll-panel');
      t.steps[0]!.invariants.I1 = 1;
    });
    expect(lines(v2)).toEqual([
      'VOTE-003-a step 0 (launch): order: v1 ["app-root","player-state","ad-overlay","feed-list"] | v2 ["app-root","player-state","ad-overlay","poll-panel","feed-list"]',
      'VOTE-003-a step 0 (launch): invariants.I1: v1 0 | v2 1',
      'VOTE-003-a step 0 (launch): elements["poll-panel"].present: v1 false | v2 true',
    ]);
  });

  test('(b) focus order changes: the poll does not take focus when it opens', () => {
    const v2 = v2With((t) => {
      t.steps[1]!.focus = 'feed-list';
      t.steps[1]!.focusPath = ['feed-list'];
    });
    expect(lines(v2)).toEqual([
      'VOTE-003-a step 1 (advance t+0ms: ad_break_end, poll_open): focus: v1 "poll-option--option-a" | v2 "feed-list"',
      'VOTE-003-a step 1 (advance t+0ms: ad_break_end, poll_open): focusPath: v1 ["feed-list","poll-option--option-a"] | v2 ["feed-list"]',
    ]);
  });

  test('(c) a different vote request: another body field', () => {
    const v2 = v2With((t) => {
      t.steps[2]!.requests[0]!.body = {
        member_id: 'member-a',
        option_id: 'option-a',
        source: 'v2',
      };
    });
    const [line] = lines(v2);
    expect(line).toMatch(
      /^VOTE-003-a step 2 \(press Enter\): requests: v1 \[.*\] \| v2 \[.*"source":"v2"/,
    );
  });

  test('(c) a second vote request', () => {
    const v2 = v2With((t) => t.steps[2]!.requests.push({ ...t.steps[2]!.requests[0]! }));
    expect(run(v2).pairs[0]!.unexplained.map((d) => [d.step, d.field])).toEqual([[2, 'requests']]);
  });

  test('(c) a retry with a NEW Idempotency-Key is a difference (<key-2>), the same key is not', () => {
    const sameKey = v2With((t) => {
      t.steps[2]!.requests.push({ ...t.steps[2]!.requests[0]! });
    });
    const v1 = v1Trace();
    v1.steps[2]!.requests.push({ ...v1.steps[2]!.requests[0]! });
    expect(comparePairs([pair(sameKey, v1)], ALLOWED, { platform: 'tv-web' }).ok).toBe(true);
    const newKey = v2With((t) => {
      const retry = structuredClone(t.steps[2]!.requests[0]!);
      retry.headers['idempotency-key'] = '<key-2>';
      t.steps[2]!.requests.push(retry);
    });
    expect(comparePairs([pair(newKey, v1)], ALLOWED, { platform: 'tv-web' }).ok).toBe(false);
  });

  test('(d) the "ad" player-state text is missing', () => {
    const v2 = v2With((t) => {
      t.steps[0]!.elements['player-state']!.text = 'playing';
    });
    expect(lines(v2)).toEqual([
      'VOTE-003-a step 0 (launch): elements["player-state"].text: v1 "ad" | v2 "playing"',
    ]);
  });

  test('(f) a renamed text', () => {
    const v2 = v2With((t) => {
      t.steps[0]!.elements['ad-overlay']!.text = 'Ad pause The match continues after the break.';
    });
    expect(lines(v2)).toEqual([
      'VOTE-003-a step 0 (launch): elements["ad-overlay"].text: v1 "Ad break The match continues after the break." | v2 "Ad pause The match continues after the break."',
    ]);
  });

  test('an accessibility attribute that changes (aria-pressed)', () => {
    const v2 = v2With((t) => {
      t.steps[2]!.elements['poll-option--option-a']!.attrs['aria-pressed'] = 'false';
    });
    expect(run(v2).pairs[0]!.unexplained.map((d) => [d.field, d.id])).toEqual([
      ['elements.attrs', 'poll-option--option-a'],
    ]);
  });

  test('a re-announcement', () => {
    const v2 = v2With((t) => t.steps[2]!.announced.push('Poll open: Who will score next?'));
    expect(run(v2).pairs[0]!.unexplained.map((d) => d.field)).toEqual(['announced']);
  });

  test('a different live-sim resume parameter', () => {
    const v2 = v2With((t) => {
      t.steps[0]!.connections[0]!.since = '0';
    });
    expect(run(v2).pairs[0]!.unexplained.map((d) => d.field)).toEqual(['connections']);
  });

  test('a missing or extra step is a trace-level difference; the common steps are still compared', () => {
    const v2 = v2With((t) => {
      t.steps.pop();
    });
    expect(lines(v2)).toEqual(['VOTE-003-a trace: steps: v1 3 | v2 2']);
  });

  test('steps that differ in what they did (label)', () => {
    const v2 = v2With((t) => {
      t.steps[2]!.label = 'press Backspace';
    });
    expect(run(v2).pairs[0]!.unexplained.map((d) => d.field)).toEqual(['label']);
  });
});

describe('allowed differences are exact', () => {
  test('an allowed field with another value is not allowed', () => {
    const v2 = v2With((t) => {
      t.steps[0]!.elements['ad-overlay']!.path = 'app-root/main>section';
    });
    expect(lines(v2)).toEqual([
      'VOTE-003-a step 0 (launch): elements["ad-overlay"].path: v1 "app-root/main" | v2 "app-root/main>section"',
    ]);
  });

  test('an allowed element field on an id it does not list is not allowed', () => {
    const v2 = v2With((t) => {
      t.steps[1]!.elements['poll-option--option-a']!.path = 'app-root/main>div';
    });
    expect(run(v2).pairs[0]!.unexplained.map((d) => d.id)).toEqual(['poll-option--option-a']);
  });

  test('an entry for another platform does not apply', () => {
    const android = ALLOWED.map((a) => ({ ...a, platform: 'android' }));
    const result = comparePairs([pair(v2Trace())], android, {
      platform: 'tv-web',
      checkUnused: true,
    });
    expect(result.ok).toBe(false);
    expect(result.unused).toEqual([]); // android entries are not judged on a tv-web run
    expect(result.pairs[0]!.unexplained.map((d) => d.field)).toEqual(
      expect.arrayContaining(['overlayVersion', 'elements.path']),
    );
  });

  test('invariant counts are never explained, even by an entry that names them', () => {
    const v2 = v2With((t) => {
      t.steps[1]!.invariants.I2 = 1;
    });
    const sneaky = { ...AD_001, id: 'AD-009', field: 'invariants.I2', v1: 0, v2: 1 };
    expect(run(v2, [...ALLOWED, sneaky], false).pairs[0]!.unexplained.map((d) => d.field)).toEqual([
      'invariants.I2',
    ]);
  });
});

describe('stale allowed differences fail', () => {
  test('an entry that explains nothing', () => {
    const extra: AllowedDifference = { ...AD_001, id: 'AD-003', field: 'focus', v1: 'a', v2: 'b' };
    const result = run(v2Trace(), [...ALLOWED, extra]);
    expect(result.ok).toBe(false);
    expect(result.unused).toEqual([
      'AD-003 (focus) explained no difference: it is stale, remove or correct it',
    ]);
  });

  test('an id an entry lists that never differed', () => {
    const wider = { ...AD_002, ids: ['ad-overlay', 'poll-panel', 'connection-banner'] };
    const result = run(v2Trace(), [AD_001, wider]);
    expect(result.ok).toBe(false);
    expect(result.unused).toEqual([
      'AD-002 (elements.path) lists connection-banner, which never differed: remove it from ids',
    ]);
  });

  test('a partial run does not judge staleness', () => {
    const extra: AllowedDifference = { ...AD_001, id: 'AD-003', field: 'focus', v1: 'a', v2: 'b' };
    expect(run(v2Trace(), [...ALLOWED, extra], false).ok).toBe(true);
  });
});

describe('pairs that cannot be compared', () => {
  test('a scenario with only a v1 trace', () => {
    const result = comparePairs([{ key: 'SYNC-001', v1: v1Trace() }], ALLOWED, {
      platform: 'tv-web',
      checkUnused: false,
    });
    expect(result.ok).toBe(false);
    expect(result.pairs[0]!.problem).toBe('no v2 trace for SYNC-001');
  });

  test('a scenario with only a v2 trace', () => {
    const result = comparePairs([{ key: 'SYNC-001', v2: v2Trace() }], ALLOWED, {
      platform: 'tv-web',
      checkUnused: false,
    });
    expect(result.pairs[0]!.problem).toBe('no v1 trace for SYNC-001');
  });

  test('two runs of the same overlay version are not a parity pair', () => {
    const result = comparePairs([{ key: 'X', v1: v1Trace(), v2: v1Trace() }], ALLOWED, {
      platform: 'tv-web',
      checkUnused: false,
    });
    expect(result.pairs[0]!.problem).toMatch(/overlay v1 and v1, expected v1 and v2/);
  });

  test('pairs are reported in key order', () => {
    const result = comparePairs(
      [
        { key: 'VOTE-005', v1: v1Trace(), v2: v2Trace() },
        { key: 'AXE-001', v1: v1Trace(), v2: v2Trace() },
      ],
      ALLOWED,
      { platform: 'tv-web' },
    );
    expect(result.pairs.map((p) => p.key)).toEqual(['AXE-001', 'VOTE-005']);
  });
});

test('stableJson sorts object keys at every depth and keeps array order', () => {
  expect(stableJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}');
});
