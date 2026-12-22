import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { readZip } from '../../src/zip';

/** A minimal zip writer for the edge cases (store or deflate, no data descriptor). */
function zip(entries: { name: string; data: string; method?: 0 | 8 }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.from(e.data);
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

describe('readZip (the artifacts the API serves)', () => {
  test('a real archive (PowerShell Compress-Archive): files with their folders, directories skipped', () => {
    const files = readZip(readFileSync(join(__dirname, '..', 'fixtures', 'artifact.zip')));
    expect(files.map((f) => f.name).sort()).toEqual(['e2e.xml', 'sub/note.txt']);
    expect(files.find((f) => f.name === 'sub/note.txt')?.data.toString('utf8')).toBe('hello zip');
    expect(files.find((f) => f.name === 'e2e.xml')?.data.toString('utf8')).toContain('VOTE-001');
  });

  test('stored and deflated entries', () => {
    const files = readZip(
      zip([
        { name: 'a.json', data: '{"a":1}', method: 0 },
        { name: 'b.json', data: 'x'.repeat(1000) },
        { name: 'dir/', data: '' },
      ]),
    );
    expect(files.map((f) => [f.name, f.data.length])).toEqual([
      ['a.json', 7],
      ['b.json', 1000],
    ]);
  });

  test('not a zip, an unsupported method, zip64', () => {
    expect(() => readZip(new Uint8Array([1, 2, 3]))).toThrow(/not a zip/);
    const bad = Buffer.from(zip([{ name: 'a', data: 'a', method: 0 }]));
    const cd = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bad.writeUInt16LE(14, cd + 10);
    expect(() => readZip(bad)).toThrow(/method 14/);
    bad.writeUInt16LE(0, cd + 10);
    bad.writeUInt32LE(0xffffffff, cd + 20);
    expect(() => readZip(bad)).toThrow(/zip64/);
  });
});
