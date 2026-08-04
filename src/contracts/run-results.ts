import { z } from 'zod';
import { Id, envelope } from './common.js';

/**
 * Output of the test runner. Not agent-authored — this is machine truth about
 * what happened when the generated specs executed.
 */

export const TestStatus = z.enum(['passed', 'failed', 'timedOut', 'skipped']);
export type TestStatus = z.infer<typeof TestStatus>;

export const TestResult = z.object({
  testCaseId: Id,
  filePath: z.string().min(1),
  status: TestStatus,
  durationMs: z.number().int().min(0),
  /** How many times the runner retried before settling. >0 implies flake. */
  retries: z.number().int().min(0).default(0),
  errorMessage: z.string().optional(),
  stack: z.string().optional(),
  /**
   * Assertions the runner actually observed executing. A test that reports
   * `passed` with zero executed assertions is a green light with nothing
   * behind it — the defect detector treats that as a finding, not a pass.
   */
  executedAssertions: z.number().int().min(0).default(0),
  artifacts: z
    .object({
      screenshot: z.string().optional(),
      trace: z.string().optional(),
      consoleErrors: z.array(z.string()).default([]),
    })
    .default({ consoleErrors: [] }),
});
export type TestResult = z.infer<typeof TestResult>;

export const RunResultsPayload = z.object({
  targetUrl: z.string().url(),
  /**
   * Which runner produced these results. `simulated` means no browser was
   * driven — the offline demo path. It is a required field rather than an
   * optional flag so that simulated results can never be mistaken for a real
   * run: the manager prints it, and a report that does not say how its numbers
   * were obtained is not a report anyone should act on.
   */
  runner: z.enum(['playwright', 'simulated']),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  results: z.array(TestResult),
});
export type RunResultsPayload = z.infer<typeof RunResultsPayload>;

export const RunResults = envelope('run_results', RunResultsPayload);
export type RunResults = z.infer<typeof RunResults>;
