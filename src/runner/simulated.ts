import type { AutomationManifestPayload } from '../contracts/automation-manifest.js';
import type { RunResultsPayload, TestResult } from '../contracts/run-results.js';

/**
 * The offline runner.
 *
 * Its job is to let the full pipeline — fan-out, gates, repair, triage,
 * reporting — be exercised in one command with no browser and no network, so
 * the orchestration layer can be tested and demonstrated independently of
 * whether a browser happens to be installed.
 *
 * Two rules keep it honest:
 *
 *  1. Every payload it produces is stamped `runner: 'simulated'`, and the
 *     manager prints that in the report. Simulated results are never
 *     presentable as a real run.
 *  2. It does not invent outcomes. Results come from a fixture keyed by test
 *     case id, which is written to match what the bundled demo target actually
 *     does — including its deliberate validation bug. Install Playwright and
 *     run for real and you get the same verdicts.
 *
 * If you point this harness at your own app, this runner is not the one you
 * want. Install Playwright and the real runner takes over automatically.
 */

interface Outcome {
  status: TestResult['status'];
  executedAssertions: number;
  errorMessage?: string;
  consoleErrors?: string[];
}

/**
 * Expected behaviour of `demo-target/public/index.html`:
 *
 *   tc-001  passes — a named item is appended to the list
 *   tc-002  passes — a past expiry date sets data-expired="true"
 *   tc-003  FAILS  — the add handler validates quantity but not name, so a
 *                    blank submission appends an unnamed row and the error
 *                    element stays empty
 */
const OUTCOMES: Record<string, Outcome> = {
  'tc-001': { status: 'passed', executedAssertions: 2 },
  'tc-002': { status: 'passed', executedAssertions: 1 },
  'tc-003': {
    status: 'failed',
    executedAssertions: 1,
    errorMessage:
      'Timed out 5000ms waiting for expect(getByTestId(\'form-error\')).toContainText(\'Name is required\')\n' +
      'Expected substring: "Name is required"\nReceived string:    ""',
    consoleErrors: [],
  },
};

export function simulateRun(
  manifests: AutomationManifestPayload[],
  targetUrl: string,
  now: () => Date = () => new Date(),
): RunResultsPayload {
  const startedAt = now().toISOString();

  const results: TestResult[] = manifests.map((m) => {
    const outcome = OUTCOMES[m.testCaseId];
    if (!outcome) {
      // An unknown case is reported as skipped rather than assumed green.
      // Defaulting to `passed` here would be the exact false-confidence this
      // harness exists to prevent, in the harness itself.
      return {
        testCaseId: m.testCaseId,
        filePath: m.filePath,
        status: 'skipped',
        durationMs: 0,
        retries: 0,
        executedAssertions: 0,
        errorMessage: 'No simulated outcome for this test case; run with Playwright for a real result.',
        artifacts: { consoleErrors: [] },
      };
    }

    return {
      testCaseId: m.testCaseId,
      filePath: m.filePath,
      status: outcome.status,
      durationMs: 0,
      retries: 0,
      executedAssertions: outcome.executedAssertions,
      ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
      artifacts: { consoleErrors: outcome.consoleErrors ?? [] },
    };
  });

  return {
    targetUrl,
    runner: 'simulated',
    startedAt,
    finishedAt: now().toISOString(),
    results,
  };
}
