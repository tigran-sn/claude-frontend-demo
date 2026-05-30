# Claude Frontend Demo

A small, production-shape **Next.js + Claude** scaffold demonstrating the patterns a serious Claude-on-frontend integration needs:

- **Streaming** responses from the Anthropic API to a React UI, token by token
- **Tool use** in a manual agentic loop (calculator + mock weather)
- **Prompt caching** on the system prompt, with a live cache-hit indicator in the UI
- **Adaptive thinking** with the `effort` parameter *(documented; disabled in the live demo — see below)*
- **Typed error handling** using the SDK's exception classes
- **Cancellation** — aborting the upstream API call when the user navigates away or clicks Stop

Built as a reference implementation for the patterns covered in the [Claude Certified Architect](https://verify.skilljar.com/c/d5n5xxcyvc2g) curriculum.

> **Live demo runs on `claude-haiku-4-5`** for cost protection against curious public visitors. Haiku doesn't support adaptive thinking or `effort` — the patterns are commented in `app/api/chat/route.ts` and `ARCHITECTURE.md` §4 so a fork on Opus 4.7 can enable them with a one-line change.

## Quick start

```bash
cp .env.local.example .env.local
# add your ANTHROPIC_API_KEY

npm install
npm run dev
# open http://localhost:3000
```

Try:

- `what is 17.5% of 248?` → calculator tool
- `weather in Yerevan?` → mock weather tool
- `weather in Berlin vs San Francisco, and what's the temperature difference in Fahrenheit?` → both tools chained in a single agentic loop

You'll see:
- The model's response stream in token by token
- Tool calls render as chips with inputs and outputs
- A per-message usage meter showing cache reads/writes and hit rate

## Stack

- **Next.js 15** (App Router, Node runtime route handler)
- **React 19**
- **TypeScript 5.7**
- **Tailwind CSS 3**
- **`@anthropic-ai/sdk`** ≥ 0.88

## Wire protocol

The route handler at `app/api/chat/route.ts` streams **NDJSON** (newline-delimited JSON) — one event per line — to the client. Each event has a one-letter discriminator `t` (text, tool_use, tool_result, thinking, usage, stop, error) so parsing on the client is cheap.

NDJSON was chosen over SSE because it's plain `application/x-ndjson`, parseable with a standard `ReadableStreamDefaultReader` + `TextDecoder` loop, and unaffected by proxies or load balancers that meddle with `text/event-stream`.

## Architecture decisions

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the full breakdown of:

- Why the system prompt is frozen (prefix-match caching invariant)
- Why we use a manual agentic loop instead of the SDK tool runner
- How `cache_control: { type: "ephemeral" }` interacts with the request shape
- What the iteration cap is for and why it's needed
- How cancellation propagates from the user click → fetch abort → SDK abort → upstream API

## What this is **not**

- Not a chatbot product. No auth, no message persistence, no rate limiting.
- Not a Claude wrapper. The point is to show the integration patterns, not abstract them away.
- Not a UI showcase. The styling is intentionally minimal so the architecture stays visible.

If you want to extend it for a real product, the obvious additions are: per-user message persistence (e.g. via a database), rate limiting, structured outputs with `output_config.format`, vision input, and the [memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) for cross-session state.
