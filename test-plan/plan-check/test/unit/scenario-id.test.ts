import { extractScenarioId, variantOf } from '../../src/scenario-id';

describe('extractScenarioId (FORMAT.md rule)', () => {
  test.each([
    ['tv-web title', 'VOTE-003: poll opens exactly as the ad break ends', 'VOTE-003'],
    ['tv-web title with [a]', 'VOTE-003: poll opens exactly as the ad break ends [a]', 'VOTE-003'],
    ['android method', 'VOTE_003_pollOpensExactlyAsAdBreakEnds', 'VOTE-003'],
    ['android method with __b', 'VOTE_003_pollOpensExactlyAsAdBreakEnds__b', 'VOTE-003'],
    ['ios method', 'test_VOTE_003_pollOpensExactlyAsAdBreakEnds', 'VOTE-003'],
    ['two-letter prefix', 'AB-123 something', 'AB-123'],
    ['six-letter prefix', 'FOCUSX_001_moves', 'FOCUSX-001'],
    ['digits in a prefix-like word are not a prefix', 'A11Y-001: no violations', null],
    ['id after punctuation', '(SYNC-002) reconnect', 'SYNC-002'],
    ['the FIRST match wins', 'SYNC-001 then VOTE-002', 'SYNC-001'],
  ])('%s: %p -> %p', (_case, name, expected) => {
    expect(extractScenarioId(name)).toBe(expected);
  });

  test.each([
    ['preceded by a letter (iOS without the underscore)', 'testVOTE_003_pollOpens'],
    ['preceded by a lower-case letter', 'aVOTE-003'],
    ['preceded by a digit', '9VOTE-003'],
    ['one capital only (a risk id)', 'R-04: duplicates are dropped'],
    ['seven capitals', 'ABCDEFG-001'],
    ['two digits', 'VOTE-03 typo'],
    ['lower case', 'vote-003 in lower case'],
    ['no separator', 'VOTE003'],
  ])('no id: %s (%p)', (_case, name) => {
    expect(extractScenarioId(name)).toBeNull();
  });
});

describe('variantOf (order: both suffixes)', () => {
  test.each([
    ['tv-web', 'VOTE-003: poll opens [a]', 'a'],
    ['tv-web', 'VOTE-003: poll opens [b]', 'b'],
    ['tv-web', 'VOTE-003: poll opens', null],
    ['tv-web', 'VOTE-003: poll opens __a', null],
    ['tv-web', 'VOTE-003: [a] poll opens', null],
    ['android', 'VOTE_003_pollOpens__a', 'a'],
    ['android', 'VOTE_003_pollOpens__b', 'b'],
    ['android', 'VOTE_003_pollOpens [a]', null],
    ['android', 'VOTE_003_pollOpens_a', null],
    ['ios', 'test_VOTE_003_pollOpens__b', 'b'],
    ['ios', 'test_VOTE_003_pollOpens', null],
  ] as const)('%s: %p is variant %p', (platform, name, expected) => {
    expect(variantOf(name, platform)).toBe(expected);
  });
});
