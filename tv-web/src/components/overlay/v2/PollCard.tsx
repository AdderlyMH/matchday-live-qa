/** The poll: question, time left or "Results", the rows, the vote status and, after the close, Close. */
import type { PollView } from '../../../app/view-model';
import { DISMISS_FOCUS_ID } from '../../../app/view-model';
import { COPY } from './copy';
import { PollChoice } from './PollChoice';
import { usePollRows } from './use-poll-rows';

const QUESTION_ID = 'poll-question';

interface PollCardProps {
  poll: PollView;
  onActivate: (focusId: string) => void;
}

function Meta({ poll }: { poll: PollView }) {
  if (poll.phase === 'results') {
    return (
      <p className="poll-meta">
        <span data-testid="poll-results-label">{COPY.results}</span>
      </p>
    );
  }
  return (
    <p className="poll-meta">
      {COPY.timeLeft}
      <span data-testid="poll-countdown">{poll.countdown}</span>
    </p>
  );
}

export function PollCard({ poll, onActivate }: PollCardProps) {
  const rows = usePollRows(poll);
  const open = poll.phase === 'open';
  return (
    <section
      className={`poll-panel poll-${poll.phase}`}
      data-testid="poll-panel"
      role="group"
      aria-labelledby={QUESTION_ID}
    >
      <h3 className="poll-question" id={QUESTION_ID} data-testid="poll-question">
        {poll.question}
      </h3>
      <Meta poll={poll} />
      <ul className="poll-options">
        {rows.map((row) => (
          <li key={row.optionId}>
            <PollChoice row={row} selectable={open} onActivate={onActivate} />
          </li>
        ))}
      </ul>
      <p className="poll-status" data-testid="poll-vote-status">
        {poll.voteStatus}
      </p>
      {!open && (
        <button
          type="button"
          className="poll-dismiss"
          data-testid="poll-dismiss"
          data-focus-id={DISMISS_FOCUS_ID}
          aria-label={COPY.closeLabel}
          onClick={() => onActivate(DISMISS_FOCUS_ID)}
        >
          {COPY.close}
        </button>
      )}
    </section>
  );
}
