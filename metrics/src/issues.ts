import type { AlertResult } from './alerts';

/** The label every alert issue carries; the collector creates it if it is missing. */
export const ALERT_LABEL = 'quality-alert';

export interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: string[];
}

/** The four issue calls the collector makes (issues: write). The GitHub client and the tests' fake implement it. */
export interface IssueApi {
  ensureLabel(name: string): Promise<void>;
  /** Open and closed issues with the label. */
  listIssues(label: string): Promise<Issue[]>;
  createIssue(title: string, body: string, labels: string[]): Promise<Issue>;
  updateIssue(number: number, patch: { body?: string; state?: 'open' | 'closed' }): Promise<void>;
  comment(number: number, body: string): Promise<void>;
}

export interface IssueOptions {
  now: Date;
  dashboardUrl: string | null;
  runUrl: string | null;
}

export interface IssueAction {
  alert: string;
  action: 'create' | 'update' | 'reopen' | 'close' | 'none';
  issue: number | null;
  reason: string;
}

const MARKER = /<!-- quality-alert:([a-z0-9-]+) -->/;

/** The alert an issue belongs to: the hidden marker in its body (titles may be edited by people). */
export function markerOf(body: string | null): string | null {
  return MARKER.exec(body ?? '')?.[1] ?? null;
}

/** A detail line as a code span: no @mention, no link, no markup from a test name or a message. */
const code = (text: string): string => `\`${text.replace(/`/g, '').replace(/\s+/g, ' ')}\``;

const windowText = (w: AlertResult['window']): string =>
  'runs' in w ? `last ${w.runs} runs` : `last ${w.days} days`;
const valueText = (r: AlertResult): string =>
  r.value === null ? 'unknown' : String(Math.round(r.value * 10000) / 10000);

export function issueBody(r: AlertResult, options: IssueOptions): string {
  return [
    `<!-- quality-alert:${r.name} -->`,
    `**Quality alert \`${r.name}\`** (severity ${r.severity}): ${r.description}`,
    '',
    `**${r.metric}** is **${valueText(r)}**, fires when \`${r.op} ${r.threshold}\` (window: ${windowText(r.window)}, ${r.samples} samples).`,
    '',
    ...(r.details.length > 0
      ? ['What makes it fire:', '', ...r.details.map((d) => `- ${code(d)}`), '']
      : []),
    `Updated ${options.now.toISOString().slice(0, 16).replace('T', ' ')} UTC by the metrics collector${options.runUrl ? ` (${options.runUrl})` : ''}.`,
    ...(options.dashboardUrl ? [`Dashboard: ${options.dashboardUrl}`] : []),
    '',
    'The rule and its threshold are in metrics/alerts.yaml; docs/metrics.md says how each number is computed and why the threshold is what it is. The collector closes this issue when the alert clears. Label the failures behind it in metrics/labels.yaml (product, test, environment or infra).',
  ].join('\n');
}

const sentence = (r: AlertResult): string =>
  `${r.metric} is ${valueText(r)} (fires when ${r.op} ${r.threshold}).`;

/** What to do for each alert, given the issues that exist. Pure: the dry run prints it. */
export function planIssues(
  results: readonly AlertResult[],
  issues: readonly Issue[],
  options: IssueOptions,
): (IssueAction & { body: string })[] {
  return results.map((r) => {
    const mine = issues
      .filter((i) => markerOf(i.body) === r.name)
      .sort((a, b) => b.number - a.number);
    const issue = mine.find((i) => i.state === 'open') ?? mine[0] ?? null;
    const body = issueBody(r, options);
    const plan = (action: IssueAction['action'], reason: string) => ({
      alert: r.name,
      action,
      issue: issue?.number ?? null,
      reason,
      body,
    });
    if (r.status === 'insufficient') return plan('none', 'not enough data to decide');
    if (r.status === 'ok')
      return issue?.state === 'open' ? plan('close', 'cleared') : plan('none', 'ok');
    if (!issue) return plan('create', 'firing, no issue yet');
    if (issue.state === 'closed') return plan('reopen', 'fired again after it cleared');
    const sameBody =
      (issue.body ?? '').replace(/^Updated .*$/m, '') === body.replace(/^Updated .*$/m, '');
    return sameBody
      ? plan('none', 'still firing, nothing changed')
      : plan('update', 'still firing');
  });
}

/** Applies the plan through the API. */
export async function syncIssues(
  results: readonly AlertResult[],
  api: IssueApi,
  options: IssueOptions,
): Promise<IssueAction[]> {
  await api.ensureLabel(ALERT_LABEL);
  const issues = await api.listIssues(ALERT_LABEL);
  const day = options.now.toISOString().slice(0, 10);
  const done: IssueAction[] = [];
  for (const step of planIssues(results, issues, options)) {
    const r = results.find((x) => x.name === step.alert)!;
    switch (step.action) {
      case 'create': {
        const created = await api.createIssue(`Quality alert: ${r.name}`, step.body, [ALERT_LABEL]);
        step.issue = created.number;
        break;
      }
      case 'update':
        await api.updateIssue(step.issue!, { body: step.body });
        break;
      case 'reopen':
        await api.updateIssue(step.issue!, { state: 'open', body: step.body });
        await api.comment(step.issue!, `Fired again on ${day}: ${sentence(r)}`);
        break;
      case 'close':
        await api.comment(step.issue!, `Cleared on ${day}: ${sentence(r)}`);
        await api.updateIssue(step.issue!, { state: 'closed' });
        break;
      case 'none':
        break;
    }
    done.push({ alert: step.alert, action: step.action, issue: step.issue, reason: step.reason });
  }
  return done;
}
