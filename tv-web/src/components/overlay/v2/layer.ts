/**
 * Which layer covers the player. v1 draws the ad cover and the poll panel
 * from two independent conditions and relies on the view never setting both;
 * v2 decides once, so the two can never be up together (R-01) by
 * construction: the ad cover wins.
 */
import { useMemo } from 'react';
import type { PollView } from '../../../app/view-model';

export type Layer = { kind: 'none' } | { kind: 'ad' } | { kind: 'poll'; poll: PollView };

const NONE: Layer = { kind: 'none' };
const AD: Layer = { kind: 'ad' };

export function topLayer(adVisible: boolean, poll: PollView | null): Layer {
  if (adVisible) return AD;
  if (poll) return { kind: 'poll', poll };
  return NONE;
}

export function useTopLayer(adVisible: boolean, poll: PollView | null): Layer {
  return useMemo(() => topLayer(adVisible, poll), [adVisible, poll]);
}
