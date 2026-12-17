/**
 * tv-web as a Pact consumer (ADR 0013). Each consumer test writes one pact
 * file in contracts/pacts, from scratch on every run, so an interaction that
 * a test no longer declares does not linger. The pact holds only what tv-web
 * reads: types for values it shows or counts, exact values for the ones it
 * branches on (message and event types, poll states, error codes).
 */
import './pact-env';
import fs from 'node:fs';
import path from 'node:path';
import { PactV4 } from '@pact-foundation/pact';

export const PACT_DIR = path.resolve(__dirname, '../../../contracts/pacts');
export const CONSUMER = 'tv-web';

export function freshPact(provider: 'live-sim' | 'vote-service'): PactV4 {
  fs.rmSync(path.join(PACT_DIR, `${CONSUMER}-${provider}.json`), { force: true });
  return new PactV4({ consumer: CONSUMER, provider, dir: PACT_DIR, logLevel: 'error' });
}

/** The message as the provider would send it on the socket: JSON text. */
export function wire(content: unknown): string {
  return JSON.stringify(content);
}
