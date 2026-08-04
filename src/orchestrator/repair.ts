import { runGates, type GateContext, type GatePolicy, type GateReport } from '../validation/index.js';
import type { Ledger } from './ledger.js';

/**
 * The repair loop — the mechanism that turns gate findings into pressure on
 * the agent instead of noise in the report.
 *
 * When an artifact is blocked, the agent gets one more attempt with the
 * specific findings and remedies fed back in. This is the difference between a
 * gate layer that catches problems and one that fixes them: the same static
 * analysis that says "this assertion is tautological" also tells the agent
 * exactly what to do instead, and most first-attempt failures clear on the
 * second pass.
 *
 * Bounded on purpose. An agent that cannot satisfy its own contract in
 * `maxAttempts` tries is not going to get there on the fifth, and burning
 * tokens to discover that is worse than quarantining the slice and telling a
 * human which case went uncovered. Silent infinite retry is how a pipeline
 * turns a bad test into an expensive bad test.
 */

export interface RepairOutcome<T> {
  /** The accepted artifact, or null when every attempt was blocked. */
  artifact: T | null;
  attempts: number;
  reports: GateReport[];
  /** Set when the slice was given up on. Surfaced in the summary. */
  quarantineReason?: string;
}

export interface RepairOptions {
  maxAttempts: number;
  policy: GatePolicy;
  ledger: Ledger;
  agent: string;
  /** Label for logs, e.g. the test case id being worked. */
  slice: string;
}

/**
 * `produce` receives the findings from the previous attempt (empty on the
 * first) and returns a candidate artifact.
 */
export async function produceUntilClean<T>(
  produce: (feedback: RepairFeedback | null, attempt: number) => Promise<T>,
  ctx: GateContext,
  opts: RepairOptions,
): Promise<RepairOutcome<T>> {
  const reports: GateReport[] = [];
  let feedback: RepairFeedback | null = null;

  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    opts.ledger.record({ type: 'agent.invoked', agent: opts.agent, attempt, note: opts.slice });

    const candidate = await produce(feedback, attempt);
    const kind = (candidate as { kind?: string })?.kind;
    const artifactId = (candidate as { artifactId?: string })?.artifactId;

    opts.ledger.record({ type: 'artifact.proposed', agent: opts.agent, artifactId, kind, attempt });

    const report = runGates(candidate, ctx, opts.policy);
    reports.push(report);

    if (report.passed) {
      opts.ledger.record({
        type: 'artifact.accepted',
        agent: opts.agent,
        artifactId,
        kind,
        attempt,
        gateReport: report,
      });
      if (artifactId) opts.ledger.accept(artifactId, candidate);

      // Earlier rejections were resolved by this attempt. They stay in the
      // report — the gates catching something is worth showing — but they no
      // longer count against the cycle verdict.
      for (const earlier of reports.slice(0, -1)) earlier.superseded = true;

      return { artifact: candidate, attempts: attempt, reports };
    }

    opts.ledger.record({
      type: 'artifact.rejected',
      agent: opts.agent,
      artifactId,
      kind,
      attempt,
      gateReport: report,
    });

    feedback = toFeedback(report);
  }

  const reason =
    `blocked by ${reports.at(-1)?.blocking.length ?? 0} gate finding(s) after ${opts.maxAttempts} attempts: ` +
    (reports.at(-1)?.blocking.map((f) => f.code).join(', ') || 'unknown');

  opts.ledger.record({
    type: 'artifact.quarantined',
    agent: opts.agent,
    attempt: opts.maxAttempts,
    note: `${opts.slice}: ${reason}`,
  });

  return { artifact: null, attempts: opts.maxAttempts, reports, quarantineReason: reason };
}

export interface RepairFeedback {
  /** Rendered for the agent prompt. Findings plus their remedies. */
  text: string;
  codes: string[];
}

function toFeedback(report: GateReport): RepairFeedback {
  const lines = report.blocking.map((f) => {
    const where = f.line ? ` (line ${f.line})` : f.path ? ` at ${f.path.join('.')}` : '';
    return `- [${f.code}]${where} ${f.message}${f.remedy ? `\n  Fix: ${f.remedy}` : ''}`;
  });

  return {
    codes: report.blocking.map((f) => f.code),
    text: [
      'Your previous output was rejected by the validation gates. Findings:',
      '',
      ...lines,
      '',
      'Emit a corrected artifact that resolves every finding above. Do not restate the problems; return the fixed artifact.',
    ].join('\n'),
  };
}
