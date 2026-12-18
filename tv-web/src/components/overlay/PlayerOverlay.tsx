/**
 * Draws the overlay version the view asks for, on every render: the flag is
 * never cached (R-06), so a flag_change swaps v1 and v2 at the next frame.
 * The two are different components, so a swap re-creates the overlay's
 * elements; everything a member sees comes from the store's view, so nothing
 * is lost, and App puts DOM focus back on the element with the same focus id
 * in the same commit (R-11).
 */
import type { OverlayVersion } from '../../app/flags';
import { ClassicOverlay } from './ClassicOverlay';
import type { OverlayProps } from './types';
import { LayeredOverlay } from './v2';

export function PlayerOverlay({ version, ...props }: OverlayProps & { version: OverlayVersion }) {
  return version === 2 ? <LayeredOverlay {...props} /> : <ClassicOverlay {...props} />;
}
