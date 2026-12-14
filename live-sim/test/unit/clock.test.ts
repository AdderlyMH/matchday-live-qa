import { ManualClock, RealtimeClock } from '../../src/clock/clock';

/** A wall clock the test moves by hand. */
function fakeWall(startMs = 1_000_000) {
  let now = startMs;
  return {
    source: () => now,
    move: (ms: number) => {
      now += ms;
    },
  };
}

describe('ManualClock', () => {
  test('starts at virtual 0, paused, in manual mode', () => {
    const clock = new ManualClock();
    expect(clock.mode).toBe('manual');
    expect(clock.now()).toBe(0);
    expect(clock.isRunning()).toBe(false);
  });

  test('moves only when advanced, whether running or paused', () => {
    const clock = new ManualClock();
    clock.advance(1500);
    expect(clock.now()).toBe(1500);
    clock.start();
    expect(clock.isRunning()).toBe(true);
    expect(clock.now()).toBe(1500);
    clock.advance(0);
    clock.advance(500);
    expect(clock.now()).toBe(2000);
    clock.pause();
    expect(clock.isRunning()).toBe(false);
  });

  test.each([-1, 1.5, Number.NaN])('rejects advance(%p)', (ms) => {
    expect(() => new ManualClock().advance(ms)).toThrow(RangeError);
  });

  test('reset goes back to 0 and pauses', () => {
    const clock = new ManualClock();
    clock.start();
    clock.advance(10);
    clock.reset();
    expect(clock.now()).toBe(0);
    expect(clock.isRunning()).toBe(false);
  });
});

describe('RealtimeClock (with a fake wall clock)', () => {
  test('does not move before start', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source);
    wall.move(5000);
    expect(clock.mode).toBe('realtime');
    expect(clock.now()).toBe(0);
    expect(clock.isRunning()).toBe(false);
  });

  test('follows the wall clock times the rate while running', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source, 30);
    clock.start();
    wall.move(1000);
    expect(clock.now()).toBe(30_000);
    wall.move(10);
    expect(clock.now()).toBe(30_300);
  });

  test('rounds partial virtual ms down so time never runs ahead', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source, 0.5);
    clock.start();
    wall.move(3);
    expect(clock.now()).toBe(1);
  });

  test('pause freezes time and start resumes from there', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source);
    clock.start();
    clock.start(); // a second start does not move the anchor
    wall.move(2000);
    clock.pause();
    clock.pause(); // a second pause is a no-op
    wall.move(60_000);
    expect(clock.now()).toBe(2000);
    clock.start();
    wall.move(500);
    expect(clock.now()).toBe(2500);
  });

  test('advance seeks forward at once, running or paused', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source);
    clock.advance(10_000);
    expect(clock.now()).toBe(10_000);
    clock.start();
    wall.move(100);
    clock.advance(900);
    expect(clock.now()).toBe(11_000);
  });

  test('never goes backwards if the wall clock does', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source);
    clock.start();
    wall.move(-5000);
    expect(clock.now()).toBe(0);
  });

  test('reset goes back to 0 and pauses', () => {
    const wall = fakeWall();
    const clock = new RealtimeClock(wall.source);
    clock.start();
    wall.move(100);
    clock.reset();
    wall.move(100);
    expect(clock.now()).toBe(0);
    expect(clock.isRunning()).toBe(false);
  });

  test.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN])('rejects rate %p', (rate) => {
    expect(() => new RealtimeClock(fakeWall().source, rate)).toThrow(RangeError);
  });

  test('rejects a negative advance', () => {
    expect(() => new RealtimeClock(fakeWall().source).advance(-1)).toThrow(RangeError);
  });
});
