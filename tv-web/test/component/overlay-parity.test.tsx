/**
 * Migration parity in jsdom (R-07): each script plays the same show twice,
 * with overlay.v2 off and on, and records a parity trace step after every
 * action (the DOM contract through shared ids, the requests, the sockets).
 * The two traces are compared by test-plan/parity's comparer with the
 * committed allowed-differences.yaml: anything else that differs fails, with
 * the step and the field. The browser runs (npm run e2e, npm run parity) do
 * the same against the real stack; these catch a regression in seconds.
 */
import { fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TraceStep } from '@matchday/parity';
import { RequestTracer, sortRequests } from '../../e2e/harness/trace-requests';
import { contract, stepOf, traceOf, unexplained } from '../helpers/contract';
import { accepted } from '../helpers/fake-http';
import {
  AD_BREAK_END,
  event,
  msg,
  POLL_CLOSE,
  POLL_OPEN,
  snapshot,
  voteMsg,
} from '../helpers/fixtures';
import { settle } from '../helpers/harness';
import type { Snapshot } from '../../src/logic/messages';
import { renderApp } from '../helpers/render';

type App = ReturnType<typeof renderApp>;
interface Step {
  label: string;
  run: (app: App) => Promise<void> | void;
}

const keys = () => userEvent.setup({ delay: null });
const key = (name: string): Step => ({
  label: `press ${name}`,
  run: async () => {
    await keys().keyboard(`{${name}}`);
  },
});
const live = (label: string, ...messages: unknown[]): Step => ({
  label,
  run: (app) => app.live(...messages),
});
const answer = (status: number, body: unknown): Step => ({
  label: `vote answered ${status}`,
  run: (app) =>
    app.step(async () => {
      app.harness.http.lastVote().respond(status, body);
      await settle();
    }),
});

const OPEN: Step[] = [
  live('ad_break_end, poll_open', msg.event(AD_BREAK_END), msg.event(POLL_OPEN)),
];

/** Plays `steps` with overlay.v2 set to `v2` and returns its trace. */
async function play(v2: boolean, steps: Step[], first: Snapshot = snapshot()) {
  const app = renderApp();
  const tracer = new RequestTracer();
  let requestsSeen = 0;
  let socketsSeen = 0;
  const sockets = () =>
    [...app.harness.live.sockets, ...app.harness.vote.sockets].map((s) => s.url);
  const collect = (index: number, label: string): TraceStep => {
    const requests = app.harness.http.requests.slice(requestsSeen);
    requestsSeen = app.harness.http.requests.length;
    const opened = sockets().slice(socketsSeen);
    socketsSeen = sockets().length;
    return stepOf(index, label, contract(), {
      requests: sortRequests(requests.flatMap((r) => tracer.request(r) ?? [])),
      connections: opened.flatMap((url) => tracer.connection(url, first.run) ?? []),
    });
  };
  await app.connect({ ...first, flags: { ...first.flags, 'overlay.v2': v2 } });
  const trace: TraceStep[] = [collect(0, 'launch')];
  for (const [i, step] of steps.entries()) {
    await step.run(app);
    trace.push(collect(i + 1, step.label));
  }
  app.harness.store.stop();
  app.unmount();
  return traceOf(v2 ? 'v2' : 'v1', trace);
}

async function expectParity(steps: Step[], first?: Snapshot) {
  const v1 = await play(false, steps, first);
  const v2 = await play(true, steps, first);
  expect(v2.steps.map((s) => s.overlayVersion)).toEqual(v2.steps.map(() => '2'));
  expect(v1.steps.map((s) => s.overlayVersion)).toEqual(v1.steps.map(() => '1'));
  expect(unexplained(v1, v2)).toEqual([]);
  return { v1, v2 };
}

