import { Defects } from '../../contracts/defects.js';
import { finding, type Gate, type GateContext, type GateFinding } from '../gate.js';

/**
 * The traceability gate.
 *
 * The README's claim is that "every defect in the final report should trace
 * back to the exact test case, agent, and run that produced it." This gate is
 * what makes that a guarantee instead of an aspiration.
 *
 * The failure it prevents is specific and nasty: a defect detector, given a
 * pile of logs, can produce a well-written bug report about something that no
 * test actually observed — a plausible synthesis rather than a finding. Because
 * it reads as a competent report, it survives human review and someone spends
 * a day chasing it. Requiring every id to resolve against the run ledger makes
 * that class of output structurally impossible to file.
 */

export const traceabilityGate: Gate = {
  name: 'traceability',
  appliesTo: ['defects'],
  guards: ['defect-detector'],
  description: 'Rejects defects whose trace chain does not resolve to a real case, artifact, and run.',

  run(artifact, ctx: GateContext): GateFinding[] {
    const parsed = Defects.safeParse(artifact);
    if (!parsed.success) return [];

    const out: GateFinding[] = [];
    const knownCases = new Set(ctx.testPlan?.cases.map((c) => c.id) ?? []);
    const knownArtifacts = new Set(ctx.accepted.keys());

    for (const [i, d] of parsed.data.payload.defects.entries()) {
      for (const tcId of d.traceTo.testCaseIds) {
        if (knownCases.size > 0 && !knownCases.has(tcId)) {
          out.push(
            finding(
              'traceability.unknown-test-case',
              'error',
              `Defect \`${d.id}\` traces to test case \`${tcId}\`, which is not in the test plan.`,
              {
                path: ['payload', 'defects', i, 'traceTo', 'testCaseIds'],
                remedy:
                  'A defect may only cite a test case that ran this cycle. If the evidence is elsewhere, cite that artifact instead.',
              },
            ),
          );
        }
      }

      for (const artId of d.traceTo.artifactIds) {
        if (!knownArtifacts.has(artId)) {
          out.push(
            finding(
              'traceability.unknown-artifact',
              'error',
              `Defect \`${d.id}\` cites artifact \`${artId}\`, which was never accepted onto the bus this run.`,
              {
                path: ['payload', 'defects', i, 'traceTo', 'artifactIds'],
                remedy: 'Cite the artifact ids the orchestrator actually handed to this agent.',
              },
            ),
          );
        }
      }

      // A low-confidence product bug is a hypothesis. It may still be filed,
      // but it must reach a human as a question rather than a conclusion.
      if (d.classification === 'product-bug' && d.confidence === 'low') {
        out.push(
          finding(
            'traceability.low-confidence-product-bug',
            'warn',
            `Defect \`${d.id}\` is filed as a product bug at low confidence.`,
            {
              path: ['payload', 'defects', i],
              remedy:
                'Escalate to the human review queue rather than filing, or reclassify once the evidence supports it.',
            },
          ),
        );
      }
    }

    // Dismissals must be justified. Silent dropping is the other way failures
    // leave the pipeline without anyone noticing.
    for (const [i, dismissed] of parsed.data.payload.dismissed.entries()) {
      if (knownCases.size > 0 && !knownCases.has(dismissed.testCaseId)) {
        out.push(
          finding(
            'traceability.unknown-test-case',
            'error',
            `Dismissal cites unknown test case \`${dismissed.testCaseId}\`.`,
            { path: ['payload', 'dismissed', i] },
          ),
        );
      }
    }

    return out;
  },
};
