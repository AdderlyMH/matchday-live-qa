/**
 * A callback whose identity never changes but which always calls the latest
 * `fn`. App passes a new onActivate on every render; the memoised rows of
 * the poll card take this one instead, so they re-render only when their
 * own row changes.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';

export function useStableCallback<A extends unknown[]>(fn: (...args: A) => void) {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
