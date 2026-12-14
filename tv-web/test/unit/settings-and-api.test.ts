import { createApi, createKeyMaker } from '../../src/app/api';
import { DEFAULT_SETTINGS, readSettings } from '../../src/app/settings';
import { browserScheduler, backoffDelay } from '../../src/logic/scheduler';
import type { TimerHost } from '../../src/logic/scheduler';
import { browserSocketFactory, toHttpUrl, toWebSocketUrl } from '../../src/logic/socket';
import { accepted, fakeHttp } from '../helpers/fake-http';
import { POLL_1 } from '../helpers/fixtures';

describe('settings from the page URL', () => {
  test('defaults: member-a, /live-sim, /vote', () => {
    expect(readSettings('')).toEqual({ member: 'member-a', live: '/live-sim', vote: '/vote' });
    expect(DEFAULT_SETTINGS.member).toBe('member-a');
  });

  test('reads member, live and vote; trailing slashes are dropped', () => {
    expect(readSettings('?member=member-b&live=/sim/&vote=http://127.0.0.1:4100/')).toEqual({
      member: 'member-b',
      live: '/sim',
      vote: 'http://127.0.0.1:4100',
    });
  });

  test.each([
    ['member=', 'member', 'member-a'],
    ['member=has space', 'member', 'member-a'],
    [`member=${'m'.repeat(65)}`, 'member', 'member-a'],
    ['live=javascript:alert(1)', 'live', '/live-sim'],
    ['live=//evil.test', 'live', '/live-sim'],
    ['vote=ftp://x', 'vote', '/vote'],
  ])('an invalid value (%s) falls back to the default', (query, key, expected) => {
    expect(readSettings(`?${query}`)[key as 'member' | 'live' | 'vote']).toBe(expected);
  });
});

describe('URLs', () => {
  test('ws URLs on the page origin, wss on https; http URLs resolved against the page', () => {
    expect(toWebSocketUrl('/live-sim', '/live', 'http://tv.test:5173/?member=x')).toBe(
      'ws://tv.test:5173/live-sim/live',
    );
    expect(toWebSocketUrl('/vote', '/live', 'https://tv.test/')).toBe('wss://tv.test/vote/live');
    expect(toWebSocketUrl('http://127.0.0.1:4000', '/live', 'http://tv.test/')).toBe(
      'ws://127.0.0.1:4000/live',
    );
    expect(toHttpUrl('/live-sim', '/polls', 'http://tv.test/x/y')).toBe(
      'http://tv.test/live-sim/polls',
    );
  });
});

