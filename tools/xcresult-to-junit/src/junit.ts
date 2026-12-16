import type { JunitCase } from './convert';

/** Replaces what XML 1.0 cannot carry (control characters other than tab, newline, return). */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '\uFFFD');
}

const attr = (text: string) =>
  clean(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const body = (text: string) =>
  clean(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const secs = (n: number) => n.toFixed(3);

function totals(cases: JunitCase[]): string {
  const failures = cases.filter((c) => c.outcome === 'failed').length;
  const skipped = cases.filter((c) => c.outcome === 'skipped').length;
  const time = cases.reduce((sum, c) => sum + c.time, 0);
  return `tests="${cases.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${secs(time)}"`;
}

function testcase(c: JunitCase): string[] {
  const open = `    <testcase classname="${attr(c.classname)}" name="${attr(c.name)}" time="${secs(c.time)}"`;
  if (c.outcome === 'passed') return [`${open}/>`];
  const message = c.message ?? '';
  const inner =
    c.outcome === 'failed'
      ? `      <failure message="${attr(message.split('\n')[0] ?? '')}">${body(message)}</failure>`
      : `      <skipped message="${attr(message)}"/>`;
  return [`${open}>`, inner, '    </testcase>'];
}

/** JUnit XML (the shape plan-check and jest-junit use): one testsuite per classname, in first-seen order. */
export function renderJunit(cases: JunitCase[], name: string): string {
  const suites = new Map<string, JunitCase[]>();
  for (const c of cases) suites.set(c.classname, [...(suites.get(c.classname) ?? []), c]);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${attr(name)}" ${totals(cases)}>`,
  ];
  for (const [suite, members] of suites) {
    lines.push(`  <testsuite name="${attr(suite)}" ${totals(members)}>`);
    for (const c of members) lines.push(...testcase(c));
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
}
