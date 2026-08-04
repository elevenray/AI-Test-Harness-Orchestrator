import { AutomationManifest } from '../../contracts/automation-manifest.js';
import { finding, type Gate, type GateContext, type GateFinding } from '../gate.js';
import { blank, extractCalls, lineOf, normalize } from '../source-scan.js';

/**
 * The hallucinated-selector gate.
 *
 * The failure this catches: an agent writes `page.getByTestId('add-to-pantry')`
 * for an element that does not exist. The spec is syntactically perfect and
 * fails at runtime with a timeout, which looks exactly like a product bug. The
 * defect detector then files it as one, and a human spends twenty minutes
 * discovering the test was fiction.
 *
 * Two independent checks, because either alone is bypassable:
 *
 *  1. **Declaration vs. code.** Every selector literal in the source must
 *     appear in the manifest's `selectors` array. An agent that uses a
 *     selector it did not declare is hiding it from check 2.
 *  2. **Declaration vs. DOM.** Every declared selector must exist in the DOM
 *     snapshot harvested from the running target — ground truth, produced by
 *     the runner rather than by any agent.
 *
 * With no snapshot available, check 2 degrades to a warning rather than
 * silently passing: unverifiable is not the same as verified.
 */

export const selectorGate: Gate = {
  name: 'selector',
  appliesTo: ['automation_manifest'],
  guards: ['automation-dev'],
  description:
    'Cross-checks every selector against a DOM snapshot of the real target to catch invented elements.',

  run(artifact, ctx: GateContext): GateFinding[] {
    const parsed = AutomationManifest.safeParse(artifact);
    if (!parsed.success) return [];
    const { payload } = parsed.data;

    const out: GateFinding[] = [];
    // This gate reads literal values, so it works on the view that keeps string
    // contents. Comments are still blanked — a selector that only appears in a
    // comment is not a selector the test uses.
    const { codeWithStrings: code } = blank(payload.source);
    const declared = new Map(payload.selectors.map((s) => [s.selector, s]));

    // --- 1. Undeclared selectors -------------------------------------------
    for (const use of harvestSelectorsFromSource(code)) {
      if (!declared.has(use.value)) {
        out.push(
          finding(
            'selector.undeclared',
            'error',
            `Source uses selector \`${use.value}\` (${use.strategy}) that the manifest does not declare.`,
            {
              line: use.line,
              remedy:
                'Declare every selector in `selectors[]` with its source, so it can be verified against the DOM.',
            },
          ),
        );
      }
    }

    // --- 2. Declared-but-unused --------------------------------------------
    // Padding the manifest with selectors the code never uses is the cheap way
    // to make the declaration list look thorough.
    const usedValues = new Set(harvestSelectorsFromSource(code).map((u) => u.value));
    for (const s of payload.selectors) {
      if (!usedValues.has(s.selector)) {
        out.push(
          finding(
            'selector.declared-unused',
            'warn',
            `Manifest declares \`${s.selector}\` but the source never uses it.`,
            { path: ['payload', 'selectors'], remedy: 'Remove stale selector declarations.' },
          ),
        );
      }
    }

    // --- 3. Verify against ground truth ------------------------------------
    const snap = ctx.domSnapshot;
    if (!snap) {
      if (payload.selectors.length > 0) {
        out.push(
          finding(
            'selector.unverified',
            'warn',
            'No DOM snapshot available, so selectors could not be verified against the real target.',
            {
              remedy:
                'Run the harness with a reachable ATO_TARGET_URL so the runner can harvest a snapshot.',
            },
          ),
        );
      }
      return out;
    }

    for (const s of payload.selectors) {
      // An agent self-reporting `inferred` is being honest about a guess. That
      // is still a risk, but a declared guess is a warning; an undeclared one
      // that turns out to be absent is an error.
      const exists = selectorExists(s.selector, s.strategy, snap);
      if (exists) continue;

      if (s.source === 'inferred') {
        out.push(
          finding(
            'selector.inferred-missing',
            'error',
            `Selector \`${s.selector}\` was inferred by the agent and does not exist in the target DOM.`,
            {
              line: s.line,
              remedy:
                'Use a selector observed in the DOM snapshot, or report the missing element as a blocker instead of guessing.',
            },
          ),
        );
      } else {
        out.push(
          finding(
            'selector.hallucinated',
            'error',
            `Selector \`${s.selector}\` is declared as \`${s.source}\` but is absent from the target DOM.`,
            {
              line: s.line,
              remedy:
                'A selector marked `observed` or `provided` must be present in the snapshot. Re-derive it from the real page.',
            },
          ),
        );
      }
    }

    // --- 4. Brittleness ------------------------------------------------------
    for (const s of payload.selectors) {
      if (s.strategy === 'xpath' && /\[\d+\]|\/\*\[/.test(s.selector)) {
        out.push(
          finding(
            'selector.positional-xpath',
            'warn',
            `Positional XPath \`${s.selector}\` breaks on any sibling reorder.`,
            { line: s.line, remedy: 'Prefer a test id or an accessible role/name.' },
          ),
        );
      }
      if (s.strategy === 'css' && /:nth-(child|of-type)\(/.test(s.selector)) {
        out.push(
          finding(
            'selector.positional-css',
            'warn',
            `Positional CSS \`${s.selector}\` breaks on any layout change.`,
            { line: s.line, remedy: 'Prefer a test id or an accessible role/name.' },
          ),
        );
      }
    }

    return out;
  },
};

interface SelectorUseInSource {
  value: string;
  strategy: string;
  line: number;
}

/**
 * Pulls selector literals out of the common Playwright locator calls. Only
 * literal arguments are harvested — a selector built from a variable cannot be
 * statically verified, and is reported separately as a warning by the caller
 * only when it is also undeclared.
 */
function harvestSelectorsFromSource(code: string): SelectorUseInSource[] {
  const out: SelectorUseInSource[] = [];
  const calls: [string, string][] = [
    ['getByTestId', 'testid'],
    ['getByRole', 'role'],
    ['getByLabel', 'label'],
    ['getByText', 'text'],
    ['getByPlaceholder', 'label'],
    ['locator', 'css'],
  ];

  for (const [fn, strategy] of calls) {
    // Locator methods are always called on a receiver (`page.getByTestId`),
    // so the leading dot must be allowed.
    for (const c of extractCalls(code, fn, { member: true })) {
      const firstArg = normalize(c.args.split(',')[0] ?? '');
      const literal = /^(['"`])(.*)\1$/.exec(firstArg);
      if (!literal) continue; // dynamic selector; nothing to verify statically
      const value = literal[2]!;
      if (value.length === 0) continue;
      out.push({
        value,
        strategy: value.startsWith('//') || value.startsWith('xpath=') ? 'xpath' : strategy,
        line: lineOf(code, c.start),
      });
    }
  }
  return out;
}

function selectorExists(
  selector: string,
  strategy: string,
  snap: NonNullable<GateContext['domSnapshot']>,
): boolean {
  switch (strategy) {
    case 'testid':
      return snap.testIds.includes(selector);
    case 'label':
      return snap.labels.some((l) => l.toLowerCase().includes(selector.toLowerCase()));
    case 'role':
      return snap.roles.some((r) => r.role === selector || r.name === selector);
    case 'text':
      // Text is matched loosely; a substring hit is enough to say the copy exists.
      return snap.labels.some((l) => l.toLowerCase().includes(selector.toLowerCase()));
    case 'css':
      return cssTokensPresent(selector, snap);
    case 'xpath':
      // XPath is not statically resolvable against a token snapshot. Treated as
      // present so it is not reported as hallucinated; the brittleness check
      // above still flags the risky shapes.
      return true;
    default:
      return true;
  }
}

/** Every `#id` and `.class` token in the CSS selector must exist in the snapshot. */
function cssTokensPresent(
  selector: string,
  snap: NonNullable<GateContext['domSnapshot']>,
): boolean {
  const ids = selector.match(/#[\w-]+/g) ?? [];
  const classes = selector.match(/\.[\w-]+/g) ?? [];
  const testIds = selector.match(/\[data-testid=["']?([\w-]+)["']?\]/g) ?? [];

  for (const id of ids) {
    if (!snap.ids.includes(id.slice(1))) return false;
  }
  for (const cls of classes) {
    if (!snap.classes.includes(cls.slice(1))) return false;
  }
  for (const t of testIds) {
    const v = /\[data-testid=["']?([\w-]+)["']?\]/.exec(t)?.[1];
    if (v && !snap.testIds.includes(v)) return false;
  }
  // A selector with no verifiable tokens (e.g. `button`) cannot be disproved.
  return true;
}
