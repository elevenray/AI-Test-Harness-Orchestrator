import type { DefectsPayload } from '../../contracts/defects.js';
import type { RegressionReportPayload } from '../../contracts/regression-report.js';
import type { RunResultsPayload } from '../../contracts/run-results.js';
import type { TestPlanPayload } from '../../contracts/test-plan.js';
import type { UiFindingsPayload } from '../../contracts/ui-findings.js';
import type { CycleVerdict, SummaryPayload } from '../../contracts/summary.js';
import type { GateReport } from '../../validation/gate.js';
import { wrap, type AgentContext } from '../agent.js';
import type { Ledger } from '../../orchestrator/ledger.js';

/**
 * Consolidates everything into the one artifact a person reads.
 *
 * **This agent does not call a model to produce its numbers.**
 *
 * That is the single most deliberate decision in this file. Every count and the
 * verdict itself are computed arithmetically from the accepted artifacts. Ask a
 * language model to summarise a test cycle and it will produce a fluent report
 * containing figures that are approximately right — "most tests passed", a
 * plausible defect count, a confident verdict — and those figures are the part
 * a human will not check, because checking them means redoing the work the
 * summary exists to save.
 *
 * A summary is the wrong place to introduce a generative step. Prose can be
 * generated; the numbers a release decision rests on cannot. So the counts, the
 * verdict, and the review queue are derived here in code, and the model's role
 * is limited to narrating a set of facts it is not permitted to compute.
 */

export interface ManagerInput {
  plan: TestPlanPayload | null;
  run: RunResultsPayload | null;
  defects: DefectsPayload | null;
  ui: UiFindingsPayload | null;
  regression: RegressionReportPayload | null;
  gateReports: GateReport[];
  quarantined: { testCaseId: string; reason: string }[];
  ledger: Ledger;
}

export function summarize(input: ManagerInput, ctx: AgentContext) {
  const payload = buildPayload(input, ctx.runId);
  return wrap({ name: 'manager', emits: 'summary' }, payload, ctx, 'art-summary');
}

function buildPayload(input: ManagerInput, runId: string): SummaryPayload {
  const results = input.run?.results ?? [];
  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.filter((r) => r.status === 'failed' || r.status === 'timedOut').length;

  const gateFindings = input.gateReports.flatMap((r) => r.findings);
  // A rejection that a later attempt resolved is a gate working, not a cycle
  // failing. Only unresolved blocks count toward the verdict.
  const blocked = input.gateReports.some((r) => !r.passed && !r.superseded);

  const counts: SummaryPayload['counts'] = {
    casesPlanned: input.plan?.cases.length ?? 0,
    casesAutomated: results.length,
    casesQuarantined: input.quarantined.length,
    passed,
    failed,
    defectsFiled: input.defects?.defects.length ?? 0,
    uiFindings: input.ui?.findings.length ?? 0,
    gateFindings: gateFindings.length,
  };

  const reviewItems = buildReviewQueue(input, runId);

  // Verdict is a decision table, not a judgement call. Blocked beats
  // needs-review beats pass, and `pass` requires an empty review queue — a
  // summary that says "pass" while asking a human to look at something is the
  // exact hedge this field exists to prevent.
  const verdict: CycleVerdict =
    blocked || counts.casesQuarantined > 0
      ? 'blocked'
      : reviewItems.length > 0 || counts.failed > 0 || counts.defectsFiled > 0
        ? 'needs-review'
        : 'pass';

  return {
    verdict,
    counts,
    reviewItems,
    markdown: renderMarkdown({ input, counts, verdict, reviewItems, runId }),
  };
}

/**
 * The review queue is derived, not authored. Each rule below corresponds to a
 * situation where the pipeline is structurally unable to decide and a human
 * must — which is a much narrower set than "everything that looks interesting".
 */
