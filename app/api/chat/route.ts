import Anthropic from "@anthropic-ai/sdk";
import { anthropic, MODEL, MAX_TOKENS } from "@/lib/anthropic";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";
import { tools, executeTool } from "@/lib/tools";

export const runtime = "nodejs"; // we use the Node Anthropic SDK
export const dynamic = "force-dynamic"; // never cache the route

// Wire shape: we send one NDJSON event per line to the client.
// Keeping the discriminator small so it parses cheaply on the client.
type WireEvent =
  | { t: "text"; v: string } // text token delta
  | { t: "tool_use"; name: string; input: unknown } // tool call detected
  | { t: "tool_result"; name: string; output: string; isError: boolean }
  | { t: "thinking"; v: string } // adaptive-thinking text (when display=summarized)
  | { t: "usage"; in: number; out: number; cacheRead: number; cacheWrite: number }
  | { t: "stop"; reason: string }
  | { t: "error"; message: string };

interface ChatRequestBody {
  messages: Anthropic.MessageParam[];
}

// Hard cap on agentic-loop iterations. Even with a well-defined tool surface,
// a misbehaving model could loop on tool_use forever. Cheaper to error here
// than to drain a credit card.
const MAX_LOOPS = 8;

export async function POST(req: Request) {
  let body: ChatRequestBody;
  try {
    body = (await req.json()) as ChatRequestBody;
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return Response.json({ error: "messages must be a non-empty array" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const messages: Anthropic.MessageParam[] = [...body.messages];

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: WireEvent) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };

      // Watch the upstream connection. If the user navigates away or aborts,
      // stop the agentic loop and free the API call.
      const abortController = new AbortController();
      req.signal.addEventListener("abort", () => abortController.abort());

      try {
        // Manual agentic loop: stream one turn, check stop_reason, execute
        // tools if needed, append results, stream the next turn. Stops when
        // the model returns stop_reason === "end_turn" (or we hit the cap).
        for (let loop = 0; loop < MAX_LOOPS; loop++) {
          const turn = anthropic.messages.stream(
            {
              model: MODEL,
              max_tokens: MAX_TOKENS,
              // Adaptive thinking lets Claude decide depth per turn. The cert
              // material is explicit that this beats fixed budget_tokens for
              // most workloads.
              thinking: { type: "adaptive" },
              // High effort = the recommended floor for intelligence-sensitive
              // work on Opus 4.7. Use "low" or "medium" for chat / classification.
              output_config: { effort: "high" },
              // Top-level caching: auto-marks the last cacheable block in the
              // request (here, the system prompt). Cache writes cost ~1.25x;
              // reads cost ~0.1x. Pays off after the second identical-prefix
              // request, and saves serious money on multi-turn conversations.
              cache_control: { type: "ephemeral" },
              system: SYSTEM_PROMPT,
              tools,
              messages,
            },
            { signal: abortController.signal },
          );

          // Drain the live stream — text deltas, thinking deltas, tool calls.
          for await (const event of turn) {
            if (event.type === "content_block_delta") {
              if (event.delta.type === "text_delta") {
                emit({ t: "text", v: event.delta.text });
              } else if (event.delta.type === "thinking_delta") {
                emit({ t: "thinking", v: event.delta.thinking });
              }
            }
          }

          // .finalMessage() gives us the fully-assembled message (incl. tool_use
          // blocks and final usage block) without needing to track state ourselves.
          const finalMessage = await turn.finalMessage();

          emit({
            t: "usage",
            in: finalMessage.usage.input_tokens,
            out: finalMessage.usage.output_tokens,
            cacheRead: finalMessage.usage.cache_read_input_tokens ?? 0,
            cacheWrite: finalMessage.usage.cache_creation_input_tokens ?? 0,
          });

          // Append the assistant's full response (including any tool_use blocks).
          // The API needs the full content array on the next turn so tool_use
          // and tool_result IDs match up.
          messages.push({
            role: "assistant",
            content: finalMessage.content,
          });

          if (finalMessage.stop_reason === "end_turn") {
            emit({ t: "stop", reason: "end_turn" });
            break;
          }

          if (finalMessage.stop_reason === "tool_use") {
            // Execute every tool_use block from this turn and collect results.
            const toolResults: Anthropic.ToolResultBlockParam[] = [];
            for (const block of finalMessage.content) {
              if (block.type !== "tool_use") continue;
              emit({ t: "tool_use", name: block.name, input: block.input });
              const { content, isError } = executeTool(block.name, block.input);
              emit({
                t: "tool_result",
                name: block.name,
                output: content,
                isError,
              });
              toolResults.push({
                type: "tool_result",
                tool_use_id: block.id,
                content,
                is_error: isError,
              });
            }
            messages.push({ role: "user", content: toolResults });
            continue; // back into the loop for the next turn
          }

          if (finalMessage.stop_reason === "max_tokens") {
            emit({ t: "error", message: "Response truncated at max_tokens." });
            break;
          }

          if (finalMessage.stop_reason === "refusal") {
            emit({
              t: "error",
              message:
                "The model declined to respond for safety reasons. Try rephrasing.",
            });
            break;
          }

          // Unknown stop reason — bail rather than spinning.
          emit({
            t: "error",
            message: `Unexpected stop_reason: ${finalMessage.stop_reason}`,
          });
          break;
        }
      } catch (err) {
        // Typed exceptions from the SDK — see Claude API skill / error-codes.
        // Use instanceof, not string-matching error messages.
        if (err instanceof Anthropic.RateLimitError) {
          emit({
            t: "error",
            message: "Rate limited. Please wait a moment and retry.",
          });
        } else if (err instanceof Anthropic.AuthenticationError) {
          emit({ t: "error", message: "Invalid ANTHROPIC_API_KEY." });
        } else if (err instanceof Anthropic.APIError) {
          emit({
            t: "error",
            message: `API error (${err.status ?? "?"}): ${err.message}`,
          });
        } else if (err instanceof Error && err.name === "AbortError") {
          // Client disconnected — silent exit.
        } else {
          const message = err instanceof Error ? err.message : String(err);
          emit({ t: "error", message });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no", // disable nginx buffering when behind a proxy
    },
  });
}
