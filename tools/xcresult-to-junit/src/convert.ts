/**
 * The JSON that `xcrun xcresulttool get test-results tests --path <bundle>`
 * prints (Xcode 16 and later; the legacy `get --format json` API is not used)
 * turned into one JUnit case per test.
 *
 * What is known of the shape (docs/adr/0012-ios-ui-tests.md lists the
 * sources): a top-level object with `testNodes` (and `devices`,
 * `testPlanConfigurations`); each TestNode has `name` and `nodeType` (the
 * only required properties), and optionally `nodeIdentifier`,
 * `nodeIdentifierURL`, `result`, `duration`, `durationInSeconds`, `details`,
 * `children`, `tags` and (Xcode 27) `sourceLocation`. nodeType is one of the
 * values in NODE_TYPES. Test cases sit under test suites under a bundle under
 * a test plan; a test case's children are its failure messages, attachments
 * and, when a test runs more than once, one node per repetition, device,
 * configuration or argument set.
 *
 * Strict on purpose: a node it does not understand stops the conversion with
 * the path of the node and its first 40 lines, instead of an empty or partial
 * report that plan-check would read as "missing" with no reason. With
 * `strict`, unknown property names stop it too, so the first real run tells
 * exactly what the fixtures got wrong (CI keeps the raw JSON).
 */

export interface JunitCase {
  /** The test suite (XCTestCase class); nested suites joined with a dot. */
  classname: string;
  /** The bare method name: no parentheses, no arguments, no device. */
  name: string;
  /** Seconds. */
  time: number;
  outcome: 'passed' | 'failed' | 'skipped';
  /** The failure text (with the assertion), or the skip reason. */
  message?: string;
}

export class ConversionError extends Error {
  override name = 'ConversionError';
}

/** Every nodeType xcresulttool's test-results schema lists (0.1.0, plus the two Xcode 27 added). */
export const NODE_TYPES = [
  'Test Plan',
  'Unit test bundle',
  'UI test bundle',
  'Test Suite',
  'Test Case',
  'Device',
  'Test Plan Configuration',
  'Arguments',
  'Repetition',
  'Test Case Run',
  'Failure Message',
  'Source Code Reference',
  'Attachment',
  'Expression',
  'Test Value',
  'Runtime Warning',
  'Skip Message',
  'Expected Failure',
] as const;
type NodeType = (typeof NODE_TYPES)[number];

const NODE_PROPERTIES = new Set([
  'name',
  'nodeType',
  'nodeIdentifier',
  'nodeIdentifierURL',
  'result',
  'duration',
  'durationInSeconds',
  'details',
  'children',
  'tags',
  'sourceLocation',
]);
const TOP_PROPERTIES = new Set(['testNodes', 'devices', 'testPlanConfigurations']);

/** Nodes that group tests: they may hold suites, test cases and a runner failure. */
const CONTAINERS: ReadonlySet<NodeType> = new Set([
  'Test Plan',
  'Unit test bundle',
  'UI test bundle',
  'Test Suite',
  'Device',
  'Test Plan Configuration',
]);
/** One run of a test (a repetition, a device, a configuration, an argument set). */
const RUNS: ReadonlySet<NodeType> = new Set([
  'Repetition',
  'Device',
  'Test Plan Configuration',
  'Arguments',
  'Test Case Run',
]);
/** Detail nodes with nothing the report needs. */
const IGNORED: ReadonlySet<NodeType> = new Set([
  'Attachment',
  'Source Code Reference',
  'Expression',
  'Test Value',
  'Runtime Warning',
  'Expected Failure',
]);

const RESULTS = {
  Passed: 'passed',
  Failed: 'failed',
  Skipped: 'skipped',
  // XCTExpectFailure: the expected failure happened, so the test passed.
  'Expected Failure': 'passed',
} as const;

const DUMP_LINES = 40;

interface Node {
  name: string;
  nodeType: NodeType;
  raw: Record<string, unknown>;
  path: string;
}

function dump(value: unknown): string {
  const lines = JSON.stringify(value, null, 2).split('\n');
  if (lines.length <= DUMP_LINES) return lines.join('\n');
  return [...lines.slice(0, DUMP_LINES), `… ${lines.length - DUMP_LINES} more lines`].join('\n');
}

