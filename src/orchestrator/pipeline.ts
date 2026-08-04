import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestPlan, TestPlanPayload } from '../contracts/test-plan.js';
import type { AutomationManifest, AutomationManifestPayload, DomSnapshotPayload } from '../contracts/automation-manifest.js';
import type { DefectsPayload } from '../contracts/defects.js';
import type { RegressionReportPayload } from '../contracts/regression-report.js';
import type { RunResultsPayload } from '../contracts/run-results.js';
import type { UiFindingsPayload } from '../contracts/ui-findings.js';
import type { Summary } from '../contracts/summary.js';

import { checkDuplicateCoverage, checkPlanCoverage, formatReport, runGates, type GateContext, type GatePolicy, type GateReport } from '../validation/index.js';
import { Ledger, digest, makeRunId } from './ledger.js';
import { FileBaselineStore, type BaselineRecord, type BaselineStore } from './baseline.js';
import { mapWithConcurrency, successes } from './parallel.js';
import { produceUntilClean } from './repair.js';

import * as generator from '../agents/test-case-generator/index.js';
import * as automation from '../agents/automation-dev/index.js';
import * as uiTester from '../agents/ui-tester/index.js';
import * as detector from '../agents/defect-detector/index.js';
import * as regression from '../agents/regression/index.js';
import { summarize } from '../agents/manager/index.js';

import { harvest, runSpecs } from '../runner/index.js';
import type { LlmProvider } from '../llm/provider.js';
import { wrap, type AgentContext } from '../agents/agent.js';

/**
 * The workflow router.
 *
 * Stage shape, and why it is this shape:
 *
 *   1. Plan            — sequential. Everything downstream keys off it.
 *   2. Harvest DOM     — sequential, before fan-out, because every automation
 *                        agent needs the same ground truth to be checked
 *                        against.
 *   3. Automate        — **parallel**, one agent per test case, each with its
 *                        own gate-and-repair loop. This is the stage that scales
 *                        with story size, and the one where isolation matters:
 *                        a case that cannot pass its gates is quarantined
 *                        alone rather than failing the batch.
 *   4. Barrier         — coverage is a set-level property. Whether every planned
 *                        case produced a manifest cannot be answered per-item,
 *                        so this is a genuine synchronisation point rather than
 *                        a convenience one.
 *   5. Run             — one batch, so the runner parallelises internally.
 *   6. Triage + UI     — **parallel**. The defect detector reads run results;
 *                        the UI agent reads the DOM. Neither needs the other.
 *   7. Regression      — needs run results only.
 *   8. Manager         — fan-in. Computes; does not generate.
 *
 * Every stage writes to the ledger before and after, so a run that dies
 * halfway leaves a readable record of exactly how far it got.
 */

export interface CycleOptions {
  story: string;
  provider: LlmProvider;
  targetUrl: string;
  policy: GatePolicy;
  maxRepairAttempts: number;
  concurrency: number;
  artifactDir: string;
  reportDir: string;
  forceSimulated?: boolean;
  /**
   * Where prior cycles are checkpointed. Supply a `MemoryBaselineStore` (or
   * omit and pass `skipBaseline`) to run without touching disk.
   */
  baselineStore?: BaselineStore;
  /** Read the baseline but do not checkpoint this cycle over it. */
  skipBaselineWrite?: boolean;
  changeSummary?: string;
  log?: (line: string) => void;
}

export interface CycleResult {
  runId: string;
  summary: Summary;
  ledger: Ledger;
  reportPath: string;
  gateReports: GateReport[];
}

