import type { ReactElement } from 'react';
import type { PollView } from '../../app/view-model';

/**
 * The player overlay's contract: ad-overlay, poll-panel and connection-banner.
 * Every implementation draws the same view with the same element ids, so the
 * phase 7 overlay rewrite runs side by side with this one behind a flag and
 * is compared state by state (migration parity, R-07).
 */
export interface OverlayProps {
  adVisible: boolean;
  poll: PollView | null;
  connectionDown: boolean;
  /** A pointer click on a focusable element: the same as focusing it and pressing OK. */
  onActivate: (focusId: string) => void;
}

export type OverlayComponent = (props: OverlayProps) => ReactElement;

/** The player's state, as the view has it. */
export type PlayerState = 'playing' | 'ad';
