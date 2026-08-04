import { describe, expect, it } from 'vitest';
import { computeTransitions } from '../src/agents/regression/index.js';
import { MemoryBaselineStore, comparabilityError } from '../src/orchestrator/baseline.js';
import type { RunResultsPayload, TestResult } from '../src/contracts/run-results.js';

/**
 * Transitions are arithmetic, so they get arithmetic's standard of proof.
 */

function result(testCaseId: string, status: TestResult['status'], retries = 0): TestResult {
  return {
    testCaseId,
    filePath: `generated/${testCaseId}.spec.ts`,
    status,
    durationMs: 0,
    retries,
    executedAssertions: 1,
    artifacts: { consoleErrors: [] },
  };
}

function run(
  results: TestResult[],
  runner: RunResultsPayload['runner'] = 'simulated',
): RunResultsPayload {
  return {
    targetUrl: 'http://localhost:4173',
    runner,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:01:00.000Z',
    results,
  };
}

describe('computeTransitions', () => {
  it('reports a test that used to pass and now fails', () => {
    const t = computeTransitions(run([result('tc-001', 'failed')]), run([result('tc-001', 'passed')]));
    expect(t.newlyFailing.map((x) => x.testCaseId)).toEqual(['tc-001']);
    expect(t.newlyFailing[0]?.previous).toBe('passed');
    expect(t.newlyFailing[0]?.current).toBe('failed');
  });

  it('treats a timeout as a failure', () => {
    const t = computeTransitions(run([result('tc-001', 'timedOut')]), run([result('tc-001', 'passed')]));
    expect(t.newlyFailing).toHaveLength(1);
  });

  it('reports a test that started passing', () => {
    const t = computeTransitions(run([result('tc-001', 'passed')]), run([result('tc-001', 'failed')]));
    expect(t.newlyPassing.map((x) => x.testCaseId)).toEqual(['tc-001']);
    expect(t.newlyPassing[0]?.note).toMatch(/fixed, not weakened/);
  });

  it('reports coverage that disappeared', () => {
    // The quiet one: nothing goes red, the suite just gets smaller.
    const t = computeTransitions(
      run([result('tc-001', 'passed')]),
      run([result('tc-001', 'passed'), result('tc-002', 'passed')]),
    );
    expect(t.disappeared.map((x) => x.testCaseId)).toEqual(['tc-002']);
    expect(t.disappeared[0]?.current).toBe('absent');
    expect(t.newlyFailing).toEqual([]);
  });

  it('reports a disappeared test even when it was failing before', () => {
    const t = computeTransitions(run([]), run([result('tc-002', 'failed')]));
    expect(t.disappeared).toHaveLength(1);
    expect(t.newlyPassing).toEqual([]);
  });

  it('flags a test the runner had to retry as unstable', () => {
    const t = computeTransitions(
      run([result('tc-001', 'passed', 2)]),
      run([result('tc-001', 'passed')]),
    );
    expect(t.unstable.map((x) => x.testCaseId)).toEqual(['tc-001']);
  });

  it('is silent when nothing changed', () => {
    const before = run([result('tc-001', 'passed'), result('tc-002', 'failed')]);
    const after = run([result('tc-001', 'passed'), result('tc-002', 'failed')]);
    const t = computeTransitions(after, before);
    expect(t).toEqual({ newlyFailing: [], newlyPassing: [], disappeared: [], unstable: [] });
  });

  it('does not classify a brand-new test as a regression', () => {
    const t = computeTransitions(run([result('tc-009', 'failed')]), run([]));
    expect(t.newlyFailing).toEqual([]);
    expect(t.disappeared).toEqual([]);
  });

  it('never marks a transition explained on its own', () => {
    // Only the annotation step may set this. An unannotated transition must
    // stay unexplained rather than defaulting to benign.
    const t = computeTransitions(run([result('tc-001', 'failed')]), run([result('tc-001', 'passed')]));
    expect(t.newlyFailing[0]?.explainedByChange).toBe(false);
  });

  it('orders output stably so reports diff cleanly', () => {
    const t = computeTransitions(
      run([result('tc-003', 'failed'), result('tc-001', 'failed')]),
      run([result('tc-003', 'passed'), result('tc-001', 'passed')]),
    );
    expect(t.newlyFailing.map((x) => x.testCaseId)).toEqual(['tc-001', 'tc-003']);
  });
});

describe('baseline store', () => {
  const record = (runId: string, verdict: 'pass' | 'needs-review' | 'blocked', results = [result('tc-001', 'passed')]) => ({
    storyDigest: 'abc123',
    runId,
    verdict,
    runner: 'simulated' as const,
    results: run(results),
  });

  it('checkpoints a good cycle', () => {
    const store = new MemoryBaselineStore();
    expect(store.save(record('run-1', 'pass')).saved).toBe(true);
    expect(store.load('abc123')?.runId).toBe('run-1');
  });

  it('refuses to overwrite a good baseline with a blocked cycle', () => {
    // Checkpointing a run whose coverage was incomplete makes the *next*
    // cycle report the missing cases as `disappeared` — fiction generated
    // from a bad checkpoint.
    const store = new MemoryBaselineStore();
    store.save(record('run-1', 'pass'));
    const outcome = store.save(record('run-2', 'blocked'));
    expect(outcome.saved).toBe(false);
    expect(outcome.reason).toBeTruthy();
    expect(store.load('abc123')?.runId).toBe('run-1');
  });

  it('refuses to checkpoint a run with no results', () => {
    const store = new MemoryBaselineStore();
    expect(store.save(record('run-1', 'pass', [])).saved).toBe(false);
  });

  it('returns null for a story it has never seen', () => {
    expect(new MemoryBaselineStore().load('never-seen')).toBeNull();
  });
});

describe('comparability', () => {
  it('refuses to compare a simulated run against a real one', () => {
    const err = comparabilityError(run([result('tc-001', 'passed')], 'playwright'), {
      storyDigest: 'abc',
      runId: 'run-1',
      verdict: 'pass',
      runner: 'simulated',
      savedAt: '2026-01-01T00:00:00.000Z',
      results: run([result('tc-001', 'passed')], 'simulated'),
    });
    expect(err).toMatch(/not comparable/);
  });

  it('allows comparison between runs from the same runner', () => {
    const err = comparabilityError(run([result('tc-001', 'passed')]), {
      storyDigest: 'abc',
      runId: 'run-1',
      verdict: 'pass',
      runner: 'simulated',
      savedAt: '2026-01-01T00:00:00.000Z',
      results: run([result('tc-001', 'passed')]),
    });
    expect(err).toBeNull();
  });
});
