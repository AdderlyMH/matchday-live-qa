/**
 * Nearest-rank percentile (docs/metrics.md): sort the n values, take the
 * value at rank ceil(q/100 * n). No interpolation, so every reported value
 * is a duration that really happened. null for no values.
 */
export function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((q / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

export interface Spread {
  n: number;
  p50: number | null;
  p95: number | null;
}

export function spread(values: readonly number[]): Spread {
  return { n: values.length, p50: percentile(values, 50), p95: percentile(values, 95) };
}

export function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

export const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (rounded down). */
export function daysBetween(from: string | Date, to: string | Date): number {
  return Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS);
}
