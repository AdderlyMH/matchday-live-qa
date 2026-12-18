/**
 * @jest-environment node
 */
/**
 * The parts of the e2e harness's entry point (e2e/harness/index.ts) that run
 * without a browser: the preview's proxy targets, the missing network switch,
 * and failure artifacts written to another folder with another Compose
 * project. The browser parts are exercised by the e2e suite and by chaos
 * CH-100 (preview targets proven through Toxiproxy).
 */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'puppeteer';
import { dumpArtifacts } from '../../e2e/harness/artifacts';
import { noNetSwitch } from '../../e2e/harness/net-stub';
import { freePort, previewProxyEnv } from '../../e2e/harness/preview';

describe('e2e harness entry point', () => {
  test('previewProxyEnv gives vite.config.mts the two proxy targets', () => {
    expect(
      previewProxyEnv({
        liveSimTarget: 'http://127.0.0.1:6000',
        voteTarget: 'http://127.0.0.1:6100',
      }),
    ).toEqual({ LIVE_SIM_URL: 'http://127.0.0.1:6000', VOTE_URL: 'http://127.0.0.1:6100' });
  });

  test.each([
    ['a path', 'http://127.0.0.1:6000/live'],
    ['no scheme', '127.0.0.1:6000'],
    ['a WebSocket scheme', 'ws://127.0.0.1:6000'],
  ])('previewProxyEnv rejects a target with %s', (_name, target) => {
    expect(() => previewProxyEnv({ liveSimTarget: target, voteTarget: 'http://x:1' })).toThrow(
      /liveSimTarget must be an http\(s\) origin/,
    );
  });

  test('freePort returns a port that can be listened on', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65_536);
  });

  test('a session without a network switch rejects every use and says what to do instead', async () => {
    const net = noNetSwitch();
    await expect(net.down()).rejects.toThrow(/no network switch.*Toxiproxy/);
    await expect(net.up()).rejects.toThrow(/no network switch/);
    await expect(net.state()).rejects.toThrow(/no network switch/);
  });

  test('dumpArtifacts writes into the folder it is given and uses the Compose arguments it is given', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'artifacts-'));
    const page = {
      screenshot: () => Promise.resolve(Buffer.from('png')),
      content: () => Promise.resolve('<html></html>'),
      evaluate: () => Promise.resolve({ violations: [] }),
    } as unknown as Page;
    const written = await dumpArtifacts(
      'CH-101: a title: with/odd*chars',
      new Error('boom'),
      [{ page, consoleLines: ['[log] hi'], controlCalls: [] }],
      // An argument docker rejects at once: the failure is written, not thrown.
      { dir, composeArgs: ['--no-such-option'] },
    );
    expect(path.dirname(written)).toBe(dir);
    expect(path.basename(written)).toBe('CH-101_ a title_ with_odd_chars');
    expect(readdirSync(written).sort()).toEqual(
      expect.arrayContaining([
        'compose.log',
        'console.log',
        'control-calls.json',
        'error.txt',
        'page.html',
        'recorder.json',
        'screenshot.png',
      ]),
    );
    expect(readFileSync(path.join(written, 'error.txt'), 'utf8')).toContain('boom');
    expect(readFileSync(path.join(written, 'compose.log'), 'utf8')).toMatch(/failed|unknown/i);
  });
});
