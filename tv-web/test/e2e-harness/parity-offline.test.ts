/**
 * The parity trace while the member's network is down (e2e/harness/parity.ts),
 * without a browser or a clock: the real ParityTracer and comparer over a fake
 * page and CDP session. The show is the end of AXE-001 (net down, advance, net
 * up). The reconnect attempts come at the app's own backoff times; a run
 * chooses only how long each step takes.
 *
 * In CI the same attempts fell in "net down" for overlay v1 and in the next
 * step for v2, and npm run parity failed although the client did the same.
 */
import { EventEmitter } from 'node:events';
import type { CDPSession, Page } from 'puppeteer';
import type { Trace } from '@matchday/parity';
import { captureContract } from '../../e2e/harness/dom-contract';
import type { DomContract } from '../../e2e/harness/dom-contract';
import { ParityTracer } from '../../e2e/harness/parity';
import { unexplained } from '../../e2e/harness/parity-rules';
import type { RecorderLog } from '../../e2e/harness/recorder';
import type { StackClient } from '../../e2e/harness/stack-client';
import { backoffDelay } from '../../src/logic/scheduler';

const RUN = 1797;
const LIVE = `/live-sim/live?since=7&run=${RUN}`;
const VOTE = '/vote/live';

const CONTRACT: DomContract = {
  overlayVersion: null,
  order: [],
  elements: {},
  focus: null,
  announcer: null,
};
const LOG: RecorderLog = {
  ready: true,
  violations: [],
  states: [],
  announcements: [],
  voteStatuses: [],
  feedRemovals: [],
  batches: 0,
};

type Overlay = 'v1' | 'v2';

function fakeBrowser(overlay: Overlay) {
  const pageEvents = new EventEmitter();
  const cdp = new EventEmitter();
  const page = Object.assign(pageEvents, {
    evaluate: (fn: unknown) =>
      Promise.resolve(
        fn === captureContract ? CONTRACT : String(fn).includes('__e2e') ? LOG : undefined,
      ),
  });
  const tracer = new ParityTracer(
    { scenario: 'AXE-001', variant: null, overlay, test: 'AXE-001: offline' },
    page as unknown as Page,
    cdp as unknown as CDPSession,
    {} as StackClient,
    RUN,
    () => 0,
  );
  // The page has the current virtual time, so a step with the network up settles at once.
  pageEvents.emit('response', {
    url: () => 'http://p/live-sim/time',
    status: () => 200,
    json: () => Promise.resolve({ virtual_ms: 0 }),
  });
  return {
    tracer,
    socket: (path: string) =>
      cdp.emit('Network.webSocketCreated', { requestId: path, url: `ws://p${path}` }),
    request: (method: string, path: string, body?: unknown) =>
      cdp.emit('Network.requestWillBeSent', {
        request: {
          method,
          url: `http://p${path}`,
          headers: method === 'POST' ? { 'Idempotency-Key': 'member-a.poll-1.k' } : {},
          postData: body === undefined ? undefined : JSON.stringify(body),
        },
      }),
  };
}
type FakeBrowser = ReturnType<typeof fakeBrowser>;

interface Show {
  /** How long "net down" and the advance after it take. */
  downMs: number;
  advanceMs: number;
  /** The sockets of one offline attempt, and those opened once the network is back. */
  offline?: string[];
  back?: string[];
  /** What else the client does in a step. */
  during?: Partial<Record<'net down' | 'advance' | 'net up', (b: FakeBrowser) => void>>;
}

async function play(overlay: Overlay, show: Show): Promise<Trace> {
  const b = fakeBrowser(overlay);
  const { offline = [LIVE, VOTE], back = [LIVE, VOTE] } = show;
  // Retry n comes after the sum of the first n delays, whichever step is open by then.
  const retriesBetween = (from: number, to: number) => {
    for (let n = 0, at = backoffDelay(0); at < to; n += 1, at += backoffDelay(n))
      if (at >= from) offline.forEach(b.socket);
  };

  await b.tracer.boundary('net down');
  b.tracer.setNetwork(false);
  show.during?.['net down']?.(b);
  retriesBetween(0, show.downMs);

  await b.tracer.boundary('advance t+2810000ms');
  show.during?.advance?.(b);
  retriesBetween(show.downMs, show.downMs + show.advanceMs);

  await b.tracer.boundary('net up');
  b.tracer.setNetwork(true);
  show.during?.['net up']?.(b);
  back.forEach(b.socket);
  return b.tracer.finish();
}

/** The first retry comes 250 ms after the drop. */
const IN_NET_DOWN = { downMs: 300, advanceMs: 100 };
const IN_ADVANCE = { downMs: 200, advanceMs: 100 };
const NO_RETRY = { downMs: 100, advanceMs: 100 };
const MANY_RETRIES = { downMs: 2_000, advanceMs: 9_000 };

