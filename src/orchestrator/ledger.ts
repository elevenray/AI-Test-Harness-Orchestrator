import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { GateReport } from '../validation/gate.js';

/**
 * The run ledger — append-only record of everything that crossed the bus.
 *
 * This is what makes "trace a defect back to the run that produced it" a
 * lookup instead of an archaeology exercise, and it is what makes idempotent
 * retries possible: an agent can be re-run against its recorded input without
 * replaying the whole pipeline.
 *
 * Append-only on purpose. A rejected artifact stays in the ledger with its
 * gate report attached — the record of what an agent tried to hand off is the
 * most useful debugging signal there is, and a ledger that only keeps accepted
 * artifacts hides exactly the events worth looking at.
 */

export type LedgerEventType =
  | 'run.started'
  | 'agent.invoked'
  | 'artifact.proposed'
  | 'artifact.accepted'
  | 'artifact.rejected'
  | 'artifact.quarantined'
  | 'review.requested'
  | 'run.finished';

export interface LedgerEvent {
  seq: number;
  at: string;
  type: LedgerEventType;
  agent?: string;
  artifactId?: string;
  kind?: string;
  attempt?: number;
  gateReport?: GateReport;
  note?: string;
}

export class Ledger {
  readonly runId: string;
  private seq = 0;
  private readonly events: LedgerEvent[] = [];
  private readonly accepted = new Map<string, unknown>();
  private readonly path: string;
  private readonly now: () => Date;

  constructor(runId: string, dir = 'artifacts', now: () => Date = () => new Date()) {
    this.runId = runId;
    this.now = now;
    this.path = join(dir, runId, 'ledger.jsonl');
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, '');
  }

  record(event: Omit<LedgerEvent, 'seq' | 'at'>): LedgerEvent {
    const full: LedgerEvent = { seq: ++this.seq, at: this.now().toISOString(), ...event };
    this.events.push(full);
    appendFileSync(this.path, JSON.stringify(full) + '\n');
    return full;
  }

  /** Only accepted artifacts are visible to downstream agents and gates. */
  accept(artifactId: string, artifact: unknown): void {
    this.accepted.set(artifactId, artifact);
  }

  acceptedArtifacts(): Map<string, unknown> {
    return this.accepted;
  }

  get<T = unknown>(artifactId: string): T | undefined {
    return this.accepted.get(artifactId) as T | undefined;
  }

  byKind<T = unknown>(kind: string): T[] {
    return [...this.accepted.values()].filter(
      (a) => (a as { kind?: string }).kind === kind,
    ) as T[];
  }

  all(): readonly LedgerEvent[] {
    return this.events;
  }

  /**
   * Walks the `derivedFrom` chain to answer "where did this come from".
   * Used by the manager agent when rendering trace links in the report.
   */
  trace(artifactId: string): string[] {
    const chain: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = artifactId;

    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      chain.push(cursor);
      const art = this.accepted.get(cursor) as
        | { provenance?: { derivedFrom?: string[] } }
        | undefined;
      cursor = art?.provenance?.derivedFrom?.[0];
    }
    return chain;
  }
}

/**
 * Run id: a stable story fingerprint plus a time component.
 *
 * The fingerprint means every run of the same story sorts together and can be
 * recognised at a glance. The time component is what makes it a *run* id — an
 * id derived only from the story would be identical on every cycle, so the
 * second run would overwrite the first's artifacts and the regression agent
 * would end up comparing a run against itself.
 */
export function makeRunId(storyDigest: string, seed: string, now: () => Date = () => new Date()): string {
  const h = createHash('sha256').update(`${storyDigest}:${seed}`).digest('hex').slice(0, 6);
  const stamp = now().getTime().toString(36);
  return `run-${h}-${stamp}`;
}

export function digest(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 32);
}
