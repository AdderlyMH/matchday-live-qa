import {
  parseDockerMem,
  peaks,
  sampleMemory,
  sumDockerStats,
  sumPs,
  sumTasklist,
} from '../src/runner/memory';

describe('memory parsers', () => {
  test('docker stats MemUsage in any unit', () => {
    expect(parseDockerMem('123.5MiB / 7.6GiB')).toBe(123.5);
    expect(parseDockerMem('1.5GiB / 7.6GiB')).toBe(1536);
    expect(parseDockerMem('512KiB / 1GiB')).toBe(0.5);
    expect(parseDockerMem('garbage')).toBe(0);
  });

  test('only the chaos project containers count', () => {
    const output = [
      'matchday-chaos-live-sim-1;100MiB / 7GiB',
      'matchday-chaos-toxiproxy-1;20MiB / 7GiB',
      'other-db-1;900MiB / 7GiB',
      '',
    ].join('\n');
    expect(sumDockerStats(output)).toBe(120);
  });

  test('tasklist CSV (Windows) and ps (Linux) give MiB and process counts for Chrome', () => {
    const tasklist = [
      '"chrome.exe","100","Console","1","102,400 K"',
      '"chrome.exe","101","Console","1","51,200 K"',
      'INFO: No tasks are running which match the specified criteria.',
    ].join('\r\n');
    expect(sumTasklist(tasklist)).toEqual([150, 2]);
    const ps = ['  204800 chrome', '  10240 node', '  102400 chrome-headless-shell', ''].join('\n');
    expect(sumPs(ps)).toEqual([300, 2]);
  });

  test('peaks keeps the highest value of each field', () => {
    const p = peaks([
      { dockerMiB: 100.4, chromeMiB: 500, chromeProcesses: 8, systemUsedMiB: 9000 },
      { dockerMiB: 120.6, chromeMiB: 400, chromeProcesses: 10, systemUsedMiB: 8000 },
    ]);
    expect(p).toMatchObject({
      samples: 2,
      dockerMiB: 121,
      chromeMiB: 500,
      chromeProcesses: 10,
      systemUsedMiB: 9000,
    });
    expect(p.systemTotalMiB).toBeGreaterThan(0);
  });

  test('a sample on this machine reads the machine memory even without Docker or Chrome', async () => {
    const sample = await sampleMemory();
    expect(sample.systemUsedMiB).toBeGreaterThan(0);
    expect(sample.dockerMiB).toBeGreaterThanOrEqual(0);
    expect(sample.chromeProcesses).toBeGreaterThanOrEqual(0);
  }, 30_000);
});
