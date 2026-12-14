/**
 * Settings from the page URL query, with defaults:
 * - `member`: the signed-in member (default member-a);
 * - `live`: base path or URL of live-sim (default /live-sim, the dev proxy);
 * - `vote`: base path or URL of vote-service (default /vote, the dev proxy).
 * An invalid value falls back to its default.
 */
export interface Settings {
  member: string;
  live: string;
  vote: string;
}

export const DEFAULT_SETTINGS: Settings = { member: 'member-a', live: '/live-sim', vote: '/vote' };

/** The member id rule vote-service accepts: 1-64 letters, digits or . _ : - */
const MEMBER = /^[A-Za-z0-9._:-]{1,64}$/;
/** A same-origin path (not protocol-relative) or an http(s) URL. */
const BASE = /^(\/(?!\/)|https?:\/\/)/;

function base(value: string | null, fallback: string): string {
  if (value === null || !BASE.test(value)) return fallback;
  return value.replace(/\/+$/, '') || fallback;
}

export function readSettings(search: string): Settings {
  const query = new URLSearchParams(search);
  const member = query.get('member');
  return {
    member: member !== null && MEMBER.test(member) ? member : DEFAULT_SETTINGS.member,
    live: base(query.get('live'), DEFAULT_SETTINGS.live),
    vote: base(query.get('vote'), DEFAULT_SETTINGS.vote),
  };
}
