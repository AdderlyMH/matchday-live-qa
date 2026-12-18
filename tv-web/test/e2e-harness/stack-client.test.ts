/**
 * @jest-environment node
 */
import { artifactFolderName } from '../../e2e/harness/artifacts';
import { formatAxeViolations } from '../../e2e/harness/axe-format';
import { CALL_LOG_SIZE, StackClient, VirtualTimeline } from '../../e2e/harness/stack-client';
import type { FetchFn } from '../../e2e/harness/stack-client';
import { isVotePost } from '../../e2e/harness/vote-url';

function fakeFetch(answer: (url: string, init?: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn: FetchFn = (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const { status, body } = answer(url, init);
    return Promise.resolve(
      new Response(body === undefined ? '' : JSON.stringify(body), { status }),
    );
  };
  return { fn, calls };
}

describe('StackClient', () => {
  test('load posts the scenario and returns the new run', async () => {
    const http = fakeFetch(() => ({ status: 200, body: { scenario: 's', snapshot: { run: 7 } } }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    expect(await stack.load('vote-003-poll-on-ad-break-end')).toBe(7);
    expect(http.calls[0]).toMatchObject({
      url: 'http://sim/control/load',
      init: { method: 'POST' },
    });
    expect(JSON.parse(http.calls[0]!.init!.body as string)).toEqual({
      scenario: 'vote-003-poll-on-ad-break-end',
    });
  });

  test('R-07: load can set initial flag values (a parity run starts with overlay.v2 on)', async () => {
    const http = fakeFetch(() => ({ status: 200, body: { scenario: 's', snapshot: { run: 8 } } }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    expect(await stack.load('poll-during-ad-break', { 'overlay.v2': true })).toBe(8);
    expect(JSON.parse(http.calls[0]!.init!.body as string)).toEqual({
      scenario: 'poll-during-ad-break',
      flags: { 'overlay.v2': true },
    });
  });

  test('advance sends a delta and an arrival; wait-for-seq sends min_run', async () => {
    const http = fakeFetch((url) => ({
      status: 200,
      body: url.endsWith('/advance') ? { virtual_ms: 5, emitted: [] } : { applied_seq: 2, run: 3 },
    }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    await stack.advance(5, 'reversed_within_tick');
    await stack.waitForSeq(2, 3);
    expect(JSON.parse(http.calls[0]!.init!.body as string)).toEqual({
      ms: 5,
      arrival: 'reversed_within_tick',
    });
    expect(http.calls[1]!.url).toBe('http://vote/control/wait-for-seq');
    expect(JSON.parse(http.calls[1]!.init!.body as string)).toEqual({
      seq: 2,
      min_run: 3,
      timeout_ms: 10_000,
    });
  });

  test('every control helper calls the documented route', async () => {
    const http = fakeFetch((url) => ({
      status: 200,
      body: url.includes('votes')
        ? { votes: [] }
        : url.includes('/polls/')
          ? { id: 'poll-1' }
          : { event: { seq: 4 } },
    }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    await stack.injectDisconnect();
    expect(await stack.injectDuplicate('evt-0002')).toEqual({ seq: 4 });
    expect(await stack.setFlag('polls.enabled', false)).toEqual({ seq: 4 });
    await stack.failNext(1, 'drop_response_after_commit');
    expect(await stack.votes()).toEqual([]);
    expect(await stack.poll('poll-1')).toEqual({ id: 'poll-1' });
    expect(http.calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      'POST http://sim/control/inject/disconnect',
      'POST http://sim/control/inject/duplicate',
      'PUT http://sim/control/flags/polls.enabled',
      'POST http://vote/control/fail-next',
      'GET http://vote/control/votes',
      'GET http://vote/polls/poll-1',
    ]);
    expect(http.calls[0]!.init!.body).toBeUndefined();
  });

  test('a non-2xx answer throws with the status and body, and is logged', async () => {
    const http = fakeFetch(() => ({ status: 504, body: { error: 'timeout' } }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    await expect(stack.waitForSeq(9, 1)).rejects.toThrow(
      'POST http://vote/control/wait-for-seq: HTTP 504 {"error":"timeout"}',
    );
    expect(stack.calls()[0]).toMatchObject({
      status: 504,
      response: '{"error":"timeout"}',
      body: { seq: 9 },
    });
  });

  test('a network error throws with its cause, and is logged', async () => {
    const stack = new StackClient('http://sim', 'http://vote', () =>
      Promise.reject(new TypeError('fetch failed')),
    );
    await expect(stack.votes()).rejects.toThrow(
      'GET http://vote/control/votes: network error: fetch failed',
    );
    expect(stack.calls()[0]).toMatchObject({
      status: null,
      response: 'network error: fetch failed',
    });
  });

  test(`keeps the last ${CALL_LOG_SIZE} calls, and cuts long answers`, async () => {
    const long = 'x'.repeat(3000);
    const http = fakeFetch(() => ({ status: 200, body: { votes: [], pad: long } }));
    const stack = new StackClient('http://sim', 'http://vote', http.fn);
    for (let i = 0; i < CALL_LOG_SIZE + 5; i += 1) await stack.votes();
    expect(stack.calls()).toHaveLength(CALL_LOG_SIZE);
    expect(stack.calls()[0]!.response.length).toBeLessThanOrEqual(2001);
  });
});

describe('VirtualTimeline', () => {
  test('turns absolute step times into advance deltas; time never goes back', () => {
    const timeline = new VirtualTimeline();
    expect(timeline.deltaTo(0)).toBe(0);
    expect(timeline.deltaTo(2000)).toBe(2000);
    expect(timeline.deltaTo(2000)).toBe(0);
    expect(timeline.deltaTo(30_000)).toBe(28_000);
    expect(timeline.now).toBe(30_000);
    expect(() => timeline.deltaTo(1000)).toThrow('already at t+30000ms');
    expect(() => timeline.deltaTo(30_000.5)).toThrow();
  });
});

describe('small helpers', () => {
  test('isVotePost matches POST /vote/polls/:id/votes only', () => {
    expect(isVotePost('POST', 'http://tv.test/vote/polls/poll-1/votes')).toBe(true);
    expect(isVotePost('GET', 'http://tv.test/vote/polls/poll-1/votes')).toBe(false);
    expect(isVotePost('POST', 'http://tv.test/vote/polls/poll-1')).toBe(false);
    expect(isVotePost('POST', 'http://tv.test/live-sim/polls')).toBe(false);
  });

  test('artifact folder names are safe on Windows', () => {
    expect(artifactFolderName('VOTE-003: Poll opens [a]')).toBe('VOTE-003_ Poll opens [a]');
    expect(artifactFolderName('a/b\\c*d?e"f<g>h|i\u0001j. ')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(artifactFolderName('   ')).toBe('untitled');
    expect(artifactFolderName('x'.repeat(300))).toHaveLength(120);
  });

  test('formatAxeViolations names the state, the rule, the node and the contrast ratio', () => {
    const text = formatAxeViolations('poll open', [
      {
        id: 'color-contrast',
        impact: 'serious',
        help: 'Elements must meet minimum color contrast ratio thresholds',
        nodes: [
          {
            target: ['.period'],
            html: '<span class="period">',
            any: [
              {
                id: 'color-contrast',
                data: { contrastRatio: 3.2, expectedContrastRatio: '4.5:1' },
              },
            ],
            all: [],
            none: [],
          },
        ],
      },
      {
        id: 'button-name',
        help: 'Buttons must have discernible text',
        nodes: [{ target: ['button'], html: '<button>', any: [{ id: 'x' }], all: [], none: [] }],
      },
    ]);
    expect(text).toBe(
      [
        'axe found 2 violation(s) in state "poll open":',
        '- color-contrast (serious): Elements must meet minimum color contrast ratio thresholds; node .period contrast 3.2 (needs 4.5:1)',
        '- button-name (n/a): Buttons must have discernible text; node button',
      ].join('\n'),
    );
  });
});
