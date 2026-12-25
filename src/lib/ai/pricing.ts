import { config } from "../config";

/**
 * USD per million tokens (Anthropic first-party prices, Nov 2026). Override or extend with
 * AI_PRICING_JSON, e.g. {"claude-opus-5-5": {"in": 4, "out": 20}}. Cache writes cost 1.25x and
 * cache reads 0.1x the input price.
 */
export const DEFAULT_PRICES: Record<string, { in: number; out: number }> = {
  "claude-fable-5-2": { in: 8, out: 40 },
  "claude-fable-5-1": { in: 10, out: 50 },
  "claude-fable-5": { in: 10, out: 50 },
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-opus-5": { in: 5, out: 25 },
  "claude-opus-4-8": { in: 5, out: 25 },
  "claude-opus-4-7": { in: 5, out: 25 },
  "claude-opus-4-6": { in: 5, out: 25 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-sonnet-5": { in: 2, out: 10 },
  "claude-sonnet-4-6": { in: 3, out: 15 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-haiku-4-5": { in: 1, out: 5 },
  // Mock models are priced like Opus 5.5 so budget and usage behave realistically in tests.
  mock: { in: 4, out: 20 },
};

let overrides: Record<string, { in: number; out: number }> | null = null;
function prices() {
  if (overrides === null) {
    try {
      overrides = config.ai.pricingJson ? JSON.parse(config.ai.pricingJson) : {};
    } catch {
      console.error("[ai] AI_PRICING_JSON is not valid JSON; using built-in prices");
      overrides = {};
    }
  }
  return { ...DEFAULT_PRICES, ...overrides };
}

/** Price for a model; unknown models fall back to the most expensive known price (never under-count). */
export function priceFor(model: string) {
  const table = prices();
  if (table[model]) return table[model];
  if (model.startsWith("mock")) return table.mock;
  const prefix = Object.keys(table).find((k) => model.startsWith(k));
  if (prefix) return table[prefix];
  return Object.values(table).reduce((a, b) => (b.out > a.out ? b : a));
}

export function estimateCostUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens?: number; cacheReadTokens?: number },
) {
  const p = priceFor(model);
  const input =
    usage.inputTokens * p.in + (usage.cacheWriteTokens ?? 0) * p.in * 1.25 + (usage.cacheReadTokens ?? 0) * p.in * 0.1;
  return Math.round(((input + usage.outputTokens * p.out) / 1_000_000) * 1_000_000) / 1_000_000;
}

/** USD → the budget currency (FR-88: budget in INR or USD). */
export function toBudgetCurrency(usd: number) {
  return config.ai.budgetCurrency === "INR" ? usd * config.ai.usdToInr : usd;
}
