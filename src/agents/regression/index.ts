import type { RunResultsPayload, TestResult } from '../../contracts/run-results.js';
import type { RegressionReportPayload, StatusTransition } from '../../contracts/regression-report.js';
import type { BaselineRecord } from '../../orchestrator/baseline.js';
import { comparabilityError } from '../../orchestrator/baseline.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';

/**
 * Guards against silent breakage between cycles.
 *
 * **The transitions are computed, not generated.** Which tests changed state
 * between two runs is a set difference over two lists of results — arithmetic,
 * with exactly one right answer. Asking a model to do it invites a report that
 * reads well and is subtly wrong about which tests broke, and "which tests
 * broke" is the entire output of this agent.
 *
 * What genuinely needs judgement is narrower: whether a given transition is
 * *explained* by the change summary. That is natural-language reasoning over
 * two texts, and that is the only part delegated to the model. When no
 * annotation comes back, the field stays `false` with a note saying it was not
 * assessed — never a guess dressed as an assessment.
 *
 * The check most regression reporting misses is `disappeared`: a test present
 * in the baseline and absent now. Nothing goes red — the suite just gets
 * smaller and greener, which is indistinguishable from progress until the
 * feature it covered breaks in production.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the Regression Agent's annotation step.

You are given transitions that have already been computed from two runs. The
facts are settled and are not yours to revise: do not add, remove, or reclassify
a transition.

Your only job is to decide, for each one, whether the supplied change summary
*explains* it, and to write a one-line note saying why.

  - \`explainedByChange: true\`  — the change summary accounts for this. A test
    that started failing because the feature it covers was deliberately removed
    is expected fallout.
  - \`explainedByChange: false\` — the change summary does not account for it.
    This is the finding.

If the change summary is vague, or does not mention the area the test covers,
answer \`false\`. An unexplained regression that gets marked explained is the
one failure mode of this step, and it is silent.

Pay particular attention to \`newlyPassing\`: confirm the test started passing
because the product was fixed, not because the test was weakened. A test that
went green by losing its assertion is a regression wearing a disguise.
`.trim();

type Status = TestResult['status'] | 'absent';

const FAILING: ReadonlySet<Status> = new Set<Status>(['failed', 'timedOut']);

/**
 * Pure set-difference over two runs. No model involvement, fully tested.
 */
export function computeTransitions(
  current: RunResultsPayload,
  baseline: RunResultsPayload,
): Pick<RegressionReportPayload, 'newlyFailing' | 'newlyPassing' | 'disappeared' | 'unstable'> {
  const byId = (r: RunResultsPayload) => new Map(r.results.map((t) => [t.testCaseId, t]));
  const now = byId(current);
  const before = byId(baseline);

  const newlyFailing: StatusTransition[] = [];
  const newlyPassing: StatusTransition[] = [];
  const disappeared: StatusTransition[] = [];
  const unstable: StatusTransition[] = [];

  for (const id of new Set([...before.keys(), ...now.keys()])) {
    const prev: Status = before.get(id)?.status ?? 'absent';
    const curr: Status = now.get(id)?.status ?? 'absent';

    const t = (note: string): StatusTransition => ({
      testCaseId: id,
      previous: prev,
      current: curr,
      // Never asserted here. The annotation step owns this, and an
      // unannotated transition stays unexplained rather than assumed benign.
      explainedByChange: false,
      note,
    });

    if (prev !== 'absent' && curr === 'absent') {
      disappeared.push(
        t('Present in the baseline run and absent now — coverage shrank without anything failing.'),
      );
      continue;
    }

    if (prev === 'passed' && FAILING.has(curr)) {
      newlyFailing.push(t(`Passed in the baseline and is now \`${curr}\`.`));
      continue;
    }

    if (FAILING.has(prev) && curr === 'passed') {
      newlyPassing.push(
        t(`Was \`${prev}\` in the baseline and now passes — confirm it was fixed, not weakened.`),
      );
      continue;
    }

    // A test the runner had to retry before it settled is non-deterministic
    // regardless of which state it landed in.
    const retries = now.get(id)?.retries ?? 0;
    if (retries > 0) {
      unstable.push(t(`Settled as \`${curr}\` only after ${retries} retry(ies).`));
    }
  }

  const byCaseId = (a: StatusTransition, b: StatusTransition) =>
    a.testCaseId.localeCompare(b.testCaseId);

  return {
    newlyFailing: newlyFailing.sort(byCaseId),
    newlyPassing: newlyPassing.sort(byCaseId),
    disappeared: disappeared.sort(byCaseId),
    unstable: unstable.sort(byCaseId),
  };
}

