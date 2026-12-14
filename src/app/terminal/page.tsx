"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Trash2, RefreshCw, Play, ShieldAlert, SlidersHorizontal, Snowflake } from "lucide-react";
import { TopNav } from "@/components/layout/TopNav";
import { CandlestickChart } from "@/components/terminal/CandlestickChart";
import { CopilotPanel } from "@/components/terminal/CopilotPanel";
import { ManualTradePanel } from "@/components/terminal/ManualTradePanel";
import { AgentVaultPanel } from "@/components/terminal/AgentVaultPanel";
import { GuardrailsModal } from "@/components/terminal/GuardrailsModal";
import { StockDropdown } from "@/components/terminal/StockDropdown";
import { CurrencyDropdown } from "@/components/terminal/CurrencyDropdown";
import { EcosystemStrip } from "@/components/terminal/EcosystemStrip";
import { useVeilAgent } from "@/context/VeilAgentContext";
import { type LiveStockTicker, type StockMarketSnapshot } from "@/lib/coingecko";

function TerminalWorkspace() {
  const searchParams = useSearchParams();
  const initialSymbol = searchParams.get("symbol") ?? "NVDAx";

  const {
    displayCurrency,
    setDisplayCurrency,
    formatMoney,
    formatCompactMoney,
    executionMode,
    agentVault,
    vaultBalances,
    walletBalances,
    refreshVaultBalances,
    paperCashUsd,
    holdings,
    rules,
    pendingTriggers,
    orders,
    activityLog,
    spend,
    policy,
    evaluatingRules,
    lastRuleCheckAt,
    updatePolicy,
    removeRule,
    evaluateRulesNow,
    approvePendingPaperTrigger,
    dismissPendingTrigger,
  } = useVeilAgent();

  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);
  const [days, setDays] = useState<1 | 7 | 30 | 90>(30);
  const chartCurrency = displayCurrency;
  const [tickers, setTickers] = useState<LiveStockTicker[]>([]);
  const [snapshot, setSnapshot] = useState<StockMarketSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [ledgerTab, setLedgerTab] = useState<"holdings" | "rules" | "orders" | "activity">("holdings");
  const [rightTab, setRightTab] = useState<"copilot" | "manual" | "vault">("copilot");
  const [capsModalOpen, setCapsModalOpen] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    async function loadTickers() {
      try {
        const res = await fetch("/api/stocks");
        const json = await res.json();
        if (active && Array.isArray(json.tickers)) {
          setTickers(json.tickers);
        }
      } catch {
        // Non-fatal
      }
    }
    loadTickers();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function loadSnapshot() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/stocks?symbol=${encodeURIComponent(selectedSymbol)}&days=${days}&currency=${encodeURIComponent(chartCurrency)}`
        );
        const json = await res.json();
        if (!res.ok) throw new Error(json.message || "Failed to load CoinGecko stock data.");
        if (active) setSnapshot(json.snapshot as StockMarketSnapshot);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load market data.");
      } finally {
        if (active) setLoading(false);
      }
    }
    loadSnapshot();
    return () => {
      active = false;
    };
  }, [selectedSymbol, days, chartCurrency]);

  const priceBySymbol = new Map(tickers.map((t) => [t.stock.symbol, t.priceUsd]));
  const holdingEntries = Object.values(holdings);
  const totalHoldingsUsd = holdingEntries.reduce(
    (sum, h) => sum + h.shares * (priceBySymbol.get(h.symbol) ?? h.avgCostUsd),
    0
  );
  const totalCostBasisUsd = holdingEntries.reduce((sum, h) => sum + h.shares * h.avgCostUsd, 0);
  const unrealizedPnlUsd = totalHoldingsUsd - totalCostBasisUsd;
  const totalPaperEquity = paperCashUsd + totalHoldingsUsd;

  // Live on-chain xStock holdings (strictly separated from paper balances)
  const liveHoldingEntries = (() => {
    const rows: Array<{
      key: string;
      symbol: string;
      shares: number;
      source: "Agent Vault" | "Main Wallet";
      valueUsd: number;
    }> = [];
    if (vaultBalances?.stocks) {
      for (const [symbol, shares] of Object.entries(vaultBalances.stocks)) {
        if (shares > 0) {
          rows.push({
            key: `vault:${symbol}`,
            symbol,
            shares,
            source: "Agent Vault",
            valueUsd: shares * (priceBySymbol.get(symbol) ?? 0),
          });
        }
      }
    }
    if (walletBalances?.stocks) {
      for (const [symbol, shares] of Object.entries(walletBalances.stocks)) {
        if (shares > 0) {
          rows.push({
            key: `wallet:${symbol}`,
            symbol,
            shares,
            source: "Main Wallet",
            valueUsd: shares * (priceBySymbol.get(symbol) ?? 0),
          });
        }
      }
    }
    return rows;
  })();
  const totalLiveStocksUsd = liveHoldingEntries.reduce((sum, r) => sum + r.valueUsd, 0);
  const displayedHoldingsCount =
    executionMode === "live" ? liveHoldingEntries.length : holdingEntries.length;

  const dailyPct = Math.min(100, (spend.dailySpentUsd / Math.max(1, policy.dailyLimitUsd)) * 100);

  return (
    <div className="flex min-h-screen flex-col">
      <TopNav />

      <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8 space-y-6">
        {/* Clean Single-Row Portfolio & Guardrails Status Bar (Zero Clutter) */}
        <section className="flex flex-col gap-4 rounded-panel border border-borderSubtle bg-panel px-5 py-3.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 font-mono text-[12px] tabular-nums">
            {executionMode === "live" ? (
              <>
                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-inkMuted block whitespace-nowrap">
                    Main Wallet (Live)
                  </span>
                  <div className="flex items-baseline gap-2 whitespace-nowrap">
                    <span
                      className="text-[16px] font-bold text-emeraldAccent"
                      title={walletBalances ? `${walletBalances.usdc.toFixed(2)} USDC` : "Loading..."}
                    >
                      {walletBalances ? formatCompactMoney(walletBalances.usdc) : "—"}
                    </span>
                    <span className="text-[11px] text-inkMuted">
                      {walletBalances ? `${walletBalances.sol.toFixed(3)} SOL` : "Syncing..."}
                    </span>
                  </div>
                </div>

                <div className="hidden h-8 w-px bg-borderSubtle sm:block" />

                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-inkMuted block whitespace-nowrap">
                    Scoped Agent Vault
                  </span>
                  {agentVault ? (
                    <div className="flex items-baseline gap-2 whitespace-nowrap">
                      <span
                        className="text-[16px] font-bold text-skyAccent"
                        title={vaultBalances ? `${vaultBalances.usdc.toFixed(2)} USDC` : "Loading..."}
                      >
                        {vaultBalances ? formatCompactMoney(vaultBalances.usdc) : "—"}
                      </span>
                      <span className="text-[11px] text-inkMuted">
                        {vaultBalances ? `${vaultBalances.sol.toFixed(3)} SOL` : "Syncing..."}
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRightTab("vault")}
                      className="mt-0.5 font-mono text-[12px] font-semibold text-amberWarn hover:underline whitespace-nowrap"
                    >
                      Not created — Setup Vault
                    </button>
                  )}
                </div>

                <div className="hidden h-8 w-px bg-borderSubtle sm:block" />

                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] uppercase tracking-wider text-inkMuted whitespace-nowrap">
                      Live xStocks ({liveHoldingEntries.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => refreshVaultBalances()}
                      className="text-inkMuted hover:text-emeraldAccent transition-colors"
                      title="Refresh on-chain balances"
                      aria-label="Refresh on-chain balances"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  </div>
                  <span
                    className="text-[16px] font-bold text-ink whitespace-nowrap"
                    title={formatMoney(totalLiveStocksUsd)}
                  >
                    {formatCompactMoney(totalLiveStocksUsd)}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-inkMuted block whitespace-nowrap">
                    Paper Cash ({displayCurrency})
                  </span>
                  <span
                    className="text-[16px] font-bold text-emeraldAccent whitespace-nowrap"
                    title={formatMoney(paperCashUsd)}
                  >
                    {formatCompactMoney(paperCashUsd)}
                  </span>
                </div>

                <div className="hidden h-8 w-px bg-borderSubtle sm:block" />

                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-inkMuted block whitespace-nowrap">
                    Invested ({holdingEntries.length})
                  </span>
                  <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                    <span
                      className="text-[16px] font-bold text-skyAccent"
                      title={formatMoney(totalHoldingsUsd)}
                    >
                      {formatCompactMoney(totalHoldingsUsd)}
                    </span>
                    <span
                      className={`text-[11px] ${
                        unrealizedPnlUsd >= 0 ? "text-emeraldAccent" : "text-dangerRed"
                      }`}
                    >
                      ({unrealizedPnlUsd >= 0 ? "+" : ""}
                      {formatCompactMoney(unrealizedPnlUsd)})
                    </span>
                  </div>
                </div>

                <div className="hidden h-8 w-px bg-borderSubtle sm:block" />

                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-inkMuted block whitespace-nowrap">
                    Paper Equity
                  </span>
                  <span
                    className="text-[16px] font-bold text-ink whitespace-nowrap"
                    title={formatMoney(totalPaperEquity)}
                  >
                    {formatCompactMoney(totalPaperEquity)}
                  </span>
                </div>
              </>
            )}

            <div className="hidden h-8 w-px bg-borderSubtle sm:block" />

            <div className="min-w-[165px]">
              <div
                className="flex items-center justify-between gap-3 text-[10px] uppercase tracking-wider text-inkMuted whitespace-nowrap"
                title={`${formatMoney(spend.dailySpentUsd)} / ${formatMoney(policy.dailyLimitUsd)}`}
              >
                <span>24h Cap</span>
                <span className="text-ink">
                  {formatCompactMoney(spend.dailySpentUsd)} / {formatCompactMoney(policy.dailyLimitUsd)}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-obsidian">
                <div
                  className={dailyPct >= 90 ? "h-full bg-amberWarn" : "h-full bg-emeraldAccent"}
                  style={{ width: `${dailyPct}%` }}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCapsModalOpen(true)}
              title={`Per-tx quarantine cap: ${formatMoney(policy.perTxQuarantineMaxUsd)}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[11px] font-semibold uppercase text-ink hover:border-emeraldAccent hover:text-emeraldAccent transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              Set Caps ({formatCompactMoney(policy.perTxQuarantineMaxUsd)}/tx)
            </button>
            <button
              type="button"
              onClick={() => updatePolicy({ isFrozen: !policy.isFrozen })}
              className={`inline-flex h-9 items-center gap-1.5 rounded-control px-3 font-mono text-[11px] font-bold uppercase transition-colors ${
                policy.isFrozen
                  ? "bg-emeraldAccent text-[#06140F]"
                  : "border border-dangerRed/50 bg-dangerBg text-dangerRed hover:bg-dangerRed hover:text-white"
              }`}
            >
              <Snowflake className="h-3.5 w-3.5" />
              {policy.isFrozen ? "Unfreeze" : "Freeze"}
            </button>
          </div>
        </section>

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Left 8 Columns: Chart + Technicals + Ledger */}
          <div className="space-y-6 lg:col-span-8">
            <section className="rounded-panel border border-borderSubtle bg-panel p-5 space-y-5">
              {/* Custom Logo Stock Selector + Timeframe Buttons */}
              <div className="flex flex-col gap-4 border-b border-borderSubtle pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-4">
                  <StockDropdown
                    selectedSymbol={selectedSymbol}
                    tickers={tickers}
                    onSelect={(sym) => setSelectedSymbol(sym)}
                  />
                  {snapshot && (
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[12px] text-inkMuted">
                      {snapshot.currencyCode !== "USD" && (
                        <span>
                          Spot ({snapshot.currencyCode}):{" "}
                          <strong className="text-emeraldAccent">
                            {snapshot.currencySymbol}
                            {snapshot.displayPrice.toLocaleString("en-US", {
                              maximumFractionDigits: 2,
                            })}
                          </strong>
                        </span>
                      )}
                      <span>
                        24h Vol:{" "}
                        <strong className="text-ink">
                          {snapshot.currencySymbol}
                          {(snapshot.displayVolume24h / 1e6).toFixed(2)}M
                        </strong>
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
                  <CurrencyDropdown
                    value={chartCurrency}
                    onChange={(code) => setDisplayCurrency(code)}
                  />

                  <div className="inline-flex rounded-control border border-borderSubtle bg-obsidian p-0.5 font-mono text-[11px]">
                    {([1, 7, 30, 90] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDays(d)}
                        className={`rounded-[3px] px-3 py-1.5 font-semibold uppercase ${
                          days === d
                            ? "bg-emeraldAccent text-[#06140F]"
                            : "text-inkMuted hover:text-ink"
                        }`}
                      >
                        {d}D
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Technical Indicator Strip */}
              {snapshot && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-control border border-borderSubtle bg-obsidian p-3">
                    <div className="font-mono text-[10px] uppercase text-inkMuted">RSI-14</div>
                    <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-ink">
                      {snapshot.rsi14}
                    </div>
                  </div>
                  <div className="rounded-control border border-borderSubtle bg-obsidian p-3">
                    <div className="font-mono text-[10px] uppercase text-inkMuted">
                      SMA-20 ({snapshot.currencyCode})
                    </div>
                    <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-ink">
                      {snapshot.currencySymbol}
                      {snapshot.sma20.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </div>
                  </div>
                  <div className="rounded-control border border-borderSubtle bg-obsidian p-3">
                    <div className="font-mono text-[10px] uppercase text-inkMuted">Trend</div>
                    <div
                      className={`mt-1 font-mono text-[14px] font-bold uppercase ${
                        snapshot.trend === "bullish"
                          ? "text-emeraldAccent"
                          : snapshot.trend === "bearish"
                          ? "text-dangerRed"
                          : "text-inkMuted"
                      }`}
                    >
                      {snapshot.trend}
                    </div>
                  </div>
                  <div className="rounded-control border border-borderSubtle bg-obsidian p-3">
                    <div className="font-mono text-[10px] uppercase text-inkMuted">
                      Volatility Guardrail
                    </div>
                    <div
                      className={`mt-1 font-mono text-[14px] font-bold uppercase ${
                        snapshot.volatilityRisk === "extreme"
                          ? "text-dangerRed"
                          : snapshot.volatilityRisk === "elevated"
                          ? "text-amberWarn"
                          : "text-emeraldAccent"
                      }`}
                    >
                      {snapshot.volatilityRisk}
                    </div>
                  </div>
                </div>
              )}

              {/* Live CoinGecko Candlestick Chart */}
              {loading ? (
                <div className="flex h-[320px] items-center justify-center rounded-control border border-borderSubtle bg-obsidian font-mono text-[12px] text-inkMuted">
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin text-emeraldAccent" />
                  Loading live CoinGecko OHLCV candles...
                </div>
              ) : error ? (
                <div className="rounded-control border border-dangerRed/40 bg-dangerBg p-4 text-[13px] text-dangerRed">
                  {error}
                </div>
              ) : snapshot ? (
                <CandlestickChart candles={snapshot.candles} symbol={snapshot.stock.symbol} />
              ) : null}

              {snapshot && (
                <>
                  <EcosystemStrip symbol={snapshot.stock.symbol} priceUsd={snapshot.priceUsd} />
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-inkMuted">
                    <span>
                      Data provided by{" "}
                      <a
                        href="https://www.coingecko.com/en/api?utm_source=capdesk&utm_medium=referral"
                        target="_blank"
                        rel="noreferrer"
                        className="text-emeraldAccent hover:underline"
                      >
                        CoinGecko API
                      </a>{" "}
                      ({snapshot.sourceEndpoint})
                    </span>
                    <span>Server 24/7 Worker: Active</span>
                  </div>
                </>
              )}
            </section>

            {/* Portfolio / Active Rules / Orders / Live Activity Log */}
            <section className="rounded-panel border border-borderSubtle bg-panel p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-borderSubtle pb-3">
                <div className="inline-flex flex-wrap rounded-control border border-borderSubtle bg-obsidian p-0.5 font-mono text-[11px]">
                  {(
                    [
                      ["holdings", `Holdings (${displayedHoldingsCount})`],
                      ["rules", `Active Rules (${rules.filter((r) => r.active).length})`],
                      ["orders", `Orders (${orders.length})`],
                      ["activity", `Activity (${activityLog.length})`],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setLedgerTab(k)}
                      className={`rounded-[3px] px-3 py-1.5 font-semibold uppercase ${
                        ledgerTab === k
                          ? "bg-panelAlt text-emeraldAccent"
                          : "text-inkMuted hover:text-ink"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {ledgerTab === "holdings" && (
                <div className="space-y-2">
                  {executionMode === "live" ? (
                    liveHoldingEntries.length === 0 ? (
                      <div className="py-6 text-center text-[13px] text-inkMuted">
                        No on-chain xStock holdings found in your connected wallet or Agent Vault yet. Fund your <strong className="text-ink">Agent Vault</strong> or place a live trade to see reconciled balances here.
                      </div>
                    ) : (
                      liveHoldingEntries.map((h) => (
                        <div
                          key={h.key}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-borderSubtle bg-obsidian px-4 py-3 font-mono text-[12px]"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-ink">{h.symbol}</span>
                            <span className="rounded bg-panelAlt px-1.5 py-0.5 text-[10px] font-semibold text-skyAccent">
                              {h.source}
                            </span>
                            <span className="text-inkMuted">· {h.shares.toFixed(5)} sh</span>
                          </div>
                          <div className="flex items-center gap-4 tabular-nums whitespace-nowrap">
                            <span className="text-ink font-semibold">{formatMoney(h.valueUsd)}</span>
                          </div>
                        </div>
                      ))
                    )
                  ) : holdingEntries.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-inkMuted">
                      No paper stock positions yet. Start a 24/7 DCA in <strong className="text-ink">Trade &amp; Rules</strong> or ask the <strong className="text-ink">AI Copilot</strong>.
                    </div>
                  ) : (
                    holdingEntries.map((h) => {
                      const livePrice = priceBySymbol.get(h.symbol) ?? h.avgCostUsd;
                      const valueUsd = h.shares * livePrice;
                      const pnlUsd = valueUsd - h.shares * h.avgCostUsd;
                      return (
                        <div
                          key={h.symbol}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-borderSubtle bg-obsidian px-4 py-3 font-mono text-[12px]"
                        >
                          <div>
                            <span className="font-bold text-ink">{h.symbol}</span>{" "}
                            <span className="text-inkMuted">
                              · {h.shares.toFixed(5)} sh (avg {formatMoney(h.avgCostUsd)})
                            </span>
                          </div>
                          <div className="flex items-center gap-4 tabular-nums whitespace-nowrap">
                            <span className="text-ink font-semibold">{formatMoney(valueUsd)}</span>
                            <span className={pnlUsd >= 0 ? "text-emeraldAccent" : "text-dangerRed"}>
                              {pnlUsd >= 0 ? "+" : ""}
                              {formatMoney(pnlUsd)}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {ledgerTab === "rules" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-borderSubtle bg-obsidian px-3.5 py-2.5">
                    <div className="font-mono text-[11px] text-inkMuted">
                      24/7 Server Worker (runs even when tab is closed)
                      {lastRuleCheckAt && (
                        <span className="ml-2 text-emeraldAccent">
                          · Last check {new Date(lastRuleCheckAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={evaluatingRules || rules.filter((r) => r.active).length === 0}
                        onClick={() => evaluateRulesNow({ forceDueDca: false })}
                        className="inline-flex items-center gap-1 rounded-control border border-borderSubtle bg-panel px-2.5 py-1 font-mono text-[10px] font-semibold uppercase text-ink hover:border-emeraldAccent disabled:opacity-40"
                      >
                        <RefreshCw className={`h-3 w-3 ${evaluatingRules ? "animate-spin" : ""}`} />
                        Check Prices Now
                      </button>
                      <button
                        type="button"
                        disabled={evaluatingRules || rules.filter((r) => r.active && r.kind === "dca").length === 0}
                        onClick={() => evaluateRulesNow({ forceDueDca: true })}
                        className="inline-flex items-center gap-1 rounded-control bg-emeraldAccent px-2.5 py-1 font-mono text-[10px] font-bold uppercase text-[#06140F] hover:bg-emerald-400 disabled:opacity-40"
                      >
                        <Play className="h-3 w-3" />
                        Run Due DCA Now
                      </button>
                    </div>
                  </div>

                  {pendingTriggers.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-control border border-amberWarn/50 bg-amberBg p-3.5 space-y-2"
                    >
                      <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-amberWarn">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        Rule Quarantined — Approval Required ({t.side.toUpperCase()} ${t.amountUsd} {t.stockSymbol})
                      </div>
                      <p className="text-[12px] text-amber-200/90">{t.reason}</p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => approvePendingPaperTrigger(t.id)}
                          className="rounded-control bg-amberWarn px-3 py-1.5 font-mono text-[11px] font-bold uppercase text-[#1A1202] hover:bg-amber-400"
                        >
                          Approve &amp; Execute
                        </button>
                        <button
                          type="button"
                          onClick={() => dismissPendingTrigger(t.id)}
                          className="rounded-control border border-borderSubtle bg-panel px-3 py-1.5 font-mono text-[11px] uppercase text-inkMuted hover:text-ink"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}

                  {rules.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-inkMuted">
                      No active rules yet. Create a 20-minute DCA in <strong className="text-ink">Trade &amp; Rules</strong> or type <strong className="text-ink">&quot;DCA $20 into NVDAx every 20 mins&quot;</strong>.
                    </div>
                  ) : (
                    rules.map((r) => (
                      <div
                        key={r.id}
                        className="flex items-start justify-between gap-3 rounded-control border border-borderSubtle bg-obsidian px-4 py-3 text-[12px]"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-emeraldBg px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emeraldAccent">
                              {r.kind.replace("_", " ")}
                            </span>
                            <span className="font-medium text-ink">{r.summary}</span>
                            <span className="font-mono text-[10px] text-skyAccent">
                              Runs: {r.executionsCount}
                            </span>
                            {!r.active && (
                              <span className="rounded bg-panelAlt px-1.5 py-0.5 font-mono text-[10px] uppercase text-inkMuted">
                                Completed
                              </span>
                            )}
                          </div>
                          {r.lastStatus && (
                            <div className="font-mono text-[11px] text-inkMuted">{r.lastStatus}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeRule(r.id)}
                          className="text-inkMuted hover:text-dangerRed shrink-0"
                          aria-label="Delete rule"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {ledgerTab === "orders" && (
                <div className="space-y-2">
                  {orders.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-inkMuted">
                      No executed orders yet.
                    </div>
                  ) : (
                    orders.map((o) => (
                      <div
                        key={o.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-borderSubtle bg-obsidian px-4 py-2.5 font-mono text-[12px]"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                              o.side === "buy"
                                ? "bg-emeraldBg text-emeraldAccent"
                                : "bg-dangerBg text-dangerRed"
                            }`}
                          >
                            {o.side}
                          </span>
                          <span className="font-semibold text-ink">{o.symbol}</span>
                          <span className="text-[10px] uppercase text-inkMuted">
                            {o.mode} · {o.source}
                          </span>
                        </div>
                        <div className="tabular-nums text-ink">
                          ${o.amountUsd.toFixed(2)} · {o.shares.toFixed(5)} sh @ ${o.priceUsd.toFixed(2)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {ledgerTab === "activity" && (
                <div className="space-y-2 max-h-[280px] overflow-y-auto">
                  {activityLog.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-start justify-between gap-3 rounded-control border border-borderSubtle bg-obsidian px-3.5 py-2.5 font-mono text-[11px]"
                    >
                      <div className="space-y-0.5">
                        <span
                          className={`mr-2 uppercase font-bold ${
                            log.level === "success"
                              ? "text-emeraldAccent"
                              : log.level === "warn"
                              ? "text-amberWarn"
                              : log.level === "error"
                              ? "text-dangerRed"
                              : "text-skyAccent"
                          }`}
                        >
                          [{log.source}]
                        </span>
                        <span className="text-ink">{log.message}</span>
                      </div>
                      <span className="shrink-0 text-[10px] text-inkMuted">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right 4 Columns: Tabbed AI Copilot / Manual Trade & 24/7 Rules / Scoped Agent Vault */}
          <div className="lg:col-span-4 lg:sticky lg:top-24 space-y-3">
            <div className="grid grid-cols-3 gap-1 rounded-panel border border-borderSubtle bg-panel p-1 font-mono text-[11px]">
              {(
                [
                  ["copilot", "AI Copilot"],
                  ["manual", "Trade & Rules"],
                  ["vault", "Agent Vault"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRightTab(k)}
                  className={`h-9 rounded-control font-semibold uppercase transition-colors ${
                    rightTab === k
                      ? "bg-emeraldAccent text-[#06140F]"
                      : "text-inkMuted hover:text-ink"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {rightTab === "copilot" && (
              <CopilotPanel onSelectStock={(sym) => setSelectedSymbol(sym)} />
            )}

            {rightTab === "manual" && (
              <div className="rounded-panel border border-borderSubtle bg-panel">
                <ManualTradePanel
                  selectedSymbol={selectedSymbol}
                  livePriceUsd={snapshot?.priceUsd ?? 0}
                />
              </div>
            )}

            {rightTab === "vault" && (
              <div className="rounded-panel border border-borderSubtle bg-panel">
                <AgentVaultPanel />
              </div>
            )}
          </div>
        </div>
      </main>

      <GuardrailsModal open={capsModalOpen} onClose={() => setCapsModalOpen(false)} />
    </div>
  );
}

export default function TerminalPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-obsidian" />}>
      <TerminalWorkspace />
    </Suspense>
  );
}
