import type { RunResultsPayload } from '../../contracts/run-results.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';

/**
 * Guards against silent breakage between cycles.
 *
 * The check most regression reporting misses is `disappeared`: a test that was
 * in the baseline and is absent now. Nothing goes red — the suite just gets
 * smaller and greener, which is indistinguishable from progress until the
 * feature it covered breaks in production.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the Regression Agent. You compare this cycle's results against a
baseline run and report what changed.

Four categories, all of which matter:

  - \`newlyFailing\`   — passed in the baseline, fails now. The obvious one.
  - \`newlyPassing\`   — failed in the baseline, passes now. Confirm it was
                       fixed rather than weakened; a test that started passing
                       because its assertion was removed is a regression wearing
                       a disguise.
  - \`disappeared\`    — present in the baseline, absent now. Coverage that went
                       away without anything turning red. Always report it.
  - \`unstable\`       — flipped state with no corresponding product change.

For each transition, set \`explainedByChange\` to whether the change summary
accounts for it. A newly failing test that the diff explains is expected fallout
from a known change. One it does not explain is the finding.

With no baseline, say so in \`changeSummary\` and return empty arrays. Do not
manufacture a comparison.
`.trim();

export function buildPrompt(
  input: { current: RunResultsPayload; baseline: RunResultsPayload | null; changeSummary: string },
  ctx: AgentContext,
): string {
  return withFeedback(
    [
      'Compare the current run against the baseline.',
      '',
      `Change summary since baseline: ${input.changeSummary}`,
      '',
      '--- CURRENT ---',
      JSON.stringify(input.current.results, null, 2),
      '--- BASELINE ---',
      input.baseline ? JSON.stringify(input.baseline.results, null, 2) : '(no baseline run)',
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(
  input: { current: RunResultsPayload; baseline: RunResultsPayload | null; changeSummary: string },
  ctx: AgentContext,
) {
  const res = await ctx.provider.complete({
    agent: 'regression',
    system: SKILL,
    user: buildPrompt(input, ctx),
    attempt: ctx.attempt,
  });
  return wrap({ name: 'regression', emits: 'regression_report' }, res.content as never, ctx, 'art-regression');
}
