/**
 * Hand-written SVG for the dashboard: a line chart and a pass/fail strip.
 * Every chart is role="img" with a summary label; the data itself is in a
 * table next to it (render.ts), so nothing depends on seeing the picture.
 * Marks follow the project's dataviz rules: 2px lines, 8px markers, one
 * axis, a recessive grid, colour never the only signal.
 */
export const esc = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface Series {
  name: string;
  /** The series slot class (s1, s2) that render.ts's style colours. */
  color: 's1' | 's2';
  points: { x: string; y: number | null }[];
}

export interface LineChartOptions {
  id: string;
  label: string;
  series: Series[];
  format: (y: number) => string;
  width?: number;
  height?: number;
}

function niceMax(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= max) return m * step;
  return 10 * step;
}

/** A line chart over dates (x as YYYY-MM-DD, evenly spaced by index). */
export function lineChart(o: LineChartOptions): string {
  const width = o.width ?? 640;
  const height = o.height ?? 220;
  const pad = { left: 56, right: 96, top: 12, bottom: 28 };
  const xs = [...new Set(o.series.flatMap((s) => s.points.map((p) => p.x)))].sort();
  const values = o.series
    .flatMap((s) => s.points.map((p) => p.y))
    .filter((y): y is number => y !== null);
  if (xs.length === 0 || values.length === 0) {
    return `<p class="empty" id="${esc(o.id)}">No data yet for this chart.</p>`;
  }
  const yMax = niceMax(Math.max(...values));
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (d: string): number =>
    pad.left + (xs.length === 1 ? plotW / 2 : (xs.indexOf(d) / (xs.length - 1)) * plotW);
  const y = (v: number): number => pad.top + plotH - (v / yMax) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const v = yMax * f;
      return `<line class="grid" x1="${pad.left}" x2="${pad.left + plotW}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="tick" x="${pad.left - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(o.format(v))}</text>`;
    })
    .join('');
  const xTicks = [...new Set([xs[0]!, xs[Math.floor((xs.length - 1) / 2)]!, xs.at(-1)!])]
    .map(
      (d, i, all) =>
        `<text class="tick" x="${x(d).toFixed(1)}" y="${height - 8}" text-anchor="${all.length > 1 && i === 0 ? 'start' : i === all.length - 1 && all.length > 1 ? 'end' : 'middle'}">${esc(d)}</text>`,
    )
    .join('');
  // End labels: at their line's last point, pushed apart so two never overlap (13px apart at least).
  const labelY = new Map<string, number>();
  o.series
    .map((s) => ({ name: s.name, last: s.points.filter((p) => p.y !== null).at(-1) }))
    .filter((e) => e.last !== undefined)
    .map((e) => ({ name: e.name, y: y(e.last!.y!) + 4 }))
    .sort((a, b) => a.y - b.y)
    .forEach((e, i, all) => {
      const above = i > 0 ? labelY.get(all[i - 1]!.name)! : -Infinity;
      labelY.set(e.name, Math.max(e.y, above + 13));
    });
  const lines = o.series
    .map((s) => {
      const pts = s.points.filter((p) => p.y !== null) as { x: string; y: number }[];
      if (pts.length === 0) return '';
      const path = pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`)
        .join(' ');
      const marks = pts
        .map(
          (p) =>
            `<circle cx="${x(p.x).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="4" class="${s.color}"><title>${esc(`${s.name}, ${p.x}: ${o.format(p.y)}`)}</title></circle>`,
        )
        .join('');
      const last = pts.at(-1)!;
      // A direct label at the end of each line, in text ink (the marker beside it carries the colour).
      const label =
        o.series.length > 1
          ? `<text class="direct" x="${(x(last.x) + 8).toFixed(1)}" y="${labelY.get(s.name)!.toFixed(1)}">${esc(s.name)}</text>`
          : '';
      return `<path d="${path}" fill="none" stroke-width="2" class="${s.color}"/>${marks}${label}`;
    })
    .join('');
  const latest = o.series
    .map((s) => {
      const pts = s.points.filter((p) => p.y !== null);
      const lastPoint = pts.at(-1);
      return lastPoint
        ? `${s.name} ${o.format(lastPoint.y!)} on ${lastPoint.x}`
        : `${s.name} no data`;
    })
    .join('; ');
  const summary = `${o.label}. ${xs.length} days from ${xs[0]} to ${xs.at(-1)}. Latest: ${latest}. Highest: ${o.format(Math.max(...values))}. The table below lists every value.`;
  return `<svg class="chart" id="${esc(o.id)}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(summary)}">${grid}<line class="axis" x1="${pad.left}" x2="${pad.left + plotW}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>${xTicks}${lines}</svg>`;
}

/**
 * A pass/fail strip, oldest to newest: a filled square for a pass, a red
 * square with a white cross for a failure (shape and colour). Decorative:
 * the cell next to it says the same in words.
 */
export function strip(history: readonly boolean[]): string {
  const size = 9;
  const gap = 2;
  const cells = history
    .map((ok, i) => {
      const x = i * (size + gap);
      return ok
        ? `<rect class="pass" x="${x}" y="0" width="${size}" height="${size}" rx="2"/>`
        : `<rect class="fail" x="${x}" y="0" width="${size}" height="${size}" rx="2"/><path class="cross" d="M${x + 2},2 L${x + 7},7 M${x + 7},2 L${x + 2},7"/>`;
    })
    .join('');
  return `<svg class="strip" width="${Math.max(1, history.length * (size + gap) - gap)}" height="${size}" aria-hidden="true" focusable="false">${cells}</svg>`;
}
