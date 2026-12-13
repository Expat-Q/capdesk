import type { Metadata } from "next";
import "./globals.css";
import { SolanaWalletProvider } from "@/components/providers/SolanaWalletProvider";
import { VeilAgentProvider } from "@/context/VeilAgentContext";

export const metadata: Metadata = {
  title: "CapDesk — Guarded Autonomous U.S. Stocks Copilot on Solana",
  description:
    "AI trading copilot for Solana tokenized U.S. stocks (xStocks) powered by CoinGecko OHLCV & technicals, Jupiter Swap v1, HitL anomaly guardrails, and MCP.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-sans bg-obsidian text-ink antialiased">
        <SolanaWalletProvider>
          <VeilAgentProvider>{children}</VeilAgentProvider>
        </SolanaWalletProvider>
      </body>
    </html>
  );
}
