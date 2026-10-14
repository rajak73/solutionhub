import { AiCallError, type AiProvider, type AiRequest, type AiResult } from "./types";

/**
 * Mock adapter for tests, CI and local development without a key (AI_MOCK=true). Behaviour is
 * picked by the model name so templates can exercise every path:
 *   mock / mock-fast       ~1 s, succeeds
 *   mock-slow-<seconds>    streams for <seconds> (AC-25: mock-slow-120)
 *   mock-fail              retryable 5xx on every attempt → FAILED after retries (AC-31)
 *   mock-fail-first-run    fails every attempt of the first run, succeeds after a manual Retry
 *   mock-error-400         non-retryable error → FAILED at once
 *   mock-refuse            the model declines (refusal)
 * The output never echoes the system prompt (AC-32).
 */
const LINES = [
  "Here is a structured draft for task {{task}}.",
  "",
  "1. Understanding: restate what the task is asking in plain words.",
  "2. Approach: outline the main steps, starting from first principles.",
  "3. Worked solution: carry out each step and show intermediate results.",
  "4. Checks: verify the result against the constraints and edge cases.",
  "5. Final answer: state it clearly, with units where relevant.",
  "",
  "Review this draft carefully before relying on it.",
];

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });
}

export const mockProvider: AiProvider = {
  name: "mock",
  async stream(req: AiRequest, onText, signal): Promise<AiResult> {
    const model = req.model;
    if (model === "mock-fail" || (model === "mock-fail-first-run" && req.run === 1)) {
      await sleep(50, signal);
      throw new AiCallError("server_error", "The AI service had a temporary error (500).", true);
    }
    if (model === "mock-error-400") {
      throw new AiCallError("invalid_request", "The AI service rejected the request (400): mock invalid request.", false);
    }
    if (model === "mock-refuse") {
      throw new AiCallError("refusal", "The model declined to answer this request.", false);
    }

    const taskId = /Task ID:\s*([A-Za-z0-9_-]+)/.exec(req.user)?.[1] ?? "this task";
    const isReview = /<expert_response>/.test(req.user);
    const text = isReview
      ? `Review of the expert response for ${taskId}:\n\n- Strengths: the response is clear and addresses the task.\n- Check: compare step 3 with the draft; the intermediate result should be shown.\n- Suggestion: add a one-line summary of the final answer.\n\nOverall: good, with minor edits.`
      : LINES.join("\n").replaceAll("{{task}}", taskId);

    const slow = /^mock-slow-(\d+)$/.exec(model);
    const totalMs = slow ? Number(slow[1]) * 1000 : 900;
    const words = text.split(/(?<=\s)/);
    const perWord = totalMs / words.length;
    for (const w of words) {
      await sleep(perWord, signal);
      onText(w);
    }
    return {
      text,
      model,
      inputTokens: Math.ceil((req.system.length + req.user.length) / 4),
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: Math.ceil(text.length / 4),
      truncated: false,
    };
  },
};
