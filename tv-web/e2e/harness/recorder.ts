/**
 * The in-page recorder, installed with page.evaluateOnNewDocument before the
 * app loads. At the end of every mutation batch (a MutationObserver callback,
 * so one committed DOM state) it records the invariants every test checks:
 *
 * - I1: ad-overlay and poll-panel are present in the same DOM state (R-01);
 * - I2: once the app has been ready, document.activeElement is the body (focus lost, R-11);
 * - I3: two elements share a data-testid feed-item--<id> (a duplicate feed item, R-04);
 * - I4: a console.error call, an uncaught error or an unhandled rejection in the page.
 *
 * It also logs what the tests read afterwards: the overlay/focus state after
 * each batch, every text the announcer and poll-vote-status showed, and every
 * feed item removed from the DOM.
 *
 * `installRecorder` is serialised into the page: it must stay self-contained
 * (no imports, no closures over module scope) and use only browser APIs.
 */

export interface RecorderViolation {
  code: 'I1' | 'I2' | 'I3' | 'I4';
  message: string;
  /** ms since the page started (performance.now). */
  at: number;
  dom: string;
}

export interface RecorderState {
  at: number;
  /** Animation frames since the page started: states with the same number were never painted apart. */
  frame: number;
  ad: boolean;
  poll: boolean;
  banner: boolean;
  focus: string | null;
}

export interface RecorderLog {
  /** The app has been ready once: app-root present and connection-banner absent. */
  ready: boolean;
  violations: RecorderViolation[];
  /** One entry each time ad / poll / banner / focus changed. */
  states: RecorderState[];
  /** Each new announcer text, in order. */
  announcements: { at: number; text: string }[];
  /** Each new poll-vote-status text, in order ('' included). */
  voteStatuses: { at: number; text: string }[];
  /** data-testid of every feed item removed from the DOM. */
  feedRemovals: { at: number; id: string }[];
  batches: number;
}

export function installRecorder(): void {
  const win = window as unknown as { __e2e?: RecorderLog };
  if (win.__e2e) return;
  const log: RecorderLog = {
    ready: false,
    violations: [],
    states: [],
    announcements: [],
    voteStatuses: [],
    feedRemovals: [],
    batches: 0,
  };
  win.__e2e = log;

  const now = () => Math.round(performance.now());
  // Counts animation frames, so a test can tell "the same frame" from "the next frame".
  let frame = 0;
  if (typeof requestAnimationFrame === 'function') {
    const tick = () => {
      frame += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
  const focusName = () => {
    const el = document.activeElement;
    if (!el) return null;
    return el.getAttribute('data-testid') ?? el.tagName.toLowerCase();
  };
  const summary = () => {
    const ids = Array.from(document.querySelectorAll('[data-testid]'), (el) =>
      el.getAttribute('data-testid'),
    );
    return `focus=${String(focusName())} ids=[${ids.join(',')}]`;
  };
  const violation = (code: RecorderViolation['code'], message: string) => {
    // Bounded: a violation that repeats on every batch must not flood the log.
    if (log.violations.length < 100)
      log.violations.push({ code, message, at: now(), dom: summary() });
  };
  let lastState = '';
  let lastAnnouncement: string | null = null;
  let lastVoteStatus: string | null = null;

  const check = () => {
    log.batches += 1;
    const state: RecorderState = {
      at: now(),
      frame,
      ad: byId('ad-overlay') !== null,
      poll: byId('poll-panel') !== null,
      banner: byId('connection-banner') !== null,
      focus: focusName(),
    };
    const key = `${state.ad}|${state.poll}|${state.banner}|${state.focus}`;
    if (key !== lastState) {
      log.states.push(state);
      lastState = key;
    }
    if (state.ad && state.poll) violation('I1', 'ad-overlay and poll-panel are both present');

    if (!log.ready && byId('app-root') !== null && !state.banner) log.ready = true;
    const active = document.activeElement;
    if (log.ready && (active === null || active === document.body)) {
      violation('I2', 'focus is lost: document.activeElement is the body');
    }

    const feedIds = Array.from(document.querySelectorAll('[data-testid^="feed-item--"]'), (el) =>
      el.getAttribute('data-testid'),
    );
    const seen = new Set<string | null>();
    for (const id of feedIds) {
      if (seen.has(id)) violation('I3', `two elements have data-testid ${String(id)}`);
      seen.add(id);
    }

    const announcer = byId('announcer');
    const announcement = announcer === null ? null : (announcer.textContent ?? '');
    if (announcement !== null && announcement !== lastAnnouncement) {
      if (announcement !== '') log.announcements.push({ at: now(), text: announcement });
      lastAnnouncement = announcement;
    }
    const status = byId('poll-vote-status');
    const statusText = status === null ? null : (status.textContent ?? '');
    if (statusText !== null && statusText !== lastVoteStatus) {
      log.voteStatuses.push({ at: now(), text: statusText });
    }
    lastVoteStatus = statusText;
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      record.removedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        const removed = [
          node,
          ...Array.from(node.querySelectorAll('[data-testid^="feed-item--"]')),
        ];
        for (const el of removed) {
          const id = el.getAttribute('data-testid');
          if (id?.startsWith('feed-item--')) log.feedRemovals.push({ at: now(), id });
        }
      });
    }
    check();
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });

  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    violation(
      'I4',
      `console.error: ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
    );
    originalError(...args);
  };
  window.addEventListener('error', (event) => violation('I4', `uncaught error: ${event.message}`));
  window.addEventListener('unhandledrejection', (event) =>
    violation('I4', `unhandled rejection: ${String(event.reason)}`),
  );
}

/** Formats violations for an assertion message. */
export function formatViolations(violations: readonly RecorderViolation[]): string {
  return violations
    .map((v) => `${v.code} at ${v.at} ms: ${v.message}\n    DOM: ${v.dom}`)
    .join('\n');
}

/** Where a reader stopped in the recorder log (the lengths of its lists then). */
export interface RecorderCursor {
  states: number;
  announcements: number;
  violations: number;
}

export const RECORDER_START: RecorderCursor = { states: 0, announcements: 0, violations: 0 };

/** What the recorder logged since `cursor` (the parity trace reads one slice per step). */
export interface RecorderSlice {
  /** Focus at the cursor (the last state before it), then every focus change after it. */
  focusPath: (string | null)[];
  announcements: string[];
  violations: RecorderViolation[];
  next: RecorderCursor;
}

export function sliceRecorderLog(log: RecorderLog, cursor: RecorderCursor): RecorderSlice {
  const before = log.states[cursor.states - 1];
  const focusPath: (string | null)[] = before ? [before.focus] : [];
  for (const state of log.states.slice(cursor.states)) {
    if (focusPath.length === 0 || focusPath[focusPath.length - 1] !== state.focus) {
      focusPath.push(state.focus);
    }
  }
  return {
    focusPath,
    announcements: log.announcements.slice(cursor.announcements).map((a) => a.text),
    violations: log.violations.slice(cursor.violations),
    next: {
      states: log.states.length,
      announcements: log.announcements.length,
      violations: log.violations.length,
    },
  };
}
