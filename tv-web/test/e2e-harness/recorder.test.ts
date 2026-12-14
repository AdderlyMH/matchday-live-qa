/**
 * The in-page recorder, run in jsdom (MutationObserver works there; layout does not matter to it).
 */
import { formatViolations, installRecorder } from '../../e2e/harness/recorder';
import type { RecorderLog } from '../../e2e/harness/recorder';

const log = () => (window as unknown as { __e2e: RecorderLog }).__e2e;
/** Lets the MutationObserver callback run (it is a microtask). */
const flush = () => Promise.resolve().then(() => Promise.resolve());

function el(testId: string, tag = 'div', text = ''): HTMLElement {
  const node = document.createElement(tag);
  node.setAttribute('data-testid', testId);
  node.textContent = text;
  return node;
}

let originalError: typeof console.error;

beforeEach(() => {
  originalError = console.error;
  delete (window as unknown as { __e2e?: RecorderLog }).__e2e;
  document.body.innerHTML = '';
  installRecorder();
});

afterEach(() => {
  console.error = originalError;
});

/** A ready app: app-root present, no banner, focus on feed-list. */
async function readyApp() {
  const root = el('app-root');
  const feed = el('feed-list');
  feed.tabIndex = 0;
  root.append(feed);
  document.body.append(root);
  feed.focus();
  await flush();
  return { root, feed };
}

describe('recorder', () => {
  test('installing twice keeps the first log', () => {
    const first = log();
    installRecorder();
    expect(log()).toBe(first);
  });

  test('becomes ready once app-root is there and connection-banner is not', async () => {
    const banner = el('connection-banner');
    document.body.append(el('app-root'), banner);
    await flush();
    expect(log().ready).toBe(false);
    banner.remove();
    await flush();
    expect(log().ready).toBe(true);
  });

  test('I1: ad-overlay and poll-panel in the same DOM state', async () => {
    const { root } = await readyApp();
    root.append(el('ad-overlay'));
    await flush();
    expect(log().violations).toEqual([]);
    root.append(el('poll-panel'));
    await flush();
    expect(log().violations.map((v) => v.code)).toEqual(['I1']);
    expect(log().violations[0]!.dom).toContain('ad-overlay');
  });

  test('I1 is about one committed state: swapping the overlays in one batch is fine', async () => {
    const { root } = await readyApp();
    const ad = el('ad-overlay');
    root.append(ad);
    await flush();
    ad.remove();
    root.append(el('poll-panel'));
    await flush();
    expect(log().violations).toEqual([]);
    expect(log().states.map((s) => [s.ad, s.poll])).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
  });

  test('I2: focus lost (activeElement is the body) after the app was ready', async () => {
    const { feed } = await readyApp();
    expect(log().violations).toEqual([]);
    feed.remove();
    await flush();
    expect(log().violations.map((v) => v.code)).toEqual(['I2']);
  });

  test('I2 does not apply before the app is ready', async () => {
    document.body.append(el('connection-banner'));
    await flush();
    expect(log().violations).toEqual([]);
  });

  test('I3: two elements with the same feed-item id', async () => {
    const { feed } = await readyApp();
    feed.append(el('feed-item--evt-0001'), el('feed-item--evt-0002'));
    await flush();
    expect(log().violations).toEqual([]);
    feed.append(el('feed-item--evt-0002'));
    await flush();
    expect(log().violations.map((v) => [v.code, v.message])).toEqual([
      ['I3', 'two elements have data-testid feed-item--evt-0002'],
    ]);
  });

  test('I4: console.error, uncaught errors and unhandled rejections', () => {
    console.error = jest.fn();
    installRecorder(); // already installed: does not wrap again
    delete (window as unknown as { __e2e?: RecorderLog }).__e2e;
    installRecorder();
    console.error('boom', new Error('bad'));
    window.dispatchEvent(new ErrorEvent('error', { message: 'thrown' }));
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown };
    rejection.reason = 'nope';
    window.dispatchEvent(rejection);
    expect(log().violations.map((v) => v.message)).toEqual([
      'console.error: boom bad',
      'uncaught error: thrown',
      'unhandled rejection: nope',
    ]);
  });

  test('logs announcer and poll-vote-status texts, and removed feed items', async () => {
    const { feed, root } = await readyApp();
    const announcer = el('announcer');
    const status = el('poll-vote-status');
    root.append(announcer, status);
    await flush();
    announcer.textContent = 'Goal for Ironvale Foxes.';
    status.textContent = 'Vote sent';
    await flush();
    status.textContent = 'Voted';
    await flush();
    const item = el('feed-item--evt-0001');
    const wrapper = document.createElement('ol');
    wrapper.append(item);
    feed.append(wrapper);
    await flush();
    wrapper.remove();
    await flush();
    expect(log().announcements.map((a) => a.text)).toEqual(['Goal for Ironvale Foxes.']);
    expect(log().voteStatuses.map((v) => v.text)).toEqual(['', 'Vote sent', 'Voted']);
    expect(log().feedRemovals.map((r) => r.id)).toEqual(['feed-item--evt-0001']);
  });

  test('violations are bounded', async () => {
    const { root } = await readyApp();
    root.append(el('ad-overlay'), el('poll-panel'));
    for (let i = 0; i < 150; i += 1) {
      root.append(document.createElement('span'));
      await flush();
    }
    expect(log().violations).toHaveLength(100);
  });

  test('formatViolations lists code, time, message and DOM', () => {
    expect(
      formatViolations([
        { code: 'I2', at: 12, message: 'focus is lost', dom: 'focus=body ids=[]' },
      ]),
    ).toBe('I2 at 12 ms: focus is lost\n    DOM: focus=body ids=[]');
  });
});