describe('api', () => {
  const settings = { member: 'member-a', live: '/live-sim', vote: '/vote' };

  test('getPolls reads live-sim GET /polls', async () => {
    const http = fakeHttp({ polls: [POLL_1] });
    const api = createApi(settings, 'http://tv.test/', http.fetch);
    await expect(api.getPolls()).resolves.toEqual([POLL_1]);
    expect(http.requests[0]).toMatchObject({ method: 'GET', url: 'http://tv.test/live-sim/polls' });
  });

  test('getPolls rejects on a non-2xx answer or a body it cannot read', async () => {
    const http = fakeHttp();
    http.state.pollsStatus = 503;
    await expect(createApi(settings, 'http://tv.test/', http.fetch).getPolls()).rejects.toThrow(
      'GET /polls: 503',
    );
    const odd = createApi(settings, 'http://tv.test/', () =>
      Promise.resolve({ status: 200, json: () => Promise.resolve('nope') }),
    );
    await expect(odd.getPolls()).rejects.toThrow('GET /polls: unreadable body');
  });

  test('getTime reads live-sim GET /time, and rejects on a bad answer', async () => {
    const http = fakeHttp();
    http.state.time = { virtual_ms: 42, running: true, mode: 'realtime' };
    const api = createApi(settings, 'http://tv.test/', http.fetch);
    await expect(api.getTime()).resolves.toEqual({
      virtual_ms: 42,
      running: true,
      mode: 'realtime',
    });
    const bad = createApi(settings, 'http://tv.test/', () =>
      Promise.resolve({ status: 500, json: () => Promise.resolve({}) }),
    );
    await expect(bad.getTime()).rejects.toThrow('GET /time: 500');
  });

  test('R-03: sendVote POSTs the body with the Idempotency-Key header and returns status and body', async () => {
    const http = fakeHttp();
    const api = createApi(settings, 'http://tv.test/', http.fetch);
    const sent = api.sendVote({
      pollId: 'poll-1',
      memberId: 'member-a',
      optionId: 'option-b',
      idempotencyKey: 'k-1',
    });
    http.lastVote().respond(201, accepted('poll-1', 'option-b'));
    await expect(sent).resolves.toEqual({ status: 201, body: accepted('poll-1', 'option-b') });
    expect(http.requests[0]).toEqual({
      method: 'POST',
      url: 'http://tv.test/vote/polls/poll-1/votes',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'k-1' },
      body: { member_id: 'member-a', option_id: 'option-b' },
    });
  });

  test('sendVote: a body that is not JSON is null; a network error rejects', async () => {
    const api = createApi(settings, 'http://tv.test/', () =>
      Promise.resolve({ status: 502, json: () => Promise.reject(new SyntaxError('html')) }),
    );
    await expect(
      api.sendVote({ pollId: 'p', memberId: 'm', optionId: 'o', idempotencyKey: 'k' }),
    ).resolves.toEqual({ status: 502, body: null });
    const offline = createApi(settings, 'http://tv.test/', () =>
      Promise.reject(new TypeError('x')),
    );
    await expect(
      offline.sendVote({ pollId: 'p', memberId: 'm', optionId: 'o', idempotencyKey: 'k' }),
    ).rejects.toThrow('x');
  });

  test('R-03: Idempotency-Keys are member + poll + 128 random bits, visible ASCII, at most 200 chars', () => {
    let n = 0;
    const makeKey = createKeyMaker('member-a', {
      getRandomValues: (array: Uint8Array<ArrayBuffer>) => array.fill(++n),
    });
    const first = makeKey('poll-1');
    expect(first).toBe(`member-a.poll-1.${'01'.repeat(16)}`);
    expect(makeKey('poll-1')).not.toBe(first);
    const long = createKeyMaker('m'.repeat(64), globalThis.crypto)('p'.repeat(300));
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/^[\x21-\x7e]+$/);
  });
});

describe('browser adapters', () => {
  test('browserScheduler uses the host timers and animation frames, and cancels them', () => {
    const calls: string[] = [];
    const host: TimerHost = {
      setTimeout: (task, ms) => {
        calls.push(`timeout ${ms}`);
        task();
        return 7;
      },
      clearTimeout: (id) => calls.push(`clear ${id}`),
      requestAnimationFrame: (task) => {
        calls.push('frame');
        task();
        return 9;
      },
      cancelAnimationFrame: (id) => calls.push(`cancel ${id}`),
    };
    const scheduler = browserScheduler(host);
    const ran: string[] = [];
    scheduler.schedule(250, () => ran.push('timer'))();
    scheduler.frame(() => ran.push('frame'))();
    expect(ran).toEqual(['timer', 'frame']);
    expect(calls).toEqual(['timeout 250', 'clear 7', 'frame', 'cancel 9']);
  });

  test('backoffDelay doubles from 250 ms and caps at 5 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(backoffDelay)).toEqual([
      250, 500, 1000, 2000, 4000, 5000, 5000,
    ]);
  });

  test('browserSocketFactory forwards open, message and close (once), and closes', () => {
    const listeners: Record<string, ((e: { data?: unknown; code?: number }) => void)[]> = {};
    let closed = 0;
    class FakeWebSocket {
      constructor(readonly url: string) {}
      addEventListener(type: string, listener: (e: { data?: unknown; code?: number }) => void) {
        (listeners[type] ??= []).push(listener);
      }
      close() {
        closed += 1;
      }
    }
    const socket = browserSocketFactory(FakeWebSocket as never)('ws://x/live');
    const seen: string[] = [];
    socket.onOpen(() => seen.push('open'));
    socket.onMessage((data) => seen.push(`message ${String(data)}`));
    socket.onClose((code) => seen.push(`close ${code}`));
    const fire = (type: string, e: { data?: unknown; code?: number } = {}) =>
      listeners[type]?.forEach((l) => l(e));
    fire('open');
    fire('message', { data: 'hi' });
    fire('close', { code: 1006 });
    fire('close', { code: 1006 });
    socket.close();
    expect(seen).toEqual(['open', 'message hi', 'close 1006']);
    expect(closed).toBe(1);
  });
});
