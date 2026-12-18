import type { OverlayVersion } from '../../app/flags';
import type { PlayerState } from './types';
import { PLAYER_STATE_TEXT } from './v2';

export { PlayerOverlay } from './PlayerOverlay';
export type { OverlayComponent, OverlayProps, PlayerState } from './types';

/**
 * player-state's text. The ad break's presentation belongs to the overlay, so
 * each version says it: v1 shows the state as it is, v2 from its text table.
 * Both must read "playing" and "ad" (element-ids.md).
 */
export function playerStateText(version: OverlayVersion, state: PlayerState): string {
  return version === 2 ? PLAYER_STATE_TEXT[state] : state;
}
