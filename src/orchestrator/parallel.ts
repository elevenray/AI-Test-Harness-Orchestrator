/**
 * Bounded-concurrency fan-out.
 *
 * Two properties the pipeline depends on:
 *
 *  - **One slow item does not stall the rest.** Workers pull from a shared
 *    cursor rather than being handed fixed chunks, so a test case that takes
 *    four LLM round-trips to satisfy its gates does not hold up the queue.
 *  - **A thrown task never takes down the batch.** One agent failing is a
 *    result about that slice, not a reason to lose the other eleven. Failures
 *    come back as `{ ok: false }` and the caller decides.
 *
 * Results are returned in input order regardless of completion order, so the
 * report is stable across runs — a diffable report is worth more than a few
 * milliseconds of ordering work.
 */

export type Settled<T> =
  | { ok: true; value: T; index: number }
  | { ok: false; error: Error; index: number };

export async function mapWithConcurrency<In, Out>(
  items: readonly In[],
  limit: number,
  task: (item: In, index: number) => Promise<Out>,
): Promise<Settled<Out>[]> {
  const results = new Array<Settled<Out>>(items.length);
  const width = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { ok: true, value: await task(items[index]!, index), index };
      } catch (err) {
        results[index] = {
          ok: false,
          error: err instanceof Error ? err : new Error(String(err)),
          index,
        };
      }
    }
  };

  await Promise.all(Array.from({ length: width }, worker));
  return results;
}

export function successes<T>(settled: readonly Settled<T>[]): T[] {
  return settled.filter((s): s is Extract<Settled<T>, { ok: true }> => s.ok).map((s) => s.value);
}

export function failures<T>(settled: readonly Settled<T>[]): { index: number; error: Error }[] {
  return settled
    .filter((s): s is Extract<Settled<T>, { ok: false }> => !s.ok)
    .map((s) => ({ index: s.index, error: s.error }));
}
