import type { DomSnapshotPayload } from '../../contracts/automation-manifest.js';
import { HANDOFF_RULES, wrap, withFeedback, type AgentContext } from '../agent.js';

/**
 * The exploratory pass a script cannot do.
 *
 * The risk with this agent is the opposite of the automation agent's: it will
 * happily generate an unlimited supply of plausible-sounding UX opinions. The
 * contract's mandatory `observed` / `expected` / `evidence` fields are the
 * constraint — a finding that cannot name what was seen and what should have
 * been seen instead is not a finding.
 */

export const SKILL = `
${HANDOFF_RULES}

You are the UI Tester Agent. You look for what automation structurally cannot:
layout breaks, unclear error states, accessibility gaps, and copy that will
confuse a user.

Every finding must be **observable**. State what you saw and what should have
been there instead. If you cannot name the element and describe the concrete
difference, do not file it.

What counts:
  - Layout that breaks at a supported viewport
  - An error state that does not tell the user what to do
  - Missing accessible names, roles, or announcements; contrast failures
  - Controls that give no feedback that they were activated
  - Copy that is ambiguous about what will happen

What does not:
  - Aesthetic preference, unless it maps to a usability or accessibility failure
  - Anything already covered by an automated assertion
  - Anything you did not directly observe

Severity is about user impact, not how unusual the finding is. \`error\` means a
user is blocked or excluded. \`warn\` means they are slowed or confused. \`info\`
is a note. Cite a WCAG criterion for accessibility findings.
`.trim();

export function buildPrompt(
  input: { targetUrl: string; dom: DomSnapshotPayload | null; testCaseIds: string[] },
  ctx: AgentContext,
): string {
  return withFeedback(
    [
      `Do an exploratory pass over ${input.targetUrl}.`,
      '',
      input.dom
        ? `Elements present:\n${JSON.stringify(input.dom, null, 2)}`
        : 'No DOM snapshot available.',
      '',
      `Findings may reference these test case ids, or null for whole-page observations: ${input.testCaseIds.join(', ')}`,
      'Use ids of the form `ui-001`, `ui-002`, ...',
    ].join('\n'),
    ctx.feedback,
  );
}

export async function run(
  input: { targetUrl: string; dom: DomSnapshotPayload | null; testCaseIds: string[] },
  ctx: AgentContext,
) {
  const res = await ctx.provider.complete({
    agent: 'ui-tester',
    system: SKILL,
    user: buildPrompt(input, ctx),
    attempt: ctx.attempt,
  });
  return wrap({ name: 'ui-tester', emits: 'ui_findings' }, res.content as never, ctx, 'art-ui-findings');
}
