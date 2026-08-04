import { TestPlan } from '../../contracts/test-plan.js';
import { finding, type Gate, type GateFinding } from '../gate.js';

/**
 * The plan-quality gate.
 *
 * Garbage tests usually start as garbage test cases. "Verify the feature works
 * correctly" is unfalsifiable — no assertion can be written against it, so the
 * automation agent downstream has no choice but to invent a criterion, and the
 * invented one is what ends up in the report.
 *
 * Catching it here is worth far more than catching it later: one bad case
 * costs one regeneration at this stage, versus a generated spec, a run, a
 * triage pass, and a human's attention if it gets through.
 */

/** Criteria phrased so that no observation could contradict them. */
const UNFALSIFIABLE = [
  /\bworks?\s+(correctly|properly|as\s+expected|fine)\b/i,
  /\bbehaves?\s+(correctly|properly|as\s+expected)\b/i,
  /\b(is|looks?)\s+(good|fine|ok|okay|correct|proper)\b/i,
  /\bno\s+(issues?|problems?|errors?)\s*$/i,
  /\bsuccessfully\s*$/i,
  /\bas\s+intended\b/i,
];

/** Steps that describe intent rather than an action a machine can take. */
const VAGUE_STEP = [
  /^\s*(test|verify|check|validate|ensure)\s+(that\s+)?(the\s+)?(app|page|feature|functionality|system)\b/i,
  /^\s*do\s+the\s+needful/i,
  /^\s*(etc|and\s+so\s+on)\b/i,
];

export const planQualityGate: Gate = {
  name: 'plan-quality',
  appliesTo: ['test_plan'],
  guards: ['test-case-generator'],
  description:
    'Rejects test cases whose acceptance criteria are unfalsifiable or whose steps are not executable.',

  run(artifact): GateFinding[] {
    const parsed = TestPlan.safeParse(artifact);
    if (!parsed.success) return [];
    const { cases } = parsed.data.payload;
    const out: GateFinding[] = [];

    for (const [i, c] of cases.entries()) {
      // --- Unfalsifiable acceptance criteria ------------------------------
      for (const [j, ac] of c.acceptanceCriteria.entries()) {
        if (UNFALSIFIABLE.some((re) => re.test(ac))) {
          out.push(
            finding(
              'plan.unfalsifiable-criterion',
              'error',
              `\`${c.id}\` acceptance criterion is not observable: "${ac}"`,
              {
                path: ['payload', 'cases', i, 'acceptanceCriteria', j],
                remedy:
                  'State the specific observable outcome — which element, which text, which state — so an assertion can be written against it.',
              },
            ),
          );
        }
      }

      // --- Non-executable steps --------------------------------------------
      for (const [j, step] of c.steps.entries()) {
        if (VAGUE_STEP.some((re) => re.test(step))) {
          out.push(
            finding(
              'plan.vague-step',
              'warn',
              `\`${c.id}\` step ${j + 1} is not an executable action: "${step}"`,
              {
                path: ['payload', 'cases', i, 'steps', j],
                remedy: 'Write the concrete interaction: navigate, fill, click, select.',
              },
            ),
          );
        }
      }

      // --- Negative cases must have a negative outcome ----------------------
      // A "negative" case whose criteria all describe success is mislabelled,
      // and the automation agent will write a happy-path test for it.
      if (c.type === 'negative') {
        const expectsFailure = c.acceptanceCriteria.some((ac) =>
          /\b(error|invalid|reject|denied|blocked|not\s+|fail|warning|prevent|disallow)/i.test(ac),
        );
        if (!expectsFailure) {
          out.push(
            finding(
              'plan.negative-without-negative-outcome',
              'warn',
              `\`${c.id}\` is typed \`negative\` but no acceptance criterion describes a rejection or error state.`,
              {
                path: ['payload', 'cases', i],
                remedy: 'Say what the system should refuse to do, and how the user is told.',
              },
            ),
          );
        }
      }

      // --- Steps with no criteria to match ----------------------------------
      if (c.steps.length > 6 && c.acceptanceCriteria.length === 1) {
        out.push(
          finding(
            'plan.overloaded-case',
            'warn',
            `\`${c.id}\` has ${c.steps.length} steps but only 1 acceptance criterion; a failure will be hard to localise.`,
            { path: ['payload', 'cases', i], remedy: 'Split into smaller cases.' },
          ),
        );
      }

      // --- Low-confidence assumptions on a p0 -------------------------------
      const shakyOnCritical =
        c.priority === 'p0' && c.assumptions.some((a) => a.confidence === 'low');
      if (shakyOnCritical) {
        out.push(
          finding(
            'plan.critical-case-guessed',
            'warn',
            `\`${c.id}\` is p0 but rests on a low-confidence assumption.`,
            {
              path: ['payload', 'cases', i, 'assumptions'],
              remedy: 'Resolve the ambiguity with the author before automating a p0 case.',
            },
          ),
        );
      }
    }

    // --- Near-duplicate cases ------------------------------------------------
    // Duplicates inflate the coverage number without adding coverage.
    for (let i = 0; i < cases.length; i++) {
      for (let j = i + 1; j < cases.length; j++) {
        const a = cases[i]!;
        const b = cases[j]!;
        if (a.type === b.type && titleSimilarity(a.title, b.title) > 0.85) {
          out.push(
            finding(
              'plan.near-duplicate',
              'warn',
              `\`${a.id}\` and \`${b.id}\` look like the same case: "${a.title}" / "${b.title}"`,
              { path: ['payload', 'cases', j], remedy: 'Merge them, or differentiate the inputs.' },
            ),
          );
        }
      }
    }

    return out;
  },
};

/** Jaccard overlap on lowercased word sets. Cheap and good enough for titles. */
function titleSimilarity(a: string, b: string): number {
  const wa = new Set(a.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const wb = new Set(b.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}
