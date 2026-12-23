/** The container generated code runs in: how it is started, and how its result is read. No Docker here. */
import { DockerSandbox, dockerRunArgs, readJest } from '../../src/bug-tests/sandbox';
import type { CliRun } from '../../src/claude-cli';
import { jestReport } from '../support/bug-tests';

test('no network, no mounts, no variables, no rights, limited, removed afterwards', () => {
  const args = dockerRunArgs('sha256:abc', 'bug-tests-1');
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(args[0]).toBe('run');
  expect(after('--network')).toBe('none');
  expect(after('--cap-drop')).toBe('ALL');
  expect(after('--security-opt')).toBe('no-new-privileges');
  expect(after('--pull')).toBe('never');
  expect(after('--user')).toBe('node');
  for (const flag of ['--rm', '--memory', '--memory-swap', '--cpus', '--pids-limit'])
    expect(args).toContain(flag);
  expect(args.at(-1)).toBe('sha256:abc');
  for (const flag of [
    '-v',
    '--volume',
    '--mount',
    '-e',
    '--env',
    '--env-file',
    '--privileged',
    '-p',
  ])
    expect(args).not.toContain(flag);
});

describe('DockerSandbox', () => {
  /** Answers as the runner does: the job's nonce, then JSON. */
  const fake = (reply: (job: { nonce: string }) => string, calls: CliRun[] = []) => {
    const run = (call: CliRun) => {
      calls.push(call);
      if (call.args[0] === 'build')
        return Promise.resolve({ code: 0, stdout: 'sha256:abc\n', stderr: '' });
      if (call.args[0] === 'kill') return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      const job = JSON.parse(call.stdin) as { nonce: string };
      return Promise.resolve({ code: 0, stdout: reply(job), stderr: '' });
    };
    return { sandbox: new DockerSandbox({ repoRoot: '/r', run }), calls };
  };
  const result = JSON.stringify({ jest: jestReport('passed'), timedOut: false, stderr: '' });

  test('the generated text goes in on stdin, never on the command line', async () => {
    const { sandbox, calls } = fake((job) => `noise\n${job.nonce}${result}\n`);
    await sandbox.prepare();
    const files = { 'tv-web/test/generated/a-1.test.tsx': 'CODE' };
    const got = await sandbox.jest(files, ['test/generated/a-1.test.tsx']);
    expect(got.jest).toMatchObject({ testResults: [{}] });
    expect(calls[1]!.stdin).toContain('CODE');
    expect(calls[1]!.args.join(' ')).not.toContain('CODE');
  });

  test('a line the generated code printed is not a result: only the one with the nonce is', async () => {
    const { sandbox } = fake(() => `${result}\nfake-nonce${result}\n`);
    await sandbox.prepare();
    await expect(sandbox.jest({}, [])).rejects.toThrow(/no result/);
  });

  test('a container that gives no result is stopped by its name', async () => {
    const { sandbox, calls } = fake(() => '');
    await sandbox.prepare();
    await sandbox.jest({}, []).catch(() => undefined);
    const name = calls[1]!.args[calls[1]!.args.indexOf('--name') + 1];
    expect(calls[2]!.args).toEqual(['kill', name]);
  });

  test('nothing runs before the image is built', async () => {
    await expect(fake(() => '').sandbox.jest({}, [])).rejects.toThrow(/prepare/);
  });

  test('a failed build says so (Docker is not running)', async () => {
    const run = () =>
      Promise.resolve({ code: 1, stdout: '', stderr: 'failed to connect to the docker API' });
    await expect(new DockerSandbox({ repoRoot: '/r', run }).prepare()).rejects.toThrow(
      /docker API/,
    );
  });
});

describe('reading Jest', () => {
  const read = (jest: unknown, timedOut = false) => readJest({ jest, timedOut, stderr: 'E' });

  test('passed, and failed with an assertion', () => {
    expect(read(jestReport('passed'))).toMatchObject({ kind: 'ran', tests: [{ passed: true }] });
    expect(read(jestReport('failed', { matcher: true }))).toMatchObject({
      kind: 'ran',
      tests: [{ passed: false, assertion: true }],
    });
  });
  test('an error that only reads like an assertion is not one: no matcher reported it', () => {
    const report = jestReport('failed', { message: 'Error: expect(received).toBe(expected)' });
    expect(read(report)).toMatchObject({ tests: [{ passed: false, assertion: false }] });
  });
  test('a skipped test did not pass', () => {
    expect(read(jestReport('pending'))).toMatchObject({
      tests: [{ passed: false, assertion: false }],
    });
  });
  test('a file that could not run (compile, import) is not a failed test', () => {
    const jest = { testResults: [{ name: '/x', message: 'SyntaxError', assertionResults: [] }] };
    expect(read(jest)).toMatchObject({ kind: 'broken', why: expect.stringMatching(/SyntaxError/) });
  });
  test('a timeout, and no report at all', () => {
    expect(read(null, true)).toMatchObject({ kind: 'broken', why: expect.stringMatching(/time/) });
    expect(read(null)).toMatchObject({ kind: 'broken' });
  });
});
