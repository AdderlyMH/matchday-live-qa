/**
 * Every text overlay v2 shows or gives to assistive technology, in one
 * table. They are the shared contract's texts (test-plan/element-ids.md):
 * a change here is a visible change, and the parity runs fail on it unless
 * it is listed in test-plan/parity/allowed-differences.yaml.
 */
import type { PlayerState } from '../types';

export const COPY = {
  reconnecting: 'Reconnecting...',
  adRegionLabel: 'Ad break',
  adTitle: 'Ad break',
  adText: 'The match continues after the break.',
  timeLeft: 'Time left: ',
  results: 'Results',
  close: 'Close',
  closeLabel: 'Close poll results',
} as const;

/** The hidden word after a count, so an option's name reads "<label> <n> votes" (WCAG 2.5.3). */
export function votesWord(count: number): string {
  return count === 1 ? ' vote' : ' votes';
}

/** player-state's text for each player state. */
export const PLAYER_STATE_TEXT: Readonly<Record<PlayerState, string>> = {
  playing: 'playing',
  ad: 'ad',
};
