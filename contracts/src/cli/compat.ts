/**
 * npm run contracts:compat                       compares contracts/ with origin/main
 * npm run contracts:compat -- --base <ref>       ... with another git ref
 * npm run contracts:compat -- --base-dir <dir>   ... with a contracts folder on disk (schemas/, CONTRACT_VERSION)
 *
 * Exit 0: no change, or every change has the version bump and changelog entry
 * it needs. 1: it does not. 2: bad arguments or a base that cannot be read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readContractsAt } from '../compat/git';
import { runCompat } from '../compat/run';
import type { ContractSet } from '../compat/run';
import { CHANGELOG_FILE, SCHEMAS_DIR, VERSION_FILE } from '../paths';
import { readSchemaDir } from '../schema-files';

const USAGE = 'usage: contracts:compat [--base <git ref> | --base-dir <contracts folder>]';

function readOptional(file: string): string | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
}

function parseArgs(argv: readonly string[]): { base: string } | { baseDir: string } {
  if (argv.length === 0) return { base: 'origin/main' };
  if (argv.length === 2 && argv[0] === '--base' && argv[1]) return { base: argv[1] };
  if (argv.length === 2 && argv[0] === '--base-dir' && argv[1]) return { baseDir: argv[1] };
  throw new Error(USAGE);
}

function main(argv: readonly string[]): number {
  let base: ContractSet;
  try {
    const args = parseArgs(argv);
    if ('base' in args) {
      const atRef = readContractsAt(args.base);
      base = { label: args.base, schemas: atRef.schemas, version: atRef.version };
    } else {
      const dir = path.resolve(args.baseDir);
      if (!fs.existsSync(dir)) throw new Error(`--base-dir ${dir} does not exist`);
      base = {
        label: dir,
        schemas: readSchemaDir(path.join(dir, 'schemas')),
        version: readOptional(path.join(dir, 'CONTRACT_VERSION')),
      };
    }
  } catch (error) {
    console.error((error as Error).message); // a bad argument, or a base ref that cannot be read
    return 2;
  }

  const result = runCompat(base, {
    label: 'working tree',
    schemas: readSchemaDir(SCHEMAS_DIR),
    version: readOptional(VERSION_FILE),
    changelog: readOptional(CHANGELOG_FILE) ?? '',
  });
  (result.exitCode === 0 ? console.log : console.error)(result.output);
  return result.exitCode;
}

process.exitCode = main(process.argv.slice(2));
