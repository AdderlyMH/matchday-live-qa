import type { MatchView } from '../app/view-model';

/** The video area. There is no real video: an invented pitch drawn in CSS. */
export function Player({ stateText, match }: { stateText: string; match: MatchView | null }) {
  const title = match ? `${match.homeName} v ${match.awayName}` : 'Matchday Live';
  return (
    <section className="player" data-testid="player-surface" aria-label={`Match video: ${title}`}>
      <div className="pitch" aria-hidden="true">
        <div className="pitch-line pitch-half" />
        <div className="pitch-line pitch-circle" />
      </div>
      <p className="player-status">
        Player: <span data-testid="player-state">{stateText}</span>
      </p>
    </section>
  );
}
