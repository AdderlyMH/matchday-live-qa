import { DEFAULT_OPTIONS, parseArgs, USAGE } from '../src/args';

describe('net-switch CLI arguments', () => {
  test('defaults: live-sim proxy 5000 -> 4000, vote proxy 5100 -> 4100, control 5900, on 127.0.0.1', () => {
    expect(parseArgs([])).toEqual({ kind: 'run', options: DEFAULT_OPTIONS });
    expect(DEFAULT_OPTIONS).toEqual({
      host: '127.0.0.1',
      livePort: 5000,
      liveTarget: { host: '127.0.0.1', port: 4000 },
      votePort: 5100,
      voteTarget: { host: '127.0.0.1', port: 4100 },
      controlPort: 5900,
    });
  });

  test('every port and target can be set, in --flag value or --flag=value form', () => {
    expect(
      parseArgs([
        '--live-port',
        '6000',
        '--live-target=localhost:7000',
        '--vote-port=6100',
        '--vote-target',
        '10.1.2.3:7100',
        '--control-port',
        '0',
      ]),
    ).toEqual({
      kind: 'run',
      options: {
        host: '127.0.0.1',
        livePort: 6000,
        liveTarget: { host: 'localhost', port: 7000 },
        votePort: 6100,
        voteTarget: { host: '10.1.2.3', port: 7100 },
        controlPort: 0,
      },
    });
  });

  test('--help prints the usage', () => {
    expect(parseArgs(['--help'])).toEqual({ kind: 'help' });
    expect(parseArgs(['-h'])).toEqual({ kind: 'help' });
    expect(USAGE).toContain('--live-port');
    expect(USAGE).toContain('POST /down');
  });

  test.each([
    [['--live-port', 'x'], '--live-port must be a port (0-65535): x'],
    [['--vote-port', '70000'], '--vote-port must be a port (0-65535): 70000'],
    [['--control-port', '1.5'], '--control-port must be a port (0-65535): 1.5'],
    [['--live-target', 'nohost'], '--live-target must be host:port: nohost'],
    [['--vote-target', ':4100'], '--vote-target must be host:port: :4100'],
    [['--vote-target', 'h:99999'], '--vote-target must be host:port: h:99999'],
    [['--live-port'], '--live-port needs a value'],
    [['--wat'], 'unknown option: --wat'],
    [['extra'], 'unknown option: extra'],
  ])('%j is an error: %s', (argv, message) => {
    expect(parseArgs(argv)).toEqual({ kind: 'error', message });
  });
});
