import { formatCountdown, ServerClock, timeLeftMs } from '../../src/logic/server-clock';

function setup() {
  let mono = 1_000_000; // the device's monotonic clock: any origin
  const clock = new ServerClock(() => mono);
  return {
    clock,
    tick: (ms: number) => {
      mono += ms;
    },
  };
}

describe('server-clock', () => {
  test('knows no time before the first sample', () => {
    expect(setup().clock.now()).toBeNull();
  });

  test('R-05: manual mode is frozen at the last server time, whatever the device clock does', () => {
    const { clock, tick } = setup();
    clock.sync(12_000, 'manual');
    tick(60_000);
    expect(clock.now()).toBe(12_000);
    expect(clock.mode).toBe('manual');
  });

  test('R-05: realtime mode adds the monotonic time elapsed since the last sample', () => {
    const { clock, tick } = setup();
    clock.sync(12_000, 'realtime');
    tick(1500);
    expect(clock.now()).toBe(13_500);
    clock.sync(14_000); // a new sample keeps the mode and rebases
    tick(250);
    expect(clock.now()).toBe(14_250);
  });

  test('R-05: the device wall clock is never read (Date.now skewed by 5 minutes changes nothing)', () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2030, 0, 1) + 5 * 60_000);
    const { clock, tick } = setup();
    clock.sync(1000, 'realtime');
    tick(10);
    expect(clock.now()).toBe(1010);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('observe (an event time) only moves forward; sync (a server sample) may go back for a new run', () => {
    const { clock } = setup();
    clock.observe(5000);
    expect(clock.now()).toBe(5000);
    clock.observe(4000);
    expect(clock.now()).toBe(5000);
    clock.sync(0);
    expect(clock.now()).toBe(0);
  });

  test('timeLeftMs counts to closes_at by the server clock and never goes below 0', () => {
    expect(timeLeftMs(30_000, 2_000)).toBe(28_000);
    expect(timeLeftMs(30_000, 31_000)).toBe(0);
    expect(timeLeftMs(null, 2_000)).toBeNull();
    expect(timeLeftMs(30_000, null)).toBeNull();
  });

  test.each([
    [30_000, '0:30'],
    [29_001, '0:30'],
    [29_000, '0:29'],
    [1, '0:01'],
    [0, '0:00'],
    [95_000, '1:35'],
    [null, '--:--'],
  ])('formatCountdown(%p) is %s (whole seconds, rounded up)', (ms, text) => {
    expect(formatCountdown(ms)).toBe(text);
  });
});
