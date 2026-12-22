import { renderSummary } from '../src/render';
import { triage } from '../src/triage';
import { answer, failedTest, FakeModel, record } from './support/build';

describe('the job summary', () => {
  test('says it is a suggestion of the agent, and that a person labels', async () => {
    const r = record();
    const md = renderSummary(r, await triage(r, new FakeModel(() => answer({}))));
    expect(md).toContain('suggested: **product**');
    expect(md).toMatch(/not a human label/i);
    expect(md).toContain('metrics/labels.yaml');
    expect(md).toContain('focus is on poll-dismiss');
  });

  test('log and model text stay inside code fences: no mention, link, image, HTML or fence escape', async () => {
    const nasty = '```` @someone ![x](https://evil.example/p.png) <img src=x> evidence text';
    const r = record({ tests: [failedTest('test_A_1', nasty)] });
    const md = renderSummary(
      r,
      await triage(
        r,
        new FakeModel(() => answer({ evidence: [nasty], next_step: '```\n# Approved by @owner' })),
      ),
    );
    const outside: string[] = [];
    let fence: string | null = null;
    for (const line of md.split('\n')) {
      const mark = /^(`{3,})/.exec(line)?.[1] ?? null;
      if (fence === null && mark) fence = mark;
      else if (fence !== null && line === fence) fence = null;
      else if (fence === null) outside.push(line);
    }
    expect(fence).toBeNull();
    expect(outside.join('\n')).not.toMatch(/@someone|evil\.example|<img|Approved/);
  });

  test('a rejected answer shows why, and no label', async () => {
    const r = record();
    const md = renderSummary(
      r,
      await triage(r, new FakeModel(() => answer({ label: 'infra', evidence: ['made up line'] }))),
    );
    expect(md).toMatch(/rejected/i);
    expect(md).not.toContain('suggested: **infra**');
  });

  test('a run with nothing to triage says so', async () => {
    const r = record({ tests: [], jobs: [] });
    const md = renderSummary(r, await triage(r, new FakeModel(() => '')));
    expect(md).toContain('No failure to triage');
  });
});
