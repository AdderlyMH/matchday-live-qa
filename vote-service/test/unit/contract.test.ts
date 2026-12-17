/**
 * The contract entry point (src/contract.ts): every schema it exports must
 * accept what vote-service really sends (here from a real stack: live-sim and
 * vote-service in-process), and the narrowed error bodies must match the real
 * 409 answers. The JSON Schema contracts in contracts/schemas come from these.
 */
import * as contract from '../../src/contract';
import { startLiveSim, startVoteService } from '../helpers/stack';
import type { LiveSimHandle, VoteHandle } from '../helpers/stack';

describe('contract entry point', () => {
  let live: LiveSimHandle;
  let votes: VoteHandle;

  beforeEach(async () => {
    live = await startLiveSim();
    votes = await startVoteService(live.url);
  });

  afterEach(async () => {
    await votes.close();
    await live.close();
  });

  test('a whole poll: every answer and every pushed message parses with the strict schemas', async () => {
    const client = await votes.tallyClient();
    await client.waitFor((m) => m.type === 'tally_snapshot', 'tally_snapshot');
    await live.post('/control/advance', { ms: 0 });
    await votes.waitForSeq(2);

    const accepted = await votes.vote('poll-1', 'member-a', 'option-a', 'key-a');
    expect(accepted.status).toBe(201);
    expect(contract.VoteAcceptedSchema.parse(accepted.body)).toEqual(accepted.body);

    const replay = await votes.vote('poll-1', 'member-a', 'option-a', 'key-a');
    expect(replay.status).toBe(200);
    expect(contract.VoteAcceptedSchema.parse(replay.body)).toEqual(accepted.body);

    const again = await votes.vote('poll-1', 'member-a', 'option-b', 'key-other');
    expect(again.status).toBe(409);
    expect(contract.AlreadyVotedBodySchema.parse(again.body)).toEqual({
      error: 'already_voted',
      option_id: 'option-a',
    });

    expect(contract.PollViewSchema.parse((await votes.get('/polls/poll-1')).body)).toMatchObject({
      total: 1,
    });
    expect(contract.HealthSchema.parse((await votes.get('/health')).body)).toMatchObject({
      status: 'ok',
    });

    await live.post('/control/advance', { ms: 30_000 });
    await votes.waitForSeq(3);
    const late = await votes.vote('poll-1', 'member-b', 'option-b', 'key-b');
    expect(late.status).toBe(409);
    expect(contract.PollClosedBodySchema.parse(late.body)).toEqual({ error: 'poll_closed' });

    await client.waitFor((m) => m.type === 'tally' && m.final === true, 'final tally');
    const types = client.messages.map((m) => contract.VoteServiceMessageSchema.parse(m).type);
    expect(new Set(types)).toEqual(new Set(['tally_snapshot', 'poll_state', 'tally']));
  });

  test('the error bodies are narrowed, not loosened: another error is not an already_voted', () => {
    expect(contract.AlreadyVotedBodySchema.safeParse({ error: 'poll_closed' }).success).toBe(false);
    expect(contract.AlreadyVotedBodySchema.safeParse({ error: 'already_voted' }).success).toBe(
      false,
    );
    expect(contract.PollClosedBodySchema.safeParse({ error: 'already_voted' }).success).toBe(false);
  });

  test('the vote request needs the Idempotency-Key header and a strict body', () => {
    const body = { member_id: 'member-a', option_id: 'option-a' };
    expect(
      contract.PostVoteRequestSchema.safeParse({
        headers: { 'idempotency-key': 'key-1', 'content-type': 'application/json' },
        body,
      }).success,
    ).toBe(true);
    expect(contract.PostVoteRequestSchema.safeParse({ headers: {}, body }).success).toBe(false);
    expect(
      contract.PostVoteRequestSchema.safeParse({
        headers: { 'idempotency-key': 'key-1' },
        body: { ...body, weight: 2 },
      }).success,
    ).toBe(false);
  });

  test('close code 4001 is the only custom close code, the same as live-sim', () => {
    expect(contract.TallyCloseCodeSchema.parse(contract.CLOSE_NEW_RUN)).toBe(4001);
    expect(contract.TallyCloseCodeSchema.safeParse(1000).success).toBe(false);
  });
});
