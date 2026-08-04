import type { CompletionRequest, CompletionResponse, LlmProvider } from './provider.js';

/**
 * Deterministic offline provider.
 *
 * This exists for three reasons, in order of importance:
 *
 *  1. **The gates need tests, and tests need a stable adversary.** Gate logic
 *     is the part of this repo that must be correct; asserting on it requires
 *     agent output that is byte-identical every run.
 *  2. **The demo has to run with no key and no network**, so anyone evaluating
 *     the repo can see a full cycle in one command.
 *  3. **It makes the repair loop visible.** On its first attempt at the
 *     negative case, this provider deliberately emits the exact test an LLM
 *     under pressure produces: a hallucinated selector, a tautological
 *     assertion, a hard wait, and a swallowed failure. The gates reject it, the
 *     findings are fed back, and the second attempt is clean. That transition
 *     is the whole point of the harness, so it ships as a runnable example
 *     rather than a paragraph in a README.
 *
 * Nothing here calls out. The fixtures are keyed by (agent, slice, attempt).
 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly model = 'mock';

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const content = this.dispatch(req);
    return { content, model: this.model };
  }

  private dispatch(req: CompletionRequest): unknown {
    switch (req.agent) {
      case 'test-case-generator':
        return TEST_PLAN_PAYLOAD;
      case 'automation-dev':
        return this.automation(req.slice ?? '', req.attempt);
      case 'ui-tester':
        return UI_FINDINGS_PAYLOAD;
      case 'defect-detector':
        return DEFECTS_PAYLOAD;
      case 'regression':
        // The regression agent computes its own transitions; the provider is
        // only asked to judge whether the change summary explains them. The
        // mock declines to judge, so transitions stay honestly unexplained
        // rather than carrying a fabricated verdict.
        return { annotations: [] };
      case 'manager':
        return null; // the manager agent renders locally; see manager/index.ts
      default:
        throw new Error(`MockProvider has no fixture for agent \`${req.agent}\``);
    }
  }

  private automation(testCaseId: string, attempt: number): unknown {
    // tc-003 on the first attempt is the deliberate failure case.
    if (testCaseId === 'tc-003' && attempt === 1) return GARBAGE_TC003;
    const fixture = CLEAN_AUTOMATION[testCaseId];
    if (!fixture) throw new Error(`MockProvider has no automation fixture for \`${testCaseId}\``);
    return fixture;
  }
}

// ---------------------------------------------------------------------------
// Test plan
// ---------------------------------------------------------------------------

const TEST_PLAN_PAYLOAD = {
  storyTitle: 'Add an item to the pantry',
  storyDigest: 'a3f1c9d2e7b4805612ac9f3d8e1b04c7',
  cases: [
    {
      id: 'tc-001',
      title: 'Adding a named item with a quantity places it in the pantry list',
      type: 'functional',
      priority: 'p0',
      preconditions: ['The pantry list is empty'],
      steps: [
        'Navigate to the pantry page',
        'Fill the item name field with "Olive Oil"',
        'Fill the quantity field with "2"',
        'Click the add item button',
      ],
      acceptanceCriteria: [
        'The pantry list contains a row reading "Olive Oil"',
        'The pantry list contains exactly one row',
      ],
      storyRef: 'Acceptance criteria, bullet 1',
      assumptions: [],
    },
    {
      id: 'tc-002',
      title: 'An item added with a past expiry date is marked as expired',
      type: 'edge',
      priority: 'p1',
      preconditions: ['The pantry list is empty'],
      steps: [
        'Navigate to the pantry page',
        'Fill the item name field with "Yoghurt"',
        'Fill the quantity field with "1"',
        'Fill the expiry field with a date in the past',
        'Click the add item button',
      ],
      acceptanceCriteria: ['The added row is marked with the expired state'],
      storyRef: 'Acceptance criteria, bullet 3',
      assumptions: [
        {
          field: 'expiry boundary',
          assumed: 'An item expiring today counts as not yet expired',
          reason: 'The story does not state whether the boundary is inclusive',
          confidence: 'medium',
        },
      ],
    },
    {
      id: 'tc-003',
      title: 'Submitting the form with a blank item name is rejected with an error',
      type: 'negative',
      priority: 'p1',
      preconditions: ['The pantry list is empty'],
      steps: [
        'Navigate to the pantry page',
        'Leave the item name field blank',
        'Click the add item button',
      ],
      acceptanceCriteria: [
        'An error message is shown telling the user the name is required',
        'No row is added to the pantry list',
      ],
      storyRef: 'Acceptance criteria, bullet 2',
      assumptions: [],
    },
  ],
};

// ---------------------------------------------------------------------------
// Automation — the deliberate failure, and the clean fixtures
// ---------------------------------------------------------------------------

/**
 * Four separate gate violations in fourteen lines, each one a pattern that
 * shows up in real generated tests:
 *
 *   - `#submit-button` does not exist in the demo target  → selector.hallucinated
 *   - `expect(true).toBe(true)`                            → assertion.tautological
 *   - `waitForTimeout(2000)`                               → determinism.hard-wait
 *   - empty catch around the real assertion                → assertion.swallowed-failure
 *
 * It would run. It would pass. It tests nothing.
 */
