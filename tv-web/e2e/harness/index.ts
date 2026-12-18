/**
 * The e2e harness as a library: what other suites may import to drive the
 * real tv-web in a browser, with the same session setup, recorder invariants
 * (I1-I4), DOM helpers, vote watching and failure artifacts as the e2e suite.
 * Its first user is the chaos workspace (phase 6B, docs/adr/0014), which puts
 * Toxiproxy where the e2e suite puts tools/net-switch:
 *
 *   const preview = await startPreview({ liveSimTarget, voteTarget });
 *   const browser = await launchBrowser();
 *   const owned = newOwned();
 *   const session = await openSession({ scenario }, owned, {
 *     previewUrl: preview.url, browserWSEndpoint: browser.wsEndpoint(),
 *     liveSimUrl, voteUrl,               // control calls, straight to the services
 *   });
 *   ... checks ...
 *   await expectNoInvariantViolations(session.page);
 *   await closeOwned(owned);
 *
 * Nothing here changes what the e2e suite does; it imports the same modules.
 */
export { artifactFolderName, dumpArtifacts } from './artifacts';
export type { ArtifactOptions, ArtifactSource } from './artifacts';
export * from './dom';
export { WAIT_MS } from './env';
export { noNetSwitch } from './net-stub';
export { freePort, launchBrowser, previewProxyEnv, startPreview } from './preview';
export type { Preview, PreviewOptions } from './preview';
export { formatViolations, installRecorder } from './recorder';
export type { RecorderLog, RecorderState, RecorderViolation } from './recorder';
export { closeOwned, expectNoInvariantViolations, newOwned, openSession } from './session';
export type { Owned, Session, SessionEnv, SessionOptions } from './session';
export { StackClient, VirtualTimeline } from './stack-client';
export type { Arrival, ControlCall, LiveEvent, PollView, Vote } from './stack-client';
export { holdVoteRequests, isVotePost, watchVotes } from './votes';
export type { VoteAttempt, VoteWatch } from './votes';
