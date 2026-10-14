// FR-92: every AI provider sits behind this interface (Anthropic, a second review provider, mock).

export type Effort = "low" | "medium" | "high";

export type AiRequest = {
  model: string;
  effort: Effort;
  maxOutputTokens: number;
  system: string;
  user: string;
  /** How many times this item has been queued (1 = first run, 2+ = manual Retry). Mock uses it. */
  run: number;
  /** BullMQ attempt number for this run, from 1. */
  attempt: number;
};

export type AiResult = {
  text: string;
  model: string; // the model that actually served it (may differ after a refusal fallback)
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  truncated: boolean; // stopped at max_output_tokens
};

export interface AiProvider {
  readonly name: string;
  stream(req: AiRequest, onText: (text: string) => void, signal: AbortSignal): Promise<AiResult>;
}

/**
 * A failed call, already classified. `retryable` drives the BullMQ retry decision;
 * `message` is safe to show the expert (never contains keys or prompts).
 */
export class AiCallError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable: boolean,
    public partial?: Partial<AiResult>,
  ) {
    super(message);
    this.name = "AiCallError";
  }
}
