import { z } from 'zod';
import { Assumption, Id, Priority, envelope } from './common.js';

/**
 * Output of the Test Case Generator. This is the spine of the whole cycle:
 * every downstream artifact carries a `testCaseId` that must resolve here.
 */

export const TestCaseType = z.enum(['functional', 'edge', 'negative']);
export type TestCaseType = z.infer<typeof TestCaseType>;

export const TestCase = z.object({
  id: Id,
  title: z.string().min(8).max(160),
  type: TestCaseType,
  priority: Priority,

  /**
   * Preconditions and steps are separate on purpose. The automation agent
   * turns steps into actions; a step that is really a precondition produces
   * a test that sets up state inside the timed body and flakes.
   */
  preconditions: z.array(z.string().min(3)).default([]),
  steps: z.array(z.string().min(3)).min(1),

  /**
   * At least one acceptance criterion is mandatory. The assertion gate uses
   * this count as the floor for how many assertions the generated script must
   * contain — a test case with two criteria and one `expect` is under-tested.
   */
  acceptanceCriteria: z.array(z.string().min(3)).min(1),

  /** Free-form trace back to the source story, e.g. a heading or line range. */
  storyRef: z.string().min(1),
  assumptions: z.array(Assumption).default([]),
});
export type TestCase = z.infer<typeof TestCase>;

export const TestPlanPayload = z
  .object({
    storyTitle: z.string().min(3),
    /** Hash of the input story. Lets the regression agent detect story drift. */
    storyDigest: z.string().regex(/^[a-f0-9]{16,64}$/),
    cases: z.array(TestCase).min(1).max(200),
  })
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    for (const c of plan.cases) {
      if (seen.has(c.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['cases'],
          message: `duplicate test case id: ${c.id}`,
        });
      }
      seen.add(c.id);
    }
    // A plan that is all happy-path is a generator failure, not a valid plan.
    // Caught here rather than by a human noticing at report time.
    if (plan.cases.length >= 3 && !plan.cases.some((c) => c.type !== 'functional')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cases'],
        message:
          'plan contains only functional cases; expected at least one edge or negative case',
      });
    }
  });
export type TestPlanPayload = z.infer<typeof TestPlanPayload>;

export const TestPlan = envelope('test_plan', TestPlanPayload);
export type TestPlan = z.infer<typeof TestPlan>;
