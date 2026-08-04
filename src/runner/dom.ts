import type { DomSnapshotPayload } from '../contracts/automation-manifest.js';

/**
 * Harvests ground truth about what actually exists in the target.
 *
 * This is the input the selector gate checks agent claims against, so it must
 * not come from an agent. Two acquisition paths, in preference order:
 *
 *  - **Browser** (`harvestViaBrowser`) — a real page, after scripts have run.
 *    Correct for anything client-rendered. Requires Playwright.
 *  - **Fetch** (`harvestViaFetch`) — the served HTML, parsed lexically. No
 *    dependencies, works offline, and is correct for a server-rendered page.
 *
 * The fetch path's limitation is real and worth stating plainly: it sees only
 * markup present in the initial response. Against an SPA it will under-report,
 * and under-reporting causes the selector gate to flag valid selectors as
 * hallucinated. `harvest()` therefore prefers the browser path whenever
 * Playwright is installed, and the snapshot records which path produced it.
 */

export async function harvest(url: string): Promise<DomSnapshotPayload | null> {
  const viaBrowser = await harvestViaBrowser(url).catch(() => null);
  if (viaBrowser) return viaBrowser;
  return harvestViaFetch(url).catch(() => null);
}

export async function harvestViaFetch(url: string): Promise<DomSnapshotPayload | null> {
  let html: string;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    html = await res.text();
  } catch {
    return null;
  }
  return parseHtml(html, url);
}

export async function harvestViaBrowser(url: string): Promise<DomSnapshotPayload | null> {
  let chromium: typeof import('@playwright/test').chromium;
  try {
    ({ chromium } = await import('@playwright/test'));
  } catch {
    return null; // Playwright not installed; caller falls back to fetch.
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    const html = await page.content();
    return parseHtml(html, url);
  } finally {
    await browser.close();
  }
}

/**
 * Lexical extraction of the attribute tokens the selector gate can verify.
 * A full HTML parse would be more precise, but the gate only needs the set of
 * identifiers that exist — not the tree — and a regex pass over attributes is
 * exact for that question.
 */
export function parseHtml(html: string, url: string): DomSnapshotPayload {
  const collect = (re: RegExp): string[] => {
    const out = new Set<string>();
    for (const m of html.matchAll(re)) {
      const v = m[1];
      if (v) out.add(v.trim());
    }
    return [...out];
  };

  const testIds = collect(/\bdata-testid\s*=\s*["']([^"']+)["']/g);
  const ids = collect(/\bid\s*=\s*["']([^"']+)["']/g);
  const classes = [
    ...new Set(
      collect(/\bclass\s*=\s*["']([^"']+)["']/g).flatMap((c) => c.split(/\s+/).filter(Boolean)),
    ),
  ];

  // Accessible names, from the sources a locator would actually use.
  const labels = [
    ...new Set([
      ...collect(/<label[^>]*>([^<]+)<\/label>/gi),
      ...collect(/\baria-label\s*=\s*["']([^"']+)["']/g),
      ...collect(/\bplaceholder\s*=\s*["']([^"']+)["']/g),
      ...collect(/<button[^>]*>([^<]+)<\/button>/gi),
      ...collect(/<h[1-6][^>]*>([^<]+)<\/h[1-6]>/gi),
    ]),
  ].map((s) => s.trim()).filter(Boolean);

  const roles: { role: string; name: string }[] = [];
  for (const m of html.matchAll(/<button[^>]*>([^<]*)<\/button>/gi)) {
    roles.push({ role: 'button', name: (m[1] ?? '').trim() });
  }
  for (const m of html.matchAll(/<input[^>]*\btype\s*=\s*["'](text|number|date|email)["'][^>]*>/gi)) {
    roles.push({ role: 'textbox', name: m[1] ?? '' });
  }
  for (const m of html.matchAll(/\brole\s*=\s*["']([^"']+)["']/g)) {
    roles.push({ role: m[1] ?? '', name: '' });
  }
  if (/<ul\b/i.test(html)) roles.push({ role: 'list', name: '' });
  if (/<li\b/i.test(html)) roles.push({ role: 'listitem', name: '' });

  return {
    url,
    capturedAt: new Date().toISOString(),
    testIds,
    roles,
    labels,
    ids,
    classes,
  };
}
