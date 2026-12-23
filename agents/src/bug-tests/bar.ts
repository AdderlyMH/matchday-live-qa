/**
 * The pass bar of the bug-to-tests agent, set in
 * docs/adr/0019-bug-to-tests-agent.md before the first real call. It does not
 * move after a result (CLAUDE.md, rule 7).
 */
export const BUG_BAR = {
  /** Bugs with at least one valid test, of 8. */
  caught_min: 6,
  /** The same, of the 3 held-out bugs. */
  holdout_caught_min: 2,
  /** Valid tests of all generated tests. */
  valid_rate_min: 0.6,
  /** Tests that fail on correct code: the ones that would cost a reviewer the most. */
  failed_on_fixed_rate_max: 0.2,
  /** Tests that passed only some of the 3 runs on the fixed code. */
  flaky_max: 0,
} as const;

/** The second one may use a prompt tuned on the tune bugs. There is no third. */
export const MAX_FULL_EVALS = 2;
