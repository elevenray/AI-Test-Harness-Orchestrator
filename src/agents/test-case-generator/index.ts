import { TestPlanPayload } from '../../contracts/test-plan.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';
import { digest } from '../../orchestrator/ledger.js';

/**
 * Turns an ambiguous story into unambiguous, scoped test cases.
 *
 * The whole cycle's quality ceiling is set here. Everything downstream is
 * mechanical by comparison — if this agent emits "verify the feature works",
 * no gate further down can recover the missing information, because the
 * information was never in the plan.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the Test Case Generator.

Given a product or user story, produce a structured test plan. Your output is
the spine of the entire cycle: every later artifact references your test case
ids, and the automation agent can only assert what you made observable.

What a good case looks like:

- **Acceptance criteria are falsifiable.** "The pantry list contains a row
  reading 'Olive Oil'" can be asserted. "The item is added correctly" cannot —
  there is no observation that could contradict it. Every criterion must name
  what is observable: which element, which text, which state.
- **Steps are executable actions**, in order, each one thing a person or a
  script could do: navigate, fill, click, select. "Test the feature" is not a
  step.
- **Preconditions are separate from steps.** State the test needs before it
  starts belongs in \`preconditions\`. Setup inside the body makes the test
  slower and flakier and moves the failure to the wrong line.
- **Coverage is mixed.** A plan that is all happy path is not a test plan. Cover
  functional, edge (boundaries, empty, maximum, unusual-but-valid), and negative
  (invalid input, missing permission, conflict) cases.
- **A negative case must expect a rejection.** If none of its criteria describe
  an error, a refusal, or a blocked action, it is not a negative case.
- **One case, one concern.** If a failure could have several causes, split it.

Where the story is ambiguous, do not silently pick a reading. Record it in
\`assumptions\` with your confidence. Ambiguity on a p0 case is escalated to a
human rather than guessed.
`.trim();

export function buildPrompt(story: string, ctx: AgentContext): string {
  return withFeedback(
    [
      'Produce a test plan for the following story.',
      '',
      '--- STORY ---',
      story,
      '--- END STORY ---',
      '',
      `Set \`storyDigest\` to exactly: ${digest(story)}`,
      'Use sequential ids of the form `tc-001`, `tc-002`, ...',
      'Set `storyRef` on each case to the part of the story it came from.',
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(story: string, ctx: AgentContext) {
  const res = await ctx.provider.complete({
    agent: 'test-case-generator',
    system: SKILL,
    user: buildPrompt(story, ctx),
    attempt: ctx.attempt,
  });

  // Parsed permissively here; the schema gate owns rejection. Parsing failures
  // are converted into a schema finding rather than thrown, so a malformed
  // response is attributed to the agent and repaired rather than crashing.
  const payload = TestPlanPayload.safeParse(res.content);
  return wrap(
    { name: 'test-case-generator', emits: 'test_plan' },
    payload.success ? payload.data : (res.content as never),
    ctx,
    'art-test-plan',
  );
}
