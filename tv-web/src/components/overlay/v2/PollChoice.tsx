/**
 * One row of the poll card: a vote button while the poll is open, a result
 * row once it closed. Memoised on the row's own fields.
 */
import { memo } from 'react';
import { votesWord } from './copy';
import type { PollRow } from './use-poll-rows';

function Count({ row }: { row: PollRow }) {
  return (
    <span className="poll-count" data-testid={`poll-count--${row.optionId}`}>
      {row.count}
    </span>
  );
}

function Bar({ percent }: { percent: number }) {
  return (
    <span className="poll-bar" aria-hidden="true">
      <span className="poll-bar-fill" style={{ width: `${percent}%` }} />
    </span>
  );
}

interface ChoiceProps {
  row: PollRow;
  /** Open: a button that votes. Closed: a result row that cannot be selected. */
  selectable: boolean;
  onActivate: (focusId: string) => void;
}

function Choice({ row, selectable, onActivate }: ChoiceProps) {
  if (!selectable) {
    return (
      <div className="poll-option poll-result" data-testid={`poll-option--${row.optionId}`}>
        <span className="poll-label">{row.label}</span>
        <Count row={row} />
        <Bar percent={row.percent} />
      </div>
    );
  }
  return (
    <button
      type="button"
      className={row.chosen ? 'poll-option poll-option-chosen' : 'poll-option'}
      data-testid={`poll-option--${row.optionId}`}
      data-focus-id={row.focusId}
      aria-pressed={row.chosen}
      onClick={() => onActivate(row.focusId)}
    >
      {/* Name from content: the visible "<label> <count>" plus a hidden "votes" (WCAG 2.5.3). */}
      <span className="poll-label">{row.label}</span> <Count row={row} />
      <span className="visually-hidden">{votesWord(row.count)}</span>
      <Bar percent={row.percent} />
    </button>
  );
}

const sameRow = (a: PollRow, b: PollRow) =>
  a.optionId === b.optionId &&
  a.focusId === b.focusId &&
  a.label === b.label &&
  a.count === b.count &&
  a.percent === b.percent &&
  a.chosen === b.chosen;

export const PollChoice = memo(
  Choice,
  (a, b) => a.selectable === b.selectable && a.onActivate === b.onActivate && sameRow(a.row, b.row),
);
