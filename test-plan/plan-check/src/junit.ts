import { XMLParser, XMLValidator } from 'fast-xml-parser';

export interface TestCase {
  name: string;
  classname: string;
  /** failed = a <failure> or an <error>; skipped = <skipped> only. */
  outcome: 'passed' | 'failed' | 'skipped';
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: false,
  parseTagValue: false,
  isArray: (name) => name === 'testsuite' || name === 'testcase',
});

function fail(reason: string): never {
  throw new Error(`not valid JUnit XML: ${reason}`);
}

function asNode(value: unknown): Node {
  return value !== null && typeof value === 'object' ? (value as Node) : {};
}

function collect(suite: Node, out: TestCase[]): void {
  for (const raw of (suite.testcase as unknown[] | undefined) ?? []) {
    const testcase = asNode(raw);
    if (typeof testcase.name !== 'string' || testcase.name === '') fail('a testcase has no name');
    const failed = 'failure' in testcase || 'error' in testcase;
    out.push({
      name: testcase.name,
      classname: typeof testcase.classname === 'string' ? testcase.classname : '',
      outcome: failed ? 'failed' : 'skipped' in testcase ? 'skipped' : 'passed',
    });
  }
  for (const child of (suite.testsuite as unknown[] | undefined) ?? []) collect(asNode(child), out);
}

/**
 * Reads the test cases of a JUnit XML report (jest-junit, Gradle, xcresult
 * converters): a <testsuites> or <testsuite> root, suites nested at any depth.
 * Throws an Error whose message starts with "not valid JUnit XML".
 */
export function parseJUnit(xml: string): TestCase[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) fail(`${valid.err.msg} (line ${valid.err.line})`);
  const doc = asNode(parser.parse(xml));
  const out: TestCase[] = [];
  if ('testsuites' in doc) collect(asNode(doc.testsuites), out);
  else if ('testsuite' in doc) collect({ testsuite: doc.testsuite }, out);
  else fail('the root element must be <testsuites> or <testsuite>');
  return out;
}
