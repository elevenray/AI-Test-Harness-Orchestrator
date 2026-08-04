#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { GATES, formatReport, runGates } from './validation/index.js';
import { createProvider } from './llm/index.js';
import { runCycle } from './orchestrator/pipeline.js';
import type { GatePolicy } from './validation/gate.js';

/**
 * ato — the harness CLI.
 *
 *   ato cycle --story <file>     run a full cycle
 *   ato gate  --file <file>      run the gates over one artifact JSON
 *   ato gate  --list             list the gates and what each one guards
 *
 * `gate` exists as a standalone command on purpose. The gates are the part of
 * this repo worth reusing on their own: point them at an artifact produced by
 * any pipeline, in CI or by hand, without adopting the orchestrator.
 */

const argv = process.argv.slice(2);
const command = argv[0];

function flag(name: string, fallback?: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i === -1 || i === argv.length - 1) return fallback;
  return argv[i + 1];
}
const has = (name: string) => argv.includes(`--${name}`);

async function main(): Promise<number> {
  switch (command) {
    case 'cycle':
      return cycle();
    case 'gate':
      return gate();
    default:
      usage();
      return command ? 1 : 0;
  }
}

function usage(): void {
  console.log(`
ato — AI Test Orchestrator

  ato cycle --story <file> [options]
      --provider <mock|anthropic>   default: $ATO_PROVIDER or mock
      --target <url>                default: $ATO_TARGET_URL or http://localhost:4173
      --policy <strict|advisory>    default: $ATO_GATE_POLICY or strict
      --concurrency <n>             default: $ATO_CONCURRENCY or 4
      --attempts <n>                repair attempts per agent, default 2
      --simulated                   force the offline runner

  ato gate --file <artifact.json> [--policy strict|advisory]
  ato gate --list

Run \`npm run demo\` for a full offline cycle with no API key.
`.trim());
}

async function cycle(): Promise<number> {
  const storyPath = flag('story');
  if (!storyPath) {
    console.error('error: --story <file> is required');
    return 1;
  }

  let story: string;
  try {
    story = readFileSync(storyPath, 'utf8');
  } catch {
    console.error(`error: could not read story file \`${storyPath}\``);
    return 1;
  }

  const provider = createProvider(flag('provider'));
  const targetUrl = flag('target') ?? process.env.ATO_TARGET_URL ?? 'http://localhost:4173';
  const policy = (flag('policy') ?? process.env.ATO_GATE_POLICY ?? 'strict') as GatePolicy;

  console.log(`\nato cycle · provider=${provider.name}/${provider.model} · policy=${policy}\n`);

  const result = await runCycle({
    story,
    provider,
    targetUrl,
    policy,
    maxRepairAttempts: Number(flag('attempts') ?? process.env.ATO_MAX_REPAIR_ATTEMPTS ?? 2),
    concurrency: Number(flag('concurrency') ?? process.env.ATO_CONCURRENCY ?? 4),
    artifactDir: 'artifacts',
    reportDir: 'reports',
    ...(has('simulated') ? { forceSimulated: true } : {}),
    log: (line) => console.log(line),
  });

  const { verdict, counts } = result.summary.payload;
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`verdict: ${verdict.toUpperCase()}`);
  console.log(
    `  ${counts.passed} passed · ${counts.failed} failed · ${counts.casesQuarantined} quarantined · ` +
      `${counts.defectsFiled} defects · ${counts.gateFindings} gate findings`,
  );
  console.log(`  report:  ${result.reportPath}`);
  console.log(`  ledger:  artifacts/${result.runId}/ledger.jsonl`);
  console.log('─'.repeat(60) + '\n');

  // Non-zero on `blocked` so CI fails on a cycle that cannot be trusted.
  // `needs-review` exits 0: it means the pipeline worked and found something,
  // which is a successful run of the harness, not a failure of it.
  return verdict === 'blocked' ? 1 : 0;
}

function gate(): number {
  if (has('list')) {
    console.log('\nValidation gates, in execution order:\n');
    for (const g of GATES) {
      console.log(`  ${g.name.padEnd(14)} ${g.description}`);
      console.log(`  ${''.padEnd(14)} applies to: ${g.appliesTo.join(', ')}\n`);
    }
    return 0;
  }

  const file = flag('file');
  if (!file) {
    console.error('error: --file <artifact.json> or --list is required');
    return 1;
  }

  let artifact: unknown;
  try {
    artifact = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`error: could not read or parse \`${file}\`: ${(err as Error).message}`);
    return 1;
  }

  const policy = (flag('policy') ?? 'strict') as GatePolicy;
  const report = runGates(artifact, { runId: 'run-adhoc', accepted: new Map() }, policy);
  console.log(formatReport(report));
  return report.passed ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
