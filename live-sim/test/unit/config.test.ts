import path from 'node:path';
import { ConfigError, DEFAULT_SCENARIOS_DIR, readConfig } from '../../src/config';

describe('readConfig', () => {
  test('defaults: port 4000 on 127.0.0.1, manual clock, control API off', () => {
    expect(readConfig({})).toEqual({
      port: 4000,
      host: '127.0.0.1',
      control: false,
      clock: 'manual',
      rate: 1,
      scenario: 'full-match-demo',
      scenariosDir: DEFAULT_SCENARIOS_DIR,
    });
  });

  test('reads every variable', () => {
    expect(
      readConfig({
        LIVE_SIM_PORT: '4100',
        LIVE_SIM_HOST: '0.0.0.0',
        LIVE_SIM_CONTROL: '1',
        LIVE_SIM_CLOCK: 'realtime',
        LIVE_SIM_RATE: '30',
        LIVE_SIM_SCENARIO: 'vote-003-poll-on-ad-break-end',
        LIVE_SIM_SCENARIOS_DIR: 'some/dir',
      }),
    ).toEqual({
      port: 4100,
      host: '0.0.0.0',
      control: true,
      clock: 'realtime',
      rate: 30,
      scenario: 'vote-003-poll-on-ad-break-end',
      scenariosDir: path.resolve('some/dir'),
    });
  });

  test.each(['0', 'true', 'yes', ' 1'])(
    'the control API stays off unless LIVE_SIM_CONTROL is exactly 1 (got %j)',
    (value) => {
      expect(readConfig({ LIVE_SIM_CONTROL: value }).control).toBe(false);
    },
  );

  test('an empty variable counts as not set', () => {
    expect(readConfig({ LIVE_SIM_PORT: '', LIVE_SIM_CLOCK: '' }).port).toBe(4000);
  });

  test('the shipped scenarios folder is live-sim/scenarios', () => {
    expect(path.basename(DEFAULT_SCENARIOS_DIR)).toBe('scenarios');
  });

  test.each([
    ['LIVE_SIM_PORT', 'abc'],
    ['LIVE_SIM_PORT', '70000'],
    ['LIVE_SIM_CLOCK', 'fast'],
    ['LIVE_SIM_RATE', '0'],
    ['LIVE_SIM_SCENARIO', '../etc/passwd'],
  ])('rejects %s=%j and names the variable', (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(ConfigError);
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });
});
