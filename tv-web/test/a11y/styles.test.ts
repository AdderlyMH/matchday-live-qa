/**
 * Static checks on the stylesheet and the page shell: things axe cannot see
 * in jsdom (no layout, no computed colours), and the offline rule (no
 * external fonts, CDNs or analytics).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..', '..');
const css = readFileSync(path.join(root, 'src', 'styles', 'app.css'), 'utf8');
const html = readFileSync(path.join(root, 'index.html'), 'utf8');

/** `--name: #rrggbb;` custom properties declared in :root. */
function tokens(): Record<string, string> {
  return Object.fromEntries(
    [...css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [
      m[1]!,
      m[2]!.toLowerCase(),
    ]),
  );
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** WCAG 2 contrast ratio. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('styles and page shell', () => {
  test('contrast() matches known WCAG values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  // Every text colour on every background it is drawn on.
  test.each([
    ['text', 'bg'],
    ['text', 'surface'],
    ['text-muted', 'bg'],
    ['text-muted', 'surface'],
    ['text', 'option-bg'],
    ['text', 'option-chosen-bg'],
    ['text', 'banner-bg'],
    ['text', 'ad-bg'],
    ['text', 'bar-fill'],
    ['accent-text', 'accent'],
  ])('R-11: AA contrast: --%s on --%s is at least 4.5:1', (fg, bg) => {
    const t = tokens();
    expect(t[fg]).toBeDefined();
    expect(t[bg]).toBeDefined();
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  test('R-11: the focus ring is 6 px and visible against the backgrounds (3:1 for UI parts)', () => {
    const t = tokens();
    expect(css).toMatch(/:focus\s*\{[^}]*outline:\s*6px solid var\(--focus\)/);
    for (const bg of ['bg', 'surface', 'option-bg', 'ad-bg']) {
      expect(contrast(t.focus!, t[bg]!)).toBeGreaterThanOrEqual(3);
    }
  });

  test('R-11: no rule removes the focus outline', () => {
    expect(css).not.toMatch(/outline:\s*(none|0)\b/);
  });

  test('body text is at least 32 px, and no font size anywhere is below 32 px', () => {
    expect(css).toMatch(/body\s*\{[^}]*font-size:\s*32px/);
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(32);
  });

  test('the page sets lang and a title, and loads nothing from another origin (offline)', () => {
    expect(html).toMatch(/<html lang="en">/);
    expect(html).toMatch(/<title>Matchday Live<\/title>/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(css).not.toMatch(/@import|url\(\s*['"]?(https?:)?\/\//);
  });
});
