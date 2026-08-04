import { describe, expect, it } from 'vitest';
import { selectorGate } from '../src/validation/gates/selector.gate.js';
import { parseHtml } from '../src/runner/dom.js';
import type { GateContext } from '../src/validation/gate.js';

/**
 * The hallucinated-selector case is the one that costs the most human time
 * when it escapes: the spec times out, and a timeout is indistinguishable from
 * a missing feature until someone opens the page and checks.
 */

const HTML = `
<form data-testid="add-item-form">
  <label for="name">Item</label>
  <input data-testid="item-name" id="name" class="field" type="text" />
  <button data-testid="add-item" id="add-item">Add</button>
</form>
<ul data-testid="pantry-list" id="pantry-list"></ul>
`;

const ctx: GateContext = {
  runId: 'run-test',
  accepted: new Map(),
  domSnapshot: parseHtml(HTML, 'http://localhost:4173'),
};

function manifest(source: string, selectors: unknown[]) {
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
      selectors,
      declaredAssertions: 1,
      assumptions: [],
      requiresSetup: [],
    },
  };
}

const codes = (source: string, selectors: unknown[], c: GateContext = ctx) =>
  selectorGate.run(manifest(source, selectors), c).map((f) => f.code);

describe('selector gate', () => {
  it('accepts selectors that exist in the harvested DOM', () => {
    expect(
      codes(
        `await page.getByTestId('item-name').fill('Olive Oil');
await page.getByTestId('add-item').click();`,
        [
          { selector: 'item-name', strategy: 'testid', source: 'observed', line: 1 },
          { selector: 'add-item', strategy: 'testid', source: 'observed', line: 2 },
        ],
      ),
    ).toEqual([]);
  });

  it('rejects a selector claimed as observed that is absent from the DOM', () => {
    expect(
      codes(`await page.getByTestId('save-button').click();`, [
        { selector: 'save-button', strategy: 'testid', source: 'observed', line: 1 },
      ]),
    ).toContain('selector.hallucinated');
  });

  it('rejects an inferred selector that turns out not to exist', () => {
    expect(
      codes(`await page.getByTestId('error-banner').isVisible();`, [
        { selector: 'error-banner', strategy: 'testid', source: 'inferred', line: 1 },
      ]),
    ).toContain('selector.inferred-missing');
  });

  it('rejects a selector used in code but hidden from the manifest', () => {
    // This is the bypass the two-way check exists to close: undeclared
    // selectors would otherwise never be compared against the DOM at all.
    expect(codes(`await page.getByTestId('sneaky-element').click();`, [])).toContain(
      'selector.undeclared',
    );
  });

  it('rejects a CSS selector whose id is not in the DOM', () => {
    expect(
      codes(`await page.locator('#submit-button').click();`, [
        { selector: '#submit-button', strategy: 'css', source: 'observed', line: 1 },
      ]),
    ).toContain('selector.hallucinated');
  });

  it('warns about a manifest padded with selectors the code never uses', () => {
    expect(
      codes(`await page.getByTestId('item-name').fill('x');`, [
        { selector: 'item-name', strategy: 'testid', source: 'observed', line: 1 },
        { selector: 'add-item', strategy: 'testid', source: 'observed', line: 9 },
      ]),
    ).toContain('selector.declared-unused');
  });

  it('warns rather than passing silently when no DOM snapshot is available', () => {
    const noDom: GateContext = { runId: 'run-test', accepted: new Map() };
    expect(
      codes(
        `await page.getByTestId('item-name').fill('x');`,
        [{ selector: 'item-name', strategy: 'testid', source: 'observed', line: 1 }],
        noDom,
      ),
    ).toContain('selector.unverified');
  });

  it('flags positional selectors as brittle', () => {
    expect(
      codes(`await page.locator('ul li:nth-child(3)').click();`, [
        { selector: 'ul li:nth-child(3)', strategy: 'css', source: 'observed', line: 1 },
      ]),
    ).toContain('selector.positional-css');
  });
});

describe('dom harvest', () => {
  it('extracts the identifiers a selector can be checked against', () => {
    const snap = parseHtml(HTML, 'http://localhost:4173');
    expect(snap.testIds).toContain('item-name');
    expect(snap.testIds).toContain('pantry-list');
    expect(snap.ids).toContain('add-item');
    expect(snap.classes).toContain('field');
    expect(snap.labels).toContain('Item');
  });
});
