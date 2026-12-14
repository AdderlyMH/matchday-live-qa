import { FALLBACK_FOCUS, moveFocus, reconcileFocus, toFocusKey } from '../../src/logic/focus-model';
import type { FocusLayout } from '../../src/logic/focus-model';

const OPTIONS = ['poll-option--option-a', 'poll-option--option-b', 'poll-option--option-c'];

const feedOnly: FocusLayout = { groups: [{ id: 'feed', items: ['feed-list'] }] };
const pollOpen: FocusLayout = {
  groups: [
    { id: 'poll', items: OPTIONS, claimsFocus: true },
    { id: 'feed', items: ['feed-list'] },
  ],
};
const pollResults: FocusLayout = {
  groups: [
    { id: 'poll', items: ['poll-dismiss'], claimsFocus: true },
    { id: 'feed', items: ['feed-list'] },
  ],
};

describe('focus-model: keys', () => {
  test.each([
    ['ArrowUp', 'ArrowUp'],
    ['ArrowDown', 'ArrowDown'],
    ['ArrowLeft', 'ArrowLeft'],
    ['ArrowRight', 'ArrowRight'],
    ['Enter', 'Enter'],
    ['Escape', 'Back'],
    ['Backspace', 'Back'],
    ['GoBack', 'Back'],
    ['a', null],
    ['Tab', null],
  ])('R-11: key %s maps to %p', (key, expected) => {
    expect(toFocusKey(key)).toBe(expected);
  });
});

describe('focus-model: moveFocus', () => {
  test('R-11: poll options are a vertical list: down and up move one, clamped at both ends', () => {
    expect(moveFocus(pollOpen, OPTIONS[0]!, 'ArrowDown').focus).toBe(OPTIONS[1]);
    expect(moveFocus(pollOpen, OPTIONS[2]!, 'ArrowDown').focus).toBe(OPTIONS[2]);
    expect(moveFocus(pollOpen, OPTIONS[1]!, 'ArrowUp').focus).toBe(OPTIONS[0]);
    expect(moveFocus(pollOpen, OPTIONS[0]!, 'ArrowUp').focus).toBe(OPTIONS[0]);
  });

  test('R-11: right moves from the poll to the feed; left comes back to the nearest option', () => {
    expect(moveFocus(pollOpen, OPTIONS[1]!, 'ArrowRight')).toEqual({
      focus: 'feed-list',
      action: { type: 'none' },
    });
    expect(moveFocus(pollOpen, 'feed-list', 'ArrowLeft').focus).toBe(OPTIONS[0]);
    expect(moveFocus(pollOpen, OPTIONS[0]!, 'ArrowLeft').focus).toBe(OPTIONS[0]);
    expect(moveFocus(pollOpen, 'feed-list', 'ArrowRight').focus).toBe('feed-list');
  });

  test('left and right skip empty groups', () => {
    const layout: FocusLayout = {
      groups: [
        { id: 'a', items: ['x'] },
        { id: 'empty', items: [] },
        { id: 'b', items: ['y'] },
      ],
    };
    expect(moveFocus(layout, 'x', 'ArrowRight').focus).toBe('y');
    expect(moveFocus(layout, 'y', 'ArrowLeft').focus).toBe('x');
  });

  test('Enter activates the focused element', () => {
    expect(moveFocus(pollOpen, OPTIONS[1]!, 'Enter')).toEqual({
      focus: OPTIONS[1],
      action: { type: 'activate', id: OPTIONS[1] },
    });
  });

  test('R-11: Back never navigates away: it moves focus to the feed and reports back', () => {
    expect(moveFocus(pollOpen, OPTIONS[2]!, 'Back')).toEqual({
      focus: 'feed-list',
      action: { type: 'back' },
    });
    expect(moveFocus(feedOnly, 'feed-list', 'Back')).toEqual({
      focus: 'feed-list',
      action: { type: 'back' },
    });
  });

  test('R-11: a key pressed while focus is on an element that no longer exists lands on the fallback', () => {
    expect(moveFocus(feedOnly, OPTIONS[0]!, 'ArrowDown')).toEqual({
      focus: FALLBACK_FOCUS,
      action: { type: 'none' },
    });
  });
});

describe('focus-model: reconcileFocus (layout changes)', () => {
  test('R-01, R-11: when the poll panel appears, focus moves to the first option', () => {
    expect(reconcileFocus(feedOnly, pollOpen, 'feed-list')).toBe(OPTIONS[0]);
  });

  test('R-11: an unchanged layout keeps focus where it is', () => {
    expect(reconcileFocus(pollOpen, pollOpen, OPTIONS[2]!)).toBe(OPTIONS[2]);
    expect(reconcileFocus(pollOpen, pollOpen, 'feed-list')).toBe('feed-list');
  });

  test('R-11: after the poll closes focus moves to poll-dismiss', () => {
    expect(reconcileFocus(pollOpen, pollResults, OPTIONS[1]!)).toBe('poll-dismiss');
    expect(reconcileFocus(pollOpen, pollResults, 'feed-list')).toBe('poll-dismiss');
  });

  test('R-06, R-11: when the panel disappears (kill switch, ad break), focus falls back to feed-list', () => {
    expect(reconcileFocus(pollOpen, feedOnly, OPTIONS[1]!)).toBe('feed-list');
    expect(reconcileFocus(pollResults, feedOnly, 'poll-dismiss')).toBe('feed-list');
  });

  test('R-11: when the focused item disappears but its group stays, focus goes to the nearest item', () => {
    const fewer: FocusLayout = {
      groups: [
        { id: 'poll', items: OPTIONS.slice(0, 2), claimsFocus: true },
        { id: 'feed', items: ['feed-list'] },
      ],
    };
    expect(reconcileFocus(pollOpen, fewer, OPTIONS[2]!)).toBe(OPTIONS[1]);
  });

  test('R-11: focus is never lost: with no feed-list it takes the first focusable, else the fallback id', () => {
    const other: FocusLayout = { groups: [{ id: 'menu', items: ['menu-a'] }] };
    expect(reconcileFocus(feedOnly, other, 'feed-list')).toBe('menu-a');
    expect(reconcileFocus(feedOnly, { groups: [] }, 'feed-list')).toBe(FALLBACK_FOCUS);
  });

  test('a claiming group that keeps the same items does not steal focus back', () => {
    expect(reconcileFocus(pollOpen, pollOpen, 'feed-list')).toBe('feed-list');
  });

  test('R-01: a panel that comes back after an ad break claims focus again', () => {
    const hidden = reconcileFocus(pollOpen, feedOnly, OPTIONS[1]!);
    expect(reconcileFocus(feedOnly, pollOpen, hidden)).toBe(OPTIONS[0]);
  });
});
