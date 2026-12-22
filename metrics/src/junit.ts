import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { cleanMessage } from './redact';
import type { Platform, TestRecord } from './types';

/**
 * test-plan/FORMAT.md (the same rule as plan-check's scenario-id.ts): the
 * first ([A-Z]{2,6})[-_](\d{3}) not preceded by a letter or digit, as PREFIX-NNN.
 */
const SCENARIO_ID = /(?<![A-Za-z0-9])([A-Z]{2,6})[-_](\d{3})/;

export function scenarioIdOf(testName: string): string | null {
  const match = SCENARIO_ID.exec(testName);
  return match ? `${match[1]}-${match[2]}` : null;
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: false,
  parseTagValue: false,
  textNodeName: '#text',
  isArray: (name) => name === 'testsuite' || name === 'testcase',
});

function asNode(value: unknown): Node {
  return value !== null && typeof value === 'object' ? (value as Node) : {};
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  const node = asNode(value);
  const message = typeof node.message === 'string' ? node.message : '';
  const body = typeof node['#text'] === 'string' ? node['#text'] : '';
  // The body usually repeats the message attribute and adds detail.
  if (body.includes(message)) return body;
  return [message, body].filter((part) => part.length > 0).join('\n');
}

function seconds(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 1000) / 1000 : null;
}

/**
 * The test cases of one JUnit XML report (jest-junit, Gradle and the
 * Android runner, tools/xcresult-to-junit), in report order. Throws on XML
 * that is not well formed or has no <testsuites>/<testsuite> root.
 */
export function parseJUnit(xml: string, platform: Platform, firstIndex = 1): TestRecord[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true)
    throw new Error(`not valid JUnit XML: ${valid.err.msg} (line ${valid.err.line})`);
  const doc = asNode(parser.parse(xml));
  const root =
    'testsuites' in doc
      ? asNode(doc.testsuites)
      : 'testsuite' in doc
        ? { testsuite: doc.testsuite }
        : null;
  if (!root)
    throw new Error('not valid JUnit XML: the root element must be <testsuites> or <testsuite>');
  const out: TestRecord[] = [];
  const walk = (suite: Node): void => {
    for (const raw of (suite.testcase as unknown[] | undefined) ?? []) {
      const testcase = asNode(raw);
      const name = typeof testcase.name === 'string' ? testcase.name : '';
      if (name === '') continue;
      const failure = testcase.failure ?? testcase.error;
      const failed = 'failure' in testcase || 'error' in testcase;
      out.push({
        platform,
        scenario: scenarioIdOf(name),
        name,
        classname: typeof testcase.classname === 'string' ? testcase.classname : '',
        index: firstIndex + out.length,
        result: failed ? 'failed' : 'skipped' in testcase ? 'skipped' : 'passed',
        duration_s: seconds(testcase.time),
        message: failed
          ? cleanMessage(textOf(Array.isArray(failure) ? failure[0] : failure))
          : null,
      });
    }
    for (const child of (suite.testsuite as unknown[] | undefined) ?? []) walk(asNode(child));
  };
  walk(root);
  return out;
}
