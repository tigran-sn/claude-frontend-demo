import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Claude Frontend Demo",
  description:
    "A small Next.js + Claude scaffold demonstrating streaming, tool use, prompt caching, and adaptive thinking.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
