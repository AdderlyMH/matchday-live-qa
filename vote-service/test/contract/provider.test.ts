/**
 * vote-service as a contract provider (ADR 0013).
 *
 * 1. Every consumer pact for vote-service in contracts/pacts is verified with
 *    Pact's verifier against a real stack (live-sim and vote-service
 *    in-process): the vote requests hit vote-service, and each pushed message
 *    is what the real tally hub sends on GET /live when live-sim opens and
 *    closes poll-1 and votes are cast, never copied from the pact.
 *    A fresh stack per test, so a failure cannot leak into the next test.
 * 2. Every worked example vote-service documents (contracts/asyncapi/
 *    vote-service.yaml and the vote-service HTTP examples) comes out of the
 *    same code path with the same shape and validates against the strict
 *    schema; this is what catches a change to `final`, which no consumer reads.
 */
import {
  checkExample,
  EXPECTED_CONSUMERS,
  exampleStates,
  pactsFor,
  providerExamples,
  SchemaValidator,
  verifyPact,
} from '@matchday/contracts/testing';
import type {
  ExampleSubject,
  HttpRequestExample,
  Json,
  ProviderState,
} from '@matchday/contracts/testing';
import type { VoteServiceMessage } from '../../src/messages';
import type { MessageClient } from '../helpers/message-client';
import { request, startLiveSim, startVoteService, VOTE_003 } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

/** VOTE-003: poll-1 opens at t+0 (seq 2) and closes at t+30000 (seq 3). */
const POLL_OPEN_SEQ = 2;
const POLL_CLOSE_SEQ = 3;
const POLL_DURATION_MS = 30_000;

function param(state: ProviderState, name: string): string {
  const value = state.params?.[name];
  if (typeof value !== 'string') throw new Error(`state "${state.name}" needs a ${name} parameter`);
  return value;
}

/**
 * Drives a real stack into the provider states the pacts and examples name,
 * and records what vote-service pushes. Every state starts a new live-sim run,
 * so vote-service drops every poll and vote of the one before.
 */
class VoteServiceProvider implements ExampleSubject {
  readonly provider = 'vote-service' as const;
  private run = 1;

  constructor(
    private readonly live: LiveSimHandle,
    private readonly votes: VoteHandle,
  ) {}

  get baseUrl(): string {
    return this.votes.url;
  }

  async setUp(state: ProviderState): Promise<void> {
    await this.newRun();
    switch (state.name) {
      case 'poll-1 opens':
        return;
      case 'poll-1 is open':
      case 'a vote is accepted in poll-1':
        await this.openPoll();
        return;
      case 'poll-1 is open and a member voted':
        await this.openPoll();
        await this.vote(
          param(state, 'member_id'),
          param(state, 'option_id'),
          param(state, 'idempotency_key'),
        );
        return;
      case 'poll-1 closes after a vote':
        await this.openPoll();
        await this.vote('member-a', param(state, 'option_id'), 'member-a.poll-1.first');
        return;
      case 'poll-1 is closed':
        await this.openPoll();
        await this.closePoll();
        return;
      default:
        throw new Error(`vote-service has no provider state "${state.name}"`);
    }
  }

  async produce(state: ProviderState): Promise<Json[]> {
    await this.setUp(state);
    const client = await this.votes.tallyClient();
    await client.waitFor((m) => m.type === 'tally_snapshot', 'tally_snapshot');
    switch (state.name) {
      case 'poll-1 opens':
        await this.openPoll();
        await client.waitFor((m) => m.type === 'poll_state', 'poll_state open');
        return after(client, 1);
      case 'a vote is accepted in poll-1':
        await this.vote('member-a', param(state, 'option_id'), 'member-a.poll-1.first');
        await client.waitFor((m) => m.type === 'tally', 'tally');
        return after(client, 1);
      case 'poll-1 closes after a vote':
        await this.closePoll();
        // Wait for the first tally after poll_state closed, final or not: the check, not this wait,
        // decides whether it is right, so a missing `final` fails fast instead of hanging.
        await client.until(() => {
          const closed = client.messages.findIndex(
            (m) => m.type === 'poll_state' && m.state === 'closed',
          );
          return closed >= 0 && client.messages.slice(closed + 1).some((m) => m.type === 'tally');
        }, 'poll_state closed, then a tally');
        return after(client, 1);
      default:
        return after(client, 0);
    }
  }

  async request(example: HttpRequestExample) {
    const answer = await request(this.baseUrl, example.method, example.path, {
      ...(example.headers ? { headers: example.headers } : {}),
      ...(example.body !== undefined ? { body: example.body } : {}),
    });
    return { status: answer.status, body: answer.body as Json };
  }

  /** Loads VOTE-003 again (a new live-sim run) and waits until vote-service follows it. */
  private async newRun(): Promise<void> {
    this.run = await this.live.load(VOTE_003);
    await this.votes.resyncAfterNewRun(this.run);
  }

  private async openPoll(): Promise<void> {
    await this.live.post('/control/advance', { ms: 0 });
    await this.votes.waitForSeq(POLL_OPEN_SEQ, this.run);
  }

  private async closePoll(): Promise<void> {
    await this.live.post('/control/advance', { ms: POLL_DURATION_MS });
    await this.votes.waitForSeq(POLL_CLOSE_SEQ, this.run);
  }

  private async vote(member: string, option: string, key: string): Promise<void> {
    const answer = await this.votes.vote('poll-1', member, option, key);
    if (answer.status !== 201)
      throw new Error(`setting up a vote: ${answer.status} ${JSON.stringify(answer.body)}`);
  }
}

/** Every message from index `from` on (after the tally_snapshot, when 1). */
function after(client: MessageClient<VoteServiceMessage>, from: number): Json[] {
  return client.messages.slice(from);
}

describe('vote-service as a contract provider', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;
  let subject: VoteServiceProvider;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
    subject = new VoteServiceProvider(live, votes);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  const pacts = pactsFor('vote-service');

  test('verifies a pact from every consumer of vote-service (contracts/src/pact-files.ts)', () => {
    expect(pacts.map((p) => p.consumer)).toEqual(EXPECTED_CONSUMERS['vote-service']);
  });

  // contracts/provider-states.yaml: every state a pact or an example may name is one this provider can set up.
  test.each(exampleStates('vote-service').map((s) => [s.name, s] as const))(
    'sets up the provider state "%s"',
    async (_name, state) => {
      await expect(subject.setUp(state)).resolves.toBeUndefined();
    },
  );

  test.each(pacts.map((p) => [p.consumer, p] as const))(
    'honours the pact with %s (Pact verifier, real HTTP answers and pushed messages)',
    async (_consumer, pact) => {
      await expect(verifyPact(pact, subject)).resolves.toBe(pact.interactions.length);
    },
  );

  const validator = new SchemaValidator();
  test.each(providerExamples('vote-service').map((e) => [e.source, e] as const))(
    'produces the documented example %s',
    async (_source, example) => {
      expect(await checkExample(example, subject, validator)).toEqual([]);
    },
  );
});
