import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { startNetControl, netSwitch } from '../src/control';
import { SwitchableProxy } from '../src/proxy';

/** An echo server: every byte received is sent back. */
async function echoServer() {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.pipe(socket);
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

/** Connects; resolves with helpers to send a line and to see the close. */
function connect(port: number) {
  const socket = net.connect(port, '127.0.0.1');
  const closed = new Promise<boolean>((resolve) =>
    socket.on('close', (hadError) => resolve(hadError)),
  );
  socket.on('error', () => undefined);
  return {
    socket,
    closed,
    echo(text: string) {
      return new Promise<string>((resolve) => {
        socket.once('data', (data) => resolve(data.toString()));
        socket.write(text);
      });
    },
  };
}

describe('SwitchableProxy', () => {
  let echo: Awaited<ReturnType<typeof echoServer>>;
  let proxy: SwitchableProxy;

  beforeEach(async () => {
    echo = await echoServer();
    proxy = new SwitchableProxy('test', { host: '127.0.0.1', port: echo.port });
    await proxy.start();
  });

  afterEach(async () => {
    await proxy.close();
    await echo.close();
  });

  test('UP: bytes are piped to the target and back', async () => {
    const client = connect(proxy.port);
    expect(await client.echo('hello')).toBe('hello');
    expect(proxy.state()).toMatchObject({
      name: 'test',
      up: true,
      open: 1,
      accepted: 1,
      refused: 0,
    });
    client.socket.destroy();
  });

  test('DOWN: every open connection is cut at once', async () => {
    const client = connect(proxy.port);
    await client.echo('x');
    proxy.down();
    await client.closed;
    expect(client.socket.destroyed).toBe(true);
    expect(proxy.state()).toMatchObject({ up: false, open: 0 });
  });

  test('DOWN: new connections are refused until UP again', async () => {
    proxy.down();
    const refused = connect(proxy.port);
    await refused.closed;
    expect(proxy.state()).toMatchObject({ refused: 1, accepted: 0 });
    proxy.up();
    const client = connect(proxy.port);
    expect(await client.echo('back')).toBe('back');
    expect(proxy.state()).toMatchObject({ up: true, accepted: 1 });
    client.socket.destroy();
  });

  test('a target that is not there closes the client connection', async () => {
    await echo.close();
    const client = connect(proxy.port);
    await client.closed;
    expect(client.socket.destroyed).toBe(true);
  });

  test('port before start is an error', () => {
    expect(() => new SwitchableProxy('x', { host: '127.0.0.1', port: 1 }).port).toThrow(
      'not started',
    );
  });
});

describe('network switch (HTTP control)', () => {
  test('down, up and state switch every proxy; other paths are 404', async () => {
    const echo = await echoServer();
    const a = new SwitchableProxy('live-sim', { host: '127.0.0.1', port: echo.port });
    const b = new SwitchableProxy('vote-service', { host: '127.0.0.1', port: echo.port });
    await a.start();
    await b.start();
    const control = await startNetControl([a, b]);
    try {
      const net = netSwitch(control.url);
      expect((await net.down()).map((p) => [p.name, p.up])).toEqual([
        ['live-sim', false],
        ['vote-service', false],
      ]);
      expect((await net.up()).every((p) => p.up)).toBe(true);
      expect((await net.state()).map((p) => p.name)).toEqual(['live-sim', 'vote-service']);
      expect((await fetch(`${control.url}/nope`)).status).toBe(404);
      await expect(netSwitch(`${control.url}/nope`).state()).rejects.toThrow('404');
    } finally {
      await control.close();
      await a.close();
      await b.close();
      await echo.close();
    }
  });
});

describe('fixed ports (the CLI listens where the emulator expects it)', () => {
  test('a proxy and the control server listen on the port they are given', async () => {
    const echo = await echoServer();
    // Find a port that is free now, then ask for exactly that port.
    const probe = new SwitchableProxy('probe', { host: '127.0.0.1', port: echo.port });
    const wanted = await probe.start();
    await probe.close();
    const proxy = new SwitchableProxy('live-sim', { host: '127.0.0.1', port: echo.port });
    expect(await proxy.start(wanted)).toBe(wanted);
    const control = await startNetControl([proxy], 0);
    const controlPort = Number(new URL(control.url).port);
    await control.close();
    const fixed = await startNetControl([proxy], controlPort);
    try {
      expect(fixed.url).toBe(`http://127.0.0.1:${controlPort}`);
      const client = connect(wanted);
      expect(await client.echo('fixed')).toBe('fixed');
      client.socket.destroy();
      expect((await netSwitch(fixed.url).state())[0]).toMatchObject({
        name: 'live-sim',
        accepted: 1,
      });
    } finally {
      await fixed.close();
      await proxy.close();
      await echo.close();
    }
  });

  test('a proxy port that is taken rejects start with EADDRINUSE', async () => {
    const echo = await echoServer();
    const proxy = new SwitchableProxy('x', { host: '127.0.0.1', port: echo.port });
    await expect(proxy.start(echo.port)).rejects.toThrow('EADDRINUSE');
    await echo.close();
  });
});
