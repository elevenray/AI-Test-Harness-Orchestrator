import { AutomationManifest } from '../../contracts/automation-manifest.js';
import { finding, type Gate, type GateFinding } from '../gate.js';
import { blank, extractCalls, lineOf } from '../source-scan.js';

/**
 * The flake gate.
 *
 * A flaky test is worse than a failing one: it trains the team to re-run until
 * green, which is the same as deleting the test but with extra CI minutes.
 * Generated tests flake in a small number of predictable ways, and all of them
 * are visible in the source before the test ever runs.
 */

export const determinismGate: Gate = {
  name: 'determinism',
  appliesTo: ['automation_manifest'],
  guards: ['automation-dev'],
  description: 'Flags generated specs that will flake — hard waits, unseeded randomness, shared state.',

  run(artifact): GateFinding[] {
    const parsed = AutomationManifest.safeParse(artifact);
    if (!parsed.success) return [];
    const { code } = blank(parsed.data.payload.source);
    const out: GateFinding[] = [];

    // --- Hard waits ---------------------------------------------------------
    // `waitForTimeout` is the single most common generated-test flake source.
    // It passes on a fast machine and fails in CI under load.
    for (const c of extractCalls(code, 'waitForTimeout', { member: true })) {
      out.push(
        finding('determinism.hard-wait', 'error', 'Uses `waitForTimeout`, which flakes under CI load.', {
          line: lineOf(code, c.start),
          remedy:
            'Replace with a web-first assertion (`await expect(locator).toBeVisible()`) that retries until the condition holds.',
        }),
      );
    }
    for (const m of code.matchAll(/\bsetTimeout\s*\(|\bsleep\s*\(/g)) {
      out.push(
        finding('determinism.hard-wait', 'error', 'Uses a manual sleep instead of waiting on a condition.', {
          line: lineOf(code, m.index ?? 0),
          remedy: 'Wait on observable state, not on elapsed time.',
        }),
      );
    }

    // --- Unawaited async ----------------------------------------------------
    // Playwright's web-first assertions retry, but only if awaited. A missing
    // `await` turns a retrying assertion into a floating promise that the test
    // never observes — it reports green and may print an unhandled rejection.
    for (const e of extractCalls(code, 'expect')) {
      const before = code.slice(Math.max(0, e.start - 12), e.start);
      const isAwaited = /\bawait\s*$/.test(before);
      const usesAsyncMatcher =
        /\.\s*(not\s*\.\s*)?(toBeVisible|toBeHidden|toHaveText|toHaveValue|toHaveCount|toContainText|toHaveAttribute|toBeEnabled|toBeDisabled|toHaveURL|toHaveTitle|toBeChecked|toBeAttached|toBeFocused)\s*\(/.test(
          e.tail,
        );
      if (usesAsyncMatcher && !isAwaited) {
        out.push(
          finding(
            'determinism.unawaited-assertion',
            'error',
            'Retrying assertion is not awaited; the test will not observe its result.',
            {
              line: lineOf(code, e.start),
              remedy: 'Prefix the assertion with `await`.',
            },
          ),
        );
      }
    }

    // --- Unseeded randomness ------------------------------------------------
    // Random data is fine; random data you cannot reproduce is not. A failure
    // you cannot re-run with the same input is not a defect report.
    if (/\bMath\s*\.\s*random\s*\(/.test(code) || /\bDate\s*\.\s*now\s*\(/.test(code)) {
      const idx = code.search(/\bMath\s*\.\s*random\s*\(|\bDate\s*\.\s*now\s*\(/);
      out.push(
        finding(
          'determinism.unseeded-input',
          'warn',
          'Test data derives from `Math.random()` or `Date.now()`, so a failure cannot be reproduced exactly.',
          {
            line: lineOf(code, idx),
            remedy:
              'Derive test data from a seed recorded in the manifest, so the exact failing input can be replayed.',
          },
        ),
      );
    }

    // --- Order dependence ---------------------------------------------------
    // Playwright parallelises by default. State written at module scope is
    // shared across workers and produces failures that depend on scheduling.
    const moduleScopeMutable = /^\s*(let|var)\s+\w+/m.exec(code);
    if (moduleScopeMutable && /\btest\s*\(/.test(code)) {
      out.push(
        finding(
          'determinism.shared-mutable-state',
          'warn',
          'Mutable state is declared at module scope; parallel workers will share it.',
          {
            line: lineOf(code, moduleScopeMutable.index),
            remedy: 'Move per-test state inside the test body or a fixture.',
          },
        ),
      );
    }

    // --- Serial-mode escape hatch -------------------------------------------
    // Forcing serial mode usually means the agent could not make the tests
    // independent and worked around it. Worth a human look.
    if (/describe\s*\.\s*serial\b/.test(code) || /mode:\s*'serial'/.test(code)) {
      out.push(
        finding(
          'determinism.forced-serial',
          'warn',
          'Spec forces serial execution, which usually signals hidden inter-test dependencies.',
          { remedy: 'Make each test set up its own state so the file can run in parallel.' },
        ),
      );
    }

    return out;
  },
};
