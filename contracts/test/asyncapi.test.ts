/**
 * The AsyncAPI documents, read by the official parser (@asyncapi/parser 3.x,
 * which runs on Node 24): no error diagnostics, every payload resolves to the
 * generated schema it $refs. Two broken copies prove the parser bites.
 *
 * The parser checks the document, the $refs and the payload schemas (as
 * draft-07, the format the documents declare; ADR 0013). It does not check
 * examples against payloads: examples.test.ts does that with Ajv.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DiagnosticSeverity, fromFile, Parser } from '@asyncapi/parser';
import { ASYNCAPI_DOCUMENTS } from '../src/examples';
import { CONTRACTS_DIR } from '../src/paths';

async function parse(file: string) {
  const { document, diagnostics } = await fromFile(new Parser(), file).parse();
  return {
    document,
    errors: diagnostics.filter(
      (d) => (d.severity as number) === (DiagnosticSeverity.Error as number),
    ),
  };
}

/** A copy of a document in a temp contracts/ layout (asyncapi/ next to schemas/), with one edit. */
function brokenCopy(
  source: string,
  edit: (text: string) => string,
): { file: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asyncapi-'));
  fs.mkdirSync(path.join(root, 'asyncapi'));
  fs.cpSync(path.join(CONTRACTS_DIR, 'schemas'), path.join(root, 'schemas'), { recursive: true });
  const file = path.join(root, 'asyncapi', path.basename(source));
  fs.writeFileSync(file, edit(fs.readFileSync(source, 'utf8')));
  return { file, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

describe('AsyncAPI documents (official parser)', () => {
  test.each(Object.entries(ASYNCAPI_DOCUMENTS))(
    '%s parses with no errors',
    async (_provider, file) => {
      const { document, errors } = await parse(file);
      expect(errors.map((e) => `${e.code}: ${e.message} at ${e.path.join('.')}`)).toEqual([]);
      expect(document).toBeDefined();
    },
  );

  test('live-sim: three messages on /live, each payload is the generated schema', async () => {
    const { document } = await parse(ASYNCAPI_DOCUMENTS['live-sim']);
    const channel = document!.channels().get('live')!;
    expect(channel.address()).toBe('/live');
    const titles = channel
      .messages()
      .all()
      .map((m) => [m.name(), m.payload()?.title()]);
    expect(titles).toEqual([
      ['snapshot', 'live-sim.ws.snapshot'],
      ['resumed', 'live-sim.ws.resumed'],
      ['event', 'live-sim.ws.event'],
    ]);
    expect(
      document!
        .operations()
        .all()
        .map((o) => o.action()),
    ).toEqual(['send']);
  });

  test('vote-service: three messages on /live, each payload is the generated schema', async () => {
    const { document } = await parse(ASYNCAPI_DOCUMENTS['vote-service']);
    const titles = document!
      .channels()
      .get('live')!
      .messages()
      .all()
      .map((m) => [m.name(), m.payload()?.title()]);
    expect(titles).toEqual([
      ['tally_snapshot', 'vote-service.ws.tally-snapshot'],
      ['poll_state', 'vote-service.ws.poll-state'],
      ['tally', 'vote-service.ws.tally'],
    ]);
  });

  test('a payload $ref to a schema that does not exist is an error', async () => {
    const copy = brokenCopy(ASYNCAPI_DOCUMENTS['live-sim'], (t) =>
      t.replace(
        '../schemas/live-sim.ws.resumed.json',
        '../schemas/live-sim.ws.resumed-renamed.json',
      ),
    );
    try {
      const { errors } = await parse(copy.file);
      expect(errors.map((e) => e.code)).toContain('invalid-ref');
    } finally {
      copy.cleanup();
    }
  });

  test('an operation on a channel that does not exist is an error', async () => {
    const copy = brokenCopy(ASYNCAPI_DOCUMENTS['vote-service'], (t) =>
      t.replace("$ref: '#/channels/live'", "$ref: '#/channels/tallies'"),
    );
    try {
      const { errors } = await parse(copy.file);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      copy.cleanup();
    }
  });
});
