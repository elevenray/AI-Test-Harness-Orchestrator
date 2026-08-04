import type { RunResultsPayload } from '../../contracts/run-results.js';
import type { TestCase } from '../../contracts/test-plan.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';

/**
 * Separates real bugs from flaky noise, and — the part that matters more —
 * separates product bugs from test defects.
 *
 * Those two get conflated constantly and they have completely different owners.
 * A test defect filed as a product bug sends a developer to read code that is
 * working correctly. The classification field forces a commitment, and the
 * traceability gate makes sure the commitment is backed by an artifact that
 * actually exists.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the Defect Detector. You receive run results and decide what is real.

**Classify every failure.** The four classes have different owners, and getting
this wrong wastes someone's day:

  - \`product-bug\`     — the application is wrong
  - \`test-defect\`     — the test is wrong: bad selector, wrong assumption,
                        assertion that does not match the acceptance criteria
  - \`infrastructure\`  — environment, network, fixture state. Nobody's code is
                        broken.
  - \`flake\`           — non-deterministic: it passed and failed on identical
                        input, or the runner retried and it settled

Before filing a \`product-bug\`, check the generated test against the test case.
A timeout on a selector is far more often a bad selector than a missing feature.

**A pass is not automatically a pass.** A result reporting \`passed\` with
\`executedAssertions: 0\` asserted nothing. File it as a \`test-defect\`.

**Dedupe by root cause, not by symptom.** Nine tests failing on one broken
endpoint is one defect with \`occurrences: 9\`, not nine defects. Reporting it
as nine makes a single fix look like a crisis; reporting it as one without the
count makes a widespread break look minor.

**Cite real evidence.** \`traceTo.testCaseIds\` and \`traceTo.artifactIds\` must
reference things you were actually given. A gate rejects any id that does not
resolve, and a well-written report about something no test observed is the most
expensive output you can produce — it survives review precisely because it reads
well.

**Record what you dismissed.** Every failure you chose not to file goes in
\`dismissed\` with a reason. Without that, nobody can tell the difference between
a failure you triaged away and one the pipeline dropped.

Set \`confidence\` honestly. Low confidence on a product bug routes it to a human
as a question instead of filing it as a conclusion.
`.trim();

export function buildPrompt(
  input: { results: RunResultsPayload; cases: TestCase[]; artifactIds: string[] },
  ctx: AgentContext,
): string {
  return withFeedback(
    [
      'Triage these run results.',
      '',
      '--- RUN RESULTS ---',
      JSON.stringify(input.results, null, 2),
      '--- END RUN RESULTS ---',
      '',
      '--- TEST CASES (for checking whether the test matched its criteria) ---',
      JSON.stringify(input.cases, null, 2),
      '--- END TEST CASES ---',
      '',
      `You may cite only these artifact ids: ${input.artifactIds.join(', ')}`,
      'Use defect ids of the form `def-001`, `def-002`, ...',
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(
  input: { results: RunResultsPayload; cases: TestCase[]; artifactIds: string[] },
  ctx: AgentContext,
) {
  const res = await ctx.provider.complete({
    agent: 'defect-detector',
    system: SKILL,
    user: buildPrompt(input, ctx),
    attempt: ctx.attempt,
  });
  return wrap({ name: 'defect-detector', emits: 'defects' }, res.content as never, ctx, 'art-defects');
}
