import fs from 'node:fs';
import path from 'node:path';
import { SCHEMAS_DIR } from './paths';

/** Every `*.json` in a schemas folder: file name -> text. A missing folder is empty. */
export function readSchemaDir(dir: string = SCHEMAS_DIR): Map<string, string> {
  const files = new Map<string, string>();
  if (!fs.existsSync(dir)) return files;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.endsWith('.json')) files.set(name, fs.readFileSync(path.join(dir, name), 'utf8'));
  }
  return files;
}

/** Writes `files` and deletes any other `*.json` in `dir`. Returns what changed. */
export function writeSchemaDir(
  files: ReadonlyMap<string, string>,
  dir: string = SCHEMAS_DIR,
): { written: string[]; removed: string[] } {
  fs.mkdirSync(dir, { recursive: true });
  const before = readSchemaDir(dir);
  const written: string[] = [];
  for (const [name, text] of files) {
    if (before.get(name) !== text) {
      fs.writeFileSync(path.join(dir, name), text);
      written.push(name);
    }
  }
  const removed = [...before.keys()].filter((name) => !files.has(name));
  for (const name of removed) fs.rmSync(path.join(dir, name));
  return { written, removed };
}
