import { countBy, distribution, percentile } from '../src/harness/stats';
import { ConditionTimeoutError, pollUntil } from '../src/harness/wait';
import { composeArgs, endpoints, toWs } from '../src/stack/stack';

describe('stats', () => {
  test('nearest-rank percentiles', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i); // 100 … 1, unsorted on purpose
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile(values, 100)).toBe(100);
    expect(percentile(values, 0)).toBe(1);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNaN();
    expect(() => percentile([1], 101)).toThrow(RangeError);
  });

  test('distribution and countBy', () => {
    expect(distribution([3, 1, 2])).toEqual({ count: 3, p50: 2, p95: 3, p99: 3, max: 3, min: 1 });
    expect(distribution([])).toMatchObject({ count: 0, max: Number.NaN, min: Number.NaN });
    expect(countBy(['b', 'a', 'b'], (x) => x)).toEqual({ a: 1, b: 2 });
    expect(Object.keys(countBy(['b', 'a'], (x) => x))).toEqual(['a', 'b']);
  });
});

describe('pollUntil', () => {
  test('returns the first value the check gives, treating a throw as not yet', async () => {
    let calls = 0;
    const value = await pollUntil(
      () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('refused'));
        return Promise.resolve(calls === 3 ? 'up' : undefined);
      },
      { timeoutMs: 5_000, intervalMs: 1, what: 'up' },
    );
    expect(value).toBe('up');
    expect(calls).toBe(3);
  });

  test('fails at its bound with the last check in the message', async () => {
    const error = await pollUntil(() => Promise.reject(new Error('still refused')), {
      timeoutMs: 20,
      intervalMs: 5,
      what: 'the service',
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConditionTimeoutError);
    expect(String(error)).toMatch(/waiting for the service; last check: still refused/);
    await expect(
      pollUntil(() => Promise.resolve(undefined), { timeoutMs: 10, intervalMs: 5, what: 'x' }),
    ).rejects.toThrow(/condition not met/);
  });
});

describe('stack', () => {
  test('endpoints default to the chaos stack on 127.0.0.1 and follow the environment', () => {
    expect(endpoints({})).toEqual({
      toxiproxy: 'http://127.0.0.1:8474',
      liveProxy: 'http://127.0.0.1:6000',
      voteProxy: 'http://127.0.0.1:6100',
      liveSimDirect: 'http://127.0.0.1:4000',
      voteDirect: 'http://127.0.0.1:4100',
    });
    expect(endpoints({ CHAOS_TOXIPROXY_URL: 'http://tp:1/', VOTE_URL: '' })).toMatchObject({
      toxiproxy: 'http://tp:1',
      voteDirect: 'http://127.0.0.1:4100',
    });
  });

  test('compose arguments name the project and both files; toWs maps the scheme', () => {
    expect(composeArgs('restart', 'live-sim')).toEqual([
      'compose',
      '-p',
      'matchday-chaos',
      '-f',
      'docker-compose.yml',
      '-f',
      'docker-compose.chaos.yml',
      'restart',
      'live-sim',
    ]);
    expect(toWs('http://127.0.0.1:6000')).toBe('ws://127.0.0.1:6000');
    expect(toWs('https://x')).toBe('wss://x');
  });
});
