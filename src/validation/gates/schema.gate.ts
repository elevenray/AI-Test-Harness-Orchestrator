import { CONTRACTS, type ContractKind } from '../../contracts/index.js';
import { finding, type Gate, type GateFinding } from '../gate.js';

/**
 * The structural gate. Runs first on every artifact.
 *
 * This is the cheapest gate and the one that fires most often in practice: an
 * LLM asked for JSON will, at some rate, return JSON that is *almost* the right
 * shape. Catching that here means every downstream gate can parse without
 * defensive checks, and means a malformed handoff is attributed to the agent
 * that produced it rather than discovered three stages later by the manager.
 */

export const schemaGate: Gate = {
  name: 'schema',
  appliesTo: Object.keys(CONTRACTS),
  guards: [
    'test-case-generator',
    'automation-dev',
    'ui-tester',
    'defect-detector',
    'regression',
    'manager',
  ],
  description: 'Validates every artifact against its contract schema before it reaches the bus.',

  run(artifact): GateFinding[] {
    const kind = (artifact as { kind?: string } | null)?.kind;

    if (!kind || !(kind in CONTRACTS)) {
      return [
        finding(
          'schema.unknown-kind',
          'error',
          `Artifact has no recognised \`kind\` (got ${JSON.stringify(kind)}).`,
          {
            remedy: `Emit one of: ${Object.keys(CONTRACTS).join(', ')}.`,
          },
        ),
      ];
    }

    const result = CONTRACTS[kind as ContractKind].safeParse(artifact);
    if (result.success) return [];

    return result.error.issues.map((issue) =>
      finding('schema.invalid', 'error', `${issue.path.join('.') || '(root)'}: ${issue.message}`, {
        path: issue.path,
        remedy: 'Re-emit the artifact conforming to the contract schema.',
      }),
    );
  },
};
