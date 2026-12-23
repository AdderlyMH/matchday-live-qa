import { availableParallelism } from 'node:os';

/** Two CPUs per container (dockerRunArgs), and never more than six at a time: 2 GB each at most. */
export const CONTAINERS = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)));

/** Like Promise.all over `items`, at most `limit` at a time. The first error stops the rest from starting. */
export async function mapPool<T, R>(
  limit: number,
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]!, i);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  // allSettled first: nothing may still be running when the error is reported.
  const done = await Promise.allSettled(Array.from({ length: limit }, worker));
  for (const d of done) if (d.status === 'rejected') throw d.reason;
  return results;
}