function buildReviewQueue(input: ManagerInput, runId: string): SummaryPayload['reviewItems'] {
  const items: SummaryPayload['reviewItems'] = [];
  let n = 0;
  const nextId = () => `rev-${String(++n).padStart(3, '0')}`;

  for (const q of input.quarantined) {
    items.push({
      id: nextId(),
      question: `Test case ${q.testCaseId} was never automated. Ship without coverage, or fix by hand?`,
      why: `The automation agent could not satisfy its gates: ${q.reason}`,
      traceTo: [q.testCaseId],
    });
  }

  for (const d of input.defects?.defects ?? []) {
    if (d.classification === 'product-bug' && d.confidence !== 'high') {
      items.push({
        id: nextId(),
        question: `Is "${d.title}" a real product bug?`,
        why: `Filed as a product bug at ${d.confidence} confidence, so it has not been confirmed.`,
        traceTo: d.traceTo.testCaseIds,
      });
    }
    if (d.classification === 'test-defect') {
      items.push({
        id: nextId(),
        question: `Test defect on ${d.traceTo.testCaseIds.join(', ')} — regenerate the test or amend the case?`,
        why: `The failure was attributed to the test, not the product: ${d.suspectedRootCauseArea}`,
        traceTo: d.traceTo.testCaseIds,
      });
    }
  }

  // A test that reports green having executed nothing is the failure mode the
  // whole gate layer exists for. If one reaches this point, it goes to a human
  // rather than into the passed count.
  for (const r of input.run?.results ?? []) {
    if (r.status === 'passed' && r.executedAssertions === 0) {
      items.push({
        id: nextId(),
        question: `${r.testCaseId} passed without executing any assertion. Is this test meaningful?`,
        why: 'A green result with zero executed assertions provides no evidence about the product.',
        traceTo: [r.testCaseId],
      });
    }
  }

  for (const t of input.regression?.disappeared ?? []) {
    items.push({
      id: nextId(),
      question: `Coverage for ${t.testCaseId} disappeared since the baseline. Intended?`,
      why: 'A test present in the baseline is absent now, so coverage shrank without anything failing.',
      traceTo: [t.testCaseId],
    });
  }

  for (const f of input.ui?.findings ?? []) {
    if (f.severity === 'error') {
      items.push({
        id: nextId(),
        question: `UI finding "${f.summary}" — file as a defect?`,
        why: `Exploratory pass flagged a blocking ${f.category} issue that no automated assertion covers.`,
        traceTo: [f.testCaseId ?? runId],
      });
    }
  }

  return items;
}

