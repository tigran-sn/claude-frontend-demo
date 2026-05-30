"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Mirror of the wire shape in app/api/chat/route.ts. Kept inline to make this
// file self-contained — in a larger app, share the type from a /shared module.
type WireEvent =
  | { t: "text"; v: string }
  | { t: "tool_use"; name: string; input: unknown }
  | { t: "tool_result"; name: string; output: string; isError: boolean }
  | { t: "thinking"; v: string }
  | { t: "usage"; in: number; out: number; cacheRead: number; cacheWrite: number }
  | { t: "stop"; reason: string }
  | { t: "error"; message: string };

// What we send to the API on the wire — Claude's MessageParam shape.
interface WireMessage {
  role: "user" | "assistant";
  content: string;
}

// What we render in the UI. Richer: includes tool calls and per-message usage.
interface UIMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  toolCalls: Array<{ name: string; input: unknown; output?: string; isError?: boolean }>;
  thinking: string;
  usage?: { in: number; out: number; cacheRead: number; cacheWrite: number };
  error?: string;
}

export default function Chat() {
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll on new content. Cheap and good enough for a demo.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || isStreaming) return;

    const userMessage: UIMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text,
      toolCalls: [],
      thinking: "",
    };
    const assistantMessage: UIMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      text: "",
      toolCalls: [],
      thinking: "",
    };

    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    setDraft("");
    setIsStreaming(true);

    const wireMessages: WireMessage[] = [
      ...messages.map((m) => ({ role: m.role, content: m.text })),
      { role: "user", content: text },
    ];

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: wireMessages }),
        signal: ctrl.signal,
      });

      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => "Request failed");
        updateAssistant(assistantMessage.id, (m) => ({ ...m, error: errText }));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let event: WireEvent;
          try {
            event = JSON.parse(trimmed) as WireEvent;
          } catch {
            continue;
          }
          applyEvent(assistantMessage.id, event);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      const message = err instanceof Error ? err.message : String(err);
      updateAssistant(assistantMessage.id, (m) => ({ ...m, error: message }));
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  }, [draft, isStreaming, messages]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // Helpers ----------------------------------------------------------------

  const updateAssistant = (id: string, updater: (m: UIMessage) => UIMessage) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? updater(m) : m)),
    );
  };

  const applyEvent = (id: string, event: WireEvent) => {
    switch (event.t) {
      case "text":
        updateAssistant(id, (m) => ({ ...m, text: m.text + event.v }));
        break;
      case "thinking":
        updateAssistant(id, (m) => ({ ...m, thinking: m.thinking + event.v }));
        break;
      case "tool_use":
        updateAssistant(id, (m) => ({
          ...m,
          toolCalls: [...m.toolCalls, { name: event.name, input: event.input }],
        }));
        break;
      case "tool_result":
        updateAssistant(id, (m) => {
          // Match to the most recent unfinished call of the same tool name.
          const next = [...m.toolCalls];
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].name === event.name && next[i].output === undefined) {
              next[i] = { ...next[i], output: event.output, isError: event.isError };
              break;
            }
          }
          return { ...m, toolCalls: next };
        });
        break;
      case "usage":
        updateAssistant(id, (m) => ({
          ...m,
          usage: { in: event.in, out: event.out, cacheRead: event.cacheRead, cacheWrite: event.cacheWrite },
        }));
        break;
      case "error":
        updateAssistant(id, (m) => ({ ...m, error: event.message }));
        break;
      case "stop":
        // no-op; the stream closing is the visible signal
        break;
    }
  };

  // Render -----------------------------------------------------------------

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div
        ref={scrollRef}
        className="flex-1 space-y-4 overflow-y-auto rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950"
        style={{ minHeight: "60vh", maxHeight: "70vh" }}
      >
        {messages.length === 0 ? (
          <EmptyState />
        ) : (
          messages.map((m) => <MessageBubble key={m.id} message={m} />)
        )}
      </div>

      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Ask Claude something. Try: 'what is 17.5% of 248?' or 'weather in Yerevan?'"
          rows={2}
          disabled={isStreaming}
          className="flex-1 resize-none rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-zinc-500 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={cancel}
            className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim()}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            Send
          </button>
        )}
      </form>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-zinc-500">
      Ask anything. Claude can use a calculator and a (mocked) weather tool.
    </div>
  );
}

function MessageBubble({ message }: { message: UIMessage }) {
  const isUser = message.role === "user";
  return (
    <div className={isUser ? "text-right" : "text-left"}>
      <div
        className={
          "inline-block max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap " +
          (isUser
            ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
            : "bg-zinc-100 text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100")
        }
      >
        {message.text || (
          <span className="italic opacity-60">
            {message.toolCalls.length > 0 ? "Using tools…" : "Thinking…"}
          </span>
        )}
      </div>

      {message.toolCalls.length > 0 && (
        <div className="mt-1 space-y-1 text-left">
          {message.toolCalls.map((call, i) => (
            <ToolCallChip key={i} call={call} />
          ))}
        </div>
      )}

      {message.error && (
        <div className="mt-1 inline-block rounded-md bg-red-100 px-2 py-1 text-xs text-red-800 dark:bg-red-950 dark:text-red-200">
          {message.error}
        </div>
      )}

      {message.usage && !isUser && <UsageMeter usage={message.usage} />}
    </div>
  );
}

function ToolCallChip({
  call,
}: {
  call: { name: string; input: unknown; output?: string; isError?: boolean };
}) {
  return (
    <div className="inline-flex max-w-full flex-col gap-0.5 rounded border border-zinc-300 bg-white px-2 py-1 text-left text-xs font-mono dark:border-zinc-700 dark:bg-zinc-950">
      <span className="text-zinc-600 dark:text-zinc-400">
        🛠 {call.name}({JSON.stringify(call.input)})
      </span>
      {call.output !== undefined && (
        <span
          className={
            call.isError
              ? "text-red-700 dark:text-red-400"
              : "text-zinc-900 dark:text-zinc-100"
          }
        >
          → {call.output}
        </span>
      )}
    </div>
  );
}

function UsageMeter({
  usage,
}: {
  usage: { in: number; out: number; cacheRead: number; cacheWrite: number };
}) {
  const totalIn = usage.in + usage.cacheRead + usage.cacheWrite;
  const hitRate = totalIn > 0 ? Math.round((usage.cacheRead / totalIn) * 100) : 0;
  return (
    <div className="mt-1 text-left text-[10px] font-mono text-zinc-500">
      in {usage.in} · out {usage.out} · cache read {usage.cacheRead} · cache write{" "}
      {usage.cacheWrite} · hit rate {hitRate}%
    </div>
  );
}
