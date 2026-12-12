import React from "react";
import Link from "next/link";
import { ArrowRight, ShieldCheck, Activity, Cpu, Lock } from "lucide-react";
import { TopNav } from "@/components/layout/TopNav";
import { SOLANA_STOCKS } from "@/lib/stocks";

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col">
      <TopNav />

      <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-12 sm:px-6 sm:py-16 lg:px-8 space-y-16">
        {/* Hero */}
        <section className="mx-auto max-w-[780px] text-center space-y-6">
          <div className="inline-flex items-center gap-2 rounded-control border border-emeraldAccent/30 bg-emeraldBg px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-emeraldAccent">
            Solana AI Agents · Powered by CoinGecko API &amp; Jupiter
          </div>

          <h1 className="text-[34px] sm:text-[48px] font-bold tracking-tight text-ink leading-[1.1]">
            Autonomous U.S. Stock Trading on Solana — Governed by Guardrails.
          </h1>

          <p className="mx-auto max-w-[640px] text-[16px] sm:text-[17px] leading-relaxed text-inkMuted">
            CapDesk is an AI copilot for Solana tokenized equities (<strong className="text-ink">xStocks</strong>).
            Run natural-language stock orders, automated DCA rules, and CoinGecko RSI-14 / OHLCV analysis — protected by daily spend caps, volatility quarantine cards, and 1-click Emergency Freeze.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              href="/terminal"
              className="inline-flex h-11 items-center gap-2 rounded-control bg-emeraldAccent px-6 text-[14px] font-semibold text-[#06140F] hover:bg-emerald-400 transition-colors"
            >
              Launch Stock Terminal
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/guardrails"
              className="inline-flex h-11 items-center gap-2 rounded-control border border-borderSubtle bg-panel px-5 text-[14px] font-medium text-ink hover:border-emeraldAccent transition-colors"
            >
              Configure Guardrails &amp; MCP
            </Link>
          </div>
        </section>

        {/* Supported Solana xStocks Strip */}
        <section className="rounded-panel border border-borderSubtle bg-panel p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-inkMuted">
              8 Verified Solana Mainnet xStocks (Live CoinGecko + Jupiter)
            </span>
            <Link
              href="/terminal"
              className="font-mono text-[11px] text-emeraldAccent hover:underline"
            >
              Open Live Charts →
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {SOLANA_STOCKS.map((s) => (
              <Link
                key={s.id}
                href={`/terminal?symbol=${s.symbol}`}
                className="flex items-center gap-2.5 rounded-control border border-borderSubtle bg-obsidian p-3 hover:border-emeraldAccent transition-colors"
              >
                <img
                  src={s.logoUrl}
                  alt={s.company}
                  className="h-7 w-7 rounded-full border border-borderSubtle object-cover shrink-0"
                />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-ink">{s.company}</div>
                  <div className="font-mono text-[11px] text-inkMuted">{s.symbol}</div>
                </div>
              </Link>
            ))}
          </div>
        </section>

        {/* 3 Core Pillars */}
        <section className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-3">
            <Activity className="h-5 w-5 text-emeraldAccent" />
            <h2 className="text-[17px] font-bold text-ink">CoinGecko OHLCV &amp; Technicals</h2>
            <p className="text-[13px] leading-relaxed text-inkMuted">
              Real candlestick charts (`lightweight-charts`), live RSI-14, SMA-20, and 24h volatility
              risk computed directly from CoinGecko Analyst OHLC endpoints — zero simulated prices.
            </p>
          </div>

          <div className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-3">
            <Lock className="h-5 w-5 text-amberWarn" />
            <h2 className="text-[17px] font-bold text-ink">HitL Anomaly Quarantine</h2>
            <p className="text-[13px] leading-relaxed text-inkMuted">
              Orders within your per-tx ceiling ($25) execute cleanly. Anything over-cap or flagged
              by CoinGecko&apos;s 24h volatility guardrail pauses in an Amber Approval Card.
            </p>
          </div>

          <div className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-3">
            <Cpu className="h-5 w-5 text-skyAccent" />
            <h2 className="text-[17px] font-bold text-ink">Live MCP Server &amp; OpenAPI</h2>
            <p className="text-[13px] leading-relaxed text-inkMuted">
              Connect Claude Desktop, Cursor, or ChatGPT directly to `/api/mcp` and `/api/openapi.json`
              for CoinGecko Solana stock analysis, guardrail checks, and live Jupiter quotes.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-borderSubtle py-6 text-center font-mono text-[11px] text-inkMuted">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-center gap-3 px-4">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <ShieldCheck className="h-3.5 w-3.5 text-emeraldAccent" />
            CapDesk
          </span>
          <span>·</span>
          <span>Market Data Powered by CoinGecko API</span>
          <span>·</span>
          <span>Execution via Jupiter Swap v1 on Solana</span>
        </div>
      </footer>
    </div>
  );
}
