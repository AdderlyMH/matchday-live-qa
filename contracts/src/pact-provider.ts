/**
 * Provider verification with Pact's own verifier (pact-core, Rust): every
 * consumer pact for a provider in contracts/pacts is replayed against the real
 * provider. HTTP interactions go to the running provider; each message
 * interaction asks the provider test to build the message from its real code
 * path in the interaction's provider state. A failure names the consumer, the
 * interaction and the mismatch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Verifier } from '@pact-foundation/pact';
import { isObject } from './json';
import type { Json, JsonObject } from './json';
import type { ProviderState } from './examples';
import { PACTS_DIR } from './paths';
import type { Provider } from './info';
import { pickMessage } from './shape';

export interface ProviderUnderTest {
  provider: Provider;
  /** The running provider, for HTTP interactions. */
  baseUrl: string;
  /** Puts the provider in a state (an HTTP interaction's `given`). */
  setUp(state: ProviderState): Promise<void>;
  /** Puts the provider in a state, acts, and returns every message the real code sent, in order. */
  produce(state: ProviderState): Promise<Json[]>;
}

interface PactInteraction {
  type: string;
  description: string;
  providerStates?: { name: string; params?: JsonObject }[];
  contents?: { content?: Json };
}

export interface PactFile {
  file: string;
  consumer: string;
  provider: string;
  interactions: PactInteraction[];
}

/** Every pact in `dir` whose provider is `provider` (`<consumer>-<provider>.json`). */
export function pactsFor(provider: Provider, dir: string = PACTS_DIR): PactFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      const pact = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        consumer: { name: string };
        provider: { name: string };
        interactions: PactInteraction[];
      };
      return {
        file,
        consumer: pact.consumer.name,
        provider: pact.provider.name,
        interactions: pact.interactions,
      };
    })
    .filter((pact) => pact.provider === provider);
}

function stateOf(interaction: PactInteraction): ProviderState {
  const state = interaction.providerStates?.[0];
  if (!state) throw new Error(`interaction "${interaction.description}" has no provider state`);
  return state.params ? { name: state.name, params: state.params } : { name: state.name };
}

interface InteractionResult {
  consumer?: string;
  description?: string;
  providerStates?: string[];
  result?: string;
  mismatch?: { mismatches?: { path?: string; mismatch?: string }[]; message?: string };
}

/** Pact's error carries a JSON report; turn it into one line per failed interaction. */
export function describeFailure(error: unknown, pact: PactFile): string {
  const text = error instanceof Error ? error.message : String(error);
  let results: InteractionResult[] = [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isObject(parsed) && Array.isArray(parsed.interactionResults)) {
      results = parsed.interactionResults as unknown as InteractionResult[];
    }
  } catch {
    // Not Pact's JSON report: show the error as it is.
  }
  const failed = results.filter((r) => r.result !== 'OK');
  if (failed.length === 0) {
    return `provider verification of ${path.basename(pact.file)} failed: ${text}`;
  }
  const lines = [
    `${pact.provider} does not honour the pact with ${pact.consumer} (${path.basename(pact.file)}):`,
  ];
  for (const r of failed) {
    const given = r.providerStates?.length ? ` given "${r.providerStates.join('", "')}"` : '';
    lines.push(
      `  consumer ${r.consumer ?? pact.consumer}, interaction "${r.description}"${given}:`,
    );
    const mismatches = r.mismatch?.mismatches ?? [];
    if (mismatches.length === 0) lines.push(`    ${r.mismatch?.message ?? 'failed'}`);
    for (const m of mismatches) lines.push(`    ${m.path ?? '$'}: ${m.mismatch ?? 'mismatch'}`);
  }
  return lines.join('\n');
}

/** Verifies one pact file. Resolves with the number of interactions; rejects with a readable error. */
export async function verifyPact(pact: PactFile, subject: ProviderUnderTest): Promise<number> {
  process.env.PACT_DO_NOT_TRACK = 'true'; // no usage telemetry from pact-core

  const stateHandlers: Record<string, { setup: (params?: unknown) => Promise<void> }> = {};
  const messageProviders: Record<string, () => Promise<Json>> = {};
  for (const interaction of pact.interactions) {
    const state = stateOf(interaction);
    stateHandlers[state.name] = {
      setup: (params) =>
        subject.setUp(isObject(params) ? { name: state.name, params } : { name: state.name }),
    };
    if (interaction.type === 'Asynchronous/Messages') {
      const expected = interaction.contents?.content ?? null;
      messageProviders[interaction.description] = async () => {
        const produced = await subject.produce(state);
        const message = pickMessage(expected, produced);
        if (message === undefined) {
          throw new Error(
            `in state "${state.name}" the provider sent no message like the one in ` +
              `"${interaction.description}"; it sent: ${JSON.stringify(produced)}`,
          );
        }
        return message;
      };
    }
  }

  try {
    await new Verifier({
      provider: subject.provider,
      providerBaseUrl: subject.baseUrl,
      pactUrls: [pact.file],
      stateHandlers,
      messageProviders,
      logLevel: 'error',
    }).verifyProvider();
  } catch (error) {
    throw new Error(describeFailure(error, pact), { cause: error });
  }
  return pact.interactions.length;
}