export async function runCycle(opts: CycleOptions): Promise<CycleResult> {
  const log = opts.log ?? (() => {});
  const storyDigest = digest(opts.story);
  const runId = makeRunId(storyDigest, opts.provider.model);
  const ledger = new Ledger(runId, opts.artifactDir);
  const gateReports: GateReport[] = [];

  // Loaded up front so a cycle that dies mid-run still leaves the previous
  // baseline intact — it is only ever written at the end, and only if this
  // cycle turned out to be worth checkpointing.
  const baselineStore: BaselineStore = opts.baselineStore ?? new FileBaselineStore();
  const baseline: BaselineRecord | null = baselineStore.load(storyDigest);
  if (baseline) {
    log(`  baseline: ${baseline.runId} (${baseline.runner}, ${baseline.results.results.length} results)`);
  }

  ledger.record({ type: 'run.started', note: `${opts.provider.name}/${opts.provider.model} → ${opts.targetUrl}` });

  const ctx = (): GateContext => ({
    runId,
    accepted: ledger.acceptedArtifacts(),
    ...(domSnapshot ? { domSnapshot } : {}),
    ...(plan ? { testPlan: { cases: plan.payload.cases } } : {}),
  });

  const agentCtx = (attempt: number, feedback: Parameters<typeof automation.run>[1]['feedback'], derivedFrom: string[]): AgentContext => ({
    runId,
    provider: opts.provider,
    attempt,
    feedback,
    derivedFrom,
  });

  let domSnapshot: DomSnapshotPayload | undefined;
  let plan: TestPlan | undefined;

  // --- 1. Plan --------------------------------------------------------------
  log('▸ Generating test plan');
  const planOutcome = await produceUntilClean<TestPlan>(
    (feedback, attempt) =>
      generator.run(opts.story, agentCtx(attempt, feedback, [])) as Promise<TestPlan>,
    ctx(),
    { maxAttempts: opts.maxRepairAttempts, policy: opts.policy, ledger, agent: 'test-case-generator', slice: 'plan' },
  );
  gateReports.push(...planOutcome.reports);
  planOutcome.reports.forEach((r) => log(formatReport(r)));

  if (!planOutcome.artifact) {
    // Without a plan there is nothing to fan out. Reported, not thrown — a
    // blocked plan is a legitimate cycle outcome and deserves a summary.
    return finish({
      runId, ledger, gateReports, opts, storyDigest, baselineStore, log,
      plan: null, run: null, defects: null, ui: null, regressionReport: null,
      quarantined: [{ testCaseId: '(all)', reason: planOutcome.quarantineReason ?? 'plan generation blocked' }],
    });
  }
  plan = planOutcome.artifact;
  const cases = plan.payload.cases;
  log(`  ${cases.length} test cases planned`);

  // --- 2. Ground truth ------------------------------------------------------
  log(`▸ Harvesting DOM from ${opts.targetUrl}`);
  domSnapshot = (await harvest(opts.targetUrl)) ?? undefined;
  if (domSnapshot) {
    const snapArtifact = wrap(
      { name: 'automation-dev', emits: 'dom_snapshot' },
      domSnapshot,
      agentCtx(1, null, [plan.artifactId]),
      'art-dom-snapshot',
    );
    ledger.accept(snapArtifact.artifactId, snapArtifact);
    ledger.record({ type: 'artifact.accepted', artifactId: snapArtifact.artifactId, kind: 'dom_snapshot' });
    log(`  ${domSnapshot.testIds.length} test ids, ${domSnapshot.ids.length} ids observed`);
  } else {
    log('  ⚠ target unreachable — selectors will be reported as unverified');
  }

  // --- 3. Automate, in parallel --------------------------------------------
  log(`▸ Writing automation (concurrency ${opts.concurrency})`);
  const settled = await mapWithConcurrency(cases, opts.concurrency, async (testCase) => {
    const outcome = await produceUntilClean<AutomationManifest>(
      (feedback, attempt) =>
        automation.run(
          { testCase, dom: domSnapshot ?? null, targetUrl: opts.targetUrl },
          agentCtx(attempt, feedback, [plan!.artifactId]),
        ) as Promise<AutomationManifest>,
      ctx(),
      {
        maxAttempts: opts.maxRepairAttempts,
        policy: opts.policy,
        ledger,
        agent: 'automation-dev',
        slice: testCase.id,
      },
    );
    return { testCaseId: testCase.id, outcome };
  });

  const quarantined: { testCaseId: string; reason: string }[] = [];
  const manifests: AutomationManifest[] = [];

  for (const s of successes(settled)) {
    gateReports.push(...s.outcome.reports);
    s.outcome.reports.forEach((r) => log(formatReport(r)));
    if (s.outcome.artifact) {
      manifests.push(s.outcome.artifact);
      if (s.outcome.attempts > 1) {
        log(`  ↻ ${s.testCaseId} repaired on attempt ${s.outcome.attempts}`);
      }
    } else {
      quarantined.push({ testCaseId: s.testCaseId, reason: s.outcome.quarantineReason ?? 'unknown' });
      log(`  ⛔ ${s.testCaseId} quarantined — ${s.outcome.quarantineReason}`);
    }
  }
  // An agent that threw is a slice that produced nothing. Recorded as
  // quarantined rather than silently absent from the counts.
  for (const s of settled) {
    if (!s.ok) {
      const id = cases[s.index]?.id ?? `case-${s.index}`;
      quarantined.push({ testCaseId: id, reason: `agent error: ${s.error.message}` });
      log(`  ⛔ ${id} errored — ${s.error.message}`);
    }
  }

  // --- 4. Set-level coverage barrier ---------------------------------------
  const coverageFindings = [
    ...checkPlanCoverage(plan, manifests),
    ...checkDuplicateCoverage(manifests),
  ];
  if (coverageFindings.length > 0) {
    const report: GateReport = {
      artifactId: plan.artifactId,
      kind: 'test_plan',
      findings: coverageFindings,
      // Coverage gaps do not halt the cycle — a partial run plus an explicit
      // "these cases were not covered" section is more useful than no report.
      // The verdict still comes back `blocked`, so it cannot be mistaken for a
      // clean cycle.
      passed: true,
      blocking: [],
    };
    gateReports.push(report);
    log(formatReport(report));
  }

  // --- 5. Run ---------------------------------------------------------------
  log('▸ Running specs');
  const manifestPayloads: AutomationManifestPayload[] = manifests.map((m) => m.payload);
  const runResults = await runSpecs(manifestPayloads, {
    targetUrl: opts.targetUrl,
    outDir: join(opts.artifactDir, runId, 'specs'),
    ...(opts.forceSimulated ? { forceSimulated: true } : {}),
  });
  const runArtifact = wrap(
    { name: 'automation-dev', emits: 'run_results' },
    runResults,
    agentCtx(1, null, manifests.map((m) => m.artifactId)),
    'art-run-results',
  );
  const runReport = runGates(runArtifact, ctx(), opts.policy);
  gateReports.push(runReport);
  if (runArtifact.artifactId) ledger.accept(runArtifact.artifactId, runArtifact);
  ledger.record({ type: 'artifact.accepted', artifactId: 'art-run-results', kind: 'run_results' });
  log(`  ${runResults.results.filter((r) => r.status === 'passed').length}/${runResults.results.length} passed via ${runResults.runner} runner`);

  // --- 6. Triage and exploratory pass, in parallel --------------------------
  log('▸ Triage + exploratory pass');
  const [defectsOutcome, uiOutcome] = await Promise.all([
    produceUntilClean(
      (feedback, attempt) =>
        detector.run(
          { results: runResults, cases, artifactIds: [...ledger.acceptedArtifacts().keys()] },
          agentCtx(attempt, feedback, ['art-run-results']),
        ),
      ctx(),
      { maxAttempts: opts.maxRepairAttempts, policy: opts.policy, ledger, agent: 'defect-detector', slice: 'triage' },
    ),
    produceUntilClean(
      (feedback, attempt) =>
        uiTester.run(
          { targetUrl: opts.targetUrl, dom: domSnapshot ?? null, testCaseIds: cases.map((c) => c.id) },
          agentCtx(attempt, feedback, domSnapshot ? ['art-dom-snapshot'] : []),
        ),
      ctx(),
      { maxAttempts: opts.maxRepairAttempts, policy: opts.policy, ledger, agent: 'ui-tester', slice: 'exploratory' },
    ),
  ]);
  gateReports.push(...defectsOutcome.reports, ...uiOutcome.reports);
  [...defectsOutcome.reports, ...uiOutcome.reports].forEach((r) => log(formatReport(r)));

  // --- 7. Regression --------------------------------------------------------
  log('▸ Regression comparison');
  const regressionOutcome = await produceUntilClean(
    (feedback, attempt) =>
      regression.run(
        {
          current: runResults,
          baseline,
          changeSummary: opts.changeSummary ?? 'No change summary supplied for this cycle.',
        },
        agentCtx(attempt, feedback, ['art-run-results']),
      ),
    ctx(),
    { maxAttempts: opts.maxRepairAttempts, policy: opts.policy, ledger, agent: 'regression', slice: 'regression' },
  );
  gateReports.push(...regressionOutcome.reports);
  regressionOutcome.reports.forEach((r) => log(formatReport(r)));

  // --- 8. Consolidate -------------------------------------------------------
  log('▸ Consolidating');
  return finish({
    runId,
    ledger,
    gateReports,
    opts,
    storyDigest,
    baselineStore,
    log,
    plan: plan.payload,
    run: runResults,
    defects: (defectsOutcome.artifact as { payload: DefectsPayload } | null)?.payload ?? null,
    ui: (uiOutcome.artifact as { payload: UiFindingsPayload } | null)?.payload ?? null,
    regressionReport:
      (regressionOutcome.artifact as { payload: RegressionReportPayload } | null)?.payload ?? null,
    quarantined,
  });
}

