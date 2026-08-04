/**
 * The model-agnostic seam.
 *
 * Everything above this interface — contracts, gates, orchestration — is
 * provider-independent. Swapping models is a one-file change, and the gates
 * are what let you do that safely: a weaker model does not quietly degrade the
 * report, it just fails more gates and quarantines more slices, which is
 * visible in the summary.
 */

export interface CompletionRequest {
  /** Which agent is asking. Used by the mock provider and for logging. */
  agent: string;
  system: string;
  user: string;
  /**
   * JSON Schema the response must satisfy. Providers that support structured
   * output enforce it; those that do not fall back to prompt instruction. The
   * schema gate is the backstop either way — provider-side enforcement is an
   * optimisation, never the guarantee.
   */
  schema?: Record<string, unknown>;
  /** Correlation key so the mock provider can be deterministic per slice. */
  slice?: string;
  attempt: number;
  maxTokens?: number;
}

export interface CompletionResponse {
  /** Parsed JSON when a schema was requested, raw text otherwise. */
  content: unknown;
  model: string;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
