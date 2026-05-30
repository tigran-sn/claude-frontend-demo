import Anthropic from "@anthropic-ai/sdk";

// Single SDK client. Reused across requests so the underlying HTTP connection
// pool and retry config are shared. The SDK reads ANTHROPIC_API_KEY from env.
export const anthropic = new Anthropic();

// Pinned model — keep at the top of the file so swapping is a one-line change.
// claude-opus-4-7 is the most capable model and the right default per the
// Claude Certified Architect curriculum. Switch to claude-sonnet-4-6 if cost
// or latency matters more than peak intelligence for your workload.
export const MODEL = "claude-opus-4-7" as const;

// Hard ceiling per response. Generous enough that the model doesn't truncate
// mid-thought on long agentic loops; cheap enough not to surprise on bills.
export const MAX_TOKENS = 16_000;
