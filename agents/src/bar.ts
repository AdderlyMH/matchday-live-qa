/**
 * The pass bar, set in docs/adr/0018-triage-agent.md before the first real
 * run. Changing it after a run needs a new ADR entry saying why (CLAUDE.md,
 * rule 7: nothing is loosened to get green).
 */
export const BAR = {
  /** Real product or test failures called environment or infra. */
  dangerous_max: 0,
  /** Each cause counts once, however many tests it failed. */
  accuracy_by_diagnosis_min: 0.75,
  accuracy_min: 0.8,
  unsure_rate_max: 0.2,
  /** Answers thrown away: an invented quote, a broken format. */
  rejected_rate_max: 0.05,
} as const;
