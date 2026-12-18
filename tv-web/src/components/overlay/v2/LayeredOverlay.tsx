/**
 * Overlay v2 (phase 7, R-07): the rewrite of the player overlay, selected by
 * the overlay.v2 flag. Same contract as ClassicOverlay (OverlayProps, the
 * shared ids, texts, focus targets and accessibility names); different
 * insides: one layer element owns everything over the player, one decision
 * (topLayer) picks the ad cover or the poll card, rows are memoised
 * descriptors, and activation goes through a stable callback.
 *
 * The layer element (div.overlay-layer, display: contents: no box, no role)
 * is the one structural difference from v1 that parity allows (AD-002 in
 * test-plan/parity/allowed-differences.yaml).
 */
import type { OverlayProps } from '../types';
import { AdCover } from './AdCover';
import { ConnectionNotice } from './ConnectionNotice';
import { useTopLayer } from './layer';
import { PollCard } from './PollCard';
import { useStableCallback } from './use-stable-callback';

export function LayeredOverlay({ adVisible, poll, connectionDown, onActivate }: OverlayProps) {
  const layer = useTopLayer(adVisible, poll);
  const activate = useStableCallback(onActivate);
  return (
    <div className="overlay-layer">
      {connectionDown && <ConnectionNotice />}
      {layer.kind === 'ad' && <AdCover />}
      {layer.kind === 'poll' && <PollCard poll={layer.poll} onActivate={activate} />}
    </div>
  );
}
