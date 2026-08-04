import { z } from 'zod';
import { Id, Priority, envelope } from './common.js';

/**
 * Output of the Defect Detector — real bugs, separated from flaky noise.
 *
 * The two fields doing the load-bearing work are `classification` and
 * `traceTo`. The first forces the agent to commit to whether a red test is a
 * product bug, a bad test, or infrastructure — the three have completely
 * different owners, and a report that conflates them wastes everyone's
 * morning. The second is what makes the trace walk possible at report time.
 */

export const DefectClassification = z.enum([
  /** The product is wrong. */
  'product-bug',
  /** The test is wrong — bad selector, bad assumption, wrong assertion. */
  'test-defect',
  /** Environment, network, fixture state. Nobody's code is broken. */
  'infrastructure',
  /** Non-deterministic. Passed and failed on identical input. */
  'flake',
]);
export type DefectClassification = z.infer<typeof DefectClassification>;

export const Defect = z.object({
  id: Id,
  title: z.string().min(10).max(160),
  classification: DefectClassification,
  priority: Priority,

  /**
   * Full trace chain. Validated by the traceability gate against the run
   * ledger — an id here that doesn't resolve upstream blocks the report.
   */
  traceTo: z.object({
    testCaseIds: z.array(Id).min(1),
    /** Artifact ids of the run results / findings this was derived from. */
    artifactIds: z.array(Id).min(1),
  }),

  reproductionSteps: z.array(z.string().min(3)).min(1),
  suspectedRootCauseArea: z.string().min(3),

  /**
   * How many distinct observations collapsed into this defect. >1 means the
   * detector deduped; the manager reports the count so a single root cause
   * doesn't read as one small issue when it broke nine tests.
   */
  occurrences: z.number().int().min(1).default(1),

  /**
   * Detector's own confidence. Anything below `high` on a `product-bug` is
   * surfaced to the human reviewer rather than filed silently.
   */
  confidence: z.enum(['low', 'medium', 'high']),
});
export type Defect = z.infer<typeof Defect>;

export const DefectsPayload = z.object({
  defects: z.array(Defect),
  /**
   * Failures the detector looked at and deliberately did not file, with the
   * reason. Without this the pipeline can silently drop failures and nobody
   * can tell the difference between "triaged away" and "never processed".
   */
  dismissed: z
    .array(
      z.object({
        testCaseId: Id,
        reason: z.string().min(10),
      }),
    )
    .default([]),
});
export type DefectsPayload = z.infer<typeof DefectsPayload>;

export const Defects = envelope('defects', DefectsPayload);
export type Defects = z.infer<typeof Defects>;
