import { ProviderError, type CompletionRequest, type CompletionResponse, type LlmProvider } from './provider.js';

/**
 * Anthropic adapter.
 *
 * Deliberately implemented against the HTTP API with `fetch` rather than the
 * SDK, so the repo installs and runs with zero required dependencies and the
 * demo path never needs a key. Swap in `@anthropic-ai/sdk` if you want
 * streaming or richer tool use — the `LlmProvider` interface is the only
 * contract this file has to satisfy.
 *
 * Structured output is requested via a single-tool forced call, which is the
 * reliable way to get schema-conforming JSON. The schema gate still validates
 * the result: provider-side enforcement covers shape, not semantics, and every
 * interesting failure in this pipeline is semantic.
 */

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model = 'claude-sonnet-5') {
    if (!apiKey) {
      throw new ProviderError(
        'ANTHROPIC_API_KEY is not set. Run with ATO_PROVIDER=mock for the offline demo.',
        'anthropic',
        false,
      );
    }
    this.apiKey = apiKey;
    this.model = model;
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: req.maxTokens ?? 8192,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
    };

    if (req.schema) {
      body.tools = [
        {
          name: 'emit_artifact',
          description: 'Emit the artifact conforming to the handoff contract.',
          input_schema: req.schema,
        },
      ];
      body.tool_choice = { type: 'tool', name: 'emit_artifact' };
    }

    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // 429 and 5xx are worth another attempt; 4xx means the request is wrong.
      const retryable = res.status === 429 || res.status >= 500;
      throw new ProviderError(
        `Anthropic API ${res.status}: ${text.slice(0, 400)}`,
        'anthropic',
        retryable,
      );
    }

    const json = (await res.json()) as {
      content: { type: string; text?: string; input?: unknown }[];
    };

    if (req.schema) {
      const toolUse = json.content.find((b) => b.type === 'tool_use');
      if (!toolUse) {
        throw new ProviderError('Model did not return the forced tool call.', 'anthropic', true);
      }
      return { content: toolUse.input, model: this.model };
    }

    const text = json.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    return { content: text, model: this.model };
  }
}
