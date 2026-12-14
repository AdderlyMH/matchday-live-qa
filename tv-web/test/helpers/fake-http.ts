import type { FetchLike, FetchInit, HttpResponseLike } from '../../src/app/api';
import type { PollConfigWire, TimeResponse } from '../../src/logic/messages';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface PendingVote {
  request: RecordedRequest;
  respond(status: number, body: unknown): void;
  failNetwork(): void;
}

function response(status: number, body: unknown): HttpResponseLike {
  return { status, json: () => Promise.resolve(body) };
}

/**
 * A fake of the two backends behind the dev proxy:
 * - GET /live-sim/polls and GET /live-sim/time answer from fields the test sets;
 * - POST /vote/polls/:id/votes waits until the test answers it (`votes`).
 * Every request is recorded.
 */
export function fakeHttp(initial: { polls?: PollConfigWire[]; time?: TimeResponse } = {}) {
  const state = {
    polls: initial.polls ?? ([] as PollConfigWire[]),
    time: initial.time ?? { virtual_ms: 0, running: false, mode: 'manual' },
    pollsStatus: 200,
  };
  const requests: RecordedRequest[] = [];
  const votes: PendingVote[] = [];

  const fetch: FetchLike = (url: string, init: FetchInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const request = { method, url, headers: { ...init.headers }, body };
    requests.push(request);
    const path = new URL(url).pathname;
    if (method === 'GET' && path === '/live-sim/polls') {
      return Promise.resolve(response(state.pollsStatus, { polls: state.polls }));
    }
    if (method === 'GET' && path === '/live-sim/time') {
      return Promise.resolve(response(200, state.time));
    }
    if (method === 'POST' && /^\/vote\/polls\/[^/]+\/votes$/.test(path)) {
      return new Promise((resolve, reject) => {
        votes.push({
          request,
          respond: (status, json) => resolve(response(status, json)),
          failNetwork: () => reject(new TypeError('Failed to fetch')),
        });
      });
    }
    return Promise.resolve(response(404, { error: 'not found' }));
  };

  return {
    fetch,
    state,
    requests,
    votes,
    /** Vote POSTs sent so far. */
    votePosts: () => requests.filter((r) => r.method === 'POST'),
    lastVote(): PendingVote {
      const vote = votes.at(-1);
      if (!vote) throw new Error('no vote sent');
      return vote;
    },
  };
}

export function accepted(pollId: string, optionId: string, memberId = 'member-a') {
  return {
    vote_id: 'vote-1',
    poll_id: pollId,
    member_id: memberId,
    option_id: optionId,
    accepted_at_seq: 2,
  };
}
