/** Formats axe results for an assertion message (pure: unit-tested without a browser). */

export interface AxeNode {
  target: unknown[];
  html: string;
  failureSummary?: string;
  any: { id: string; data?: unknown }[];
  all: { id: string; data?: unknown }[];
  none: { id: string; data?: unknown }[];
}

export interface AxeViolation {
  id: string;
  impact?: string | null;
  help: string;
  nodes: AxeNode[];
}

/** One line per failing node: the rule, the node, and the contrast ratio when axe measured one. */
export function formatAxeViolations(state: string, violations: readonly AxeViolation[]): string {
  const lines = [`axe found ${violations.length} violation(s) in state "${state}":`];
  for (const v of violations) {
    for (const node of v.nodes) {
      const checks = [...node.any, ...node.all, ...node.none];
      const ratio = checks
        .map(
          (c) =>
            (c.data as { contrastRatio?: number; expectedContrastRatio?: string } | undefined) ??
            {},
        )
        .find((d) => d.contrastRatio !== undefined);
      const contrast =
        ratio === undefined
          ? ''
          : ` contrast ${ratio.contrastRatio} (needs ${ratio.expectedContrastRatio ?? '?'})`;
      lines.push(
        `- ${v.id} (${v.impact ?? 'n/a'}): ${v.help}; node ${node.target.join(' ')}${contrast}`,
      );
    }
  }
  return lines.join('\n');
}