function fail(problem: string, path: string, value: unknown): never {
  throw new ConversionError(`xcresult-to-junit: ${problem} at ${path}:\n${dump(value)}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `testFoo()` -> `testFoo`; `contrast(of:against:)` -> `contrast`; `testFoo() (iPhone 17)` -> `testFoo`. */
export function bareName(name: string): string {
  const paren = name.indexOf('(');
  return (paren === -1 ? name : name.slice(0, paren)).trim();
}

/** "20s", "0.82s", "1m 52s", "1h 2m 3s", "250ms" (a comma decimal too) in seconds; null if it is none of those. */
export function parseDuration(text: string): number | null {
  const match =
    /^(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:(\d+(?:[.,]\d+)?)s)?\s*(?:(\d+(?:[.,]\d+)?)ms)?$/.exec(
      text.trim(),
    );
  if (!match || text.trim() === '' || match.slice(1).every((part) => part === undefined))
    return null;
  const n = (part: string | undefined) => (part === undefined ? 0 : Number(part.replace(',', '.')));
  return n(match[1]) * 3600 + n(match[2]) * 60 + n(match[3]) + n(match[4]) / 1000;
}

function readNode(value: unknown, path: string, strict: boolean): Node {
  if (!isObject(value)) fail('a node is not an object', path, value);
  if (typeof value.name !== 'string') fail('a node has no "name" string', path, value);
  if (typeof value.nodeType !== 'string') fail('a node has no "nodeType" string', path, value);
  if (!(NODE_TYPES as readonly string[]).includes(value.nodeType)) {
    fail(`unknown nodeType "${value.nodeType}"`, path, value);
  }
  if (strict) {
    for (const key of Object.keys(value)) {
      if (!NODE_PROPERTIES.has(key)) fail(`unknown property "${key}"`, path, value);
    }
  }
  if (value.children !== undefined && !Array.isArray(value.children)) {
    fail('"children" is not an array', path, value);
  }
  return { name: value.name, nodeType: value.nodeType as NodeType, raw: value, path };
}

function children(node: Node, strict: boolean): Node[] {
  const list = (node.raw.children as unknown[] | undefined) ?? [];
  return list.map((child, i) => readNode(child, `${node.path}.children[${i}]`, strict));
}

function seconds(node: Node): number {
  const { durationInSeconds, duration } = node.raw;
  if (typeof durationInSeconds === 'number' && Number.isFinite(durationInSeconds))
    return durationInSeconds;
  if (duration === undefined) return 0;
  const parsed = typeof duration === 'string' ? parseDuration(duration) : null;
  if (parsed === null)
    fail(`cannot read duration ${JSON.stringify(duration)}`, node.path, node.raw);
  return parsed;
}

function outcomeOf(node: Node): JunitCase['outcome'] {
  const { result } = node.raw;
  if (result === undefined) fail('a test case has no "result"', node.path, node.raw);
  if (typeof result !== 'string' || !(result in RESULTS)) {
    fail(`unknown result ${JSON.stringify(result)}`, node.path, node.raw);
  }
  return RESULTS[result as keyof typeof RESULTS];
}

/** A failure message's text, with the Xcode 27 source location when there is one. */
function failureText(node: Node): string {
  const location = node.raw.sourceLocation;
  if (
    isObject(location) &&
    typeof location.filePath === 'string' &&
    typeof location.lineNumber === 'number'
  ) {
    return `${node.name} (${location.filePath}:${location.lineNumber})`;
  }
  return node.name;
}

/** The failure and skip texts under a test case, each prefixed with the runs it sits in. */
function texts(
  node: Node,
  strict: boolean,
  prefix: string[],
  into: { failures: string[]; skips: string[] },
): void {
  for (const child of children(node, strict)) {
    const label = prefix.length > 0 ? `${prefix.join(' / ')}: ` : '';
    if (child.nodeType === 'Failure Message') into.failures.push(label + failureText(child));
    else if (child.nodeType === 'Skip Message') into.skips.push(label + child.name);
    else if (RUNS.has(child.nodeType)) texts(child, strict, [...prefix, child.name], into);
    else if (!IGNORED.has(child.nodeType))
      fail(`"${child.nodeType}" inside a test case`, child.path, child.raw);
  }
}

function testCase(node: Node, suites: string[], strict: boolean): JunitCase {
  if (suites.length === 0) fail('a test case outside any test suite', node.path, node.raw);
  const name = bareName(node.name);
  if (name === '') fail('a test case whose name has no method name', node.path, node.raw);
  const outcome = outcomeOf(node);
  const found = { failures: [] as string[], skips: [] as string[] };
  texts(node, strict, [], found);
  const base = { classname: suites.join('.'), name, time: seconds(node), outcome };
  if (outcome === 'failed') {
    return {
      ...base,
      message: found.failures.join('\n') || 'failed (xcresulttool gave no failure message)',
    };
  }
  if (outcome === 'skipped') return { ...base, message: found.skips.join('\n') || 'skipped' };
  return base;
}

/**
 * Walks the nodes of one container. [suites] are the enclosing test suites,
 * [owner] the nearest bundle (or plan): it names the case that carries a
 * failure outside any test.
 */
function walk(
  nodes: Node[],
  suites: string[],
  owner: string,
  strict: boolean,
  into: JunitCase[],
): void {
  // A failure outside any test: the runner crashed or the app never launched. Never dropped.
  const loose = nodes.filter((n) => n.nodeType === 'Failure Message');
  if (loose.length > 0) {
    into.push({
      classname: suites.join('.') || owner,
      name: 'bundleFailure',
      time: 0,
      outcome: 'failed',
      message: loose.map(failureText).join('\n'),
    });
  }
  for (const node of nodes) {
    if (node.nodeType === 'Test Case') {
      into.push(testCase(node, suites, strict));
    } else if (CONTAINERS.has(node.nodeType)) {
      const inner = node.nodeType === 'Test Suite' ? [...suites, node.name] : suites;
      const nextOwner =
        node.nodeType.endsWith('bundle') || node.nodeType === 'Test Plan' ? node.name : owner;
      walk(children(node, strict), inner, nextOwner, strict, into);
    } else if (node.nodeType !== 'Failure Message' && !IGNORED.has(node.nodeType)) {
      fail(`"${node.nodeType}" outside a test case`, node.path, node.raw);
    }
  }
}

/** The JUnit cases of a `get test-results tests` document. Throws ConversionError on anything unknown. */
export function convertTests(document: unknown, options: { strict?: boolean } = {}): JunitCase[] {
  const strict = options.strict ?? false;
  if (!isObject(document)) fail('the top level is not an object', 'the top level', document);
  if (strict) {
    for (const key of Object.keys(document)) {
      if (!TOP_PROPERTIES.has(key)) fail(`unknown property "${key}"`, 'the top level', document);
    }
  }
  if (!Array.isArray(document.testNodes)) fail('no "testNodes" array', 'the top level', document);
  const roots = document.testNodes.map((node, i) => readNode(node, `testNodes[${i}]`, strict));
  const cases: JunitCase[] = [];
  walk(roots, [], 'xcresult', strict, cases);
  if (cases.length === 0)
    fail('no test cases (an empty report would look green)', 'the top level', document);
  const seen = new Set<string>();
  for (const c of cases) {
    const key = `${c.classname}.${c.name}`;
    if (seen.has(key)) {
      throw new ConversionError(
        `xcresult-to-junit: ${key} appears twice (more than one device or configuration at the top?); ` +
          'one JUnit case per test is the contract, so this is refused instead of merged',
      );
    }
    seen.add(key);
  }
  return cases;
}

function count(summary: Record<string, unknown>, key: string, optional = false): number {
  const value = summary[key];
  if (optional && value === undefined) return 0;
  if (typeof value !== 'number')
    fail(`"${key}" is not a number in the summary`, 'the summary', summary);
  return value;
}

/**
 * Cross-checks the cases with `get test-results summary`: the same number of
 * tests, failures and skips (an expected failure counts as passed). A
 * runner failure (bundleFailure) is not a test in the summary.
 */
export function checkSummary(cases: JunitCase[], summary: unknown): void {
  if (!isObject(summary)) fail('the summary is not an object', 'the summary', summary);
  const total = count(summary, 'totalTestCount');
  const passed = count(summary, 'passedTests');
  const failed = count(summary, 'failedTests');
  const skipped = count(summary, 'skippedTests');
  const expected = count(summary, 'expectedFailures', true);
  const tests = cases.filter((c) => c.name !== 'bundleFailure');
  const mine = (o: JunitCase['outcome']) => tests.filter((c) => c.outcome === o).length;
  const agree =
    tests.length === total &&
    mine('passed') === passed + expected &&
    mine('failed') === failed &&
    mine('skipped') === skipped;
  if (!agree) {
    throw new ConversionError(
      `xcresult-to-junit: the summary says ${total} tests (${passed} passed, ${failed} failed, ${skipped} skipped, ` +
        `${expected} expected failures) but the converted report has ${tests.length} (${mine('passed')} passed, ` +
        `${mine('failed')} failed, ${mine('skipped')} skipped)`,
    );
  }
}
