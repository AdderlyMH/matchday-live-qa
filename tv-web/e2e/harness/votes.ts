/**
 * Watches (and can hold) the member's vote requests: every POST to
 * /vote/polls/:id/votes, with its Idempotency-Key and the answer it got.
 * Holding is done with request interception, so the request really waits in
 * the browser until the test releases it (VOTE-004).
 */
import type { HTTPRequest, Page } from 'puppeteer';
import { WAIT_MS } from './env';
import { isVotePost } from './vote-url';

export { isVotePost } from './vote-url';

export interface VoteAttempt {
  url: string;
  idempotencyKey: string | null;
  body: unknown;
  /** HTTP status, or null while held or when the request failed without an answer. */
  status: number | null;
  idempotentReplay: boolean;
  failure: string | null;
}

export interface VoteWatch {
  attempts: VoteAttempt[];
  /** Requests waiting while held. */
  held(): number;
  /** Resolves once `count` vote requests have been seen (a condition, bounded by WAIT_MS). */
  waitForAttempts(count: number): Promise<void>;
  /** Resolves once `done(attempts)` holds; re-checked on every request, response and failure. */
  waitUntil(done: (attempts: readonly VoteAttempt[]) => boolean, what: string): Promise<void>;
  /** Lets every held request through and stops holding. */
  release(): Promise<void>;
}

export async function watchVotes(page: Page, options: { hold: boolean }): Promise<VoteWatch> {
  const attempts: VoteAttempt[] = [];
  const byRequest = new Map<HTTPRequest, VoteAttempt>();
  const waiting: HTTPRequest[] = [];
  let holding = options.hold;
  const waiters = new Set<() => void>();

  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.isInterceptResolutionHandled()) return;
    if (isVotePost(request.method(), request.url())) {
      const attempt: VoteAttempt = {
        url: request.url(),
        idempotencyKey: request.headers()['idempotency-key'] ?? null,
        body: JSON.parse(request.postData() ?? 'null') as unknown,
        status: null,
        idempotentReplay: false,
        failure: null,
      };
      attempts.push(attempt);
      byRequest.set(request, attempt);
      for (const check of [...waiters]) check();
      if (holding) {
        waiting.push(request);
        return;
      }
    }
    void request.continue();
  });
  page.on('response', (response) => {
    const attempt = byRequest.get(response.request());
    if (!attempt) return;
    attempt.status = response.status();
    attempt.idempotentReplay = response.headers()['idempotent-replay'] === 'true';
    for (const check of [...waiters]) check();
  });
  page.on('requestfailed', (request) => {
    const attempt = byRequest.get(request);
    if (attempt) attempt.failure = request.failure()?.errorText ?? 'failed';
    for (const check of [...waiters]) check();
  });

  function waitUntil(done: (all: readonly VoteAttempt[]) => boolean, what: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const signal = AbortSignal.timeout(WAIT_MS);
      const check = () => {
        if (!done(attempts)) return;
        waiters.delete(check);
        resolve();
      };
      signal.addEventListener('abort', () => {
        waiters.delete(check);
        reject(
          new Error(
            `vote requests: no ${what} within ${WAIT_MS} ms (saw ${JSON.stringify(attempts)})`,
          ),
        );
      });
      waiters.add(check);
      check();
    });
  }

  return {
    attempts,
    held: () => waiting.length,
    waitForAttempts: (count) => waitUntil((all) => all.length >= count, `${count} vote request(s)`),
    waitUntil,
    async release() {
      holding = false;
      await Promise.all(waiting.splice(0).map((request) => request.continue()));
    },
  };
}

/** Holds every vote POST until release() (VOTE-004). */
export function holdVoteRequests(page: Page): Promise<VoteWatch> {
  return watchVotes(page, { hold: true });
}
