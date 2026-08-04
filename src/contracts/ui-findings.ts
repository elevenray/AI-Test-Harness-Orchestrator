import { z } from 'zod';
import { Id, Severity, envelope } from './common.js';

/**
 * Output of the UI Tester Agent — the exploratory pass a script can't do.
 *
 * Every finding must name evidence. A UI agent reporting "the layout feels
 * cramped" with no screenshot and no element is producing an opinion, and the
 * evidence requirement is what keeps opinions out of the defect stream.
 */

export const UiFindingCategory = z.enum([
  'layout',
  'error-state',
  'accessibility',
  'copy',
  'responsiveness',
  'affordance',
]);
export type UiFindingCategory = z.infer<typeof UiFindingCategory>;

export const UiFinding = z.object({
  id: Id,
  /** Which case's flow surfaced this. Null only for whole-page observations. */
  testCaseId: Id.nullable(),
  category: UiFindingCategory,
  severity: Severity,
  summary: z.string().min(10).max(200),
  /** What a person would see. Must be observable, not inferred. */
  observed: z.string().min(10),
  expected: z.string().min(10),
  /** Element the finding is anchored to, when there is one. */
  element: z.string().optional(),
  viewport: z.enum(['mobile', 'tablet', 'desktop']),
  evidence: z.object({
    screenshot: z.string().optional(),
    /** WCAG criterion id when category is accessibility, e.g. `1.4.3`. */
    wcagRef: z.string().optional(),
  }),
});
export type UiFinding = z.infer<typeof UiFinding>;

export const UiFindingsPayload = z.object({
  targetUrl: z.string().url(),
  findings: z.array(UiFinding),
});
export type UiFindingsPayload = z.infer<typeof UiFindingsPayload>;

export const UiFindings = envelope('ui_findings', UiFindingsPayload);
export type UiFindings = z.infer<typeof UiFindings>;
