/**
 * npm run contracts:generate            writes contracts/schemas from the providers' zod schemas
 * npm run contracts:generate -- --check fails (exit 1) if contracts/schemas is out of date
 */
import { describeDrift, findDrift, generateSchemas, hasDrift } from '../generate';
import { readSchemaDir, writeSchemaDir } from '../schema-files';

function main(argv: readonly string[]): number {
  const unknown = argv.filter((a) => a !== '--check');
  if (unknown.length > 0) {
    console.error(`unknown argument: ${unknown.join(' ')} (only --check)`);
    return 2;
  }
  const generated = generateSchemas();

  if (argv.includes('--check')) {
    const report = findDrift(generated, readSchemaDir());
    if (hasDrift(report)) {
      console.error(describeDrift(report));
      return 1;
    }
    console.log(`contracts/schemas is up to date (${generated.size} files).`);
    return 0;
  }

  const { written, removed } = writeSchemaDir(generated);
  for (const name of written) console.log(`wrote   ${name}`);
  for (const name of removed) console.log(`removed ${name}`);
  console.log(
    `contracts/schemas: ${generated.size} files, ${written.length} written, ${removed.length} removed.`,
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));
