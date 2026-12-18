/**
 * Feature flags tv-web reads, from the store's current flags (the live-sim
 * snapshot, then every flag_change). Read on every view, never cached at
 * startup, so a kill switch works mid-show without a reload (R-06).
 */

/** Selects the rewritten player overlay (phase 7, R-07). */
export const OVERLAY_V2_FLAG = 'overlay.v2';

export type OverlayVersion = 1 | 2;

/**
 * v2 only when overlay.v2 is exactly true. Missing, false, or a value that is
 * not a boolean (the snapshot parser drops those) means v1: v1 is the
 * default and the kill switch.
 */
export function overlayVersion(flags: Readonly<Record<string, boolean>>): OverlayVersion {
  return Object.hasOwn(flags, OVERLAY_V2_FLAG) && flags[OVERLAY_V2_FLAG] === true ? 2 : 1;
}
