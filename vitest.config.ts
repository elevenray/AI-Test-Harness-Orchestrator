import { defineConfig } from 'vitest/config';

/**
 * Scoped to `tests/` deliberately.
 *
 * A cycle writes generated Playwright specs into `artifacts/`, and vitest's
 * default glob happily collects them — they match `*.spec.ts`. It then fails to
 * run them, because they are Playwright tests, not vitest ones. The result is a
 * red `npm test` that has nothing to do with the harness and only appears after
 * someone has run a cycle.
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules', 'dist', 'artifacts', 'demo-target'],
  },
});