const GARBAGE_TC003 = {
  testCaseId: 'tc-003',
  filePath: 'generated/tc-003-blank-name.spec.ts',
  framework: 'playwright',
  declaredAssertions: 2,
  requiresSetup: [],
  assumptions: [],
  selectors: [
    { selector: '#submit-button', strategy: 'css', source: 'observed', line: 6 },
    { selector: 'error-banner', strategy: 'testid', source: 'inferred', line: 11 },
  ],
  source: `import { test, expect } from '@playwright/test';

test('blank name is rejected', async ({ page }) => {
  await page.goto('/');

  await page.locator('#submit-button').click();
  await page.waitForTimeout(2000);

  expect(true).toBe(true);

  try {
    await expect(page.getByTestId('error-banner')).toBeVisible();
  } catch (e) {}
});
`,
};

const CLEAN_AUTOMATION: Record<string, unknown> = {
  'tc-001': {
    testCaseId: 'tc-001',
    filePath: 'generated/tc-001-add-item.spec.ts',
    framework: 'playwright',
    declaredAssertions: 2,
    requiresSetup: ['empty pantry'],
    assumptions: [],
    selectors: [
      { selector: 'item-name', strategy: 'testid', source: 'observed', line: 6 },
      { selector: 'item-qty', strategy: 'testid', source: 'observed', line: 7 },
      { selector: 'add-item', strategy: 'testid', source: 'observed', line: 8 },
      { selector: 'pantry-list', strategy: 'testid', source: 'observed', line: 10 },
      { selector: 'li', strategy: 'css', source: 'observed', line: 10 },
    ],
    source: `import { test, expect } from '@playwright/test';

test('adding a named item places it in the pantry list', async ({ page }) => {
  await page.goto('/');

  await page.getByTestId('item-name').fill('Olive Oil');
  await page.getByTestId('item-qty').fill('2');
  await page.getByTestId('add-item').click();

  const rows = page.getByTestId('pantry-list').locator('li');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Olive Oil');
});
`,
  },

  'tc-002': {
    testCaseId: 'tc-002',
    filePath: 'generated/tc-002-expired-item.spec.ts',
    framework: 'playwright',
    declaredAssertions: 1,
    requiresSetup: ['empty pantry'],
    assumptions: [
      {
        field: 'expiry date',
        assumed: 'A fixed past date (2020-01-01) rather than a relative one',
        reason: 'A relative date computed at runtime would make failures non-reproducible',
        confidence: 'high',
      },
    ],
    selectors: [
      { selector: 'item-name', strategy: 'testid', source: 'observed', line: 6 },
      { selector: 'item-qty', strategy: 'testid', source: 'observed', line: 7 },
      { selector: 'item-expiry', strategy: 'testid', source: 'observed', line: 8 },
      { selector: 'add-item', strategy: 'testid', source: 'observed', line: 9 },
      { selector: 'pantry-list', strategy: 'testid', source: 'observed', line: 11 },
      { selector: 'li', strategy: 'css', source: 'observed', line: 11 },
    ],
    source: `import { test, expect } from '@playwright/test';

test('an item with a past expiry date is marked expired', async ({ page }) => {
  await page.goto('/');

  await page.getByTestId('item-name').fill('Yoghurt');
  await page.getByTestId('item-qty').fill('1');
  await page.getByTestId('item-expiry').fill('2020-01-01');
  await page.getByTestId('add-item').click();

  const row = page.getByTestId('pantry-list').locator('li').first();
  await expect(row).toHaveAttribute('data-expired', 'true');
});
`,
  },

  'tc-003': {
    testCaseId: 'tc-003',
    filePath: 'generated/tc-003-blank-name.spec.ts',
    framework: 'playwright',
    declaredAssertions: 2,
    requiresSetup: ['empty pantry'],
    assumptions: [],
    selectors: [
      { selector: 'add-item', strategy: 'testid', source: 'observed', line: 6 },
      { selector: 'form-error', strategy: 'testid', source: 'observed', line: 8 },
      { selector: 'pantry-list', strategy: 'testid', source: 'observed', line: 11 },
      { selector: 'li', strategy: 'css', source: 'observed', line: 11 },
    ],
    source: `import { test, expect } from '@playwright/test';

test('submitting a blank item name is rejected', async ({ page }) => {
  await page.goto('/');

  await page.getByTestId('add-item').click();

  await expect(page.getByTestId('form-error')).toContainText('Name is required');

  const rows = page.getByTestId('pantry-list').locator('li');
  await expect(rows).toHaveCount(0);
});
`,
  },
};

