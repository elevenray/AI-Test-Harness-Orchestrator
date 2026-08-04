import type { AgentName, Severity } from '../contracts/common.js';

/**
 * The gate abstraction.
 *
 * A gate runs on an artifact *before* it is allowed onto the bus. It never
 * mutates. It returns findings; the policy decides whether findings block.
 * Keeping judgement (policy) separate from detection (gate) is what lets the
 * same gate run in `strict` mode locally and `advisory` mode on a spike branch
 * without editing gate logic.
 */

export interface GateFinding {
  /** Stable machine id, e.g. `assertion.tautological`. Greppable in CI logs. */
  code: string;
  severity: Severity;
  message: string;
  /** Where in the artifact. Path segments, e.g. ['cases', 3, 'steps']. */
  path?: (string | number)[];
  /** Line in generated source, when the artifact carries source. */
  line?: number;
  /** What the agent should do differently. Fed back on a repair attempt. */
  remedy?: string;
}

export interface GateContext {
  runId: string;
  /** Artifacts already accepted this run, keyed by artifactId. */
  accepted: Map<string, unknown>;
  /** Ground-truth DOM, when the runner has harvested one. */
  domSnapshot?: {
    testIds: string[];
    roles: { role: string; name: string }[];
    labels: string[];
    ids: string[];
    classes: string[];
  };
  /** Test plan for the run, once it exists. Gates use it for coverage checks. */
  testPlan?: { cases: { id: string; acceptanceCriteria: string[] }[] };
}

export interface Gate {
  /** Stable id, e.g. `assertion`. */
  name: string;
  /** Envelope kinds this gate applies to. */
  appliesTo: readonly string[];
  /** Which agent's output it polices — for reporting, not dispatch. */
  guards: readonly AgentName[];
  /** One line, shown in `ato gate --list`. */
  description: string;
  run(artifact: unknown, ctx: GateContext): GateFinding[];
}

export type GatePolicy = 'strict' | 'advisory';

export interface GateReport {
  artifactId: string;
  kind: string;
  findings: GateFinding[];
  /** True when the artifact may proceed downstream. */
  passed: boolean;
  /** Findings that caused a block. Empty in advisory mode. */
  blocking: GateFinding[];
  /**
   * Set when a later attempt from the same agent was accepted, superseding
   * this rejection.
   *
   * The distinction matters for the cycle verdict. A gate that rejected an
   * artifact which was then repaired did its job and the cycle is fine; a gate
   * whose rejection was never resolved means something downstream is missing.
   * Without this flag every successful repair would still report `blocked`,
   * which trains people to ignore the verdict — the failure mode that kills a
   * gate layer faster than any false negative.
   */
  superseded?: boolean;
}

/**
 * In `strict`, any error-severity finding blocks. Warnings never block —
 * a gate that blocks on warnings trains people to lower severities, which is
 * how a gate layer dies.
 */
export function applyPolicy(
  artifactId: string,
  kind: string,
  findings: GateFinding[],
  policy: GatePolicy,
): GateReport {
  const blocking =
    policy === 'strict' ? findings.filter((f) => f.severity === 'error') : [];
  return { artifactId, kind, findings, passed: blocking.length === 0, blocking };
}

export function finding(
  code: string,
  severity: Severity,
  message: string,
  extra: Omit<GateFinding, 'code' | 'severity' | 'message'> = {},
): GateFinding {
  return { code, severity, message, ...extra };
}
