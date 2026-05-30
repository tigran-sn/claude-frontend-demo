import Anthropic from "@anthropic-ai/sdk";

// Single SDK client. Reused across requests so the underlying HTTP connection
// pool and retry config are shared. The SDK reads ANTHROPIC_API_KEY from env.
export const anthropic = new Anthropic();

// Pinned model — keep at the top of the file so swapping is a one-line change.
//
// This demo is deployed publicly, so it uses claude-haiku-4-5 to bound costs
// against curious visitors and bots. Haiku 4.5 doesn't support `effort` or
// adaptive thinking — both 400 on this model. If you fork this for a private
// or rate-limited deployment, switch to claude-opus-4-7 (most capable) and
// re-add `thinking: { type: "adaptive" }` + `output_config: { effort: "high" }`
// to the request in app/api/chat/route.ts. See ARCHITECTURE.md §10.
export const MODEL = "claude-haiku-4-5" as const;

// Hard ceiling per response. Generous enough that the model doesn't truncate
// mid-thought on long agentic loops; cheap enough not to surprise on bills.
export const MAX_TOKENS = 16_000;