// ---------------------------------------------------------------------------
// Downstream agents
// ---------------------------------------------------------------------------

const UI_FINDINGS_PAYLOAD = {
  targetUrl: 'http://localhost:4173',
  findings: [
    {
      id: 'ui-001',
      testCaseId: 'tc-003',
      category: 'accessibility',
      severity: 'warn',
      summary: 'Validation error is not announced to screen readers',
      observed:
        'The error text appears visually but the container has no role or aria-live attribute.',
      expected:
        'The error container should use role="alert" so assistive technology announces it on appearance.',
      element: '[data-testid="form-error"]',
      viewport: 'desktop',
      evidence: { wcagRef: '4.1.3' },
    },
    {
      id: 'ui-002',
      testCaseId: null,
      category: 'responsiveness',
      severity: 'info',
      summary: 'Add-item form controls stack awkwardly below 360px',
      observed: 'At 320px the quantity field wraps under the label and loses its alignment.',
      expected: 'Form controls should remain aligned down to the 320px baseline.',
      element: '[data-testid="add-item-form"]',
      viewport: 'mobile',
      evidence: {},
    },
  ],
};

const DEFECTS_PAYLOAD = {
  defects: [
    {
      id: 'def-001',
      title: 'Blank item name is accepted and adds an unnamed row to the pantry',
      classification: 'product-bug',
      priority: 'p1',
      traceTo: { testCaseIds: ['tc-003'], artifactIds: ['art-run-results'] },
      reproductionSteps: [
        'Navigate to the pantry page',
        'Leave the item name field blank',
        'Click the add item button',
        'Observe that a row with an empty name is appended to the list',
      ],
      suspectedRootCauseArea: 'client-side form validation in the add-item handler',
      occurrences: 1,
      confidence: 'high',
    },
  ],
  dismissed: [],
};
