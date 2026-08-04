import { applyPolicy, type Gate, type GateContext, type GatePolicy, type GateReport } from './gate.js';
import { schemaGate } from './gates/schema.gate.js';
import { planQualityGate } from './gates/plan-quality.gate.js';
import { assertionGate } from './gates/assertion.gate.js';
import { selectorGate } from './gates/selector.gate.js';
import { determinismGate } from './gates/determinism.gate.js';
import { coverageGate } from './gates/coverage.gate.js';
import { traceabilityGate } from './gates/traceability.gate.js';
import { sanitizationGate } from './gates/sanitization.gate.js';

export * from './gate.js';
export { checkPlanCoverage, checkDuplicateCoverage } from './gates/coverage.gate.js';

/**
 * The gate registry, in execution order.
 *
 * Order matters: `schema` runs first so every later gate can assume a
 * well-formed artifact and parse without defensive branching. `sanitization`
 * runs last so it sees the artifact exactly as it would be written to disk.
 */
export const GATES: readonly Gate[] = [
  schemaGate,
  planQualityGate,
  assertionGate,
  selectorGate,
  determinismGate,
  coverageGate,
  traceabilityGate,
  sanitizationGate,
];

/**
 * Runs every applicable gate over one artifact.
 *
 * Short-circuits after the schema gate: if the artifact is structurally wrong,
 * the content gates have nothing meaningful to say and their output would be
 * noise stacked on top of the real error.
 */
export function runGates(
  artifact: unknown,
  ctx: GateContext,
  policy: GatePolicy = 'strict',
): GateReport {
  const kind = (artifact as { kind?: string } | null)?.kind ?? 'unknown';
  const artifactId = (artifact as { artifactId?: string } | null)?.artifactId ?? 'unknown';

  const structural = schemaGate.run(artifact, ctx);
  if (structural.length > 0) {
    return applyPolicy(artifactId, kind, structural, policy);
  }

  const findings = GATES.filter((g) => g.name !== 'schema')
    .filter((g) => g.appliesTo.includes(kind))
    .flatMap((g) =>
      g.run(artifact, ctx).map((f) => ({ ...f, code: f.code.startsWith(g.name) ? f.code : `${g.name}.${f.code}` })),
    );

  return applyPolicy(artifactId, kind, findings, policy);
}

/** Human-readable one-liner per finding, for CLI output and the run log. */
export function formatReport(report: GateReport): string {
  if (report.findings.length === 0) {
    return `  ✔ ${report.kind} ${report.artifactId} — clean`;
  }
  const lines = report.findings.map((f) => {
    const mark = f.severity === 'error' ? '✖' : f.severity === 'warn' ? '▲' : '·';
    const where = f.line ? ` (line ${f.line})` : f.path ? ` (${f.path.join('.')})` : '';
    const remedy = f.remedy ? `\n        → ${f.remedy}` : '';
    return `    ${mark} [${f.code}]${where} ${f.message}${remedy}`;
  });
  const verdict = report.passed ? 'passed with findings' : 'BLOCKED';
  return `  ${report.passed ? '▲' : '✖'} ${report.kind} ${report.artifactId} — ${verdict}\n${lines.join('\n')}`;
}
