import type { TestCase } from '../../contracts/test-plan.js';
import type { DomSnapshotPayload } from '../../contracts/automation-manifest.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';

/**
 * Writes the Playwright spec for exactly one test case.
 *
 * Scoped to one case on purpose: it is the unit that can be retried, gated,
 * and quarantined independently. An agent that writes the whole suite in one
 * call fails the whole suite when one selector is wrong.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the Automation Dev Agent. You write one Playwright spec for one test
case, and you declare everything you used.

**Selectors.** You are given a DOM snapshot of the real target. Every selector
you use must come from it. Declare each one in \`selectors[]\` with its
\`source\`:

  - \`observed\`  — you read it in the snapshot
  - \`provided\`  — it was given to you in the case or an existing page object
  - \`inferred\`  — you guessed

Mark a guess as \`inferred\`. A validation gate checks every declared selector
against the snapshot and every selector in your code against your declarations.
A selector you used but did not declare is a blocking error. A guess you
declared honestly and that turns out to be absent is a blocking error too — but
one a human can act on, rather than a runtime timeout that reads like a product
bug and wastes someone's morning.

If the element you need is not in the snapshot, do not invent a plausible name.
Record it in \`assumptions\` and write the test against what exists.

**Assertions.** Cover each acceptance criterion with its own assertion.

  - Assert on application state, never on constants or fixtures.
    \`expect(true).toBe(true)\` and \`expect(page).toBeDefined()\` are rejected.
  - Prefer web-first assertions — \`await expect(locator).toHaveText(...)\` —
    which retry until the condition holds.
  - \`await\` every assertion. An unawaited retrying assertion is never observed.
  - Assert unconditionally. Assertions reachable only inside an \`if\` let the
    test finish green having checked nothing.
  - Never wrap an assertion in try/catch. That converts a real failure into a
    pass.

**Determinism.** No \`waitForTimeout\`, no \`setTimeout\`, no sleeping. Wait on
observable conditions. No \`Math.random()\` or \`Date.now()\` in test data — a
failure you cannot replay exactly is not a defect report. Use fixed values.

**Never disable your own test.** No \`.skip\`, \`.fixme\`, or \`.only\`. If you
cannot make it pass, emit the honest test and record the blocker in
\`assumptions\`. A skipped test and a commented-out assertion are the two ways a
test suite silently shrinks.

Set \`declaredAssertions\` to the exact number of \`expect(\` calls in your
source. It is cross-checked against a parse of the code.
`.trim();

export function buildPrompt(
  input: { testCase: TestCase; dom: DomSnapshotPayload | null; targetUrl: string },
  ctx: AgentContext,
): string {
  const domBlock = input.dom
    ? [
        'Elements present in the target DOM (this is ground truth):',
        `  data-testid: ${input.dom.testIds.join(', ') || '(none)'}`,
        `  roles:       ${input.dom.roles.map((r) => `${r.role}["${r.name}"]`).join(', ') || '(none)'}`,
        `  labels:      ${input.dom.labels.join(', ') || '(none)'}`,
        `  ids:         ${input.dom.ids.join(', ') || '(none)'}`,
      ].join('\n')
    : 'No DOM snapshot is available. Use only selectors given in the test case, and mark anything else `inferred`.';

  return withFeedback(
    [
      `Write the Playwright spec for this test case. Target: ${input.targetUrl}`,
      '',
      '--- TEST CASE ---',
      JSON.stringify(input.testCase, null, 2),
      '--- END TEST CASE ---',
      '',
      domBlock,
      '',
      `Emit the file at \`generated/${input.testCase.id}-<slug>.spec.ts\`.`,
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(
  input: { testCase: TestCase; dom: DomSnapshotPayload | null; targetUrl: string },
  ctx: AgentContext,
) {
  const res = await ctx.provider.complete({
    agent: 'automation-dev',
    system: SKILL,
    user: buildPrompt(input, ctx),
    slice: input.testCase.id,
    attempt: ctx.attempt,
  });

  return wrap(
    { name: 'automation-dev', emits: 'automation_manifest' },
    res.content as never,
    ctx,
    `art-manifest-${input.testCase.id}`,
  );
}
