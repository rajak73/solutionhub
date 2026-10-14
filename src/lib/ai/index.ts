import { config } from "../config";
import { anthropicProvider } from "./anthropic";
import { mockProvider } from "./mock";
import { AiCallError, type AiProvider } from "./types";

export * from "./types";
export { estimateCostUsd, priceFor, toBudgetCurrency } from "./pricing";

/**
 * FR-92 provider registry. Generation always uses Anthropic. Review uses REVIEW_PROVIDER
 * ("anthropic" by default). A second paid provider plugs in here: add an adapter implementing
 * AiProvider and register it under its name (it reads REVIEW_API_KEY).
 */
const PROVIDERS: Record<string, AiProvider> = {
  anthropic: anthropicProvider,
};

export function providerFor(purpose: "GENERATE" | "REVIEW"): AiProvider {
  if (config.ai.mock) return mockProvider;
  if (purpose === "GENERATE") return anthropicProvider;
  const p = PROVIDERS[config.ai.reviewProvider];
  if (!p) {
    throw new AiCallError(
      "not_configured",
      `Review provider "${config.ai.reviewProvider}" has no adapter installed. Contact an admin.`,
      false,
    );
  }
  return p;
}

export function reviewProviderName() {
  return config.ai.mock ? "mock" : config.ai.reviewProvider;
}
