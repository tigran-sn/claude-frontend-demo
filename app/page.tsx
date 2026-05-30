import Chat from "@/components/chat";

export default function Page() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-8">
      <header className="mb-6 border-b border-zinc-200 pb-4 dark:border-zinc-800">
        <h1 className="text-2xl font-semibold tracking-tight">
          Claude Frontend Demo
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Streaming, tool use, adaptive thinking, and prompt caching — wired
          end-to-end. Architecture notes in{" "}
          <code className="font-mono text-xs">ARCHITECTURE.md</code>.
        </p>
      </header>
      <Chat />
    </main>
  );
}