describe('overlay v1 and v2 draw the same contract, step by step (R-07)', () => {
  test('vote-003 shape: ad break, poll opens, D-pad vote, tally, close, results, dismiss', async () => {
    const { v1 } = await expectParity([
      ...OPEN,
      key('ArrowDown'),
      key('Enter'),
      answer(201, accepted('poll-1', 'option-b')),
      {
        label: 'tally',
        run: (app) =>
          app.step(() =>
            app.harness.voteSocket().send(voteMsg.tally('poll-1', { 'option-b': 1 }, 1)),
          ),
      },
      live('poll_close', msg.event(POLL_CLOSE)),
      key('Enter'),
    ]);
    // The script really went through every state the overlay draws.
    const seen = new Set(v1.steps.flatMap((s) => s.order));
    for (const id of [
      'ad-overlay',
      'poll-panel',
      'poll-countdown',
      'poll-results-label',
      'poll-dismiss',
      'poll-count--option-b',
    ]) {
      expect(seen).toContain(id);
    }
    expect(v1.steps[3]!.requests).toHaveLength(1);
  });

  test('vote-005 shape: the poll opens behind the ad, then the ad ends', async () => {
    await expectParity([
      live('poll_open', msg.event(event(1, 'poll_open', { poll_id: 'poll-1' }))),
      live('ad_break_end', msg.event(event(2, 'ad_break_end'))),
    ]);
  });

  test('focus-001 shape: Up, Down, Left, Right and Back', async () => {
    await expectParity([
      ...OPEN,
      key('ArrowDown'),
      key('ArrowDown'),
      key('ArrowUp'),
      key('ArrowRight'),
      key('ArrowLeft'),
      key('Backspace'),
      key('Escape'),
    ]);
  });

  test('flag-001 shape: the polls kill switch hides the poll and OK sends nothing', async () => {
    await expectParity([
      ...OPEN,
      live(
        'flag_change polls.enabled off',
        msg.event(event(3, 'flag_change', { name: 'polls.enabled', enabled: false })),
      ),
      key('Enter'),
      live('poll_close', msg.event(event(4, 'poll_close', { poll_id: 'poll-1' }, 30000))),
    ]);
  });

  test.each([
    ['already voted', 409, { error: 'already_voted', option_id: 'option-c' }],
    ['poll closed', 409, { error: 'poll_closed' }],
    ['refused', 400, { error: 'bad_request' }],
  ])('vote answers: %s', async (_case, status, body) => {
    await expectParity([...OPEN, key('Enter'), answer(status, body)]);
  });

  test('pointer clicks on an option and on Close', async () => {
    await expectParity([
      ...OPEN,
      {
        label: 'click option-c',
        run: (app) => {
          fireEvent.click(app.byId('poll-option--option-c'));
        },
      },
      live('poll_close', msg.event(POLL_CLOSE)),
      {
        label: 'click poll-dismiss',
        run: (app) => {
          fireEvent.click(app.byId('poll-dismiss'));
        },
      },
    ]);
  });

  test('sync-002 shape: the connection drops (banner), the member reconnects and resumes', async () => {
    await expectParity([
      { label: 'drop', run: (app) => app.step(() => app.harness.liveSocket().drop(1006)) },
      {
        label: 'reconnect',
        run: (app) =>
          app.step(async () => {
            app.harness.scheduler.advance(250);
            await app.harness.live.whenCount(2);
            app.harness.sendLive(msg.resumed(0));
            app.harness.paint();
          }),
      },
      live('ad_break_end', msg.event(AD_BREAK_END)),
    ]);
  });

  test('sync-001 shape: a late joiner with an open poll and a count', async () => {
    await expectParity(
      [
        {
          label: 'tally',
          run: (app) =>
            app.step(() =>
              app.harness.voteSocket().send(voteMsg.tally('poll-1', { 'option-a': 3 }, 3)),
            ),
        },
      ],
      snapshot({
        last_seq: 2,
        ad_break: { active: false, started_at_ms: null },
        poll: {
          id: 'poll-1',
          question: 'Who will score next?',
          options: [
            { id: 'option-a', label: 'Lumen Bay Lanterns' },
            { id: 'option-b', label: 'Ironvale Foxes' },
            { id: 'option-c', label: 'No more goals' },
          ],
          state: 'open',
          opened_at_ms: 0,
          closes_at_ms: 30000,
        },
      }),
    );
  });

  test('the comparer catches a difference here too (a trace pair that differs is not parity)', async () => {
    const v1 = await play(false, OPEN);
    const v2 = await play(true, OPEN);
    v2.steps[1]!.elements['player-state']!.text = 'ad';
    expect(unexplained(v1, v2)).toEqual([
      'COMPONENT step 1 (ad_break_end, poll_open): elements["player-state"].text: v1 "playing" | v2 "ad"',
    ]);
  });
});
