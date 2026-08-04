import { z } from 'zod';
import { Assumption, Id, envelope } from './common.js';

/**
 * Output of the Automation Dev Agent, one per test case.
 *
 * The manifest is the reason the selector gate can work at all. The agent is
 * required to declare every selector it used and where it got it; the gate
 * then checks those declarations against a DOM snapshot harvested from the
 * live target. An agent that quietly invents `#submit-btn` has to lie in a
 * structured field to get away with it, which is far easier to catch than
 * scanning prose.
 */

export const SelectorSource = z.enum([
  /** Read out of a DOM snapshot of the real target. */
  'observed',
  /** Given in the story or an existing page object. */
  'provided',
  /** The agent guessed. Always treated as suspect by the selector gate. */
  'inferred',
]);
export type SelectorSource = z.infer<typeof SelectorSource>;

export const SelectorUse = z.object({
  /** The literal selector string as it appears in the generated code. */
  selector: z.string().min(1),
  strategy: z.enum(['testid', 'role', 'label', 'text', 'css', 'xpath']),
  source: SelectorSource,
  /** Line in the generated file where it is used. Used for gate anchoring. */
  line: z.number().int().min(1),
});
export type SelectorUse = z.infer<typeof SelectorUse>;

export const AutomationManifestPayload = z.object({
  testCaseId: Id,
  /** Repo-relative path of the emitted spec file. */
  filePath: z.string().min(1).regex(/\.spec\.ts$/, 'spec files must end in .spec.ts'),
  framework: z.literal('playwright'),

  /** The generated source. Kept in the artifact so gates need no filesystem. */
  source: z.string().min(1),

  selectors: z.array(SelectorUse).default([]),

  /**
   * Self-reported assertion count. Deliberately cross-checked by the assertion
   * gate against a parse of `source` — a mismatch is itself a finding, because
   * it means the agent's account of its own output is wrong.
   */
  declaredAssertions: z.number().int().min(0),

  assumptions: z.array(Assumption).default([]),
  /** Fixtures/state the test needs before it can run. */
  requiresSetup: z.array(z.string()).default([]),
});
export type AutomationManifestPayload = z.infer<typeof AutomationManifestPayload>;

export const AutomationManifest = envelope('automation_manifest', AutomationManifestPayload);
export type AutomationManifest = z.infer<typeof AutomationManifest>;

/**
 * A snapshot of what actually exists in the target's DOM. Produced by the
 * runner, not an agent — this is ground truth, and the selector gate treats
 * it as authoritative.
 */
export const DomSnapshotPayload = z.object({
  url: z.string().url(),
  capturedAt: z.string().datetime(),
  testIds: z.array(z.string()).default([]),
  roles: z.array(z.object({ role: z.string(), name: z.string() })).default([]),
  labels: z.array(z.string()).default([]),
  /** Every `id` and `class` token present, for css-selector checking. */
  ids: z.array(z.string()).default([]),
  classes: z.array(z.string()).default([]),
});
export type DomSnapshotPayload = z.infer<typeof DomSnapshotPayload>;

export const DomSnapshot = envelope('dom_snapshot', DomSnapshotPayload);
export type DomSnapshot = z.infer<typeof DomSnapshot>;