const compare = async (v1: Show, v2: Show) =>
  unexplained(await play('v1', v1), await play('v2', v2));

describe('R-07: when, or whether, the client retries while the network is down is not a difference', () => {
  test.each([
    ['in "net down" for v1, in the next step for v2 (the CI failure)', IN_NET_DOWN, IN_ADVANCE],
    ['once for v1, never for v2', IN_NET_DOWN, NO_RETRY],
    ['never for v1, in the advance for v2', NO_RETRY, IN_ADVANCE],
    ['once for v1, in both steps for v2', IN_NET_DOWN, MANY_RETRIES],
  ])('reconnect attempts %s', async (_when, v1, v2) => {
    expect(await compare(v1, v2)).toEqual([]);
  });

  test('a vote sent while offline stays in its step; when its retries come does not matter', async () => {
    const vote = (b: FakeBrowser) =>
      b.request('POST', '/vote/polls/poll-1/votes', { option_id: 'a' });
    const twice = (b: FakeBrowser) => [vote(b), vote(b)];
    const v1 = { ...IN_NET_DOWN, during: { 'net down': twice, 'net up': vote } };
    const v2 = { ...IN_NET_DOWN, during: { 'net down': vote, advance: vote, 'net up': vote } };
    expect(await compare(v1, v2)).toEqual([]);
    const trace = await play('v2', v2);
    expect(trace.steps.map((s) => [s.label, s.requests.length])).toEqual([
      ['launch', 0],
      ['net down', 1],
      ['advance t+2810000ms', 0],
      ['net up', 1],
    ]);
  });
});

describe('R-07: a real difference while offline, or on reconnecting, still fails', () => {
  const wrong = [
    ['since', `/live-sim/live?since=6&run=${RUN}`],
    ['run', '/live-sim/live?since=7&run=12'],
    ['path', '/live-sim/other?since=7&run=1797'],
    ['no resume at all', '/live-sim/live'],
  ] as const;

  test.each(wrong)('an offline attempt with another %s', async (_what, url) => {
    const found = await compare(IN_NET_DOWN, { ...IN_ADVANCE, offline: [url, VOTE] });
    expect(found).toEqual([expect.stringMatching(/^AXE-001 step 1 \(net down\): connections: /)]);
  });

  test.each(wrong)('the reconnect itself with another %s', async (_what, url) => {
    const found = await compare(NO_RETRY, { ...NO_RETRY, back: [url, VOTE] });
    expect(found).toEqual([expect.stringMatching(/^AXE-001 step 3 \(net up\): connections: /)]);
  });

  test('a socket that is never opened again, also when it was tried offline', async () => {
    for (const when of [NO_RETRY, IN_NET_DOWN, IN_ADVANCE]) {
      const found = await compare(IN_NET_DOWN, { ...when, back: [LIVE] });
      expect(found).toContainEqual(
        expect.stringMatching(/^AXE-001 step 3 \(net up\): connections: /),
      );
    }
  });

  const send = (method: string, path: string, body?: unknown) => (b: FakeBrowser) =>
    b.request(method, path, body);
  const VOTES = '/vote/polls/poll-1/votes';
  test.each([
    ['only v2 votes', undefined, { advance: send('POST', VOTES, { option_id: 'a' }) }, 'step 2'],
    [
      'v2 votes a step later',
      { 'net down': send('POST', VOTES, { option_id: 'a' }) },
      { advance: send('POST', VOTES, { option_id: 'a' }) },
      'step 1',
    ],
    [
      'v2 votes for another team',
      { advance: send('POST', VOTES, { option_id: 'a' }) },
      { advance: send('POST', VOTES, { option_id: 'b' }) },
      'step 2',
    ],
    ['only v2 loads the polls', undefined, { advance: send('GET', '/live-sim/polls') }, 'step 1'],
  ])('requests: %s', async (_what, one, two, step) => {
    const found = await compare({ ...NO_RETRY, during: one }, { ...NO_RETRY, during: two });
    expect(found[0]).toMatch(new RegExp(`^AXE-001 ${step} .*: requests: `));
  });

  test('a run that ends offline keeps its attempts, in the step where the network went down', async () => {
    const b = fakeBrowser('v1');
    await b.tracer.boundary('net down');
    b.tracer.setNetwork(false);
    b.socket(LIVE);
    b.socket(LIVE);
    await b.tracer.boundary('advance t+1ms');
    const { steps } = await b.tracer.finish();
    expect(steps.map((s) => s.connections.length)).toEqual([0, 1, 0]);
  });

  test('with the network up, every socket counts', async () => {
    const b = fakeBrowser('v1');
    b.socket(LIVE);
    b.socket(LIVE);
    const { steps } = await b.tracer.finish();
    expect(steps[0]?.connections).toHaveLength(2);
  });
});
