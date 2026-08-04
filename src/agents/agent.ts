import { randomUUID } from 'node:crypto';
import type { AgentName, Provenance } from '../contracts/common.js';
import type { LlmProvider } from '../llm/provider.js';
import type { RepairFeedback } from '../orchestrator/repair.js';

/**
 * What every agent is: a skill (the system prompt), a contract (the schema it
 * must emit), and a handoff (the envelope the orchestrator wraps it in).
 *
 * The important structural choice is that agents never build their own
 * envelope. Provenance — run id, attempt number, what this was derived from,
 * which model produced it — is stamped by the orchestrator. An agent cannot
 * misreport where its output came from, which is what makes the trace chain
 * trustworthy enough to gate on.
 */

export interface AgentContext {
  runId: string;
  provider: LlmProvider;
  attempt: number;
  /** Gate findings from the previous attempt, when this is a repair pass. */
  feedback: RepairFeedback | null;
  /** Artifact ids this agent's output is derived from. */
  derivedFrom: string[];
}

export interface AgentDefinition<TPayload> {
  name: AgentName;
  /** The envelope kind this agent emits. */
  emits: string;
  /** The system prompt. Co-located with the agent, versioned with its contract. */
  skill: string;
  /** Builds the user turn from the agent's typed input. */
  buildPrompt(input: unknown, ctx: AgentContext): string;
}

/** Stamps the envelope around a payload the agent produced. */
export function wrap<TPayload>(
  def: { name: AgentName; emits: string },
  payload: TPayload,
  ctx: AgentContext,
  artifactId = `art-${randomUUID().slice(0, 8)}`,
  now: () => Date = () => new Date(),
): { kind: string; schemaVersion: 1; artifactId: string; provenance: Provenance; payload: TPayload } {
  return {
    kind: def.emits,
    schemaVersion: 1,
    artifactId,
    provenance: {
      runId: ctx.runId,
      agent: def.name,
      attempt: ctx.attempt,
      derivedFrom: ctx.derivedFrom,
      model: ctx.provider.model,
      producedAt: now().toISOString(),
    },
    payload,
  };
}

/**
 * Appends repair feedback to a prompt. Kept in one place so every agent gets
 * the same treatment — a repair pass that phrases findings differently per
 * agent is a repair pass with inconsistent success rates.
 */
export function withFeedback(prompt: string, feedback: RepairFeedback | null): string {
  if (!feedback) return prompt;
  return `${prompt}\n\n---\n\n${feedback.text}`;
}

/** Shared preamble. Every agent inherits the same handoff discipline. */
export const HANDOFF_RULES = `
You are one stage in a multi-agent test pipeline. Your output is consumed by
another agent, not by a human, and it is validated against a strict schema
before it is allowed downstream.

Rules that apply to every agent in this pipeline:

1. Emit only the artifact payload. No preamble, no explanation, no markdown
   fences around it.
2. Never invent an identifier. If you reference a test case, an artifact, or an
   element, it must be one that was given to you.
3. If you had to guess, say so in the \`assumptions\` field. An unflagged guess
   that turns out to be wrong is attributed to you and blocks the pipeline; a
   flagged one is routed to a human. Guessing silently is the only unrecoverable
   mistake you can make here.
4. Do not include credentials, API keys, internal hostnames, or real personal
   data in any field. Use environment variables and \`@example.com\` addresses.
5. If you cannot complete the work correctly, say so in your assumptions rather
   than emitting something that merely looks complete.
`.trim();
