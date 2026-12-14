import path from 'node:path';
import { ConfigError, readConfig } from '../../src/config';

describe('readConfig', () => {
  test('defaults: port 4100 on 127.0.0.1, live-sim on 127.0.0.1:4000, memory store, control off', () => {
    expect(readConfig({})).toEqual({
      port: 4100,
      host: '127.0.0.1',
      liveSimUrl: 'http://127.0.0.1:4000',
      control: false,
      store: 'memory',
      dataDir: undefined,
    });
  });

  test('reads every variable', () => {
    expect(
      readConfig({
        VOTE_PORT: '4200',
        VOTE_HOST: '0.0.0.0',
        LIVE_SIM_URL: 'http://live-sim:4000/',
        VOTE_CONTROL: '1',
        VOTE_STORE: 'file',
        VOTE_DATA_DIR: 'data',
      }),
    ).toEqual({
      port: 4200,
      host: '0.0.0.0',
      liveSimUrl: 'http://live-sim:4000',
      control: true,
      store: 'file',
      dataDir: path.resolve('data'),
    });
  });

  test.each(['0', 'true', 'yes'])(
    'the control API stays off unless VOTE_CONTROL is exactly 1 (got %j)',
    (value) => {
      expect(readConfig({ VOTE_CONTROL: value }).control).toBe(false);
    },
  );

  test('an empty variable counts as not set', () => {
    expect(readConfig({ VOTE_PORT: '', VOTE_STORE: '' }).port).toBe(4100);
  });

  test.each([
    [{ VOTE_PORT: 'abc' }, 'VOTE_PORT'],
    [{ VOTE_PORT: '70000' }, 'VOTE_PORT'],
    [{ VOTE_STORE: 'redis' }, 'VOTE_STORE'],
    [{ LIVE_SIM_URL: 'not a url' }, 'LIVE_SIM_URL'],
    [{ LIVE_SIM_URL: 'ftp://live-sim:4000' }, 'LIVE_SIM_URL'],
    [{ VOTE_STORE: 'file' }, 'VOTE_DATA_DIR'],
  ])('rejects %j and names %s', (env, name) => {
    expect(() => readConfig(env)).toThrow(ConfigError);
    expect(() => readConfig(env)).toThrow(name);
  });
});
