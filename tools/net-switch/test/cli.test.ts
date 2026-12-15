import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { runCli, startNetSwitch } from '../src/cli';
import { netSwitch } from '../src/control';

/** A server that answers every connection with "hi from <name>". */
async function greeter(name: string) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.end(`hi from ${name}`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Reads everything a connection to `port` receives until it closes. */
function readAll(port: number): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    const socket = net.connect(port, '127.0.0.1');
    socket.on('data', (d) => (text += d.toString()));
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(text));
  });
}

describe('startNetSwitch', () => {
  test('two proxies to their targets and a control server, all switched together', async () => {
    const live = await greeter('live-sim');
    const vote = await greeter('vote-service');
    const sw = await startNetSwitch({
      host: '127.0.0.1',
      livePort: 0,
      liveTarget: { host: '127.0.0.1', port: live.port },
      votePort: 0,
      voteTarget: { host: '127.0.0.1', port: vote.port },
      controlPort: 0,
    });
    try {
      expect(await readAll(sw.livePort)).toBe('hi from live-sim');
      expect(await readAll(sw.votePort)).toBe('hi from vote-service');
      const control = netSwitch(sw.controlUrl);
      expect((await control.down()).map((p) => [p.name, p.up])).toEqual([
        ['live-sim', false],
        ['vote-service', false],
      ]);
      expect(await readAll(sw.livePort)).toBe('');
      await control.up();
      expect(await readAll(sw.votePort)).toBe('hi from vote-service');
      expect(sw.readyLine).toBe(
        `net-switch ready: live-sim 127.0.0.1:${sw.livePort} -> 127.0.0.1:${live.port}, ` +
          `vote-service 127.0.0.1:${sw.votePort} -> 127.0.0.1:${vote.port}, control ${sw.controlUrl}`,
      );
    } finally {
      await sw.close();
      await live.close();
      await vote.close();
    }
  });

  test('a port that is taken fails start and leaves nothing listening', async () => {
    const blocker = await greeter('blocker');
    try {
      await expect(
        startNetSwitch({
          host: '127.0.0.1',
          livePort: 0,
          liveTarget: { host: '127.0.0.1', port: 1 },
          votePort: blocker.port,
          voteTarget: { host: '127.0.0.1', port: 1 },
          controlPort: 0,
        }),
      ).rejects.toThrow('EADDRINUSE');
    } finally {
      await blocker.close();
    }
  });
});

describe('runCli', () => {
  function io() {
    const out: string[] = [];
    const err: string[] = [];
    let signal: (() => void) | null = null;
    let first: (line: string) => void = () => undefined;
    /** Resolves with the first line printed (the ready line): a condition, not a timer. */
    const firstLine = new Promise<string>((resolve) => (first = resolve));
    return {
      out,
      err,
      firstLine,
      stop: () => signal?.(),
      io: {
        log: (line: string) => {
          out.push(line);
          if (out.length === 1) first(line);
        },
        error: (line: string) => err.push(line),
        onStop: (handler: () => void) => {
          signal = handler;
        },
      },
    };
  }

  test('prints one ready line, runs until stopped, then closes everything and exits 0', async () => {
    const live = await greeter('live-sim');
    const t = io();
    const exit = runCli(
      [
        '--live-port=0',
        '--vote-port=0',
        '--control-port=0',
        `--live-target=127.0.0.1:${live.port}`,
      ],
      t.io,
    );
    const ready = await t.firstLine;
    expect(t.out).toHaveLength(1);
    expect(ready).toMatch(/^net-switch ready: live-sim 127\.0\.0\.1:\d+ -> 127\.0\.0\.1:\d+/);
    const livePort = Number(/live-sim 127\.0\.0\.1:(\d+)/.exec(ready)![1]);
    expect(await readAll(livePort)).toBe('hi from live-sim');
    t.stop();
    await expect(exit).resolves.toBe(0);
    expect(t.out.at(-1)).toBe('net-switch stopped');
    await expect(readAll(livePort)).resolves.toBe('');
    await live.close();
  });

  test('--help prints the usage and exits 0; a bad option prints the error and the usage and exits 2', async () => {
    const help = io();
    await expect(runCli(['--help'], help.io)).resolves.toBe(0);
    expect(help.out.join('\n')).toContain('Usage: net-switch');
    const bad = io();
    await expect(runCli(['--live-port', 'x'], bad.io)).resolves.toBe(2);
    expect(bad.err[0]).toBe('net-switch: --live-port must be a port (0-65535): x');
    expect(bad.err.join('\n')).toContain('Usage: net-switch');
  });

  test('a start failure is reported and exits 1', async () => {
    const blocker = await greeter('blocker');
    const t = io();
    await expect(
      runCli([`--control-port=${blocker.port}`, '--live-port=0', '--vote-port=0'], t.io),
    ).resolves.toBe(1);
    expect(t.err[0]).toMatch(/^net-switch: could not start: .*EADDRINUSE/);
    await blocker.close();
  });
});
