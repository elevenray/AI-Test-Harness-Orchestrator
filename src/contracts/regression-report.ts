import { z } from 'zod';
import { Id, envelope } from './common.js';

/**
 * Output of the Regression Agent — what broke that used to pass.
 *
 * `newlyPassing` and `disappeared` matter as much as `newlyFailing`. A test
 * that vanished between cycles is the quietest way for coverage to rot: the
 * suite stays green and nobody notices it got smaller.
 */

export const StatusTransition = z.object({
  testCaseId: Id,
  previous: z.enum(['passed', 'failed', 'timedOut', 'skipped', 'absent']),
  current: z.enum(['passed', 'failed', 'timedOut', 'skipped', 'absent']),
  /** Agent's read on whether the change is explained by the diff. */
  explainedByChange: z.boolean(),
  note: z.string().min(3),
});
export type StatusTransition = z.infer<typeof StatusTransition>;

export const RegressionReportPayload = z.object({
  baselineRunId: Id.nullable(),
  /** Summary of what changed in the product since the baseline run. */
  changeSummary: z.string().min(3),

  newlyFailing: z.array(StatusTransition).default([]),
  newlyPassing: z.array(StatusTransition).default([]),
  /** Present in baseline, absent now. Coverage that silently went away. */
  disappeared: z.array(StatusTransition).default([]),
  /** Flipped state without a corresponding product change. Flake signal. */
  unstable: z.array(StatusTransition).default([]),
});
export type RegressionReportPayload = z.infer<typeof RegressionReportPayload>;

export const RegressionReport = envelope('regression_report', RegressionReportPayload);
export type RegressionReport = z.infer<typeof RegressionReport>;
