/**
 * The rows of the poll card, as plain descriptors: what each row shows and
 * which focus id it answers to. Memoised on the poll view, so a re-render
 * that does not change the poll (a countdown tick elsewhere, a banner)
 * reuses the same row objects and the memoised rows skip rendering.
 */
import { useMemo } from 'react';
import type { PollOptionView, PollView } from '../../../app/view-model';
import { optionFocusId } from '../../../app/view-model';

export interface PollRow {
  optionId: string;
  focusId: string;
  label: string;
  count: number;
  percent: number;
  chosen: boolean;
}

function toRow(option: PollOptionView): PollRow {
  return {
    optionId: option.id,
    focusId: optionFocusId(option.id),
    label: option.label,
    count: option.count,
    percent: option.percent,
    chosen: option.chosen,
  };
}

export function usePollRows(poll: PollView): PollRow[] {
  const { options } = poll;
  return useMemo(() => options.map(toRow), [options]);
}
