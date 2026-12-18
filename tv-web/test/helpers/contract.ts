/**
 * The DOM contract (e2e/harness/dom-contract.ts) in jsdom: the same capture
 * and the same parity rules (e2e/harness/parity-rules.ts) as the browser
 * trace, so the component tests compare overlay v1 and v2 the same way.
 * jsdom has no layout, so `visible` is false for every element in both
 * versions; the browser trace checks it for real.
 */
import { CONTRACT_ATTRIBUTES, captureContract } from '../../e2e/harness/dom-contract';
import type { DomContract } from '../../e2e/harness/dom-contract';
import { sharedIds } from '../../e2e/harness/parity-rules';

export { contractDifferences, stepOf, traceOf, unexplained } from '../../e2e/harness/parity-rules';

export function contract(): DomContract {
  return captureContract(sharedIds(), CONTRACT_ATTRIBUTES);
}
