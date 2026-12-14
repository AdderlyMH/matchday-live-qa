import type { FeedItem } from '../logic/game-state';

/** The match feed, newest first. One focusable container (feed-list); items are keyed by event id. */
export function FeedList({ items }: { items: readonly FeedItem[] }) {
  return (
    <div
      className="feed-list"
      data-testid="feed-list"
      data-focus-id="feed-list"
      role="region"
      aria-label="Match events, newest first"
      tabIndex={0}
    >
      {items.length === 0 ? (
        <p className="feed-empty">No events yet</p>
      ) : (
        <ol className="feed-items">
          {items.map((item) => (
            <li
              key={item.id}
              className={`feed-item feed-item-${item.kind}`}
              data-testid={`feed-item--${item.id}`}
            >
              {item.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
