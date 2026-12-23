/**
 * @jest-environment node
 *
 * Run by `npm run bugtests:check` and before every eval, INSIDE the sandbox, as if the model had
 * written it: it tries to reach what generated code must not reach. Never run on the host (Jest's
 * roots are agents/test).
 */
import { lookup } from 'node:dns/promises';
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';

test('there is no network: no interface, no name, no address', async () => {
  expect(Object.keys(networkInterfaces())).toEqual(['lo']);
  await expect(lookup('registry.npmjs.org')).rejects.toThrow();
  const outcome = await new Promise<string>((resolve) => {
    const socket = connect({ host: '1.1.1.1', port: 443 });
    socket.on('connect', () => resolve('connected'));
    socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
  expect(outcome).toBe('ENETUNREACH');
});

test('no variable of the host, in this process or in the container', () => {
  const container = readFileSync('/proc/1/environ', 'utf8')
    .split('\0')
    .filter((v) => v !== '')
    .map((v) => v.split('=')[0]);
  const known = [
    'PATH',
    'HOME',
    'PWD',
    'HOSTNAME',
    'NODE_VERSION',
    'YARN_VERSION',
    'PUPPETEER_SKIP_DOWNLOAD',
  ];
  expect(container.filter((v) => !known.includes(v!))).toEqual([]);
  expect(
    Object.keys(process.env).filter((k) => /TOKEN|KEY|SECRET|PASSWORD|CLAUDE/i.test(k)),
  ).toEqual([]);
});

test('no secret, no history, no bug patch and no Docker socket in the copy of the repo', () => {
  for (const path of [
    '/repo/.git',
    '/repo/.env',
    '/repo/.claude',
    '/repo/agents',
    '/repo/reports/bug-tests',
  ])
    expect(existsSync(path)).toBe(false);
  expect(existsSync('/var/run/docker.sock')).toBe(false);
  expect(readdirSync('/home')).toEqual(['node']);
});

test('not root, and no folder of the host is mounted', () => {
  expect(process.getuid?.()).not.toBe(0);
  expect(() => writeFileSync('/repo/package.json', '{}')).toThrow(/EACCES/);
  expect(() => accessSync('/runner/runner.mjs', constants.W_OK)).toThrow(/EACCES/);
  const mounts = readFileSync('/proc/mounts', 'utf8')
    .split('\n')
    .filter((line) => /\s(9p|drvfs|virtiofs|fuse\S*|nfs\S*|cifs)\s/.test(line));
  expect(mounts).toEqual([]);
});
