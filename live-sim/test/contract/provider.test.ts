/**
 * live-sim as a contract provider (ADR 0013).
 *
 * 1. Every consumer pact for live-sim in contracts/pacts is verified with
 *    Pact's verifier against a real live-sim: HTTP interactions hit the
 *    server, and each message is built by the real engine and sent on a real
 *    GET /live socket in the interaction's provider state, never copied from
 *    the pact.
 *    A fresh server per test, so a failure cannot leak into the next test.
 * 2. Every worked example live-sim documents (contracts/asyncapi/live-sim.yaml
 *    and the live-sim HTTP examples) comes out of the same code path with the
 *    same shape and validates against the strict schema.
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
import { FULL_MATCH, startServer } from '../helpers/server';
import type { TestServer } from '../helpers/server';

/** Virtual ms of the full-match-demo moments the states name. */
const POLL_OPEN_AT = 2_760_000;
const FIRST_GOAL_AT = 754_000;
const FULL_TIME_AT = 6_300_000;

/**
 * Drives a real live-sim (full-match-demo, manual clock, control API on) into
 * the provider states the pacts and examples name, and records what it sends.
 */
class LiveSimProvider implements ExampleSubject {
  readonly provider = 'live-sim' as const;
  private run = 0;

  constructor(private readonly server: TestServer) {}

  get baseUrl(): string {
    return this.server.baseUrl;
  }

  async setUp(state: ProviderState): Promise<void> {
    // Every state starts from a fresh run of full-match-demo, so states never leak.
    const load = await this.server.post<{ snapshot: { run: number } }>('/control/load', {
      scenario: FULL_MATCH,
    });
    if (load.status !== 200) throw new Error(`load ${FULL_MATCH}: ${load.status}`);
    this.run = load.body.snapshot.run;
    switch (state.name) {
      case 'full-match-demo is loaded':
      case 'full-match-demo has a new run and the client was on the previous one':
      case 'full-match-demo emits an event':
        return;
      case 'the half-time poll of full-match-demo is open':
        await this.advance(POLL_OPEN_AT);
        return;
      case 'full-match-demo has emitted events up to the first goal':
        await this.advance(FIRST_GOAL_AT);
        return;
      default:
        throw new Error(`live-sim has no provider state "${state.name}"`);
    }
  }

  async produce(state: ProviderState): Promise<Json[]> {
    await this.setUp(state);
    switch (state.name) {
      case 'full-match-demo has a new run and the client was on the previous one': {
        const client = await this.server.connect(`?since=0&run=${this.run - 1}`);
        return (await client.waitForMessages(1)) as unknown as Json[];
      }
      case 'full-match-demo has emitted events up to the first goal': {
        // The client applied seq 1 (kick-off); it gets resumed, then the goal.
        const client = await this.server.connect(`?since=1&run=${this.run}`);
        return (await client.waitForMessages(2)) as unknown as Json[];
      }
      case 'full-match-demo emits an event': {
        // Play the whole match: every event type is emitted at least once, by the engine.
        const client = await this.server.connect();
        await client.waitForSnapshot();
        await this.advance(FULL_TIME_AT);
        await client.waitForEvents(11);
        return client.messages.slice(1) as unknown as Json[];
      }
      default: {
        const client = await this.server.connect();
        return (await client.waitForMessages(1)) as unknown as Json[];
      }
    }
  }

  async request(request: HttpRequestExample) {
    const response = await fetch(`${this.baseUrl}${request.path}`, { method: request.method });
    return { status: response.status, body: (await response.json()) as Json };
  }

  private async advance(ms: number): Promise<void> {
    const response = await this.server.post('/control/advance', { ms });
    if (response.status !== 200) throw new Error(`advance ${ms}: ${response.status}`);
  }
}

describe('live-sim as a contract provider', () => {
  let server: TestServer;
  let subject: LiveSimProvider;

  beforeEach(async () => {
    server = await startServer({ scenario: FULL_MATCH });
    subject = new LiveSimProvider(server);
  });

  afterEach(async () => {
    await server.close();
  });

  const pacts = pactsFor('live-sim');

  test('verifies a pact from every consumer of live-sim (contracts/src/pact-files.ts)', () => {
    expect(pacts.map((p) => p.consumer)).toEqual(EXPECTED_CONSUMERS['live-sim']);
  });

  // contracts/provider-states.yaml: every state a pact or an example may name is one this provider can set up.
  test.each(exampleStates('live-sim').map((s) => [s.name, s] as const))(
    'sets up the provider state "%s"',
    async (_name, state) => {
      await expect(subject.setUp(state)).resolves.toBeUndefined();
    },
  );

  test.each(pacts.map((p) => [p.consumer, p] as const))(
    'honours the pact with %s (Pact verifier, messages from the real engine)',
    async (_consumer, pact) => {
      await expect(verifyPact(pact, subject)).resolves.toBe(pact.interactions.length);
    },
  );

  const validator = new SchemaValidator();
  test.each(providerExamples('live-sim').map((e) => [e.source, e] as const))(
    'produces the documented example %s',
    async (_source, example) => {
      expect(await checkExample(example, subject, validator)).toEqual([]);
    },
  );
});
