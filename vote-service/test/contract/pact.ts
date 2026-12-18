/**
 * vote-service as a Pact consumer of live-sim (ADR 0013, phase 5B). The
 * consumer test writes contracts/pacts/vote-service-live-sim.json from scratch
 * on every run, so an interaction the test no longer declares does not linger.
 */
import './pact-env';
import fs from 'node:fs';
import path from 'node:path';
import { PactV4 } from '@pact-foundation/pact';

export const PACT_DIR = path.resolve(__dirname, '../../../contracts/pacts');
export const CONSUMER = 'vote-service';

export function freshPact(provider: 'live-sim'): PactV4 {
  fs.rmSync(path.join(PACT_DIR, `${CONSUMER}-${provider}.json`), { force: true });
  return new PactV4({ consumer: CONSUMER, provider, dir: PACT_DIR, logLevel: 'error' });
}

/** The message as live-sim sends it on the socket: JSON text. */
export function wire(content: unknown): string {
  return JSON.stringify(content);
}
