/** Which requests are member votes (pure: unit-tested without a browser). */

const VOTE_POST = /\/vote\/polls\/[^/]+\/votes(\?|$)/;

export function isVotePost(method: string, url: string): boolean {
  return method === 'POST' && VOTE_POST.test(new URL(url).pathname);
}
