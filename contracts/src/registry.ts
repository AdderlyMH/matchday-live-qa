/**
 * Every contract schema: which provider zod schema it comes from, which way
 * it travels and where it is written. The zod schemas are imported from the
 * providers' contract entry points, never copied (ADR 0013).
 *
 * - `sent`: the provider sends it (WebSocket messages, HTTP responses). The
 *   strict file is the provider's promise; a `.loose.json` twin, with unknown
 *   fields allowed, is what a consumer may assume.
 * - `received`: a client sends it (the vote request, the /live query). Only
 *   the strict file: it is what the provider accepts.
 */
import * as liveSim from '@matchday/live-sim/contract';
import * as voteService from '@matchday/vote-service/contract';
import type { z } from 'zod';

import type { Direction, Provider, Transport } from './info';

export type { Direction, Provider, Transport };

export interface ContractEntry {
  /** File name without `.json`: `<provider>.<transport>.<name>`. */
  name: string;
  provider: Provider;
  transport: Transport;
  direction: Direction;
  description: string;
  schema: z.ZodType;
  /** Write a `.loose.json` twin (sent objects only). */
  loose: boolean;
}

function sent(
  provider: Provider,
  transport: Transport,
  name: string,
  schema: z.ZodType,
  description: string,
  loose = true,
): ContractEntry {
  return {
    name: `${provider}.${transport}.${name}`,
    provider,
    transport,
    direction: 'sent',
    description,
    schema,
    loose,
  };
}

function received(
  provider: Provider,
  transport: Transport,
  name: string,
  schema: z.ZodType,
  description: string,
): ContractEntry {
  return {
    name: `${provider}.${transport}.${name}`,
    provider,
    transport,
    direction: 'received',
    description,
    schema,
    loose: false,
  };
}

export const CONTRACTS: readonly ContractEntry[] = [
  // ------------------------------------------------------------ live-sim GET /live
  sent(
    'live-sim',
    'ws',
    'snapshot',
    liveSim.SnapshotMessageSchema,
    'live-sim GET /live: a snapshot, the first message without since; with reset: true when the client is on another run.',
  ),
  sent(
    'live-sim',
    'ws',
    'resumed',
    liveSim.ResumedMessageSchema,
    'live-sim GET /live: a resume on the same run; every event after from_seq follows.',
  ),
  sent(
    'live-sim',
    'ws',
    'event',
    liveSim.EventMessageSchema,
    'live-sim GET /live: one event, one schema per event type (oneOf on event.type).',
  ),
  received(
    'live-sim',
    'ws',
    'query',
    liveSim.LiveQuerySchema,
    'live-sim GET /live query: since and run together to resume, or neither for a snapshot.',
  ),
  sent(
    'live-sim',
    'ws',
    'close-code',
    liveSim.LiveCloseCodeSchema,
    'live-sim GET /live custom close codes: 4001, a scenario was loaded or reset (a new run).',
    false,
  ),
  // ------------------------------------------------------------ live-sim HTTP
  sent(
    'live-sim',
    'http',
    'get-polls.200',
    liveSim.PollsResponseSchema,
    'live-sim GET /polls 200: every poll the scenario declares.',
  ),
  sent(
    'live-sim',
    'http',
    'get-poll.200',
    liveSim.PollStatusSchema,
    'live-sim GET /polls/:id 200: a poll configuration and its state in the current run.',
  ),
  sent(
    'live-sim',
    'http',
    'get-time.200',
    liveSim.TimeResponseSchema,
    'live-sim GET /time 200: server virtual time and clock mode.',
  ),
  sent(
    'live-sim',
    'http',
    'error',
    liveSim.ErrorBodySchema,
    'live-sim: every error response (4xx, 5xx).',
  ),
  // ------------------------------------------------------------ vote-service GET /live
  sent(
    'vote-service',
    'ws',
    'tally-snapshot',
    voteService.TallySnapshotMessageSchema,
    'vote-service GET /live: the first message, every poll vote-service knows in this run.',
  ),
  sent(
    'vote-service',
    'ws',
    'poll-state',
    voteService.PollStateMessageSchema,
    'vote-service GET /live: a poll opened or closed.',
  ),
  sent(
    'vote-service',
    'ws',
    'tally',
    voteService.TallyMessageSchema,
    'vote-service GET /live: counts after accepted votes; final: true on the last one, sent when the poll closes.',
  ),
  sent(
    'vote-service',
    'ws',
    'close-code',
    voteService.TallyCloseCodeSchema,
    'vote-service GET /live custom close codes: 4001, a new live-sim run.',
    false,
  ),
  // ------------------------------------------------------------ vote-service HTTP
  received(
    'vote-service',
    'http',
    'post-vote.request',
    voteService.PostVoteRequestSchema,
    'vote-service POST /polls/:id/votes request: the Idempotency-Key header and the JSON body.',
  ),
  sent(
    'vote-service',
    'http',
    'post-vote.accepted',
    voteService.VoteAcceptedSchema,
    'vote-service POST /polls/:id/votes 201 (counted) and 200 (idempotent replay, Idempotent-Replay: true, counts nothing).',
  ),
  sent(
    'vote-service',
    'http',
    'post-vote.409-already-voted',
    voteService.AlreadyVotedBodySchema,
    'vote-service POST /polls/:id/votes 409: the member already voted; option_id is the first vote.',
  ),
  sent(
    'vote-service',
    'http',
    'post-vote.409-poll-closed',
    voteService.PollClosedBodySchema,
    'vote-service POST /polls/:id/votes 409: the poll was closed when the vote was committed (R-13); not counted.',
  ),
  sent(
    'vote-service',
    'http',
    'get-poll.200',
    voteService.PollViewSchema,
    'vote-service GET /polls/:id 200: a poll and its counts.',
  ),
  sent(
    'vote-service',
    'http',
    'get-health.200',
    voteService.HealthSchema,
    'vote-service GET /health 200.',
  ),
  sent(
    'vote-service',
    'http',
    'error',
    voteService.ErrorBodySchema,
    'vote-service: every error response (4xx, 5xx).',
  ),
];
