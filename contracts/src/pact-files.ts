/**
 * Checks on the committed pacts themselves (ADR 0013, phase 5B), whatever
 * wrote them (Pact JS for tv-web and vote-service, Pact JVM for android, the
 * MatchdayTestKit writer for ios):
 *
 * - each is a valid Pact V4 file (the vendored PactFlow schema, with two
 *   documented patches);
 * - the set of files is the expected one, each named `<consumer>-<provider>.json`
 *   after its own consumer and provider, with unique interaction descriptions;
 * - every provider state an interaction or a worked example names is in
 *   contracts/provider-states.yaml for that provider, with exactly its params,
 *   and every listed state is used;
 * - the same description means the same interaction in every pact for a
 *   provider (same type, same provider states).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { parse } from 'yaml';
import type { ContractExample, ProviderState } from './examples';
import { isObject } from './json';
import type { Json, JsonObject } from './json';
import type { Provider } from './info';
import { CONTRACTS_DIR, PACTS_DIR } from './paths';

export const PACT_V4_SCHEMA_FILE = path.join(CONTRACTS_DIR, 'vendor', 'pact-schema-v4.json');
/** contracts/vendor/README.md: the file is kept byte for byte as published. */
export const PACT_V4_SCHEMA_SHA256 =
  'd1d726401a4d373d9f15c9941792204ad7ff86a1b6accdde0021920c48144cab';
export const PROVIDER_STATES_FILE = path.join(CONTRACTS_DIR, 'provider-states.yaml');

/** Every pact there must be, per provider: the consumers that read it. */
export const EXPECTED_CONSUMERS: Record<Provider, readonly string[]> = {
  'live-sim': ['android', 'ios', 'tv-web', 'vote-service'],
  'vote-service': ['android', 'ios', 'tv-web'],
};

export interface PactDocument {
  /** File name in contracts/pacts. */
  name: string;
  json: JsonObject;
}

