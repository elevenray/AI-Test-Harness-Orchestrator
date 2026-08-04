import { z } from 'zod';

/**
 * Primitives shared by every handoff.
 *
 * The rule this file enforces: nothing crosses an agent boundary as prose.
 * Every artifact is an envelope with provenance attached, so that any finding
 * in the final report can be walked back to the exact agent, attempt, and
 * upstream artifact that produced it.
 */

/** `tc-004`, `run-2f9c1a`, `ag-automation-dev` — prefixed, lowercase, stable. */
export const Id = z
  .string()
  .min(3)
  .regex(/^[a-z]{2,12}-[a-z0-9._-]+$/, 'ids must look like `prefix-slug`');

export const AgentName = z.enum([
  'test-case-generator',
  'automation-dev',
  'ui-tester',
  'defect-detector',
  'regression',
  'manager',
]);
export type AgentName = z.infer<typeof AgentName>;

export const Severity = z.enum(['info', 'warn', 'error']);
export type Severity = z.infer<typeof Severity>;

export const Priority = z.enum(['p0', 'p1', 'p2', 'p3']);
export type Priority = z.infer<typeof Priority>;

/**
 * Where an artifact came from. Attached by the orchestrator, never by the
 * agent itself — an agent cannot forge its own provenance.
 */
export const Provenance = z.object({
  runId: Id,
  agent: AgentName,
  /** Which retry produced this. 1 = first attempt. */
  attempt: z.number().int().min(1),
  /** Ids of the artifacts this one was derived from. Enables the trace walk. */
  derivedFrom: z.array(Id).default([]),
  /** Model identifier, or `mock` when the deterministic provider was used. */
  model: z.string().min(1),
  /** ISO 8601. Injected by the orchestrator's clock, not the agent. */
  producedAt: z.string().datetime(),
});
export type Provenance = z.infer<typeof Provenance>;

/**
 * Every artifact on the bus is an envelope. `kind` lets the router dispatch
 * without sniffing shape, and `schemaVersion` lets a stored ledger from an
 * older run still be read after a contract change.
 */
export function envelope<T extends z.ZodTypeAny>(kind: string, payload: T) {
  return z.object({
    kind: z.literal(kind),
    schemaVersion: z.literal(1),
    artifactId: Id,
    provenance: Provenance,
    payload,
  });
}

/**
 * Anything an agent had to guess. This is deliberately a first-class field on
 * several contracts rather than a comment in generated code: an unflagged
 * guess is the single most common way a bad test reaches the report looking
 * healthy. The selector gate reads these.
 */
export const Assumption = z.object({
  field: z.string().min(1),
  assumed: z.string().min(1),
  reason: z.string().min(1),
  confidence: z.enum(['low', 'medium', 'high']),
});
export type Assumption = z.infer<typeof Assumption>;
