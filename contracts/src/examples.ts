/**
 * The worked examples: every message example in the AsyncAPI documents and
 * every HTTP example in examples/http.yaml, in one shape. Tests validate them
 * against their schemas; provider tests rebuild each one from real code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { isObject } from './json';
import type { Json, JsonObject } from './json';
import { ASYNCAPI_DIR, EXAMPLES_DIR } from './paths';
import type { Provider } from './info';

export interface ProviderState {
  name: string;
  params?: JsonObject;
}

export interface HttpRequestExample {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Json;
}

export interface ContractExample {
  provider: Provider;
  /** Where it is written, for messages: `asyncapi/live-sim.yaml#event/goal`. */
  source: string;
  /** Schema name (file without `.json`). */
  schema: string;
  name: string;
  /** The message, or the HTTP body. */
  payload: Json;
  /** Absent for examples no provider can produce (a client request). */
  providerState?: ProviderState;
  request?: HttpRequestExample;
  status?: number;
}

export const ASYNCAPI_DOCUMENTS: Record<Provider, string> = {
  'live-sim': path.join(ASYNCAPI_DIR, 'live-sim.yaml'),
  'vote-service': path.join(ASYNCAPI_DIR, 'vote-service.yaml'),
};

function readYaml(file: string): JsonObject {
  const doc = parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!isObject(doc)) throw new Error(`${file}: not a YAML mapping`);
  return doc;
}

function providerState(value: Json | undefined, where: string): ProviderState | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || typeof value.name !== 'string') {
    throw new Error(`${where}: x-provider-state needs a name`);
  }
  if (value.params !== undefined && !isObject(value.params)) {
    throw new Error(`${where}: x-provider-state params must be a mapping`);
  }
  return value.params === undefined
    ? { name: value.name }
    : { name: value.name, params: value.params };
}

/** `../schemas/live-sim.ws.event.json` -> `live-sim.ws.event`. */
export function schemaNameOfRef(ref: string): string {
  const match = /^\.\.\/schemas\/([^/]+)\.json$/.exec(ref);
  if (!match) throw new Error(`payload $ref ${ref} is not ../schemas/<name>.json`);
  return match[1]!;
}

/** Every message example of one AsyncAPI document (components.messages.*.examples). */
export function asyncApiExamples(provider: Provider): ContractExample[] {
  const file = ASYNCAPI_DOCUMENTS[provider];
  const doc = readYaml(file);
  const messages = (doc.components as JsonObject | undefined)?.messages;
  if (!isObject(messages)) throw new Error(`${file}: no components.messages`);
  const out: ContractExample[] = [];
  for (const [id, message] of Object.entries(messages)) {
    if (!isObject(message)) continue;
    const payload = message.payload as JsonObject | undefined;
    const ref = (payload?.schema as JsonObject | undefined)?.$ref;
    if (typeof ref !== 'string')
      throw new Error(`${file}: message ${id} has no payload.schema.$ref`);
    const examples = Array.isArray(message.examples) ? message.examples : [];
    // AsyncAPI allows extensions on a message, not on its examples: states are keyed by example name.
    const states = isObject(message['x-provider-states']) ? message['x-provider-states'] : {};
    for (const example of examples) {
      if (!isObject(example) || typeof example.name !== 'string') {
        throw new Error(`${file}: message ${id} has an example without a name`);
      }
      const source = `asyncapi/${path.basename(file)}#${id}/${example.name}`;
      const state = providerState(states[example.name], source);
      out.push({
        provider,
        source,
        schema: schemaNameOfRef(ref),
        name: example.name,
        payload: example.payload ?? null,
        ...(state ? { providerState: state } : {}),
      });
    }
  }
  return out;
}

/** Every example in examples/http.yaml. */
export function httpExamples(
  file: string = path.join(EXAMPLES_DIR, 'http.yaml'),
): ContractExample[] {
  const doc = readYaml(file);
  if (!Array.isArray(doc.examples)) throw new Error(`${file}: examples must be a list`);
  return doc.examples.map((example, i) => {
    if (
      !isObject(example) ||
      typeof example.schema !== 'string' ||
      typeof example.name !== 'string'
    ) {
      throw new Error(`${file}: examples[${i}] needs schema and name`);
    }
    const provider = example.schema.split('.')[0] as Provider;
    const source = `examples/http.yaml#${example.schema}/${example.name}`;
    const state = providerState(example['x-provider-state'], source);
    return {
      provider,
      source,
      schema: example.schema,
      name: example.name,
      payload: example.body ?? null,
      ...(state ? { providerState: state } : {}),
      ...(isObject(example.request)
        ? { request: example.request as unknown as HttpRequestExample }
        : {}),
      ...(typeof example.status === 'number' ? { status: example.status } : {}),
    };
  });
}

/** Every example, messages first. */
export function allExamples(): ContractExample[] {
  return [...asyncApiExamples('live-sim'), ...asyncApiExamples('vote-service'), ...httpExamples()];
}
