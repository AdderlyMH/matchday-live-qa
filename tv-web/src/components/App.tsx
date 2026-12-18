import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import type { AppStore } from '../app/app-store';
import { toFocusKey } from '../logic/focus-model';
import { Announcer } from './Announcer';
import { FeedList } from './FeedList';
import { playerStateText, PlayerOverlay } from './overlay';
import { Player } from './Player';
import { ScoreBar } from './ScoreBar';

/**
 * The TV screen. It only draws the store's view: every rule lives in plain
 * TypeScript (src/app, src/logic). Keys are handled in one place and passed
 * through the focus model; real DOM focus follows the model's focus id.
 */
export function App({ store }: { store: AppStore }) {
  const view = useSyncExternalStore(store.subscribe, store.getView);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = toFocusKey(event.key);
      if (!key) return;
      event.preventDefault(); // Back never leaves the page; Enter never double-fires a click.
      store.press(key);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store]);

  // After every commit, put real DOM focus where the focus model says (R-11).
  useLayoutEffect(() => {
    const target = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-id]')).find(
      (el) => el.dataset.focusId === view.focus,
    );
    if (target && document.activeElement !== target) target.focus();
  });

  return (
    <div className="app" data-testid="app-root" data-overlay-version={view.overlayVersion}>
      <header className="masthead">
        <h1 className="brand">
          Matchday <span className="brand-accent">Live</span>
        </h1>
        <ScoreBar match={view.match} />
      </header>
      <main className="stage" aria-labelledby="stage-heading">
        <h2 id="stage-heading" className="visually-hidden">
          Match
        </h2>
        <Player
          stateText={playerStateText(view.overlayVersion, view.playerState)}
          match={view.match}
        />
        <PlayerOverlay
          version={view.overlayVersion}
          adVisible={view.adVisible}
          poll={view.poll}
          connectionDown={view.connectionDown}
          onActivate={store.activate.bind(store)}
        />
        <Announcer text={view.announcement} />
      </main>
      <aside className="side" aria-labelledby="feed-heading">
        <h2 id="feed-heading" className="side-heading">
          Live feed
        </h2>
        <FeedList items={view.feed} />
      </aside>
    </div>
  );
}
