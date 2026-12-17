/**
 * The provider's own promise: every worked example (AsyncAPI messages and
 * HTTP examples) must come out of the provider's real code path in its
 * x-provider-state, with the same shape, and validate against the strict
 * schema. Pacts only hold what a consumer reads; this catches a change to a
 * field no consumer reads yet (for example `final` on the last tally).
 */
import { allExamples } from './examples';
import type { ContractExample, HttpRequestExample } from './examples';
import type { Json } from './json';
import type { ProviderUnderTest } from './pact-provider';
import type { Provider } from './info';
import { pickMessage, shapeDifferences } from './shape';
import type { SchemaValidator } from './validate';

export interface HttpAnswer {
  status: number;
  body: Json;
}

export interface ExampleSubject extends ProviderUnderTest {
  /** Sends an HTTP example's request to the running provider. */
  request(request: HttpRequestExample): Promise<HttpAnswer>;
}

/** The examples a provider must be able to produce (those with a provider state). */
export function providerExamples(provider: Provider): ContractExample[] {
  return allExamples().filter((e) => e.provider === provider && e.providerState !== undefined);
}

/** Every way the real answer differs from the example; empty when it matches. */
export async function checkExample(
  example: ContractExample,
  subject: ExampleSubject,
  validator: SchemaValidator,
): Promise<string[]> {
  const state = example.providerState;
  if (!state) return [`${example.source}: no x-provider-state, so no provider can produce it`];

  let actual: Json | undefined;
  const problems: string[] = [];
  if (example.request) {
    await subject.setUp(state);
    const answer = await subject.request(example.request);
    if (example.status !== undefined && answer.status !== example.status) {
      problems.push(`status: expected ${example.status}, got ${answer.status}`);
    }
    actual = answer.body;
  } else {
    const produced = await subject.produce(state);
    actual = pickMessage(example.payload, produced);
    if (actual === undefined) {
      return [
        `in state "${state.name}" the provider sent no message like this example; it sent: ${JSON.stringify(produced)}`,
      ];
    }
  }

  problems.push(...shapeDifferences(example.payload, actual));
  const strict = validator.validate(example.schema, actual);
  problems.push(...strict.errors.map((e) => `strict schema ${example.schema}: ${e}`));
  return problems.map((p) => `${example.source} (given "${state.name}"): ${p}`);
}