function finish(args: {
  runId: string;
  ledger: Ledger;
  gateReports: GateReport[];
  opts: CycleOptions;
  storyDigest: string;
  baselineStore: BaselineStore;
  log: (line: string) => void;
  plan: TestPlanPayload | null;
  run: RunResultsPayload | null;
  defects: DefectsPayload | null;
  ui: UiFindingsPayload | null;
  regressionReport: RegressionReportPayload | null;
  quarantined: { testCaseId: string; reason: string }[];
}): CycleResult {
  const { runId, ledger, gateReports, opts } = args;

  const summary = summarize(
    {
      plan: args.plan,
      run: args.run,
      defects: args.defects,
      ui: args.ui,
      regression: args.regressionReport,
      gateReports,
      quarantined: args.quarantined,
      ledger,
    },
    { runId, provider: opts.provider, attempt: 1, feedback: null, derivedFrom: [...ledger.acceptedArtifacts().keys()] },
  ) as Summary;

  ledger.accept(summary.artifactId, summary);
  ledger.record({ type: 'artifact.accepted', artifactId: summary.artifactId, kind: 'summary' });

  // Checkpoint last, once the verdict is known — the store refuses to overwrite
  // a good baseline with a blocked cycle, and that decision needs the verdict.
  if (args.run && !opts.skipBaselineWrite) {
    const outcome = args.baselineStore.save({
      storyDigest: args.storyDigest,
      runId,
      verdict: summary.payload.verdict,
      runner: args.run.runner,
      results: args.run,
    });
    ledger.record({
      type: outcome.saved ? 'artifact.accepted' : 'artifact.rejected',
      kind: 'baseline',
      note: outcome.saved ? `baseline updated to ${runId}` : `baseline not updated: ${outcome.reason}`,
    });
    args.log(
      outcome.saved
        ? `  baseline updated → ${runId}`
        : `  ⚠ baseline not updated: ${outcome.reason}`,
    );
  }

  ledger.record({ type: 'run.finished', note: summary.payload.verdict });

  mkdirSync(opts.reportDir, { recursive: true });
  const reportPath = join(opts.reportDir, `${runId}.md`);
  writeFileSync(reportPath, summary.payload.markdown, 'utf8');

  mkdirSync(join(opts.artifactDir, runId), { recursive: true });
  writeFileSync(
    join(opts.artifactDir, runId, 'summary.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );

  return { runId, summary, ledger, reportPath, gateReports };
}
