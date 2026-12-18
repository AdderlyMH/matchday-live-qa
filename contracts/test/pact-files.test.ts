/**
 * The committed pacts themselves, from every platform (ADR 0013, phase 5B):
 * valid Pact V4, the expected files, provider states the providers know, and
 * one meaning per interaction description. Each check is also shown to bite
 * on a broken copy.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allExamples } from '../src/examples';
import type { JsonObject } from '../src/json';
import {
  crossPactProblems,
  exampleStates,
  EXPECTED_CONSUMERS,
  PACT_V4_SCHEMA_FILE,
  PactSchemaValidator,
  pactFileProblems,
  patchPactV4Schema,
  providerStateProblems,
  publishedPactV4Schema,
  readPacts,
  readProviderStates,
} from '../src/pact-files';
import type { PactDocument, ProviderStates } from '../src/pact-files';

const pacts = readPacts();
const validator = new PactSchemaValidator();

/** A Pact JS style HTTP interaction (no contentTypeHint, no transport). */
const httpInteraction = (): JsonObject => ({
  description: 'a request for the server time',
  pending: false,
  providerStates: [{ name: 'full-match-demo is loaded' }],
  request: { method: 'GET', path: '/time' },
  response: {
    status: 200,
    body: { content: { virtual_ms: 0 }, contentType: 'application/json', encoded: false },
    matchingRules: {
      body: { '$.virtual_ms': { combine: 'AND', matchers: [{ match: 'integer' }] } },
    },
  },
  type: 'Synchronous/HTTP',
});

const messageInteraction = (): JsonObject => ({
  contents: {
    content: { type: 'resumed', from_seq: 1, run: 1 },
    contentType: 'application/json',
    encoded: false,
  },
  description: 'a resume on the same run',
  pending: false,
  providerStates: [{ name: 'full-match-demo has emitted events up to the first goal' }],
  type: 'Asynchronous/Messages',
});

function pactOf(interactions: JsonObject[], consumer = 'ios', provider = 'live-sim'): JsonObject {
  return {
    consumer: { name: consumer },
    provider: { name: provider },
    interactions,
    metadata: { pactSpecification: { version: '4.0' } },
  };
}

function doc(name: string, json: JsonObject): PactDocument {
  return { name, json };
}

describe('the vendored Pact V4 schema', () => {
  test('is the published file, byte for byte (SHA-256)', () => {
    expect(() => publishedPactV4Schema()).not.toThrow();
    const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pact-schema-')), 'schema.json');
    fs.writeFileSync(
      copy,
      fs.readFileSync(PACT_V4_SCHEMA_FILE, 'utf8').replace('Pact V4', 'Pact V5'),
    );
    expect(() => publishedPactV4Schema(copy)).toThrow(/SHA-256/);
  });

  test('patch 1: the published schema refuses a body without contentTypeHint (OPTIONAL in the spec); the patched one accepts it', () => {
    const published = new PactSchemaValidator(publishedPactV4Schema());
    expect(published.problems(pactOf([httpInteraction()]))).toEqual(
      expect.arrayContaining([expect.stringContaining('contentTypeHint')]),
    );
    expect(validator.problems(pactOf([httpInteraction()]))).toEqual([]);
  });

  test('patch 2: the published schema refuses `transport` on an HTTP interaction (Pact JVM writes it); the patched one accepts it', () => {
    const withHint = httpInteraction();
    ((withHint.response as JsonObject).body as JsonObject).contentTypeHint = 'TEXT';
    const jvm = { ...withHint, transport: 'http' };
    const published = new PactSchemaValidator(publishedPactV4Schema());
    expect(published.problems(pactOf([withHint]))).toEqual([]);
    expect(published.problems(pactOf([jvm]))).toEqual(
      expect.arrayContaining([expect.stringContaining('"additionalProperty":"transport"')]),
    );
    expect(validator.problems(pactOf([jvm]))).toEqual([]);
  });

  test('a patch that no longer applies fails loudly instead of being dropped', () => {
    const patched = patchPactV4Schema(publishedPactV4Schema());
    expect(() => patchPactV4Schema(patched)).toThrow(/patch 1/);
  });

  test('the patched schema still refuses broken pacts', () => {
    const noConsumer = pactOf([messageInteraction()]);
    delete noConsumer.consumer;
    expect(validator.problems(noConsumer)).not.toEqual([]);
    const noContents = messageInteraction();
    delete noContents.contents;
    expect(validator.problems(pactOf([noContents]))).not.toEqual([]);
    expect(
      validator.problems(pactOf([{ ...messageInteraction(), type: 'Asynchronous/Letters' }])),
    ).not.toEqual([]);
    const badRule = messageInteraction();
    badRule.matchingRules = {
      body: { '$.run': { combine: 'AND', matchers: [{ match: 'type', min: 'one' }] } },
    };
    expect(validator.problems(pactOf([badRule]))).not.toEqual([]);
    expect(validator.problems(pactOf([{ ...httpInteraction(), unknown: true }]))).not.toEqual([]);
  });
});

