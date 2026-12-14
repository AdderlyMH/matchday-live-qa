/**
 * D-pad focus as pure functions (risk R-11). The screen is a row of focus
 * groups, left to right; each group is a vertical list of focusable ids (the
 * shared element ids). Up and Down move within a group, Left and Right between
 * groups, Enter activates, Back never leaves the page.
 *
 * Focus is never lost: when the focused element disappears, focus moves to
 * the nearest element left in its group, then to feed-list.
 */
export type FocusKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Enter' | 'Back';

export interface FocusGroup {
  id: string;
  items: readonly string[];
  /** When this group shows new items (none of them shown before), focus moves to its first item. */
  claimsFocus?: boolean;
}

export interface FocusLayout {
  groups: readonly FocusGroup[];
}

export type FocusAction = { type: 'none' } | { type: 'activate'; id: string } | { type: 'back' };

export interface FocusResult {
  focus: string;
  action: FocusAction;
}

/** Where focus goes when nothing better is left. Always on screen. */
export const FALLBACK_FOCUS = 'feed-list';

const KEYS: Record<string, FocusKey> = {
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Enter: 'Enter',
  Escape: 'Back',
  Backspace: 'Back',
  // The Back key of some TV remotes and browsers.
  GoBack: 'Back',
  BrowserBack: 'Back',
};

/** Maps a KeyboardEvent.key to a D-pad key, or null for keys the app does not use. */
export function toFocusKey(key: string): FocusKey | null {
  return KEYS[key] ?? null;
}

function locate(layout: FocusLayout, id: string): { group: number; index: number } | null {
  for (let group = 0; group < layout.groups.length; group += 1) {
    const index = layout.groups[group]!.items.indexOf(id);
    if (index >= 0) return { group, index };
  }
  return null;
}

function contains(layout: FocusLayout, id: string): boolean {
  return locate(layout, id) !== null;
}

/** feed-list if it is on screen, else the first focusable, else feed-list anyway. */
function fallback(layout: FocusLayout): string {
  if (contains(layout, FALLBACK_FOCUS)) return FALLBACK_FOCUS;
  return layout.groups.find((g) => g.items.length > 0)?.items[0] ?? FALLBACK_FOCUS;
}

const NONE: FocusAction = { type: 'none' };

export function moveFocus(layout: FocusLayout, focus: string, key: FocusKey): FocusResult {
  if (key === 'Back') return { focus: fallback(layout), action: { type: 'back' } };
  const at = locate(layout, focus);
  if (!at) return { focus: fallback(layout), action: NONE };
  const items = layout.groups[at.group]!.items;

  switch (key) {
    case 'Enter':
      return { focus, action: { type: 'activate', id: focus } };
    case 'ArrowUp':
      return { focus: items[Math.max(0, at.index - 1)]!, action: NONE };
    case 'ArrowDown':
      return { focus: items[Math.min(items.length - 1, at.index + 1)]!, action: NONE };
    case 'ArrowLeft':
    case 'ArrowRight': {
      const step = key === 'ArrowLeft' ? -1 : 1;
      for (let g = at.group + step; g >= 0 && g < layout.groups.length; g += step) {
        const target = layout.groups[g]!.items;
        if (target.length > 0) {
          return { focus: target[Math.min(at.index, target.length - 1)]!, action: NONE };
        }
      }
      return { focus, action: NONE };
    }
  }
}

/** Where focus goes when the layout changes from `prev` to `next`. */
export function reconcileFocus(prev: FocusLayout, next: FocusLayout, focus: string): string {
  for (const group of next.groups) {
    if (!group.claimsFocus || group.items.length === 0) continue;
    const before = prev.groups.find((g) => g.id === group.id)?.items ?? [];
    if (!group.items.some((id) => before.includes(id))) return group.items[0]!;
  }

  if (contains(next, focus)) return focus;

  const was = locate(prev, focus);
  if (was) {
    const groupId = prev.groups[was.group]!.id;
    const same = next.groups.find((g) => g.id === groupId);
    if (same && same.items.length > 0) {
      return same.items[Math.min(was.index, same.items.length - 1)]!;
    }
  }
  return fallback(next);
}
