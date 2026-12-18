import {
  FlagStore,
  InvalidFlagNameError,
  isValidFlagName,
  overrideFlags,
  setFlag,
  UnknownFlagError,
} from '../../src/flags/flag-store';

describe('flag names', () => {
  test.each(['polls.enabled', 'overlay.v2', 'kill_switch', 'a.b.c'])('%s is valid', (name) => {
    expect(isValidFlagName(name)).toBe(true);
  });

  test.each(['Polls.Enabled', 'polls..enabled', '.polls', 'polls.', '1polls', 'polls-enabled', ''])(
    '%j is not valid',
    (name) => {
      expect(isValidFlagName(name)).toBe(false);
    },
  );
});

describe('setFlag', () => {
  test('returns a new object and leaves the input unchanged', () => {
    const before = Object.freeze({ 'polls.enabled': true, 'overlay.v2': false });
    const after = setFlag(before, 'polls.enabled', false);
    expect(after).toEqual({ 'polls.enabled': false, 'overlay.v2': false });
    expect(before).toEqual({ 'polls.enabled': true, 'overlay.v2': false });
  });
});

describe('FlagStore', () => {
  const store = new FlagStore({ 'polls.enabled': true, 'overlay.v2': false });

  test('lists the declared flags in name order', () => {
    expect(store.names()).toEqual(['overlay.v2', 'polls.enabled']);
  });

  test('R-06: a declared kill switch can be changed', () => {
    expect(store.assertChangeable('polls.enabled')).toBe('polls.enabled');
  });

  test('R-06: an undeclared flag cannot be changed, so a typo fails loudly', () => {
    expect(() => store.assertChangeable('polls.enabeld')).toThrow(UnknownFlagError);
    expect(() => store.assertChangeable('polls.enabeld')).toThrow('unknown flag polls.enabeld');
  });

  test('a badly named flag is rejected before the lookup', () => {
    expect(() => store.assertChangeable('Polls')).toThrow(InvalidFlagNameError);
  });

  test('a scenario cannot declare a badly named flag', () => {
    expect(() => new FlagStore({ 'Bad Name': true })).toThrow(InvalidFlagNameError);
  });
});

describe('initial flag values given at load (R-07)', () => {
  const declared = Object.freeze({ 'polls.enabled': true, 'overlay.v2': false });

  test('replaces declared values and keeps the others, without mutating the input', () => {
    expect(overrideFlags(declared, { 'overlay.v2': true })).toEqual({
      'polls.enabled': true,
      'overlay.v2': true,
    });
    expect(declared).toEqual({ 'polls.enabled': true, 'overlay.v2': false });
  });

  test('no overrides gives the declared values', () => {
    expect(overrideFlags(declared, {})).toEqual(declared);
  });

  test('an undeclared flag fails loudly (a typo must not create a flag no client reads)', () => {
    expect(() => overrideFlags(declared, { 'overlay.v3': true })).toThrow(UnknownFlagError);
    expect(() => overrideFlags(declared, { toString: true })).toThrow(UnknownFlagError);
  });
});
