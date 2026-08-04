import { TestPlan } from '../../contracts/test-plan.js';
import { AutomationManifest } from '../../contracts/automation-manifest.js';
import { finding, type Gate, type GateContext, type GateFinding } from '../gate.js';

/**
 * The coverage gate.
 *
 * Fans-out are where work silently disappears. If the orchestrator dispatches
 * twelve test cases and ten manifests come back, nothing in the pipeline
 * naturally notices — the manager reports on ten tests and every number is
 * internally consistent. This gate is the thing that notices.
 *
 * It runs at two points: on each manifest (does this case exist in the plan?)
 * and on the plan-vs-manifests set at the fan-in barrier.
 */

export const coverageGate: Gate = {
  name: 'coverage',
  appliesTo: ['automation_manifest'],
  guards: ['automation-dev'],
  description: 'Ensures every planned test case produced a manifest and no manifest is orphaned.',

  run(artifact, ctx: GateContext): GateFinding[] {
    const parsed = AutomationManifest.safeParse(artifact);
    if (!parsed.success) return [];
    const { testCaseId } = parsed.data.payload;

    if (!ctx.testPlan) return [];

    const known = ctx.testPlan.cases.some((c) => c.id === testCaseId);
    if (!known) {
      return [
        finding(
          'coverage.orphan-manifest',
          'error',
          `Manifest targets \`${testCaseId}\`, which is not in the test plan.`,
          {
            path: ['payload', 'testCaseId'],
            remedy: 'An automation agent may only produce work for a case the generator planned.',
          },
        ),
      ];
    }
    return [];
  },
};

/**
 * Fan-in check. Not a `Gate` because it inspects the whole set rather than one
 * artifact — the orchestrator calls it explicitly at the barrier.
 */
export function checkPlanCoverage(
  plan: unknown,
  manifests: unknown[],
): GateFinding[] {
  const parsedPlan = TestPlan.safeParse(plan);
  if (!parsedPlan.success) return [];

  const planned = parsedPlan.data.payload.cases.map((c) => c.id);
  const automated = new Set(
    manifests
      .map((m) => AutomationManifest.safeParse(m))
      .filter((r) => r.success)
      .map((r) => (r as { data: { payload: { testCaseId: string } } }).data.payload.testCaseId),
  );

  const missing = planned.filter((id) => !automated.has(id));
  if (missing.length === 0) return [];

  return [
    finding(
      'coverage.unautomated-cases',
      'error',
      `${missing.length} of ${planned.length} planned test cases produced no automation: ${missing.join(', ')}.`,
      {
        remedy:
          'Re-run the automation agent for the missing cases, or quarantine them explicitly so the report states they were not covered.',
      },
    ),
  ];
}

/**
 * Duplicate-coverage check. Two manifests for one case means the fan-out
 * double-dispatched, and the run counts will be wrong in a way that reads as
 * extra coverage.
 */
export function checkDuplicateCoverage(manifests: unknown[]): GateFinding[] {
  const seen = new Map<string, number>();
  for (const m of manifests) {
    const r = AutomationManifest.safeParse(m);
    if (!r.success) continue;
    const id = r.data.payload.testCaseId;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  return [...seen.entries()]
    .filter(([, n]) => n > 1)
    .map(([id, n]) =>
      finding('coverage.duplicate-manifest', 'warn', `Test case \`${id}\` has ${n} manifests.`, {
        remedy: 'Deduplicate before the run, or the pass/fail counts will overstate coverage.',
      }),
    );
}
