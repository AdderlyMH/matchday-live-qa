import type { MatchView } from '../app/view-model';

export function ScoreBar({ match }: { match: MatchView | null }) {
  return (
    <section className="score-bar" data-testid="score-bar" aria-label="Score">
      <span className="team team-home">{match?.homeName ?? 'Home'}</span>
      <span className="score">
        <span data-testid="score-home">{match?.homeScore ?? 0}</span>
        <span aria-hidden="true">–</span>
        <span data-testid="score-away">{match?.awayScore ?? 0}</span>
      </span>
      <span className="team team-away">{match?.awayName ?? 'Away'}</span>
      <span className="clock">
        <span data-testid="match-clock">{match?.clock ?? '00:00'}</span>
        <span className="period" data-testid="match-period">
          {match?.period ?? 'Waiting for the match'}
        </span>
      </span>
    </section>
  );
}
