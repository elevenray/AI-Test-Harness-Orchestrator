import { finding, type Gate, type GateFinding } from '../gate.js';
import { lineOf } from '../source-scan.js';

/**
 * The sanitization gate.
 *
 * This harness is public, and the artifacts it produces (generated specs, DOM
 * snapshots, screenshots, reports) are exactly the kind of thing that gets
 * pasted into an issue or committed by accident. An LLM handed a real story
 * will also happily inline a real-looking credential to make a login test
 * "work".
 *
 * The gate runs on every artifact, not just generated code, because the
 * summary markdown is the artifact most likely to be shared outside the team.
 */

interface Pattern {
  code: string;
  label: string;
  re: RegExp;
  remedy: string;
}

const PATTERNS: Pattern[] = [
  {
    code: 'sanitization.api-key',
    label: 'API key',
    // Provider-prefixed keys. Kept generic so it is not tied to one vendor.
    re: /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{20,}\b/g,
    remedy: 'Read secrets from environment variables; never inline them in a spec.',
  },
  {
    code: 'sanitization.jwt',
    label: 'JWT',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    remedy: 'Mint tokens at runtime from a test fixture.',
  },
  {
    code: 'sanitization.hardcoded-credential',
    label: 'hardcoded credential',
    re: /\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*['"][^'"\s]{6,}['"]/gi,
    remedy: 'Move the value to `.env` and reference `process.env`.',
  },
  {
    code: 'sanitization.private-host',
    label: 'internal hostname',
    // Internal-looking hosts leaking into a public repo's artifacts.
    re: /\bhttps?:\/\/(?:[\w-]+\.)*(?:internal|corp|intranet|local|test|staging|uat)\b[^\s'"]*/gi,
    remedy: 'Point the harness at the bundled demo target, or parameterise the URL.',
  },
  {
    code: 'sanitization.private-ip',
    label: 'private IP address',
    re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
    remedy: 'Use a hostname from configuration rather than an address from your network.',
  },
  {
    code: 'sanitization.pii-email',
    label: 'personal email address',
    // Obvious test addresses are fine; anything else is treated as real.
    re: /\b[\w.+-]+@(?!example\.(?:com|org)\b)(?!test\b)(?!localhost\b)[\w-]+\.[\w.]{2,}\b/g,
    remedy: 'Use an `@example.com` address for test data.',
  },
];

export const sanitizationGate: Gate = {
  name: 'sanitization',
  appliesTo: [
    'test_plan',
    'automation_manifest',
    'dom_snapshot',
    'run_results',
    'ui_findings',
    'defects',
    'regression_report',
    'summary',
  ],
  guards: [
    'test-case-generator',
    'automation-dev',
    'ui-tester',
    'defect-detector',
    'regression',
    'manager',
  ],
  description:
    'Blocks secrets, internal hostnames, and personal data from entering any artifact.',

  run(artifact): GateFinding[] {
    // Serialising the whole envelope means a secret is caught wherever it
    // landed — generated source, an assumption string, a screenshot path, or
    // the manager's markdown.
    let serialized: string;
    try {
      serialized = JSON.stringify(artifact, null, 2);
    } catch {
      return [
        finding('sanitization.unserializable', 'error', 'Artifact could not be serialised for scanning.', {
          remedy: 'Artifacts must be plain JSON — no circular references or class instances.',
        }),
      ];
    }

    const out: GateFinding[] = [];
    const seen = new Set<string>();

    for (const p of PATTERNS) {
      for (const m of serialized.matchAll(p.re)) {
        const hit = m[0];
        const key = `${p.code}:${hit}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(
          finding('sanitization.' + p.code.split('.')[1], 'error', `Possible ${p.label} in artifact: ${redact(hit)}`, {
            line: lineOf(serialized, m.index ?? 0),
            remedy: p.remedy,
          }),
        );
      }
    }

    return out;
  },
};

/** Never echo a suspected secret back in full — the report is an artifact too. */
function redact(value: string): string {
  if (value.length <= 8) return '*'.repeat(value.length);
  return `${value.slice(0, 4)}${'*'.repeat(Math.min(12, value.length - 8))}${value.slice(-4)}`;
}