describe('every committed pact (all platforms)', () => {
  test('there are pacts from every consumer', () => {
    expect(pacts.map((p) => p.name)).toEqual([
      'android-live-sim.json',
      'android-vote-service.json',
      'ios-live-sim.json',
      'ios-vote-service.json',
      'tv-web-live-sim.json',
      'tv-web-vote-service.json',
      'vote-service-live-sim.json',
    ]);
  });

  test.each(pacts.map((p) => [p.name, p] as const))('%s is a valid Pact V4 file', (_name, pact) => {
    expect(validator.problems(pact.json)).toEqual([]);
  });

  test('the files are the expected ones, each named after its consumer and provider, with unique descriptions', () => {
    expect(pactFileProblems(pacts)).toEqual([]);
  });

  test('every provider state an interaction or a worked example names is known to its provider, with its params; every known state is used', () => {
    expect(providerStateProblems(pacts, allExamples())).toEqual([]);
  });

  test('the same description means the same interaction in every pact for a provider', () => {
    expect(crossPactProblems(pacts)).toEqual([]);
  });

  test('messages every client reads have the same description in every pact (tv-web names them first)', () => {
    const descriptions = (name: string) =>
      new Set(
        ((pacts.find((p) => p.name === name)?.json.interactions ?? []) as JsonObject[]).map(
          (i) => i.description,
        ),
      );
    const tvWeb = descriptions('tv-web-live-sim.json');
    for (const name of ['android-live-sim.json', 'ios-live-sim.json']) {
      expect([...descriptions(name)].sort()).toEqual([...tvWeb].sort());
    }
    const tvWebVotes = descriptions('tv-web-vote-service.json');
    for (const name of ['android-vote-service.json', 'ios-vote-service.json']) {
      expect([...descriptions(name)].sort()).toEqual([...tvWebVotes].sort());
    }
  });
});

