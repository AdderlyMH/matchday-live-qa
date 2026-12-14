import type { PollView } from '../../app/view-model';
import { DISMISS_FOCUS_ID, optionFocusId } from '../../app/view-model';
import type { OverlayProps } from './types';

/** The first overlay implementation: ad break cover, poll panel, connection banner. */
export function ClassicOverlay({ adVisible, poll, connectionDown, onActivate }: OverlayProps) {
  return (
    <>
      {connectionDown && (
        <div className="connection-banner" data-testid="connection-banner" role="status">
          Reconnecting...
        </div>
      )}
      {adVisible && (
        <section className="ad-overlay" data-testid="ad-overlay" aria-label="Ad break">
          <p className="ad-title">Ad break</p>
          <p className="ad-text">The match continues after the break.</p>
        </section>
      )}
      {poll && <PollPanel poll={poll} onActivate={onActivate} />}
    </>
  );
}

function PollPanel({ poll, onActivate }: { poll: PollView; onActivate: (id: string) => void }) {
  const results = poll.phase === 'results';
  return (
    <section
      className={`poll-panel poll-${poll.phase}`}
      data-testid="poll-panel"
      role="group"
      aria-labelledby="poll-question"
    >
      <h3 className="poll-question" id="poll-question" data-testid="poll-question">
        {poll.question}
      </h3>
      <p className="poll-meta">
        {results ? (
          <span data-testid="poll-results-label">Results</span>
        ) : (
          <>
            Time left: <span data-testid="poll-countdown">{poll.countdown}</span>
          </>
        )}
      </p>
      <ul className="poll-options">
        {poll.options.map((option) => {
          const count = (
            <span className="poll-count" data-testid={`poll-count--${option.id}`}>
              {option.count}
            </span>
          );
          const bar = (
            <span className="poll-bar" aria-hidden="true">
              <span className="poll-bar-fill" style={{ width: `${option.percent}%` }} />
            </span>
          );
          return (
            <li key={option.id}>
              {results ? (
                <div className="poll-option poll-result" data-testid={`poll-option--${option.id}`}>
                  <span className="poll-label">{option.label}</span>
                  {count}
                  {bar}
                </div>
              ) : (
                <button
                  type="button"
                  className={`poll-option${option.chosen ? ' poll-option-chosen' : ''}`}
                  data-testid={`poll-option--${option.id}`}
                  data-focus-id={optionFocusId(option.id)}
                  aria-pressed={option.chosen}
                  onClick={() => onActivate(optionFocusId(option.id))}
                >
                  {/* The name comes from the content, so it contains the visible text
                      ("Ironvale Foxes 0" -> "Ironvale Foxes 0 votes"; WCAG 2.5.3, AXE-001). */}
                  <span className="poll-label">{option.label}</span> {count}
                  <span className="visually-hidden">{option.count === 1 ? ' vote' : ' votes'}</span>
                  {bar}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="poll-status" data-testid="poll-vote-status">
        {poll.voteStatus}
      </p>
      {results && (
        <button
          type="button"
          className="poll-dismiss"
          data-testid="poll-dismiss"
          data-focus-id={DISMISS_FOCUS_ID}
          aria-label="Close poll results"
          onClick={() => onActivate(DISMISS_FOCUS_ID)}
        >
          Close
        </button>
      )}
    </section>
  );
}
