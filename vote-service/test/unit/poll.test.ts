import { Poll, PollRegistry } from '../../src/domain/poll';

const info = {
  id: 'poll-1',
  question: 'Who will score next?',
  options: [
    { id: 'option-a', label: 'Lumen Bay Lanterns' },
    { id: 'option-b', label: 'Ironvale Foxes' },
  ],
};

describe('Poll state machine', () => {
  test('starts not_open', () => {
    expect(new Poll(info).state).toBe('not_open');
  });

  test('not_open -> open -> closed', () => {
    const poll = new Poll(info);
    expect(poll.open()).toBe(true);
    expect(poll.state).toBe('open');
    expect(poll.close()).toBe(true);
    expect(poll.state).toBe('closed');
  });

  test('R-04: a duplicate poll_open on an open poll changes nothing', () => {
    const poll = new Poll(info);
    poll.open();
    expect(poll.open()).toBe(false);
    expect(poll.state).toBe('open');
  });

  test('R-04: a closed poll is never reopened', () => {
    const poll = new Poll(info);
    poll.open();
    poll.close();
    expect(poll.open()).toBe(false);
    expect(poll.close()).toBe(false);
    expect(poll.state).toBe('closed');
  });

  test('R-02: a poll first seen as closed (from a snapshot) can close without opening', () => {
    const poll = new Poll(info);
    expect(poll.close()).toBe(true);
    expect(poll.state).toBe('closed');
  });

  test('knows its options', () => {
    const poll = new Poll(info);
    expect(poll.hasOption('option-b')).toBe(true);
    expect(poll.hasOption('option-z')).toBe(false);
    expect(poll.optionIds()).toEqual(['option-a', 'option-b']);
  });
});

describe('PollRegistry', () => {
  test('ensure creates a not_open poll once and returns the same poll after', () => {
    const registry = new PollRegistry();
    const first = registry.ensure(info);
    first.open();
    const again = registry.ensure({ ...info, question: 'changed' });
    expect(again).toBe(first);
    expect(again.state).toBe('open');
    expect(again.info.question).toBe('Who will score next?');
  });

  test('get, all and clear', () => {
    const registry = new PollRegistry();
    registry.ensure(info);
    registry.ensure({ ...info, id: 'poll-2' });
    expect(registry.get('poll-1')?.id).toBe('poll-1');
    expect(registry.get('poll-9')).toBeUndefined();
    expect(registry.all().map((p) => p.id)).toEqual(['poll-1', 'poll-2']);
    registry.clear();
    expect(registry.all()).toEqual([]);
  });
});