export function readPacts(dir: string = PACTS_DIR): PactDocument[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({
      name,
      json: JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as JsonObject,
    }));
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** The vendored schema as published; throws if the file is not the one README.md names. */
export function publishedPactV4Schema(file: string = PACT_V4_SCHEMA_FILE): JsonObject {
  const digest = sha256(file);
  if (digest !== PACT_V4_SCHEMA_SHA256) {
    throw new Error(
      `${file} has SHA-256 ${digest}, not the vendored ${PACT_V4_SCHEMA_SHA256} (contracts/vendor/README.md)`,
    );
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as JsonObject;
}

function definitions(schema: JsonObject): JsonObject {
  const defs = schema.definitions;
  if (!isObject(defs)) throw new Error('the Pact V4 schema has no definitions');
  return defs;
}

/**
 * The two patches of contracts/vendor/README.md, on a copy. Each throws if the
 * schema no longer has the shape it patches, so an update cannot drop one
 * silently.
 */
export function patchPactV4Schema(published: JsonObject): JsonObject {
  const schema = structuredClone(published);
  const defs = definitions(schema);

  // 1. contentTypeHint is OPTIONAL in the specification ("Bodies").
  const body = defs.body;
  if (
    !isObject(body) ||
    !Array.isArray(body.required) ||
    !body.required.includes('contentTypeHint')
  ) {
    throw new Error('patch 1: definitions.body no longer requires contentTypeHint');
  }
  body.required = body.required.filter((key) => key !== 'contentTypeHint');

  // 2. Pact JVM writes `transport` on HTTP interactions.
  const interaction = defs.interaction;
  const branches =
    isObject(interaction) && Array.isArray(interaction.anyOf) ? interaction.anyOf : [];
  const http = branches.find(
    (b) =>
      isObject(b) &&
      isObject(b.properties) &&
      isObject(b.properties.type) &&
      b.properties.type.const === 'Synchronous/HTTP',
  );
  if (!isObject(http) || !isObject(http.properties) || http.properties.transport !== undefined) {
    throw new Error(
      'patch 2: the Synchronous/HTTP interaction is missing or already allows transport',
    );
  }
  http.properties.transport = { type: 'string' };
  return schema;
}

export class PactSchemaValidator {
  private readonly validate;

  constructor(schema: JsonObject = patchPactV4Schema(publishedPactV4Schema())) {
    // The schema is draft-07 and uses a few keywords Ajv's strict mode rejects
    // in a schema it did not write (e.g. `$id` on every definition); the
    // schema is vendored as published, so strict mode is off for it only.
    const ajv = new Ajv({ strict: false, allErrors: true });
    this.validate = ajv.compile(schema);
  }

  /** Empty when valid; otherwise one line per error, `<pointer>: <message>`. */
  problems(pact: Json): string[] {
    if (this.validate(pact)) return [];
    return (this.validate.errors ?? []).map(
      (e) =>
        `${e.instancePath || '/'}: ${e.message ?? 'invalid'}${e.params ? ` ${JSON.stringify(e.params)}` : ''}`,
    );
  }
}

// ---------------------------------------------------------------- provider states

export interface StateDefinition {
  description: string;
  /** Param name -> example value. */
  params: JsonObject;
}

export type ProviderStates = Record<Provider, Record<string, StateDefinition>>;

export function readProviderStates(file: string = PROVIDER_STATES_FILE): ProviderStates {
  const doc = parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!isObject(doc)) throw new Error(`${file}: not a mapping`);
  const out = {} as ProviderStates;
  for (const provider of Object.keys(EXPECTED_CONSUMERS) as Provider[]) {
    const states = doc[provider];
    if (!isObject(states)) throw new Error(`${file}: no states for ${provider}`);
    out[provider] = {};
    for (const [name, def] of Object.entries(states)) {
      if (!isObject(def) || typeof def.description !== 'string') {
        throw new Error(`${file}: ${provider} state "${name}" needs a description`);
      }
      if (def.params !== undefined && !isObject(def.params)) {
        throw new Error(`${file}: ${provider} state "${name}": params must be a mapping`);
      }
      out[provider][name] = { description: def.description, params: def.params ?? {} };
    }
  }
  return out;
}

/** A state with its example params, as a provider test sets it up. */
export function exampleStates(
  provider: Provider,
  states: ProviderStates = readProviderStates(),
): ProviderState[] {
  return Object.entries(states[provider]).map(([name, def]) =>
    Object.keys(def.params).length > 0 ? { name, params: def.params } : { name },
  );
}

interface Interaction {
  description: string;
  type: string;
  providerStates: ProviderState[];
}

function interactionsOf(pact: PactDocument): Interaction[] {
  const list = pact.json.interactions;
  if (!Array.isArray(list)) return [];
  return list.filter(isObject).map((i) => ({
    description: typeof i.description === 'string' ? i.description : '',
    type: typeof i.type === 'string' ? i.type : '',
    providerStates: Array.isArray(i.providerStates)
      ? i.providerStates.filter(isObject).map((s) => {
          const name = typeof s.name === 'string' ? s.name : JSON.stringify(s.name);
          return isObject(s.params) ? { name, params: s.params } : { name };
        })
      : [],
  }));
}

function nameOf(value: Json | undefined): string | undefined {
  return isObject(value) && typeof value.name === 'string' ? value.name : undefined;
}

