import type { Metadata } from "next";
import { Space_Grotesk, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { SolanaWalletProvider } from "@/components/providers/SolanaWalletProvider";
import { VeilAgentProvider } from "@/context/VeilAgentContext";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "CapDesk — Guarded Autonomous U.S. Stocks Copilot on Solana",
  description:
    "AI trading copilot for Solana tokenized U.S. stocks (xStocks) powered by CoinGecko OHLCV & technicals, Jupiter Swap v1, HitL anomaly guardrails, and MCP.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
      <body className="font-sans bg-obsidian text-ink antialiased">
        <SolanaWalletProvider>
          <VeilAgentProvider>{children}</VeilAgentProvider>
        </SolanaWalletProvider>
      </body>
    </html>
  );
}
