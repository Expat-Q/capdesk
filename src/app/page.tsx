import React from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, ShieldCheck } from "lucide-react";
import { TopNav } from "@/components/layout/TopNav";
import { LiveMarketTable } from "@/components/landing/LiveMarketTable";

const ARCHITECTURE_ITEMS = [
  {
    step: "01",
    label: "Market Data & FX",
    title: "CoinGecko OHLCV, Technicals & 10 Native Currencies",
    body: "Candlestick history, RSI-14, SMA-20, 24h volatility gates, and live FX rates (USD, NGN, EUR, GBP, INR, BRL, ARS, TRY, PHP, MXN) stream directly from the CoinGecko API.",
  },
  {
    step: "02",
    label: "Custody Model",
    title: "Wallet-Bound Scoped Agent Vault",
    body: "Each connected Solana wallet provisions its own AES-256-GCM encrypted Ed25519 sub-wallet. Deposit only your chosen USDC/SOL allowance — export to Phantom or sweep back anytime.",
  },
  {
    step: "03",
    label: "Risk Engine",
    title: "Deterministic Spend Caps & HitL Quarantine",
    body: "Per-transaction, daily, and weekly USD ceilings are enforced server-side before any swap signs. Orders over cap or during volatility spikes pause for explicit human approval.",
  },
  {
    step: "04",
    label: "Automation & MCP",
    title: "24/7 Server Rules & 6 MCP Tools",
    body: "Schedule minute-level DCA, dip-buy, or take-profit rules that keep running when your browser is closed, or connect Claude & Cursor via JSON-RPC 2.0 MCP.",
  },
];

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col bg-obsidian text-ink">
      <TopNav />

      <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-12 sm:px-6 sm:py-16 lg:px-8 space-y-20">
        {/* Asymmetric Editorial Hero */}
        <section className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-7 space-y-6">
            <div className="flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-[0.14em] text-inkMuted">
              <span className="h-2 w-2 rounded-full bg-emeraldAccent" />
              <span>Solana Mainnet · CoinGecko API · Jupiter Swap v1</span>
            </div>

            <h1 className="text-[36px] sm:text-[46px] lg:text-[50px] font-bold tracking-[-0.03em] text-ink leading-[1.06]">
              Trade U.S. stocks on Solana with an AI desk that cannot drain your wallet.
            </h1>

            <p className="max-w-[560px] text-[15px] sm:text-[16px] leading-relaxed text-inkMuted">
              CapDesk pairs a Gemini trading copilot and 24/7 DCA scheduler with live CoinGecko
              equity data and a scoped Solana Agent Vault — enforcing hard spend caps before a
              single Jupiter swap is signed.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href="/terminal"
                className="inline-flex h-11 items-center gap-2 rounded-control bg-emeraldAccent px-5 text-[14px] font-semibold text-[#06140F] hover:bg-emerald-400 transition-colors"
              >
                Open Trading Terminal
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/guardrails"
                className="inline-flex h-11 items-center gap-2 rounded-control border border-borderSubtle bg-panel px-5 text-[14px] font-medium text-ink hover:border-inkMuted transition-colors"
              >
                Guardrails &amp; MCP
              </Link>
            </div>

            {/* Key Specs Strip */}
            <div className="grid grid-cols-3 gap-4 border-t border-borderSubtle pt-6 max-w-[520px]">
              <div>
                <div className="font-mono text-[18px] font-semibold text-ink tabular-nums">8</div>
                <div className="text-[12px] text-inkMuted">Verified xStocks</div>
              </div>
              <div>
                <div className="font-mono text-[18px] font-semibold text-ink tabular-nums">10</div>
                <div className="text-[12px] text-inkMuted">Local FX Currencies</div>
              </div>
              <div>
                <div className="font-mono text-[18px] font-semibold text-ink tabular-nums">6</div>
                <div className="text-[12px] text-inkMuted">Live MCP Tools</div>
              </div>
            </div>
          </div>

          {/* Right: Structured Execution Pipeline Preview */}
          <div className="lg:col-span-5">
            <div className="rounded-panel border border-borderSubtle bg-panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-borderSubtle px-4 py-3">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-ink">
                  Execution Pipeline
                </span>
                <span className="font-mono text-[10px] uppercase tracking-wider text-emeraldAccent">
                  Guardrails Active
                </span>
              </div>

              <div className="divide-y divide-borderSubtle/80 font-mono text-[12px]">
                <div className="p-4 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-inkMuted">
                    1 · Natural Language Intent
                  </div>
                  <div className="text-ink">
                    &ldquo;DCA ₦30,000 into NVDAx every 20 mins&rdquo;
                  </div>
                </div>

                <div className="p-4 space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-inkMuted">
                    2 · CoinGecko Pre-Trade Verification
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-inkMuted">FX Conversion</span>
                    <span className="text-ink tabular-nums">₦30,000 → $19.20 USDC</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-inkMuted">24h Volatility Gate</span>
                    <span className="text-emeraldAccent tabular-nums">PASS (&lt; ±8.0%)</span>
                  </div>
                </div>

                <div className="p-4 space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-inkMuted">
                    3 · Server Spend-Cap Check
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-inkMuted">Per-Tx Ceiling</span>
                    <span className="text-emeraldAccent tabular-nums">$19.20 ≤ $25.00</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-inkMuted">Daily Cap Remaining</span>
                    <span className="text-ink tabular-nums">$180.80 / $200.00</span>
                  </div>
                </div>

                <div className="bg-obsidian/70 p-4 flex items-center justify-between">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-inkMuted">
                      4 · Autonomous Settlement
                    </div>
                    <div className="text-[12px] text-ink">
                      Scoped Agent Vault → Jupiter Swap v1
                    </div>
                  </div>
                  <span className="rounded-control border border-emeraldAccent/40 bg-emeraldBg px-2 py-0.5 text-[10px] font-semibold uppercase text-emeraldAccent">
                    Signed
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Live CoinGecko Market Table */}
        <LiveMarketTable />

        {/* Architectural Specs (2x2 hairline grid) */}
        <section className="space-y-6">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-inkMuted">
              Architecture
            </p>
            <h2 className="mt-1 text-[22px] font-semibold tracking-tight text-ink">
              Built for autonomous execution without blind custody
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-panel border border-borderSubtle bg-borderSubtle md:grid-cols-2">
            {ARCHITECTURE_ITEMS.map((item) => (
              <div key={item.step} className="bg-panel p-6 sm:p-7 space-y-2.5">
                <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-inkMuted">
                  <span className="text-emeraldAccent">{item.step}</span>
                  <span>·</span>
                  <span>{item.label}</span>
                </div>
                <h3 className="text-[16px] font-semibold text-ink">{item.title}</h3>
                <p className="text-[13px] leading-relaxed text-inkMuted">{item.body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-borderSubtle py-6">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 sm:px-6 lg:px-8 font-mono text-[11px] text-inkMuted">
          <div className="flex items-center gap-2 text-ink">
            <ShieldCheck className="h-3.5 w-3.5 text-emeraldAccent" />
            <span className="font-semibold uppercase tracking-wide">CapDesk</span>
            <span className="text-inkMuted">· Solana Tokenized Equities Desk</span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-emeraldAccent transition-colors"
            >
              Market data by CoinGecko API
              <ArrowUpRight className="h-3 w-3" />
            </a>
            <span>·</span>
            <span>Routing via Jupiter Swap v1</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
