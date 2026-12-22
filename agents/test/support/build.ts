import type { CiRecord, JobRecord, TestRecord } from '@matchday/metrics';
import type { ModelReply, Prompt, TriageModel } from '../../src/model';

export const IOS_JOB =
  'iOS UI tests (XCUITest on the simulator against live-sim, vote-service and net-switch)';

export function job(partial: Partial<JobRecord> = {}): JobRecord {
  return {
    name: IOS_JOB,
    conclusion: 'failure',
    ran_in_attempt: 1,
    started_at: '2026-12-20T10:00:00Z',
    completed_at: '2026-12-20T10:20:00Z',
    duration_s: 1200,
    failed_step: 'UI tests on the simulator',
    steps: [],
    messages: ['parity FAILED'],
    ...partial,
  };
}

export function failedTest(name: string, message: string, index = 2): TestRecord {
  return {
    platform: 'ios',
    scenario: null,
    name,
    classname: 'Suite',
    index,
    result: 'failed',
    duration_s: 1,
    message,
  };
}

export function record(partial: Partial<CiRecord> = {}): CiRecord {
  return {
    schema: 'matchday.metrics.ci/1',
    kind: 'ci',
    run_id: 700,
    attempt: 1,
    sha: 'abc',
    branch: 'some-branch',
    pr: null,
    event: 'pull_request',
    created_at: '2026-12-20T10:00:00Z',
    attempt_started_at: null,
    recorded_at: '2026-12-20T11:00:00Z',
    source: 'live',
    problems: [],
    mutation: null,
    jobs: [job()],
    tests: [
      failedTest('test_FOCUS_001_x', 'FocusTests.swift:9: focus is on poll-dismiss, not feed-list'),
    ],
    junit: { 'tv-web': 'missing', android: 'missing', ios: 'read' },
    ...partial,
  };
}

/** A model that answers what the test says, and keeps every prompt it was given. */
export class FakeModel implements TriageModel {
  readonly name = 'fake-model';
  readonly prompts: Prompt[] = [];
  constructor(private readonly answer: (prompt: Prompt, call: number) => string | Error) {}
  ask(prompt: Prompt): Promise<ModelReply> {
    this.prompts.push(prompt);
    const text = this.answer(prompt, this.prompts.length);
    if (text instanceof Error) return Promise.reject(text);
    return Promise.resolve({ text, cost_usd: 0.01, duration_ms: 5 });
  }
}

export interface AnswerItem {
  failure: string;
  label: string;
  evidence: string[];
  next_step: string;
}

export const answer = (...items: Partial<AnswerItem>[]): string =>
  JSON.stringify({
    answers: items.map((item, i) => ({
      failure: `F${i + 1}`,
      label: 'product',
      evidence: ['focus is on poll-dismiss'],
      next_step: 'Check how the view binds focus when the panel closes.',
      ...item,
    })),
  });