export interface RegressionInput {
  current: RunResultsPayload;
  baseline: BaselineRecord | null;
  changeSummary: string;
}

export function buildPrompt(
  input: { transitions: StatusTransition[]; changeSummary: string },
  ctx: AgentContext,
): string {
  return withFeedback(
    [
      'Annotate these already-computed transitions.',
      '',
      `Change summary since the baseline run: ${input.changeSummary}`,
      '',
      '--- TRANSITIONS ---',
      JSON.stringify(input.transitions, null, 2),
      '--- END TRANSITIONS ---',
      '',
      'Return `{ "annotations": [{ "testCaseId": ..., "explainedByChange": ..., "note": ... }] }`.',
      'Include only transitions you are confident about. Omitting one is fine; it stays unexplained.',
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(input: RegressionInput, ctx: AgentContext) {
  const payload = await buildReport(input, ctx);
  return wrap({ name: 'regression', emits: 'regression_report' }, payload, ctx, 'art-regression');
}

async function buildReport(
  input: RegressionInput,
  ctx: AgentContext,
): Promise<RegressionReportPayload> {
  const empty = { newlyFailing: [], newlyPassing: [], disappeared: [], unstable: [] };

  if (!input.baseline) {
    return {
      baselineRunId: null,
      changeSummary:
        'No baseline run exists for this story yet, so there is nothing to compare against. ' +
        'This cycle becomes the baseline for the next one.',
      ...empty,
    };
  }

  // Refuse rather than produce a comparison that describes the harness instead
  // of the product.
  const incomparable = comparabilityError(input.current, input.baseline);
  if (incomparable) {
    return { baselineRunId: input.baseline.runId, changeSummary: incomparable, ...empty };
  }

  const transitions = computeTransitions(input.current, input.baseline.results);
  const all = [
    ...transitions.newlyFailing,
    ...transitions.newlyPassing,
    ...transitions.disappeared,
    ...transitions.unstable,
  ];

  if (all.length > 0) {
    await annotate(all, input.changeSummary, ctx);
  }

  return {
    baselineRunId: input.baseline.runId,
    changeSummary:
      all.length === 0
        ? `No state changed since baseline ${input.baseline.runId}. ${input.changeSummary}`
        : input.changeSummary,
    ...transitions,
  };
}

/**
 * Asks the provider to fill in the judgement fields, in place.
 *
 * Failure here is deliberately non-fatal: an unannotated transition is still a
 * correct, reported transition. Losing the whole regression report because the
 * annotation call failed would trade the facts for the commentary.
 */
async function annotate(
  transitions: StatusTransition[],
  changeSummary: string,
  ctx: AgentContext,
): Promise<void> {
  let annotations: { testCaseId?: string; explainedByChange?: boolean; note?: string }[] = [];

  try {
    const res = await ctx.provider.complete({
      agent: 'regression',
      system: SKILL,
      user: buildPrompt({ transitions, changeSummary }, ctx),
      attempt: ctx.attempt,
    });
    const content = res.content as { annotations?: typeof annotations } | null;
    annotations = content?.annotations ?? [];
  } catch {
    return; // facts stand; commentary is optional
  }

  const byId = new Map(transitions.map((t) => [t.testCaseId, t]));
  for (const a of annotations) {
    const target = a.testCaseId ? byId.get(a.testCaseId) : undefined;
    if (!target || typeof a.explainedByChange !== 'boolean') continue;
    target.explainedByChange = a.explainedByChange;
    if (a.note && a.note.length >= 3) target.note = a.note;
  }
}
