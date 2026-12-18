/**
 * Builders for before/after trace pairs: a small VOTE-003-like run (launch
 * on the ad break, the poll opens, a vote) as v1 traces it, and the same as a
 * correct v2 traces it (AD-001 and AD-002 only). Tests change one field of the
 * v2 copy to play a regression.
 */
import type { AllowedDifference } from '../../src/allowed';
import type { Trace, TraceElement, TraceStep } from '../../src/trace';

export const AD_001: AllowedDifference = {
  id: 'AD-001',
  platform: 'tv-web',
  field: 'overlayVersion',
  v1: '1',
  v2: '2',
  what: 'data-overlay-version on app-root',
  why: 'tells the runs apart',
  approved_by: 'portfolio author',
};

export const AD_002: AllowedDifference = {
  id: 'AD-002',
  platform: 'tv-web',
  field: 'elements.path',
  ids: ['ad-overlay', 'poll-panel'],
  v1: 'app-root/main',
  v2: 'app-root/main>div',
  what: 'v2 draws its parts inside one layer element',
  why: 'one root for the rewrite',
  approved_by: 'portfolio author',
};

export const ALLOWED = [AD_001, AD_002];

const el = (over: Partial<TraceElement> & { text: string }): TraceElement => ({
  tag: 'span',
  path: 'app-root/main',
  visible: true,
  attrs: {},
  ...over,
});

function step(index: number, label: string, over: Partial<TraceStep>): TraceStep {
  return {
    index,
    label,
    overlayVersion: '1',
    order: [],
    elements: {},
    focus: 'feed-list',
    focusPath: ['feed-list'],
    announcer: '',
    announced: [],
    invariants: { I1: 0, I2: 0, I3: 0, I4: 0 },
    requests: [],
    connections: [],
    ...over,
  };
}

const playerState = (text: string) => el({ tag: 'span', path: 'player-surface/p', text });

/** The v1 trace: three steps. */
export function v1Trace(): Trace {
  return {
    format: 1,
    platform: 'tv-web',
    scenario: 'VOTE-003',
    variant: 'a',
    overlay: 'v1',
    test: 'VOTE-003: Poll opens exactly as the ad break ends [a]',
    steps: [
      step(0, 'launch', {
        order: ['app-root', 'player-state', 'ad-overlay', 'feed-list'],
        elements: {
          'app-root': el({ tag: 'div', path: '/div', text: 'Matchday Live' }),
          'player-state': playerState('ad'),
          'ad-overlay': el({
            tag: 'section',
            text: 'Ad break The match continues after the break.',
            attrs: { 'aria-label': 'Ad break' },
          }),
          'feed-list': el({ tag: 'ol', path: 'app-root/aside', text: '' }),
        },
        requests: [{ method: 'GET', path: '/live-sim/polls', query: {}, headers: {}, body: null }],
        connections: [
          { path: '/live-sim/live', since: null, run: null },
          { path: '/vote/live', since: null, run: null },
        ],
      }),
      step(1, 'advance t+0ms: ad_break_end, poll_open', {
        order: ['app-root', 'player-state', 'poll-panel', 'poll-option--option-a', 'feed-list'],
        elements: {
          'app-root': el({ tag: 'div', path: '/div', text: 'Matchday Live' }),
          'player-state': playerState('playing'),
          'poll-panel': el({ tag: 'section', text: '', attrs: { role: 'group' } }),
          'poll-option--option-a': el({
            tag: 'button',
            path: 'poll-panel/ul>li',
            text: 'Lumen Bay Lanterns votes',
            attrs: { 'aria-pressed': 'false', type: 'button' },
          }),
          'feed-list': el({ tag: 'ol', path: 'app-root/aside', text: '' }),
        },
        focus: 'poll-option--option-a',
        focusPath: ['feed-list', 'poll-option--option-a'],
        announcer: 'Poll open: Who will score next?',
        announced: ['Poll open: Who will score next?'],
      }),
      step(2, 'press Enter', {
        order: ['app-root', 'player-state', 'poll-panel', 'poll-option--option-a', 'feed-list'],
        elements: {
          'app-root': el({ tag: 'div', path: '/div', text: 'Matchday Live' }),
          'player-state': playerState('playing'),
          'poll-panel': el({ tag: 'section', text: '', attrs: { role: 'group' } }),
          'poll-option--option-a': el({
            tag: 'button',
            path: 'poll-panel/ul>li',
            text: 'Lumen Bay Lanterns votes',
            attrs: { 'aria-pressed': 'true', type: 'button' },
          }),
          'feed-list': el({ tag: 'ol', path: 'app-root/aside', text: '' }),
        },
        focus: 'poll-option--option-a',
        focusPath: ['poll-option--option-a'],
        announcer: 'Poll open: Who will score next?',
        requests: [
          {
            method: 'POST',
            path: '/vote/polls/poll-1/votes',
            query: {},
            headers: { 'content-type': 'application/json', 'idempotency-key': '<key-1>' },
            body: { member_id: 'member-a', option_id: 'option-a' },
          },
        ],
      }),
    ],
  };
}

/** The same run as a correct v2 traces it: only AD-001 and AD-002 differ. */
export function v2Trace(): Trace {
  const t = structuredClone(v1Trace());
  t.overlay = 'v2';
  for (const s of t.steps) {
    s.overlayVersion = '2';
    for (const id of ['ad-overlay', 'poll-panel']) {
      const e = s.elements[id];
      if (e) e.path = 'app-root/main>div';
    }
  }
  return t;
}

/** A v2 trace changed by `mutate` (a regression to catch). */
export function v2With(mutate: (t: Trace) => void): Trace {
  const t = v2Trace();
  mutate(t);
  return t;
}