describe('the pact checks bite', () => {
  const states: ProviderStates = {
    'live-sim': {
      'full-match-demo is loaded': { description: 'd', params: {} },
      'full-match-demo emits an event': { description: 'd', params: { type: 'goal' } },
    },
    'vote-service': { 'poll-1 is open': { description: 'd', params: {} } },
  };

  test('a missing, unexpected or misnamed pact file, a duplicate description, a second provider state', () => {
    const twice = pactOf([messageInteraction(), messageInteraction()]);
    const twoStates = messageInteraction();
    twoStates.providerStates = [{ name: 'a' }, { name: 'b' }];
    expect(
      pactFileProblems(
        [
          doc('ios-live-sim.json', twice),
          doc('ios-vote-service.json', pactOf([twoStates], 'android', 'vote-service')),
          doc('web-live-sim.json', pactOf([], 'web')),
        ],
        { 'live-sim': ['ios'], 'vote-service': ['ios', 'tv-web'] },
      ),
    ).toEqual([
      'tv-web-vote-service.json: missing',
      'ios-live-sim.json: two interactions are described "a resume on the same run"',
      'ios-vote-service.json: holds consumer android and provider vote-service',
      'ios-vote-service.json: "a resume on the same run" needs exactly one provider state',
      'web-live-sim.json: not an expected pact (ios-live-sim.json, ios-vote-service.json, tv-web-vote-service.json)',
    ]);
  });

  test('an unknown state, wrong params, an unknown provider and an unused state', () => {
    const unknown = httpInteraction();
    unknown.providerStates = [{ name: 'full-match-demo is paused' }];
    const noParams = messageInteraction();
    noParams.providerStates = [{ name: 'full-match-demo emits an event' }];
    expect(
      providerStateProblems(
        [
          doc('ios-live-sim.json', pactOf([unknown, noParams])),
          doc('ios-other.json', pactOf([], 'ios', 'other')),
        ],
        [],
        states,
      ),
    ).toEqual([
      'ios-live-sim.json "a request for the server time": live-sim has no provider state "full-match-demo is paused" (contracts/provider-states.yaml)',
      'ios-live-sim.json "a resume on the same run": state "full-match-demo emits an event" takes params [type], got []',
      'ios-other.json: unknown provider other',
      'live-sim state "full-match-demo is loaded" is listed but no pact or example uses it',
      'vote-service state "poll-1 is open" is listed but no pact or example uses it',
    ]);
  });

  test('a worked example with an unknown state is caught too', () => {
    expect(
      providerStateProblems(
        [],
        [
          {
            provider: 'vote-service',
            source: 'examples/http.yaml#x',
            schema: 's',
            name: 'x',
            payload: null,
            providerState: { name: 'poll-1 is open', params: { extra: 1 } },
          },
        ],
        states,
      ),
    ).toContain('examples/http.yaml#x: state "poll-1 is open" takes params [], got [extra]');
  });

  test('the same description with another type or another state in two pacts', () => {
    const other = messageInteraction();
    other.providerStates = [{ name: 'full-match-demo is loaded' }];
    expect(
      crossPactProblems([
        doc('android-live-sim.json', pactOf([messageInteraction()], 'android')),
        doc('ios-live-sim.json', pactOf([other])),
        doc('tv-web-vote-service.json', pactOf([other], 'tv-web', 'vote-service')),
      ]),
    ).toEqual([
      'live-sim "a resume on the same run": android-live-sim.json has Asynchronous/Messages given ' +
        '[{"name":"full-match-demo has emitted events up to the first goal","params":{}}], ' +
        'ios-live-sim.json has Asynchronous/Messages given [{"name":"full-match-demo is loaded","params":{}}]',
    ]);
  });
});

describe('contracts/provider-states.yaml', () => {
  test('lists states for both providers, with example params the provider tests use', () => {
    const states = readProviderStates();
    expect(Object.keys(states).sort()).toEqual(Object.keys(EXPECTED_CONSUMERS).sort());
    expect(exampleStates('vote-service', states)).toContainEqual({
      name: 'poll-1 is open and a member voted',
      params: {
        member_id: 'member-a',
        option_id: 'option-a',
        idempotency_key: 'member-a.poll-1.0f3c9a7e',
      },
    });
    expect(exampleStates('live-sim', states)).toContainEqual({ name: 'full-match-demo is loaded' });
  });

  test('a broken file is refused with its reason', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'states-'));
    const write = (text: string) => {
      const file = path.join(dir, 'states.yaml');
      fs.writeFileSync(file, text);
      return file;
    };
    expect(() => readProviderStates(write('- a list'))).toThrow(/not a mapping/);
    expect(() => readProviderStates(write('live-sim: {}\n'))).toThrow(/no states for vote-service/);
    expect(() => readProviderStates(write('live-sim:\n  a: {}\nvote-service: {}\n'))).toThrow(
      /needs a description/,
    );
    expect(() =>
      readProviderStates(
        write('live-sim:\n  a: { description: d, params: [1] }\nvote-service: {}\n'),
      ),
    ).toThrow(/params must be a mapping/);
  });
});
