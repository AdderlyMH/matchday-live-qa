/**
 * The few Grafana HTTP API calls the parity check and the mutation proof
 * make (global fetch, basic auth as the admin of the local Compose project).
 */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GrafanaOptions {
  url: string;
  user: string;
  password: string;
  fetch?: FetchLike;
}

export function grafanaOptions(env: Record<string, string | undefined>): GrafanaOptions {
  const password = env.GRAFANA_ADMIN_PASSWORD;
  if (!password)
    throw new Error('GRAFANA_ADMIN_PASSWORD is not set (docker-compose.metrics.yml says how)');
  return { url: env.METRICS_GRAFANA_URL ?? 'http://127.0.0.1:3300', user: 'admin', password };
}

/** One alert rule as Grafana's rule API reports it. */
export interface RuleState {
  title: string;
  /** The rule's own state: inactive, pending, firing, recovering. */
  state: string;
  /** ok, nodata, error. */
  health: string;
  /** When the last evaluation started (Grafana's clock); null before the first. */
  lastEvaluation: string | null;
  /** States of its alert instances: Normal, Alerting, NoData, Error, Pending ... */
  instances: string[];
  lastError: string | null;
}

/** The evaluator's word for what Grafana reports (src/alerts.ts: firing, ok, insufficient). */
export function statusOf(rule: RuleState): string {
  if (rule.health === 'error' || rule.instances.some((s) => s.startsWith('Error')))
    return `error: ${rule.lastError ?? 'no message'}`;
  if (rule.instances.some((s) => s.startsWith('Alerting'))) return 'firing';
  if (rule.health === 'nodata' || rule.instances.some((s) => s.startsWith('NoData')))
    return 'insufficient';
  if (rule.instances.some((s) => s.startsWith('Pending'))) return 'pending';
  return 'ok';
}

interface PromRules {
  data?: {
    groups?: {
      name: string;
      rules?: {
        name: string;
        state?: string;
        health?: string;
        lastError?: string;
        lastEvaluation?: string;
        alerts?: { state: string }[];
      }[];
    }[];
  };
}

export class GrafanaApi {
  private readonly fetch: FetchLike;

  constructor(private readonly options: GrafanaOptions) {
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  private async call(method: string, path: string): Promise<Response> {
    const auth = Buffer.from(`${this.options.user}:${this.options.password}`).toString('base64');
    const response = await this.fetch(`${this.options.url}${path}`, {
      method,
      headers: { authorization: `Basic ${auth}`, accept: 'application/json' },
    });
    if (!response.ok)
      throw new Error(
        `Grafana ${response.status} on ${method} ${path}: ${(await response.text()).slice(0, 200)}`,
      );
    return response;
  }

  /**
   * Grafana's clock now, from the Date header of an API answer (whole
   * seconds, rounded down). Rule evaluations are stamped with the same clock.
   */
  async serverTime(): Promise<Date> {
    const response = await this.call('GET', '/api/health');
    await response.text();
    const date = response.headers.get('date');
    if (!date || Number.isNaN(Date.parse(date)))
      throw new Error('Grafana sent no Date header on /api/health');
    return new Date(Date.parse(date));
  }

  /** Every Grafana-managed alert rule with its state (the Prometheus-compatible rule API). */
  async ruleStates(): Promise<RuleState[]> {
    const body = (await (
      await this.call('GET', '/api/prometheus/grafana/api/v1/rules')
    ).json()) as PromRules;
    return (body.data?.groups ?? []).flatMap((g) =>
      (g.rules ?? []).map((r) => ({
        title: r.name,
        state: r.state ?? 'unknown',
        health: r.health ?? 'unknown',
        lastEvaluation:
          r.lastEvaluation && !r.lastEvaluation.startsWith('0001-') ? r.lastEvaluation : null,
        instances: (r.alerts ?? []).map((a) => a.state),
        lastError: r.lastError || null,
      })),
    );
  }

  /** The provisioned dashboard as Grafana serves it. */
  async dashboard(
    uid: string,
  ): Promise<{ panels: { id: number; title: string; targets?: unknown[] }[] }> {
    const body = (await (await this.call('GET', `/api/dashboards/uid/${uid}`)).json()) as {
      dashboard: { panels: { id: number; title: string; targets?: unknown[] }[] };
    };
    return body.dashboard;
  }

  /** Runs one panel query through Grafana (as the panel would); the frames' errors, if any. */
  async query(
    target: unknown,
    from: string,
    to: string,
  ): Promise<{ error: string | null; rows: number }> {
    const auth = Buffer.from(`${this.options.user}:${this.options.password}`).toString('base64');
    const response = await this.fetch(`${this.options.url}/api/ds/query`, {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ queries: [target], from, to }),
    });
    const body = (await response.json()) as {
      results?: Record<string, { error?: string; frames?: { data?: { values?: unknown[][] } }[] }>;
    };
    const result = Object.values(body.results ?? {})[0];
    if (!response.ok || !result)
      return { error: result?.error ?? `HTTP ${response.status}`, rows: 0 };
    const rows = (result.frames ?? []).reduce(
      (sum, f) => sum + (f.data?.values?.[0]?.length ?? 0),
      0,
    );
    return { error: result.error ?? null, rows };
  }

  /** Re-reads the alerting provisioning files (the mutation proof edits rules.yaml). */
  async reloadAlerting(): Promise<void> {
    await (await this.call('POST', '/api/admin/provisioning/alerting/reload')).text();
  }
}
