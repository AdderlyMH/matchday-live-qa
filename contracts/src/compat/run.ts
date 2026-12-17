/** The compatibility check as a function: base and head contracts in, a report and an exit code out. */
import { compareSchemaSets, formatReports } from './compare';
import { checkVersion, formatVersion, parseVersion } from './version';

export interface ContractSet {
  /** Where it came from, for the report (`origin/main`, a folder). */
  label: string;
  schemas: ReadonlyMap<string, string>;
  version: string | undefined;
}

export interface CompatResult {
  /** 0: fine. 1: a change without the version bump or changelog entry it needs. */
  exitCode: 0 | 1;
  output: string;
}

export function runCompat(
  base: ContractSet,
  head: ContractSet & { changelog: string },
): CompatResult {
  if (head.version === undefined) {
    return { exitCode: 1, output: 'contracts/CONTRACT_VERSION is missing.' };
  }
  const headVersion = parseVersion(head.version);
  const lines: string[] = [];

  if (base.schemas.size === 0) {
    const count = [...head.schemas.keys()].filter((f) => !f.endsWith('.loose.json')).length;
    lines.push(
      `Initial version ${formatVersion(headVersion)}: ${base.label} has no contracts/schemas, so every ` +
        `schema is new (${count} strict schemas, plus their loose twins). Nothing to be compatible with.`,
    );
    const verdict = checkVersion({
      base: undefined,
      head: headVersion,
      classifications: [],
      changelog: head.changelog,
    });
    lines.push(...verdict.messages);
    lines.push(
      verdict.ok ? 'contracts:compat: OK (initial version).' : 'contracts:compat: FAILED.',
    );
    return { exitCode: verdict.ok ? 0 : 1, output: lines.join('\n') };
  }

  if (base.version === undefined) {
    return {
      exitCode: 1,
      output: `${base.label} has contracts/schemas but no contracts/CONTRACT_VERSION; cannot compare versions.`,
    };
  }
  const baseVersion = parseVersion(base.version);
  const reports = compareSchemaSets(base.schemas, head.schemas);
  const classifications = reports.flatMap((r) => r.changes.map((c) => c.classification));
  lines.push(
    `Contracts ${formatVersion(baseVersion)} (${base.label}) -> ${formatVersion(headVersion)} (${head.label}):`,
  );
  lines.push(formatReports(reports));
  const count = (c: string) => classifications.filter((x) => x === c).length;
  lines.push(
    `${count('breaking')} breaking, ${count('needs-consumer-check')} needing a consumer check, ${count('compatible')} compatible.`,
  );
  const verdict = checkVersion({
    base: baseVersion,
    head: headVersion,
    classifications,
    changelog: head.changelog,
  });
  if (count('needs-consumer-check') > 0) {
    lines.push(
      'A new enum value or event type: check every consumer ignores values it does not know ' +
        '(tv-web, android, ios) before releasing; it counts as breaking for the version.',
    );
  }
  lines.push(...verdict.messages);
  lines.push(verdict.ok ? 'contracts:compat: OK.' : 'contracts:compat: FAILED.');
  return { exitCode: verdict.ok ? 0 : 1, output: lines.join('\n') };
}
