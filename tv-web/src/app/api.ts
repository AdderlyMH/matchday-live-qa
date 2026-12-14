/**
 * HTTP calls to live-sim and vote-service, over an injected fetch so tests
 * use a fake backend.
 */
import { parsePollsResponse, parseTimeResponse } from '../logic/messages';
import type { PollConfigWire, TimeResponse } from '../logic/messages';
import { toHttpUrl } from '../logic/socket';
import type { SendVote } from '../logic/vote-flow';
import type { Settings } from './settings';

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponseLike {
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (url: string, init?: FetchInit) => Promise<HttpResponseLike>;

export interface Api {
  /** live-sim `GET /polls`: every poll's configuration, before its poll_open arrives (R-01). */
  getPolls(): Promise<PollConfigWire[]>;
  /** live-sim `GET /time`: server virtual time and clock mode (R-05). */
  getTime(): Promise<TimeResponse>;
  /** vote-service `POST /polls/:id/votes`. */
  sendVote: SendVote;
}

const ok = (status: number) => status >= 200 && status < 300;

export function createApi(settings: Settings, pageUrl: string, fetch: FetchLike): Api {
  const live = (path: string) => toHttpUrl(settings.live, path, pageUrl);
  const vote = (path: string) => toHttpUrl(settings.vote, path, pageUrl);

  async function getJson(path: string): Promise<unknown> {
    const response = await fetch(live(path));
    if (!ok(response.status)) throw new Error(`GET ${path}: ${response.status}`);
    return response.json();
  }

  return {
    async getPolls() {
      const polls = parsePollsResponse(await getJson('/polls'));
      if (!polls) throw new Error('GET /polls: unreadable body');
      return polls;
    },
    async getTime() {
      const time = parseTimeResponse(await getJson('/time'));
      if (!time) throw new Error('GET /time: unreadable body');
      return time;
    },
    async sendVote(request) {
      const response = await fetch(vote(`/polls/${encodeURIComponent(request.pollId)}/votes`), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': request.idempotencyKey },
        body: JSON.stringify({ member_id: request.memberId, option_id: request.optionId }),
      });
      const body = await response.json().catch(() => null);
      return { status: response.status, body };
    },
  };
}

/** window.crypto, or a fake: fills the array with random bytes in place. */
export interface RandomSource {
  getRandomValues(array: Uint8Array<ArrayBuffer>): unknown;
}

/**
 * Makes one Idempotency-Key per poll: `<member>.<poll>.<128 random bits in hex>`,
 * at most 200 visible ASCII characters (vote-service's rule). Works on plain
 * http too (crypto.randomUUID needs a secure context; getRandomValues does not).
 */
export function createKeyMaker(member: string, random: RandomSource): (pollId: string) => string {
  return (pollId) => {
    const bytes = new Uint8Array(16);
    random.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const prefix = `${member}.${pollId}`.replace(/[^\x21-\x7e]/g, '_').slice(0, 200 - 33);
    return `${prefix}.${hex}`;
  };
}
