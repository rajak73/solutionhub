import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config";
import { AiCallError, type AiProvider, type AiRequest, type AiResult } from "./types";

// Models that accept the server-side refusal fallback (`fallbacks: "default"`).
const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

let client: Anthropic | null = null;
function getClient() {
  if (!client) {
    if (!config.ai.anthropicKey) {
      throw new AiCallError("not_configured", "The AI service isn't configured (no API key). Contact an admin.", false);
    }
    // Retries belong to the job queue (NFR-14), so the SDK must not retry on its own.
    client = new Anthropic({ apiKey: config.ai.anthropicKey, maxRetries: 0, timeout: config.ai.jobTimeoutMs });
  }
  return client;
}

/** Maps SDK errors to a readable message and a retry decision. Never includes keys or prompts. */
export function classifyAnthropicError(err: unknown): AiCallError {
  if (err instanceof AiCallError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new AiCallError("aborted", "The request was stopped.", false);
  if (err instanceof Anthropic.RateLimitError) {
    return new AiCallError("rate_limited", "The AI service is busy right now (rate limited).", true);
  }
  if (err instanceof Anthropic.InternalServerError) {
    return new AiCallError("server_error", `The AI service had a temporary error (${err.status}).`, true);
  }
  // APIConnectionError (incl. timeouts) is a subclass of APIError in the TS SDK: check it first.
  if (err instanceof Anthropic.APIConnectionError) {
    return new AiCallError("connection_error", "Couldn't reach the AI service.", true);
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiCallError("auth_error", "The AI service credentials were refused. Contact an admin.", false);
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new AiCallError("model_not_found", "The configured model isn't available. Contact an admin to fix the template.", false);
  }
  if (err instanceof Anthropic.APIError) {
    const retryable = err.status === 408 || err.status === 409;
    return new AiCallError(`http_${err.status ?? "error"}`, `The AI service rejected the request (${err.status ?? "error"}).`, retryable);
  }
  return new AiCallError("unknown_error", "Something went wrong while calling the AI service.", true);
}

export const anthropicProvider: AiProvider = {
  name: "anthropic",
  async stream(req: AiRequest, onText, signal): Promise<AiResult> {
    const useFallback = config.ai.refusalFallback && FALLBACK_MODELS.has(req.model);
    try {
      // Adaptive thinking is the default on current models (omitting `thinking`); effort sets depth.
      const stream = getClient().beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxOutputTokens,
          system: req.system,
          messages: [{ role: "user", content: req.user }],
          output_config: { effort: req.effort },
          ...(useFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        },
        { signal },
      );
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") onText(event.delta.text);
      }
      const message = await stream.finalMessage();
      const usage = {
        inputTokens: message.usage.input_tokens ?? 0,
        cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
        cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
        outputTokens: message.usage.output_tokens ?? 0,
      };
      if (message.stop_reason === "refusal") {
        throw new AiCallError("refusal", "The model declined to answer this request.", false, { ...usage, model: message.model });
      }
      const text = message.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return { text, model: message.model, ...usage, truncated: message.stop_reason === "max_tokens" };
    } catch (err) {
      throw classifyAnthropicError(err);
    }
  },
};
