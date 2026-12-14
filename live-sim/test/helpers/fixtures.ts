import { stringify } from 'yaml';
import { DEFAULT_SCENARIOS_DIR } from '../../src/config';
import type { LiveEvent, TimelineEntry } from '../../src/domain/events';
import { envelope } from '../../src/domain/events';
import { loadScenarioFile } from '../../src/scenario/loader';
import type { Scenario } from '../../src/scenario/schema';

export function shippedScenario(name: string): Scenario {
  return loadScenarioFile(DEFAULT_SCENARIOS_DIR, name);
}

/** A small valid scenario as plain data, for tests that break one field at a time. */
export function validScenarioData(): Record<string, unknown> {
  return {
    name: 'unit-scenario',
    description: 'A small scenario for parser tests.',
    teams: {
      home: { id: 'lumen-bay', name: 'Lumen Bay Lanterns', short_name: 'LBL' },
      away: { id: 'ironvale', name: 'Ironvale Foxes', short_name: 'IVF' },
    },
    polls: [
      {
        id: 'poll-1',
        question: 'Who will score next?',
        options: [
          { id: 'option-a', label: 'Lumen Bay' },
          { id: 'option-b', label: 'Ironvale' },
        ],
        duration_ms: 30000,
      },
    ],
    flags: { 'polls.enabled': true },
    initial: { ad_break: { active: true, started_at_ms: -30000 } },
    timeline: [
      { at: 0, type: 'ad_break_end' },
      { at: 0, type: 'poll_open', payload: { poll_id: 'poll-1' } },
      { at: 30000, type: 'poll_close', payload: { poll_id: 'poll-1' } },
    ],
  };
}

export function toYaml(data: unknown): string {
  return stringify(data);
}

/** Builds envelopes with consecutive seq numbers from timeline entries. */
export function events(...entries: TimelineEntry[]): LiveEvent[] {
  return entries.map((entry, i) => envelope(i + 1, entry));
}
