import { describe, expect, it } from 'vitest';
import { assertionGate } from '../src/validation/gates/assertion.gate.js';
import type { GateContext } from '../src/validation/gate.js';

/**
 * The gates are the part of this repo that has to be right, so they are the
 * part with tests. Each case below is a real shape of generated test — the
 * ones that look fine in review and report a pass while checking nothing.
 */

const ctx: GateContext = { runId: 'run-test', accepted: new Map() };

function manifest(source: string, overrides: Record<string, unknown> = {}) {
  const declared =
    (overrides.declaredAssertions as number | undefined) ??
    (source.match(/(?<![\w$.])expect\s*\(/g) ?? []).length;

  return {
    kind: 'automation_manifest',
    schemaVersion: 1,
    artifactId: 'art-test',
    provenance: {
      runId: 'run-test',
      agent: 'automation-dev',
      attempt: 1,
      derivedFrom: [],
      model: 'mock',
      producedAt: '2026-01-01T00:00:00.000Z',
    },
    payload: {
      testCaseId: 'tc-001',
      filePath: 'generated/tc-001.spec.ts',
      framework: 'playwright',
      source,
      selectors: [],
      declaredAssertions: declared,
      assumptions: [],
      requiresSetup: [],
      ...overrides,
    },
  };
}

const codes = (source: string, overrides?: Record<string, unknown>) =>
  assertionGate.run(manifest(source, overrides), ctx).map((f) => f.code);

describe('assertion gate', () => {
  it('accepts a spec that asserts on real application state', () => {
    const findings = assertionGate.run(
      manifest(`import { test, expect } from '@playwright/test';

test('adds an item', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('item-name').fill('Olive Oil');
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('pantry-list')).toContainText('Olive Oil');
});
`),
      ctx,
    );
    expect(findings).toEqual([]);
  });

  it('rejects a spec with no assertions at all', () => {
    expect(
      codes(`test('does things', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('add-item').click();
});
`),
    ).toContain('assertion.none');
  });

  it('rejects expect(true).toBe(true)', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  expect(true).toBe(true);
});
`),
    ).toContain('assertion.tautological');
  });

  it('rejects an assertion comparing a value to itself', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  const title = await page.title();
  expect(title).toBe(title);
});
`),
    ).toContain('assertion.self-comparison');
  });

  it('rejects asserting that the page fixture exists', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  expect(page).toBeDefined();
});
`),
    ).toContain('assertion.vacuous');
  });

  it('rejects a try/catch that swallows the assertion', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  try {
    await expect(page.getByTestId('error')).toBeVisible();
  } catch (e) {}
});
`),
    ).toContain('assertion.swallowed-failure');
  });

  it('rejects a spec whose only assertion is inside a conditional', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  const banner = page.getByTestId('banner');
  if (await banner.isVisible()) {
    await expect(banner).toContainText('hello');
  }
});
`),
    ).toContain('assertion.conditional-only');
  });

  it('accepts a conditional assertion when another one is unconditional', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('pantry-list')).toBeVisible();
  if (await page.getByTestId('banner').isVisible()) {
    await expect(page.getByTestId('banner')).toContainText('hello');
  }
});
`),
    ).not.toContain('assertion.conditional-only');
  });

  it('rejects a skipped test', () => {
    expect(
      codes(`test.skip('t', async ({ page }) => {
  await expect(page.getByTestId('x')).toBeVisible();
});
`),
    ).toContain('assertion.disabled');
  });

  it('rejects .only, which silently drops every other test in the file', () => {
    expect(
      codes(`test.only('t', async ({ page }) => {
  await expect(page.getByTestId('x')).toBeVisible();
});
`),
    ).toContain('assertion.focused');
  });

  it('catches a manifest that miscounts its own assertions', () => {
    expect(
      codes(
        `test('t', async ({ page }) => {
  await expect(page.getByTestId('x')).toBeVisible();
});
`,
        { declaredAssertions: 5 },
      ),
    ).toContain('assertion.miscounted');
  });

  it('does not count an assertion that only appears in a comment', () => {
    const found = codes(`test('t', async ({ page }) => {
  await page.goto('/');
  // await expect(page.getByTestId('x')).toBeVisible();
});
`);
    expect(found).toContain('assertion.none');
    expect(found).toContain('assertion.commented-out');
  });

  it('does not count the word expect( inside a string literal', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await page.goto('/');
  console.log('we expect(this) to be ignored');
});
`),
    ).toContain('assertion.none');
  });

  it('flags soft assertions that are never enforced', () => {
    expect(
      codes(`test('t', async ({ page }) => {
  await expect.soft(page.getByTestId('x')).toBeVisible();
});
`),
    ).toContain('assertion.unenforced-soft');
  });

  it('warns when there are fewer assertions than acceptance criteria', () => {
    const withPlan: GateContext = {
      runId: 'run-test',
      accepted: new Map(),
      testPlan: { cases: [{ id: 'tc-001', acceptanceCriteria: ['a', 'b', 'c'] }] },
    };
    const findings = assertionGate.run(
      manifest(`test('t', async ({ page }) => {
  await expect(page.getByTestId('x')).toBeVisible();
});
`),
      withPlan,
    );
    expect(findings.map((f) => f.code)).toContain('assertion.under-covered');
  });
});
