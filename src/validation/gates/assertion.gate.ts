import { AutomationManifest } from '../../contracts/automation-manifest.js';
import { finding, type Gate, type GateFinding } from '../gate.js';
import { blank, extractCalls, lineOf, normalize } from '../source-scan.js';

/**
 * The garbage-test gate.
 *
 * An LLM asked to write a test will, under pressure, produce something that
 * runs green without testing anything. That output is worse than no test: it
 * consumes a slot in the suite, reports a pass, and buys false confidence that
 * survives until the feature breaks in production.
 *
 * Every check here corresponds to a specific way a generated spec can be green
 * and worthless. Ordered roughly by how often each one actually shows up.
 */

/** Matchers that assert essentially nothing about the product. */
const VACUOUS_MATCHERS = new Set(['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'not.toBeNull']);

/** Literal subjects — `expect(true)`, `expect(1)`, `expect('x')`. */
const LITERAL_RE = /^(true|false|null|undefined|-?\d+(\.\d+)?|'.*'|".*"|`.*`)$/;

export const assertionGate: Gate = {
  name: 'assertion',
  appliesTo: ['automation_manifest'],
  guards: ['automation-dev'],
  description:
    'Rejects generated specs that would report a pass without meaningfully testing the product.',

  run(artifact, ctx): GateFinding[] {
    const parsed = AutomationManifest.safeParse(artifact);
    if (!parsed.success) return []; // schema gate owns this failure
    const { payload } = parsed.data;

    const out: GateFinding[] = [];
    const src = blank(payload.source);
    const { code } = src;

    // --- 1. Disabled tests smuggled in ------------------------------------
    // An agent that cannot make a test pass sometimes makes it not run.
    for (const marker of ['test.skip', 'test.fixme', 'test.only', 'describe.skip']) {
      const idx = code.indexOf(marker);
      if (idx !== -1) {
        out.push(
          finding(
            `assertion.${marker.includes('only') ? 'focused' : 'disabled'}`,
            'error',
            `Spec contains \`${marker}\`, so it will not run as part of the suite.`,
            {
              line: lineOf(code, idx),
              remedy:
                marker.includes('only')
                  ? 'Remove `.only` — it silently drops every other test in the file.'
                  : 'Remove the skip and make the test actually pass, or report the blocker as an assumption.',
            },
          ),
        );
      }
    }

    // --- 2. Assertion inventory -------------------------------------------
    const expects = extractCalls(code, 'expect');
    const assertCount = expects.length;

    if (assertCount === 0) {
      out.push(
        finding('assertion.none', 'error', 'Spec contains no assertions; it can only fail on a thrown error.', {
          remedy:
            'Add at least one assertion per acceptance criterion on the source test case.',
        }),
      );
    }

    // The agent's self-report must match reality. When it doesn't, the agent's
    // account of its own work is unreliable and everything else it declared
    // (selectors, assumptions) becomes suspect too.
    if (payload.declaredAssertions !== assertCount) {
      out.push(
        finding(
          'assertion.miscounted',
          'error',
          `Manifest declares ${payload.declaredAssertions} assertions but the source contains ${assertCount}.`,
          {
            path: ['payload', 'declaredAssertions'],
            remedy: 'Re-emit the manifest with a count that matches the code.',
          },
        ),
      );
    }

    // --- 3. Under-assertion vs. acceptance criteria ------------------------
    const testCase = ctx.testPlan?.cases.find((c) => c.id === payload.testCaseId);
    if (testCase && assertCount > 0 && assertCount < testCase.acceptanceCriteria.length) {
      out.push(
        finding(
          'assertion.under-covered',
          'warn',
          `Test case has ${testCase.acceptanceCriteria.length} acceptance criteria but the spec asserts ${assertCount} time(s).`,
          {
            remedy: 'Cover each acceptance criterion with its own assertion, or split the case.',
          },
        ),
      );
    }

    // --- 4. Tautologies and vacuous matchers -------------------------------
    for (const e of expects) {
      const subject = normalize(e.args);
      const line = lineOf(code, e.start);
      const matcherMatch = /\.\s*(not\s*\.\s*)?([A-Za-z]+)\s*\(/.exec(e.tail);
      const matcher = matcherMatch?.[2] ?? '';
      const matcherArg = normalize(e.tail.slice(e.tail.indexOf('(') + 1, e.tail.lastIndexOf(')')));

      const subjectIsLiteral = LITERAL_RE.test(subject);

      // expect(true).toBe(true) / expect(1).toBe(1) / expect('a').toEqual('a')
      if (subjectIsLiteral && (matcher === 'toBe' || matcher === 'toEqual')) {
        out.push(
          finding(
            'assertion.tautological',
            'error',
            `Assertion compares literal to literal: \`expect(${subject})${e.tail.trim()}\` — always true regardless of the product.`,
            { line, remedy: 'Assert against a value read from the page, not a constant.' },
          ),
        );
        continue;
      }

      // expect(x).toBe(x) — subject and expected are the same expression.
      if (!subjectIsLiteral && subject.length > 0 && subject === matcherArg) {
        out.push(
          finding('assertion.self-comparison', 'error', `Assertion compares \`${subject}\` to itself.`, {
            line,
            remedy: 'Compare the observed value to the expected value from the acceptance criteria.',
          }),
        );
        continue;
      }

      // expect(true).toBeTruthy() and friends.
      if (subjectIsLiteral && VACUOUS_MATCHERS.has(matcher)) {
        out.push(
          finding(
            'assertion.vacuous',
            'error',
            `\`expect(${subject}).${matcher}()\` asserts a constant and can never fail.`,
            { line, remedy: 'Assert on a locator or a value derived from the application.' },
          ),
        );
        continue;
      }

      // expect(page).toBeDefined() — technically dynamic, practically empty.
      if (VACUOUS_MATCHERS.has(matcher) && /^(page|context|browser)$/.test(subject)) {
        out.push(
          finding(
            'assertion.vacuous',
            'error',
            `\`expect(${subject}).${matcher}()\` asserts the test fixture exists, not that the feature works.`,
            { line, remedy: 'Assert on application state, not on Playwright fixtures.' },
          ),
        );
      }
    }

    // --- 5. Assertions that may never execute ------------------------------
    // A spec whose only assertions sit inside an `if` can complete green with
    // zero assertions actually run. The runner reports `executedAssertions`,
    // but catching it statically means it never reaches the runner at all.
    if (assertCount > 0) {
      if (expects.every((e) => isInsideConditional(code, e.start))) {
        out.push(
          finding(
            'assertion.conditional-only',
            'error',
            'Every assertion is inside a conditional; the test can finish green having asserted nothing.',
            {
              line: lineOf(code, expects[0]!.start),
              remedy: 'Assert unconditionally, or assert on the branch condition itself.',
            },
          ),
        );
      } else if (expects.every((e) => isInsideLoop(code, e.start))) {
        // The empty-collection trap: iterate the rows, assert on each, and a
        // page that rendered zero rows passes without checking anything.
        out.push(
          finding(
            'assertion.loop-only',
            'warn',
            'Every assertion is inside a loop; if the collection is empty the test passes having asserted nothing.',
            {
              line: lineOf(code, expects[0]!.start),
              remedy: 'Assert the expected count before iterating.',
            },
          ),
        );
      }
    }

    // --- 6. Swallowed failures ---------------------------------------------
    // try/catch around the assertion turns a real failure into a pass.
    for (const c of findCatchBlocks(code)) {
      const body = normalize(c.body);
      const rethrows = /\bthrow\b/.test(body);
      const asserts = /\bexpect\s*\(/.test(body);
      const fails = /\btest\s*\.\s*fail\b/.test(body);
      if (!rethrows && !asserts && !fails) {
        out.push(
          finding(
            'assertion.swallowed-failure',
            'error',
            body.length === 0
              ? 'Empty catch block swallows any failure inside the try.'
              : 'Catch block neither rethrows nor asserts, so failures inside the try are discarded.',
            {
              line: lineOf(code, c.start),
              remedy: 'Remove the try/catch, or rethrow after capturing diagnostics.',
            },
          ),
        );
      }
    }

    // --- 7. Soft assertions that are never enforced ------------------------
    // `expect.soft` records a failure but does not stop the test. Without a
    // final `expect(test.info().errors)` check the run still reports green.
    if (/expect\s*\.\s*soft\s*\(/.test(code) && !/test\s*\.\s*info\s*\(\s*\)\s*\.\s*errors/.test(code)) {
      out.push(
        finding(
          'assertion.unenforced-soft',
          'warn',
          'Spec uses `expect.soft` without ever checking `test.info().errors`; soft failures may not surface.',
          { remedy: 'Prefer a hard assertion, or assert on `test.info().errors` before the test ends.' },
        ),
      );
    }

    // --- 8. Assertions that exist only in comments -------------------------
    // The tell-tale of an agent that wrote the test, could not make it pass,
    // and commented the assertion out rather than reporting the blocker.
    for (const c of src.comments) {
      if (/\bexpect\s*\(/.test(c.text)) {
        out.push(
          finding('assertion.commented-out', 'warn', 'An assertion appears commented out.', {
            line: c.line,
            remedy:
              'Restore the assertion, or drop it and record why in the manifest `assumptions`.',
          }),
        );
      }
    }

    // --- 9. Empty test body -------------------------------------------------
    for (const t of extractCalls(code, 'test')) {
      const bodyStart = code.indexOf('{', t.start);
      if (bodyStart === -1) continue;
      const body = balancedBlock(code, bodyStart);
      if (normalize(body).replace(/[{}]/g, '').length === 0) {
        out.push(
          finding('assertion.empty-body', 'error', 'Test body is empty.', {
            line: lineOf(code, t.start),
            remedy: 'Implement the test or remove it from the manifest.',
          }),
        );
      }
    }

    return out;
  },
};

/**
 * Classifies the enclosing blocks of `index`.
 *
 * Walks outward through every block that contains the offset and identifies
 * what introduced it. A regex over the preceding characters is not enough:
 * `if (await banner.isVisible())` contains parentheses inside its condition, so
 * the head has to be matched by balancing rather than by pattern.
 */
function enclosingBlockKinds(code: string, index: number): Set<string> {
  const kinds = new Set<string>();
  let depth = 0;

  for (let i = index; i >= 0; i--) {
    const ch = code[i];
    if (ch === '}') {
      depth++;
    } else if (ch === '{') {
      if (depth > 0) {
        depth--;
        continue;
      }
      kinds.add(blockIntroducer(code, i));
    }
  }
  return kinds;
}

/** What keyword introduced the block whose `{` is at `braceIndex`. */
function blockIntroducer(code: string, braceIndex: number): string {
  let i = braceIndex - 1;
  while (i >= 0 && /\s/.test(code[i]!)) i--;

  // `else {` has no condition.
  if (code.slice(Math.max(0, i - 3), i + 1).match(/\belse$/)) return 'else';

  // Otherwise expect a `)` closing the head, and balance back to its `(`.
  if (code[i] !== ')') return 'other';
  let depth = 0;
  for (; i >= 0; i--) {
    if (code[i] === ')') depth++;
    else if (code[i] === '(') {
      depth--;
      if (depth === 0) break;
    }
  }
  i--;
  while (i >= 0 && /\s/.test(code[i]!)) i--;

  const word = /([A-Za-z_$][\w$]*)$/.exec(code.slice(0, i + 1))?.[1];
  switch (word) {
    case 'if':
      return 'if';
    case 'for':
    case 'while':
      return 'loop';
    default:
      return 'other';
  }
}

function isInsideConditional(code: string, index: number): boolean {
  const kinds = enclosingBlockKinds(code, index);
  return kinds.has('if') || kinds.has('else');
}

function isInsideLoop(code: string, index: number): boolean {
  return enclosingBlockKinds(code, index).has('loop');
}

function findCatchBlocks(code: string): { start: number; body: string }[] {
  const out: { start: number; body: string }[] = [];
  const re = /\bcatch\b\s*(\([^)]*\))?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const braceAt = code.indexOf('{', m.index);
    const body = balancedBlock(code, braceAt);
    out.push({ start: m.index, body: body.slice(1, -1) });
    re.lastIndex = braceAt + body.length;
  }
  return out;
}

/** Returns the `{...}` block starting at `open`, braces included. */
function balancedBlock(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') {
      depth--;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  return code.slice(open);
}
