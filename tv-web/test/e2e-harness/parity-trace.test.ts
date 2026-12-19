/**
 * The parts of the parity trace (e2e/harness) that need no browser: reading
 * the shared ids, the DOM capture, request and socket normalisation, the
 * recorder slices, test names, and the overlay parameter.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CONTRACT_ATTRIBUTES,
  captureContract,
  readSharedIds,
} from '../../e2e/harness/dom-contract';
import { parityRunFromTitle } from '../../e2e/harness/parity';
import { sliceRecorderLog } from '../../e2e/harness/recorder';
import type { RecorderLog } from '../../e2e/harness/recorder';
import { overlayVersions, parityFlagsOf } from '../../e2e/harness/parity-rules';
import { RequestTracer, sortRequests } from '../../e2e/harness/trace-requests';

const ELEMENT_IDS = path.resolve(__dirname, '..', '..', '..', 'test-plan', 'element-ids.md');

describe('shared ids from element-ids.md', () => {
  test('exact ids and keyed families; nothing that is not in the table', () => {
    const shared = readSharedIds(readFileSync(ELEMENT_IDS, 'utf8'));
    expect(shared.exact).toEqual(
      expect.arrayContaining(['app-root', 'ad-overlay', 'player-state']),
    );
    expect(shared.prefixes).toEqual(['feed-item--', 'poll-option--', 'poll-count--']);
    expect(shared.exact).not.toContain('testhook-focus');
    expect(shared.exact).not.toContain('data-overlay-version');
  });
});

describe('captureContract', () => {
  const shared = {
    exact: ['app-root', 'ad-overlay', 'poll-panel', 'announcer'],
    prefixes: ['poll-option--', 'poll-count--'],
  };

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="root"><div data-testid="app-root" data-overlay-version="2"><main>
        <div class="overlay-layer"><section data-testid="ad-overlay" aria-label="Ad break" class="x">
          <p>Ad  break</p> <p>The match continues.</p></section></div>
        <section data-testid="poll-panel" role="group"><ul><li>
          <button type="button" data-testid="poll-option--a" aria-pressed="false" data-focus-id="f">
            <span>Home</span> <span data-testid="poll-count--a">3</span><span> votes</span></button>
        </li></ul></section>
        <span data-testid="not-shared">x</span>
        <div data-testid="announcer" aria-live="polite">Poll open</div>
      </main></div></div>`;
    (document.querySelector('[data-testid="poll-option--a"]') as HTMLElement).focus();
  });

  test('shared ids only, in DOM order, with tag, path, own text and the contract attributes', () => {
    const c = captureContract(shared, CONTRACT_ATTRIBUTES);
    expect(c.overlayVersion).toBe('2');
    expect(c.order).toEqual([
      'app-root',
      'ad-overlay',
      'poll-panel',
      'poll-option--a',
      'poll-count--a',
      'announcer',
    ]);
    expect(c.elements['ad-overlay']).toEqual({
      tag: 'section',
      path: 'app-root/main>div',
      visible: false, // jsdom has no layout
      text: 'Ad break The match continues.',
      attrs: { 'aria-label': 'Ad break' },
    });
    expect(c.elements['poll-option--a']).toMatchObject({
      path: 'poll-panel/ul>li',
      text: 'Home {poll-count--a} votes',
      attrs: { type: 'button', 'aria-pressed': 'false' },
    });
    expect(c.elements['app-root']?.path).toBe('/div');
    expect(c.elements['not-shared']).toBeUndefined();
    expect(c.focus).toBe('poll-option--a');
    expect(c.announcer).toBe('Poll open');
  });
});

describe('RequestTracer', () => {
  test('service requests only; GET /live-sim/time left out; headers that matter; keys as placeholders', () => {
    const t = new RequestTracer();
    expect(
      t.request({ method: 'GET', url: 'http://p/assets/app.js', headers: {}, body: null }),
    ).toBeNull();
    expect(
      t.request({ method: 'GET', url: 'http://p/live-sim/time', headers: {}, body: null }),
    ).toBeNull();
    const vote = (key: string) =>
      t.request({
        method: 'post',
        url: 'http://p/vote/polls/poll-1/votes?b=2&a=1',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'User-Agent': 'x' },
        body: '{"member_id":"m","option_id":"o"}',
      });
    const first = vote('member.poll-1.aaaa');
    expect(first).toEqual({
      method: 'POST',
      path: '/vote/polls/poll-1/votes',
      query: { a: '1', b: '2' },
      headers: { 'content-type': 'application/json', 'idempotency-key': '<key-1>' },
      body: { member_id: 'm', option_id: 'o' },
    });
    expect(Object.keys(first!.query)).toEqual(['a', 'b']);
    expect(vote('member.poll-1.aaaa')?.headers['idempotency-key']).toBe('<key-1>'); // a retry
    expect(vote('member.poll-1.bbbb')?.headers['idempotency-key']).toBe('<key-2>'); // a new key
    expect(
      t.request({ method: 'POST', url: 'http://p/vote/x', headers: {}, body: 'not json' })?.body,
    ).toBe('not json');
  });

  test('sockets: path, since, and the run as <run> or <other-run>', () => {
    const t = new RequestTracer();
    expect(t.connection('ws://p/live-sim/live?since=4&run=1797', 1797)).toEqual({
      path: '/live-sim/live',
      since: '4',
      run: '<run>',
    });
    expect(t.connection('ws://p/live-sim/live?since=4&run=12', 1797)?.run).toBe('<other-run>');
    expect(t.connection('ws://p/vote/live', 1797)).toEqual({
      path: '/vote/live',
      since: null,
      run: null,
    });
    expect(t.connection('ws://p/__vite_hmr', 1797)).toBeNull();
  });

  test('sortRequests gives one canonical order', () => {
    const a = { method: 'GET', path: '/live-sim/polls', query: {}, headers: {}, body: null };
    const b = { method: 'POST', path: '/vote/polls/p/votes', query: {}, headers: {}, body: {} };
    expect(sortRequests([b, a])).toEqual([a, b]);
  });
});

describe('sliceRecorderLog', () => {
  const state = (focus: string | null, i: number) => ({
    at: i,
    frame: i,
    ad: false,
    poll: false,
    banner: false,
    focus,
  });
  const log: RecorderLog = {
    ready: true,
    violations: [{ code: 'I2', message: 'm', at: 5, dom: '' }],
    states: [state('feed-list', 0), state('poll-option--a', 1), state('poll-option--b', 2)],
    announcements: [{ at: 1, text: 'Poll open: Q' }],
    voteStatuses: [],
    feedRemovals: [],
    batches: 3,
  };

  test('the focus at the cursor, then the changes after it; new announcements and violations', () => {
    const first = sliceRecorderLog(log, { states: 0, announcements: 0, violations: 0 });
    expect(first.focusPath).toEqual(['feed-list', 'poll-option--a', 'poll-option--b']);
    expect(first.announcements).toEqual(['Poll open: Q']);
    expect(first.violations.map((v) => v.code)).toEqual(['I2']);
    const next = sliceRecorderLog(log, first.next);
    expect(next).toEqual({
      focusPath: ['poll-option--b'],
      announcements: [],
      violations: [],
      next: first.next,
    });
  });
});

describe('test names and the overlay parameter', () => {
  test.each([
    ['VOTE-003: Poll opens [a]', 'v1', 'VOTE-003', 'a'],
    ['VOTE-003: Poll opens [b] [overlay.v2]', 'v2', 'VOTE-003', 'b'],
    ['SYNC-001: Late join [overlay.v2]', 'v2', 'SYNC-001', null],
  ] as const)(
    'test name %# gives its scenario, variant and overlay',
    (title, overlay, scenario, variant) => {
      expect(parityRunFromTitle(title, overlay)).toEqual({
        scenario,
        variant,
        overlay,
        test: title,
      });
    },
  );

  test('a title without a scenario id is refused', () => {
    expect(() => parityRunFromTitle('no id here', 'v1')).toThrow(/scenario id/);
  });

  test('E2E_OVERLAY: both by default, one on request, anything else refused', () => {
    expect(overlayVersions(undefined)).toEqual(['v1', 'v2']);
    expect(overlayVersions('both')).toEqual(['v1', 'v2']);
    expect(overlayVersions('v2')).toEqual(['v2']);
    expect(() => overlayVersions('v3')).toThrow('E2E_OVERLAY must be v1, v2 or both, not v3');
  });
});

describe('which scenarios run twice on tv-web (parity_flags, parity_platforms)', () => {
  test('R-07: a scenario runs its parity flags on tv-web unless parity_platforms leaves tv-web out', () => {
    expect(parityFlagsOf('VOTE-003')).toEqual(['overlay.v2']);
    expect(parityFlagsOf('SYNC-001')).toEqual(['overlay.v2']);
    // PARITY-001 plays both versions in one run on tv-web; its parity pair is on android and ios only.
    expect(parityFlagsOf('PARITY-001')).toEqual([]);
  });
});
