import { act, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { App } from '../../src/components/App';
import { createHarness } from './harness';
import type { Harness } from './harness';
import type { Snapshot } from '../../src/logic/messages';

/** What a test can see in one committed DOM state. */
export interface Frame {
  ad: boolean;
  poll: boolean;
  banner: boolean;
  /** match-period text ('' if absent). */
  period: string;
}

function currentFrame(): Frame {
  return {
    ad: document.querySelector('[data-testid="ad-overlay"]') !== null,
    poll: document.querySelector('[data-testid="poll-panel"]') !== null,
    banner: document.querySelector('[data-testid="connection-banner"]') !== null,
    period: document.querySelector('[data-testid="match-period"]')?.textContent ?? '',
  };
}

/**
 * Renders the app over a harness and records the DOM after EVERY React
 * commit (Profiler onRender runs once per commit, after the DOM is updated),
 * so a test can prove no intermediate state was ever on screen.
 */
export function renderApp(harness: Harness = createHarness()) {
  const frames: Frame[] = [];
  const result = render(
    <Profiler id="app" onRender={() => frames.push(currentFrame())}>
      <App store={harness.store} />
    </Profiler>,
  );
  return {
    ...result,
    harness,
    frames,
    async connect(first?: Snapshot) {
      await act(() => harness.connect(first));
    },
    /** Delivers live-sim messages in this order, then paints one frame. */
    live(...messages: unknown[]) {
      act(() => {
        harness.sendLive(...messages);
        harness.paint();
      });
    },
    /** Runs `fn` inside act (socket messages, scheduler steps, HTTP answers). */
    async step(fn: () => void | Promise<void>) {
      await act(async () => {
        await fn();
      });
    },
    focused(): string | null {
      return document.activeElement?.getAttribute('data-testid') ?? null;
    },
    byId: (id: string) => screen.getByTestId(id),
    maybe: (id: string) => screen.queryByTestId(id),
  };
}
