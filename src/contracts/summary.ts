import { z } from 'zod';
import { Id, envelope } from './common.js';

/**
 * Output of the Manager Agent — the one thing a person actually reads.
 *
 * The manager is not allowed to hand back only markdown. It must also emit
 * the structured `verdict` block, because "did this cycle pass" needs to be
 * machine-readable for CI, and because a prose-only summary is exactly where
 * a hedged, unfalsifiable conclusion hides.
 */

export const CycleVerdict = z.enum([
  /** Everything ran, gates clean, no blocking defects. */
  'pass',
  /** Ran to completion but there are defects a human must look at. */
  'needs-review',
  /** A gate blocked the pipeline; the cycle is not trustworthy as-is. */
  'blocked',
]);
export type CycleVerdict = z.infer<typeof CycleVerdict>;

export const SummaryPayload = z.object({
  verdict: CycleVerdict,

  counts: z.object({
    casesPlanned: z.number().int().min(0),
    casesAutomated: z.number().int().min(0),
    /** Cases dropped by a blocking gate. Reported, never hidden. */
    casesQuarantined: z.number().int().min(0),
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
    defectsFiled: z.number().int().min(0),
    uiFindings: z.number().int().min(0),
    gateFindings: z.number().int().min(0),
  }),

  /**
   * The specific things a human must decide. If this is empty the verdict
   * must be `pass` — a summary that asks for review without naming what to
   * review is the failure mode this field exists to prevent.
   */
  reviewItems: z
    .array(
      z.object({
        id: Id,
        question: z.string().min(10),
        why: z.string().min(10),
        traceTo: z.array(Id).min(1),
      }),
    )
    .default([]),

  /** Human-readable report. Rendered to reports/<runId>.md. */
  markdown: z.string().min(1),
});
export type SummaryPayload = z.infer<typeof SummaryPayload>;

export const Summary = envelope('summary', SummaryPayload);
export type Summary = z.infer<typeof Summary>;
