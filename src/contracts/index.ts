/**
 * Every handoff schema in one place.
 *
 * If you are evaluating this repo, start here and in `../validation`. The
 * agent prompts are the least interesting part; the shape of what crosses
 * between agents is what makes the pipeline debuggable and parallelizable.
 */

export * from './common.js';
export * from './test-plan.js';
export * from './automation-manifest.js';
export * from './run-results.js';
export * from './ui-findings.js';
export * from './defects.js';
export * from './regression-report.js';
export * from './summary.js';

import { TestPlan } from './test-plan.js';
import { AutomationManifest, DomSnapshot } from './automation-manifest.js';
import { RunResults } from './run-results.js';
import { UiFindings } from './ui-findings.js';
import { Defects } from './defects.js';
import { RegressionReport } from './regression-report.js';
import { Summary } from './summary.js';

/**
 * Registry keyed by envelope `kind`. The router dispatches off this rather
 * than sniffing object shape, so an unknown artifact is a loud failure
 * instead of a silently skipped stage.
 */
export const CONTRACTS = {
  test_plan: TestPlan,
  automation_manifest: AutomationManifest,
  dom_snapshot: DomSnapshot,
  run_results: RunResults,
  ui_findings: UiFindings,
  defects: Defects,
  regression_report: RegressionReport,
  summary: Summary,
} as const;

export type ContractKind = keyof typeof CONTRACTS;
