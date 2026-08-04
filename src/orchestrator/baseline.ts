import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunResultsPayload } from '../contracts/run-results.js';
import type { CycleVerdict } from '../contracts/summary.js';

/**
 * Baseline persistence — what makes regression detection possible at all.
 *
 * Keyed by story digest rather than by run id, because the question the
 * regression agent asks is "how does this cycle compare to the last cycle *of
 * this story*", and run ids are unique per run by design.
 *
 * Two refusals are built in, and both matter more than the storage itself:
 *
 *  1. **A blocked cycle never overwrites a good baseline.** If half the cases
 *     were quarantined, saving that run as the baseline means the next cycle
 *     reports the missing cases as `disappeared` and the recovered ones as
 *     `newlyPassing` — a page of fiction generated from a bad checkpoint.
 *  2. **Runner types are not comparable.** Simulated results and real browser
 *     results measure different things. Comparing across them produces
 *     transitions that describe the harness, not the product.
 *
 * A refusal is always reported, never silent. A baseline that quietly declined
 * to update is indistinguishable from one that never existed, and the failure
 * shows up a cycle later as an inexplicable comparison.
 */

export interface BaselineRecord {
  storyDigest: string;
  runId: string;
  verdict: CycleVerdict;
  runner: RunResultsPayload['runner'];
  savedAt: string;
  results: RunResultsPayload;
}

export interface SaveOutcome {
  saved: boolean;
  reason?: string;
}

export interface BaselineStore {
  load(storyDigest: string): BaselineRecord | null;
  save(record: Omit<BaselineRecord, 'savedAt'>, now?: () => Date): SaveOutcome;
}

export class FileBaselineStore implements BaselineStore {
  constructor(private readonly dir = '.baselines') {}

  private pathFor(storyDigest: string): string {
    return join(this.dir, `${storyDigest}.json`);
  }

  load(storyDigest: string): BaselineRecord | null {
    const path = this.pathFor(storyDigest);
    if (!existsSync(path)) return null;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as BaselineRecord;
      // A stored baseline is still validated on the way in. A hand-edited or
      // half-written file must not become the thing every future cycle is
      // measured against.
      const parsed = RunResultsPayload.safeParse(raw.results);
      if (!parsed.success) return null;
      return { ...raw, results: parsed.data };
    } catch {
      return null;
    }
  }

  save(record: Omit<BaselineRecord, 'savedAt'>, now: () => Date = () => new Date()): SaveOutcome {
    const existing = this.load(record.storyDigest);

    if (record.verdict === 'blocked' && existing) {
      return {
        saved: false,
        reason:
          `cycle verdict was \`blocked\`; kept the existing baseline from ${existing.runId} ` +
          'rather than checkpointing a run whose coverage is incomplete',
      };
    }

    if (record.results.results.length === 0) {
      return { saved: false, reason: 'run produced no results; nothing worth checkpointing' };
    }

    mkdirSync(this.dir, { recursive: true });
    const full: BaselineRecord = { ...record, savedAt: now().toISOString() };
    writeFileSync(this.pathFor(record.storyDigest), JSON.stringify(full, null, 2), 'utf8');
    return { saved: true };
  }
}

/** In-memory store, for tests and for callers that do not want a checkpoint on disk. */
export class MemoryBaselineStore implements BaselineStore {
  private readonly records = new Map<string, BaselineRecord>();

  load(storyDigest: string): BaselineRecord | null {
    return this.records.get(storyDigest) ?? null;
  }

  save(record: Omit<BaselineRecord, 'savedAt'>, now: () => Date = () => new Date()): SaveOutcome {
    const existing = this.records.get(record.storyDigest);
    if (record.verdict === 'blocked' && existing) {
      return { saved: false, reason: 'cycle was blocked; existing baseline kept' };
    }
    if (record.results.results.length === 0) {
      return { saved: false, reason: 'run produced no results' };
    }
    this.records.set(record.storyDigest, { ...record, savedAt: now().toISOString() });
    return { saved: true };
  }
}

/**
 * Whether two runs can meaningfully be compared. Returns the reason they
 * cannot, or null when they can.
 */
export function comparabilityError(
  current: RunResultsPayload,
  baseline: BaselineRecord,
): string | null {
  if (current.runner !== baseline.runner) {
    return (
      `baseline ${baseline.runId} was produced by the \`${baseline.runner}\` runner and this cycle used ` +
      `\`${current.runner}\`. Results from different runners are not comparable, so no transitions were computed.`
    );
  }
  return null;
}
