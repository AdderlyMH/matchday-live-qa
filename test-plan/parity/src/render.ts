/** The comparer's result for people: a console listing and a markdown job summary. */
import type { Difference, PairResult, ParityResult } from './compare';
import { formatDifference } from './compare';

const MAX_LISTED = 20;

function status(pair: PairResult): string {
  if (pair.problem !== null) return 'not compared';
  return pair.unexplained.length === 0 ? 'parity' : 'DIFFERS';
}

function allowedIds(pair: PairResult): string {
  const ids = [...new Set(pair.allowed.map((d) => d.allowedBy))].sort();
  return ids.length === 0 ? '-' : ids.join(', ');
}

function listed(diffs: readonly Difference[]): string[] {
  const lines = diffs.slice(0, MAX_LISTED).map(formatDifference);
  if (diffs.length > MAX_LISTED) lines.push(`… and ${diffs.length - MAX_LISTED} more`);
  return lines;
}

export function renderConsole(platform: string, result: ParityResult): string {
  const lines = [`Migration parity (${platform}): overlay v1 against overlay v2`];
  for (const pair of result.pairs) {
    lines.push(
      `  ${status(pair).padEnd(12)} ${pair.key.padEnd(14)} ${pair.steps} steps, allowed: ${allowedIds(pair)}`,
    );
    if (pair.problem !== null) lines.push(`      ${pair.problem}`);
    for (const line of listed(pair.unexplained)) lines.push(`      ${line}`);
  }
  for (const u of result.unused) lines.push(`  STALE        ${u}`);
  lines.push(result.ok ? 'parity holds' : 'parity FAILED');
  return `${lines.join('\n')}\n`;
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderMarkdown(platform: string, result: ParityResult): string {
  const lines = [
    `## Migration parity: ${platform}, overlay v1 against v2 (${result.ok ? 'holds' : 'FAILED'})`,
    '',
    '| scenario | steps | result | allowed differences used |',
    '| --- | --- | --- | --- |',
  ];
  for (const pair of result.pairs) {
    const outcome =
      pair.problem !== null
        ? `not compared: ${pair.problem}`
        : pair.unexplained.length === 0
          ? 'parity'
          : `**${pair.unexplained.length} unexplained difference(s)**`;
    lines.push(`| ${pair.key} | ${pair.steps} | ${cell(outcome)} | ${allowedIds(pair)} |`);
  }
  const failing = result.pairs.filter((p) => p.unexplained.length > 0);
  if (failing.length > 0 || result.unused.length > 0) {
    lines.push('', '### Problems', '');
    for (const pair of failing)
      for (const line of listed(pair.unexplained)) lines.push(`- \`${cell(line)}\``);
    for (const u of result.unused) lines.push(`- stale allowed difference: ${cell(u)}`);
  }
  lines.push(
    '',
    'Allowed differences: `test-plan/parity/allowed-differences.yaml`. Traces: the `parity-traces` artifact.',
    '',
  );
  return lines.join('\n');
}