function renderMarkdown(args: {
  input: ManagerInput;
  counts: SummaryPayload['counts'];
  verdict: CycleVerdict;
  reviewItems: SummaryPayload['reviewItems'];
  runId: string;
}): string {
  const { input, counts, verdict, reviewItems, runId } = args;
  const badge = { pass: '🟢 PASS', 'needs-review': '🟡 NEEDS REVIEW', blocked: '🔴 BLOCKED' }[verdict];

  const lines: string[] = [
    `# Test Cycle Summary — ${input.plan?.storyTitle ?? 'untitled story'}`,
    '',
    `**${badge}** · run \`${runId}\``,
    '',
    ...(input.run?.runner === 'simulated'
      ? [
          '> ⚠️ **Simulated run.** No browser was driven; results come from the offline',
          '> runner. Install Playwright and re-run for real execution.',
          '',
        ]
      : []),
    '| | |',
    '|---|---|',
    `| Cases planned | ${counts.casesPlanned} |`,
    `| Automated & run | ${counts.casesAutomated} |`,
    `| Quarantined (never automated) | ${counts.casesQuarantined} |`,
    `| Passed | ${counts.passed} |`,
    `| Failed | ${counts.failed} |`,
    `| Defects filed | ${counts.defectsFiled} |`,
    `| UI findings | ${counts.uiFindings} |`,
    `| Gate findings | ${counts.gateFindings} |`,
    '',
  ];

  if (reviewItems.length > 0) {
    lines.push('## Needs your decision', '');
    for (const item of reviewItems) {
      lines.push(`- **${item.question}**`, `  - ${item.why}`, `  - Traces to: \`${item.traceTo.join('`, `')}\``);
    }
    lines.push('');
  }

  if (input.defects && input.defects.defects.length > 0) {
    lines.push('## Defects', '');
    for (const d of input.defects.defects) {
      const occ = d.occurrences > 1 ? ` _(${d.occurrences} occurrences)_` : '';
      lines.push(
        `### ${d.id} — ${d.title}`,
        '',
        `\`${d.classification}\` · \`${d.priority}\` · confidence: ${d.confidence}${occ}`,
        '',
        `Suspected area: ${d.suspectedRootCauseArea}`,
        '',
        'Reproduction:',
        ...d.reproductionSteps.map((s, i) => `${i + 1}. ${s}`),
        '',
        `Traces to: \`${d.traceTo.testCaseIds.join('`, `')}\` via \`${d.traceTo.artifactIds.join('`, `')}\``,
        '',
      );
    }
  }

  if (input.defects && input.defects.dismissed.length > 0) {
    lines.push('## Failures triaged away', '');
    for (const d of input.defects.dismissed) {
      lines.push(`- \`${d.testCaseId}\` — ${d.reason}`);
    }
    lines.push('');
  }

  // Gate findings are reported even when nothing blocked. A gate layer whose
  // work is invisible on a green run is a gate layer nobody trusts on a red one.
  const allFindings = input.gateReports.flatMap((r) => r.findings);
  if (allFindings.length > 0) {
    const repaired = input.gateReports.filter((r) => r.superseded);
    const unresolved = input.gateReports.filter((r) => !r.passed && !r.superseded);

    lines.push('## Validation gates', '');
    const bySeverity = { error: 0, warn: 0, info: 0 };
    for (const f of allFindings) bySeverity[f.severity]++;
    lines.push(
      `${bySeverity.error} blocking · ${bySeverity.warn} warnings · ${bySeverity.info} notes`,
      '',
    );

    if (repaired.length > 0) {
      lines.push(
        `**Caught and repaired.** ${repaired.length} artifact(s) were rejected and the agent produced a corrected version. No human action needed — shown because a gate layer whose work is invisible is one nobody trusts.`,
        '',
      );
      for (const r of repaired) {
        for (const f of r.findings) {
          lines.push(`- \`${f.code}\`${f.line ? ` (line ${f.line})` : ''} — ${f.message}`);
        }
      }
      lines.push('');
    }

    if (unresolved.length > 0) {
      lines.push('**Unresolved.** These blocked and were never satisfied:', '');
      for (const r of unresolved) {
        for (const f of r.blocking) {
          lines.push(`- \`${f.code}\`${f.line ? ` (line ${f.line})` : ''} — ${f.message}`);
        }
      }
      lines.push('');
    }

    const advisory = input.gateReports
      .filter((r) => r.passed && !r.superseded)
      .flatMap((r) => r.findings);
    if (advisory.length > 0) {
      lines.push('**Advisory.** Non-blocking findings on accepted artifacts:', '');
      for (const f of advisory) {
        lines.push(`- \`${f.code}\`${f.line ? ` (line ${f.line})` : ''} — ${f.message}`);
      }
      lines.push('');
    }
  }

  if (input.quarantined.length > 0) {
    lines.push('## Not covered', '', 'These planned cases produced no runnable test:', '');
    for (const q of input.quarantined) {
      lines.push(`- \`${q.testCaseId}\` — ${q.reason}`);
    }
    lines.push('');
  }

  if (input.ui && input.ui.findings.length > 0) {
    lines.push('## UI findings', '');
    for (const f of input.ui.findings) {
      lines.push(
        `- **[${f.severity}] ${f.summary}** (${f.category}, ${f.viewport})`,
        `  - Observed: ${f.observed}`,
        `  - Expected: ${f.expected}`,
      );
    }
    lines.push('');
  }

  const reg = input.regression;
  if (reg) {
    lines.push('## Regression', '', reg.changeSummary, '');
    const section = (title: string, rows: typeof reg.newlyFailing) => {
      if (rows.length === 0) return;
      lines.push(`**${title}**`, '');
      for (const r of rows) {
        lines.push(`- \`${r.testCaseId}\` ${r.previous} → ${r.current} — ${r.note}`);
      }
      lines.push('');
    };
    section('Newly failing', reg.newlyFailing);
    section('Coverage disappeared', reg.disappeared);
    section('Unstable', reg.unstable);
    section('Newly passing', reg.newlyPassing);
  }

  lines.push(
    '---',
    '',
    `Full event ledger: \`artifacts/${runId}/ledger.jsonl\``,
    '',
    '_Counts and verdict in this report are computed from the run artifacts, not generated by a model._',
  );

  return lines.join('\n');
}
