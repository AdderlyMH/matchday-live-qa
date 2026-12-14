import { ClassicOverlay } from './ClassicOverlay';
import type { OverlayComponent } from './types';

export type { OverlayComponent, OverlayProps } from './types';

/**
 * Picks the overlay implementation. There is one today; phase 7 adds the
 * rewrite here behind a flag, and parity tests run both.
 */
export function selectOverlay(): OverlayComponent {
  return ClassicOverlay;
}