/** The file set and names: exactly EXPECTED_CONSUMERS, each file named after its own consumer and provider. */
export function pactFileProblems(
  pacts: readonly PactDocument[],
  expected: Record<Provider, readonly string[]> = EXPECTED_CONSUMERS,
): string[] {
  const out: string[] = [];
  const wanted = Object.entries(expected).flatMap(([provider, consumers]) =>
    consumers.map((c) => `${c}-${provider}.json`),
  );
  const names = pacts.map((p) => p.name);
  for (const name of wanted) if (!names.includes(name)) out.push(`${name}: missing`);
  for (const pact of pacts) {
    if (!wanted.includes(pact.name))
      out.push(`${pact.name}: not an expected pact (${wanted.join(', ')})`);
    const consumer = nameOf(pact.json.consumer);
    const provider = nameOf(pact.json.provider);
    if (`${consumer}-${provider}.json` !== pact.name) {
      out.push(`${pact.name}: holds consumer ${consumer} and provider ${provider}`);
    }
    const seen = new Set<string>();
    for (const i of interactionsOf(pact)) {
      if (seen.has(i.description))
        out.push(`${pact.name}: two interactions are described "${i.description}"`);
      seen.add(i.description);
      if (i.providerStates.length !== 1) {
        out.push(`${pact.name}: "${i.description}" needs exactly one provider state`);
      }
    }
  }
  return out;
}

function sameKeys(a: JsonObject, b: JsonObject): boolean {
  return JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort());
}

function checkState(
  where: string,
  provider: Provider,
  state: ProviderState,
  states: ProviderStates,
  used: Set<string>,
): string[] {
  const def = states[provider][state.name];
  if (!def) {
    return [
      `${where}: ${provider} has no provider state "${state.name}" (contracts/provider-states.yaml)`,
    ];
  }
  used.add(`${provider}\u0000${state.name}`);
  const params = state.params ?? {};
  if (!sameKeys(params, def.params)) {
    return [
      `${where}: state "${state.name}" takes params [${Object.keys(def.params).sort().join(', ')}], ` +
        `got [${Object.keys(params).sort().join(', ')}]`,
    ];
  }
  return [];
}

/**
 * Every state a pact interaction or a worked example names is known to its
 * provider, with exactly its params; every known state is used somewhere.
 */
export function providerStateProblems(
  pacts: readonly PactDocument[],
  examples: readonly ContractExample[],
  states: ProviderStates = readProviderStates(),
): string[] {
  const out: string[] = [];
  const used = new Set<string>();
  for (const pact of pacts) {
    const provider = nameOf(pact.json.provider) as Provider | undefined;
    if (!provider || !(provider in states)) {
      out.push(`${pact.name}: unknown provider ${String(provider)}`);
      continue;
    }
    for (const i of interactionsOf(pact)) {
      for (const state of i.providerStates) {
        out.push(...checkState(`${pact.name} "${i.description}"`, provider, state, states, used));
      }
    }
  }
  for (const example of examples) {
    if (example.providerState) {
      out.push(
        ...checkState(example.source, example.provider, example.providerState, states, used),
      );
    }
  }
  for (const provider of Object.keys(states) as Provider[]) {
    for (const name of Object.keys(states[provider])) {
      if (!used.has(`${provider}\u0000${name}`)) {
        out.push(`${provider} state "${name}" is listed but no pact or example uses it`);
      }
    }
  }
  return out;
}

/** The same description in two pacts for one provider is the same interaction: same type, same states. */
export function crossPactProblems(pacts: readonly PactDocument[]): string[] {
  const out: string[] = [];
  const first = new Map<string, { pact: string; type: string; states: string }>();
  for (const pact of pacts) {
    const provider = nameOf(pact.json.provider) ?? '?';
    for (const i of interactionsOf(pact)) {
      const key = `${provider}\u0000${i.description}`;
      const states = JSON.stringify(
        i.providerStates.map((s) => ({ name: s.name, params: s.params ?? {} })),
        (_k, v: unknown) =>
          isObject(v) && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
            : v,
      );
      const seen = first.get(key);
      if (!seen) {
        first.set(key, { pact: pact.name, type: i.type, states });
        continue;
      }
      if (seen.type !== i.type || seen.states !== states) {
        out.push(
          `${provider} "${i.description}": ${seen.pact} has ${seen.type} given ${seen.states}, ` +
            `${pact.name} has ${i.type} given ${states}`,
        );
      }
    }
  }
  return out;
}
