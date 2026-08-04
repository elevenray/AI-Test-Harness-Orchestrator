import { AnthropicProvider } from './anthropic.js';
import { MockProvider } from './mock.js';
import type { LlmProvider } from './provider.js';

export * from './provider.js';
export { MockProvider } from './mock.js';
export { AnthropicProvider } from './anthropic.js';

/**
 * Provider selection. `mock` is the default so that a fresh clone runs a full
 * cycle without a key — an evaluation path that requires billing setup is an
 * evaluation path nobody takes.
 */
export function createProvider(
  name = process.env.ATO_PROVIDER ?? 'mock',
  env: NodeJS.ProcessEnv = process.env,
): LlmProvider {
  switch (name) {
    case 'mock':
      return new MockProvider();
    case 'anthropic':
      return new AnthropicProvider(env.ANTHROPIC_API_KEY ?? '', env.ATO_MODEL ?? 'claude-sonnet-5');
    default:
      throw new Error(`Unknown provider \`${name}\`. Expected one of: mock, anthropic.`);
  }
}
