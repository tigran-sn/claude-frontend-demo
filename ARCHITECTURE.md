# Architecture

This is the "why" companion to the README. Each section maps to a specific design decision in the code.

---

## 1. Why a manual agentic loop, not the SDK tool runner

The Anthropic SDK ships a `tool_runner` helper that handles the agentic loop automatically — Claude calls a tool, the runner executes your function, sends the result back, repeats until done. It's the right choice for many apps.

We don't use it here for one reason: **per-token streaming with tool use**. The Python and TypeScript tool runners currently return complete messages — they don't stream individual tokens to the caller. For a chat UI where the user expects to see text appear progressively, that's a regression.

Instead, `app/api/chat/route.ts` runs an explicit `for (let loop = 0; loop < MAX_LOOPS; loop++)` over `anthropic.messages.stream(...)`. Each iteration:

1. Streams text/thinking deltas to the client as they arrive
2. Calls `.finalMessage()` to get the fully-assembled response (with `stop_reason` and `usage`)
3. If `stop_reason === "tool_use"`, executes the requested tools and appends `tool_result` blocks
4. If `stop_reason === "end_turn"`, breaks

The trade-off: more code on our side (≈30 lines extra), full control over what gets streamed when.

---

## 2. Why the system prompt is frozen

The most important caching rule from the [prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) is the **prefix-match invariant**: any byte change anywhere in the cached prefix invalidates every cache entry downstream.

The system prompt sits at position 0 (well, position 1 — `tools` comes first, also frozen). If we interpolated `Current date: ${new Date().toISOString()}` into the system prompt header, every request would write a new cache entry and read none — paying the ~1.25× write premium with zero benefit.

So the system prompt in `lib/system-prompt.ts` is a frozen `const` string. Volatile context (user identity, current time, session metadata) goes in the user message at the end, after the last `cache_control` breakpoint.

You can verify caching is working by sending the same question twice and watching the usage meter — on the second request `cache read` should be most of the input tokens and `cache write` should be 0.

---

## 3. Why `cache_control` is top-level on the request

We use the SDK's top-level `cache_control: { type: "ephemeral" }` shorthand on `messages.stream(...)` rather than annotating individual content blocks.

Top-level auto-caching marks **the last cacheable block** in the request. Given our render order:

```
tools (position 0)  →  system prompt (position 1)  →  messages (positions 2+)
```

…the breakpoint lands on the system prompt, which caches both `tools` and `system` together. That's exactly what we want.

When would you want per-block `cache_control`? Multi-turn conversations where you also want to cache prior turns of the conversation. For a simple chat the top-level shorthand is enough.

---

## 4. Why adaptive thinking and `effort: "high"`

`thinking: { type: "adaptive" }` lets Claude decide thinking depth per request. The Claude Certified Architect curriculum is explicit that this beats fixed `budget_tokens` for almost every workload — Opus 4.7 doesn't even accept `budget_tokens` anymore (it 400s).

`effort: "high"` is the Claude Certified Architect-recommended floor for intelligence-sensitive work on Opus 4.7. Drop to `"medium"` for cost-sensitive workloads; raise to `"xhigh"` or `"max"` for agentic coding.

> **Currently disabled in this deployment.** The public demo runs on `claude-haiku-4-5` for cost protection — Haiku doesn't support `thinking` or `output_config.effort` (both 400). The patterns are commented in `app/api/chat/route.ts` so a fork that switches to Opus 4.7 can re-enable them with one edit. See §10.

---

## 5. Why a hard loop cap

`MAX_LOOPS = 8` in `app/api/chat/route.ts` bounds the agentic loop.

Even with a well-defined tool surface, a misbehaving model could:
- Hallucinate a tool call → get `is_error: true` → try again with the same input → loop
- Hit a network blip in a tool implementation → retry indefinitely

A hard cap turns a runaway loop into a single visible error rather than a $50 surprise on the credit card. The number 8 is arbitrary — chosen to allow legitimate multi-tool answers (two tools × four iterations of refinement) while bailing on pathological cases.

---

## 6. Why typed errors

The route handler catches `Anthropic.RateLimitError`, `Anthropic.AuthenticationError`, and `Anthropic.APIError` with `instanceof`, not by string-matching error messages.

The Claude API skill is explicit on this — the SDK exposes typed exception classes that map to HTTP status codes. String matching breaks the moment the API changes a message format; `instanceof` is stable across SDK upgrades.

---

## 7. Why NDJSON instead of SSE

Server-Sent Events (`text/event-stream`) is the obvious choice for streaming, but it has two drawbacks for our use case:

1. **Proxy meddling.** Some load balancers and CDNs buffer or strip `text/event-stream` responses. We set `X-Accel-Buffering: no` to disable nginx buffering, but other proxies have their own quirks.
2. **Wire overhead.** SSE requires `data: ` prefixes and double-newline framing on every event. For a high-frequency event stream (tokens at ~50/sec), that's noticeable bytes.

NDJSON is just `application/x-ndjson` — one JSON object per line. It's parseable with `ReadableStreamDefaultReader` and a `TextDecoder` set to `{ stream: true }`. No framing overhead, no proxy quirks. The trade-off: no built-in `EventSource` reconnect — but in a chat UI, "send again" is a better UX than silent reconnect anyway.

---

## 8. Why cancellation propagates through the whole stack

When the user clicks **Stop** in the UI:

1. `AbortController.abort()` is called on the client's `fetch`
2. The browser closes the underlying connection
3. Next.js fires the `req.signal.abort` event on the server
4. Our route handler forwards that to an inner `AbortController` passed to `anthropic.messages.stream(...)`
5. The SDK closes the upstream connection to the Anthropic API

If we forgot step 4, the SDK call would keep generating tokens (and billing) until completion — invisible to the user. This is the kind of bug that's caught only by watching the cost dashboard, so it's worth wiring up correctly from day one.

---

## 9. What's intentionally not in this scaffold

Real apps usually need:

- **Persistence** — message history in a database, scoped per user
- **Auth** — at minimum a session cookie; ideally per-user API key budgeting
- **Rate limiting** — both per-IP and per-user
- **Observability** — structured logging with the SDK's `_request_id`, latency histograms, cache-hit rate tracking
- **Vision** — image input via the `image` content block type
- **Structured outputs** — `output_config.format` for guaranteed JSON shape
- **Memory** — the [memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) for cross-session state

These are all genuinely real production needs but they obscure the integration patterns this scaffold is designed to show. Layer them on as your product needs them.

---

## 10. Migrating models

The model ID is a single `const MODEL` in `lib/anthropic.ts`. To swap, change the string:

| To | Change to |
|---|---|
| Cheaper / faster (Sonnet 4.6) | `"claude-sonnet-4-6"` |
| Cheapest (Haiku 4.5) | `"claude-haiku-4-5"` (note: `effort: "high"` will 400 — drop the `output_config`) |
| Stay on Opus | leave at `"claude-opus-4-7"` |

For breaking changes between model versions, see [the model migration guide](https://platform.claude.com/docs/en/about-claude/models/migration-guide.md).
