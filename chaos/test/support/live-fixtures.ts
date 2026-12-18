/** live-sim messages for the protocol client's tests, valid by live-sim's strict schemas. */
export function snapshot(run: number, lastSeq: number, reset = false): Record<string, unknown> {
  return {
    type: 'snapshot',
    ...(reset ? { reset: true } : {}),
    snapshot: {
      run,
      virtual_ms: 0,
      last_seq: lastSeq,
      match: {
        home: { id: 'lumen-bay', name: 'Lumen Bay Lanterns', short_name: 'LBL' },
        away: { id: 'ironvale', name: 'Ironvale Foxes', short_name: 'IVF' },
        score: { home: 0, away: 0 },
        period: 'pre_match',
        match_clock_ms: 0,
      },
      ad_break: { active: false, started_at_ms: null },
      poll: {
        id: null,
        question: null,
        options: [],
        state: 'none',
        opened_at_ms: null,
        closes_at_ms: null,
      },
      flags: { 'polls.enabled': true },
    },
  };
}

export function resumed(run: number, fromSeq: number): Record<string, unknown> {
  return { type: 'resumed', from_seq: fromSeq, run };
}

export function liveEvent(seq: number, id = `evt-${String(seq).padStart(4, '0')}`) {
  return {
    id,
    seq,
    at: seq * 1000,
    type: 'flag_change',
    payload: { name: 'polls.enabled', enabled: seq % 2 === 0 },
  };
}

export function event(seq: number, id?: string): Record<string, unknown> {
  return { type: 'event', event: liveEvent(seq, id) };
}
