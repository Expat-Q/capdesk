"use client";

import React, { useEffect, useState } from "react";
import { ShieldAlert, Snowflake, RotateCcw, Terminal, Play, Copy, Check } from "lucide-react";
import { TopNav } from "@/components/layout/TopNav";
import { useVeilAgent } from "@/context/VeilAgentContext";

import type { McpKeyScope } from "@/lib/store";

export default function GuardrailsPage() {
  const {
    policy,
    spend,
    mcpApiKey,
    mcpKeys,
    mcpLiveTradingEnabled,
    isWalletVerified,
    issueMcpKey,
    revokeMcpKey,
    updatePolicy,
    resetSandbox,
    refreshAccount,
  } = useVeilAgent();

  const [selectedScope, setSelectedScope] = useState<McpKeyScope>("read_only");
  const [keyError, setKeyError] = useState<string | null>(null);

  const [perTx, setPerTx] = useState(policy.perTxQuarantineMaxUsd);
  const [daily, setDaily] = useState(policy.dailyLimitUsd);
  const [weekly, setWeekly] = useState(policy.weeklyLimitUsd);
  const [volPct, setVolPct] = useState(policy.maxVolatility24hPct);
  const [savedToast, setSavedToast] = useState(false);

  const [mcpOutput, setMcpOutput] = useState<string>("");
  const [mcpLoading, setMcpLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [x402Output, setX402Output] = useState<string>("");
  const [x402Status, setX402Status] = useState<number | null>(null);
  const [x402Loading, setX402Loading] = useState(false);

  async function testX402(withOwnerKey: boolean) {
    setX402Loading(true);
    try {
      const headers: Record<string, string> = {};
      if (withOwnerKey && mcpApiKey) headers["x-capdesk-api-key"] = mcpApiKey;
      const res = await fetch("/api/x402/signal?symbol=NVDAx", { headers });
      setX402Status(res.status);
      const json = await res.json();
      setX402Output(JSON.stringify(json, null, 2));
    } catch (err) {
      setX402Status(500);
      setX402Output(err instanceof Error ? err.message : "x402 test failed.");
    } finally {
      setX402Loading(false);
    }
  }

  useEffect(() => {
    setPerTx(policy.perTxQuarantineMaxUsd);
    setDaily(policy.dailyLimitUsd);
    setWeekly(policy.weeklyLimitUsd);
    setVolPct(policy.maxVolatility24hPct);
  }, [policy]);

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault();
    await updatePolicy({
      perTxQuarantineMaxUsd: Math.max(1, perTx),
      dailyLimitUsd: Math.max(1, daily),
      weeklyLimitUsd: Math.max(1, weekly),
      maxVolatility24hPct: Math.max(1, volPct),
    });
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2200);
  }

  async function runPaperPlaygroundTrade() {
    setMcpLoading(true);
    try {
      const res = await fetch("/api/playground/test-trade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "SPYx", side: "buy", amountUsd: 10 }),
      });
      const json = await res.json();
      setMcpOutput(JSON.stringify(json, null, 2));
      await refreshAccount();
    } catch (err) {
      setMcpOutput(err instanceof Error ? err.message : "Playground test failed.");
    } finally {
      setMcpLoading(false);
    }
  }

  async function handleIssueKey() {
    setKeyError(null);
    const res = await issueMcpKey({
      scope: selectedScope,
      explicitLiveOptIn: selectedScope === "live_trade",
    });
    if (!res.ok && res.error) setKeyError(res.error);
  }

  async function testMcpTool(toolName: string, args: Record<string, unknown>) {
    setMcpLoading(true);
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-capdesk-api-key": mcpApiKey,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      const json = await res.json();
      setMcpOutput(JSON.stringify(json, null, 2));
      await refreshAccount();
    } catch (err) {
      setMcpOutput(err instanceof Error ? err.message : "MCP test failed.");
    } finally {
      setMcpLoading(false);
    }
  }

  function copyKey() {
    if (!mcpApiKey) return;
    navigator.clipboard.writeText(mcpApiKey);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 1800);
  }

  const dailyPct = Math.min(100, (spend.dailySpentUsd / Math.max(1, policy.dailyLimitUsd)) * 100);

  return (
    <div className="flex min-h-screen flex-col">
      <TopNav />

      <main className="mx-auto w-full max-w-[1100px] flex-1 px-4 py-8 sm:px-6 lg:px-8 space-y-8">
        <div className="flex flex-col gap-4 border-b border-borderSubtle pb-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emeraldAccent">
              Server-Enforced Safety Policy &amp; Autonomous MCP Server
            </div>
            <h1 className="mt-1 text-[26px] sm:text-[30px] font-bold text-ink">
              Guardrails &amp; MCP Control Center
            </h1>
          </div>

          <button
            type="button"
            onClick={() => updatePolicy({ isFrozen: !policy.isFrozen })}
            className={`inline-flex h-11 items-center gap-2 rounded-control px-4 font-mono text-[12px] font-bold uppercase transition-colors ${
              policy.isFrozen
                ? "bg-emeraldAccent text-[#06140F] hover:bg-emerald-400"
                : "border border-dangerRed bg-dangerBg text-dangerRed hover:bg-dangerRed hover:text-white"
            }`}
          >
            <Snowflake className="h-4 w-4" />
            {policy.isFrozen ? "Unfreeze Agent" : "Emergency Freeze"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {/* Guardrail Caps Card */}
          <form
            onSubmit={handleSavePolicy}
            className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-5"
          >
            <div className="flex items-center justify-between border-b border-borderSubtle pb-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amberWarn" />
                <h2 className="font-mono text-[12px] font-semibold uppercase tracking-wider text-ink">
                  Spend &amp; CoinGecko Volatility Guardrails
                </h2>
              </div>
              <button
                type="button"
                onClick={resetSandbox}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-inkMuted hover:text-ink"
              >
                <RotateCcw className="h-3 w-3" /> Reset Sandbox
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between font-mono text-[12px]">
                <span className="text-inkMuted">Rolling 24h Outflow</span>
                <span className="text-ink tabular-nums">
                  ${spend.dailySpentUsd.toFixed(2)} / ${policy.dailyLimitUsd}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded bg-obsidian">
                <div className="h-full bg-emeraldAccent" style={{ width: `${dailyPct}%` }} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-[12px] text-inkMuted">
                  Per-Tx Auto-Approve Ceiling (USD)
                </label>
                <input
                  type="number"
                  min={1}
                  value={perTx}
                  onChange={(e) => setPerTx(Number(e.target.value) || 0)}
                  className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] text-inkMuted">Daily Spend Cap (USD)</label>
                <input
                  type="number"
                  min={1}
                  value={daily}
                  onChange={(e) => setDaily(Number(e.target.value) || 0)}
                  className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] text-inkMuted">Weekly Spend Cap (USD)</label>
                <input
                  type="number"
                  min={1}
                  value={weekly}
                  onChange={(e) => setWeekly(Number(e.target.value) || 0)}
                  className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] text-inkMuted">
                  CoinGecko 24h Volatility Quarantine (±%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={volPct}
                  onChange={(e) => setVolPct(Number(e.target.value) || 8)}
                  className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <span className="font-mono text-[11px] text-emeraldAccent">
                {savedToast ? "Saved to 24/7 server policy!" : ""}
              </span>
              <button
                type="submit"
                className="h-10 rounded-control bg-emeraldAccent px-5 font-mono text-[12px] font-bold uppercase text-[#06140F] hover:bg-emerald-400"
              >
                Save Spend Caps
              </button>
            </div>
          </form>

          {/* Authenticated MCP & OpenAPI Playground */}
          <section className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-borderSubtle pb-3">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-skyAccent" />
                <h2 className="font-mono text-[12px] font-semibold uppercase tracking-wider text-ink">
                  Authenticated MCP Server (`/api/mcp`)
                </h2>
              </div>
              <a
                href="/api/openapi.json"
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[11px] text-skyAccent hover:underline"
              >
                OpenAPI 3.0 JSON →
              </a>
            </div>

            {/* Scoped MCP API Key Issuance & Revocation (Defaults to read_only) */}
            <div className="rounded-control border border-borderSubtle bg-obsidian p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase text-inkMuted">
                <span>Scoped MCP Keys (SHA-256 Hashed · Shown Once)</span>
                <div className="flex items-center gap-2">
                  <select
                    value={selectedScope}
                    onChange={(e) => setSelectedScope(e.target.value as McpKeyScope)}
                    className="rounded border border-borderSubtle bg-panel px-2 py-0.5 text-[10px] text-ink"
                  >
                    <option value="read_only">read_only (default)</option>
                    <option value="paper_trade">paper_trade</option>
                    <option value="live_trade" disabled={!mcpLiveTradingEnabled || !isWalletVerified}>
                      live_trade {mcpLiveTradingEnabled ? "" : "(disabled)"}
                    </option>
                  </select>
                  <button
                    type="button"
                    onClick={handleIssueKey}
                    className="rounded bg-emeraldAccent px-2 py-0.5 font-bold text-[#06140F] hover:bg-emerald-400"
                  >
                    Issue Key
                  </button>
                </div>
              </div>

              {keyError && <div className="font-mono text-[10px] text-dangerRed">{keyError}</div>}

              {mcpApiKey && (
                <div className="rounded border border-emeraldAccent/40 bg-emeraldBg/40 p-2 space-y-1">
                  <div className="flex items-center justify-between font-mono text-[10px] text-emeraldAccent">
                    <span>Copy now — this raw key will not be shown again:</span>
                    <button
                      type="button"
                      onClick={copyKey}
                      className="inline-flex items-center gap-1 underline"
                    >
                      {copiedKey ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <div className="font-mono text-[11px] text-ink break-all">{mcpApiKey}</div>
                </div>
              )}

              {mcpKeys.length > 0 && (
                <div className="space-y-1 pt-1">
                  {mcpKeys.slice(0, 4).map((k) => (
                    <div
                      key={k.keyId}
                      className="flex items-center justify-between font-mono text-[10px] text-inkMuted"
                    >
                      <span>
                        {k.prefix} · <strong className="text-ink">{k.scope}</strong> · {k.status}
                      </span>
                      {k.status === "active" && (
                        <button
                          type="button"
                          onClick={() => revokeMcpKey(k.keyId)}
                          className="text-dangerRed hover:underline"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={mcpLoading}
                onClick={() => testMcpTool("capdesk_get_portfolio", {})}
                className="inline-flex items-center gap-1.5 rounded-control border border-borderSubtle bg-obsidian px-3 py-1.5 font-mono text-[11px] text-emeraldAccent hover:border-emeraldAccent"
              >
                <Play className="h-3 w-3" /> Test `capdesk_get_portfolio`
              </button>
              <button
                type="button"
                disabled={mcpLoading}
                onClick={runPaperPlaygroundTrade}
                className="inline-flex items-center gap-1.5 rounded-control border border-borderSubtle bg-obsidian px-3 py-1.5 font-mono text-[11px] text-skyAccent hover:border-skyAccent"
              >
                <Play className="h-3 w-3" /> Paper Playground Trade ($10 SPYx)
              </button>
            </div>

            <pre className="max-h-[240px] overflow-auto rounded-control border border-borderSubtle bg-obsidian p-3 font-mono text-[11px] text-inkMuted">
              {mcpLoading
                ? "Running Streamable HTTP / Paper Playground check..."
                : mcpOutput ||
                  JSON.stringify(
                    {
                      transport: "POST /api/mcp (Streamable HTTP)",
                      discovery: "GET /api/mcp/discovery",
                      headers: {
                        "MCP-Protocol-Version": "2025-11-25",
                        "x-capdesk-api-key": "<YOUR_CAPDESK_MCP_KEY>",
                      },
                      defaultScope: "read_only",
                      liveTradingEnabled: mcpLiveTradingEnabled,
                    },
                    null,
                    2
                  )}
            </pre>
          </section>
        </div>

        {/* x402 Solana Micropayments & Solana Agent Registry Card */}
        <section className="rounded-panel border border-borderSubtle bg-panel p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-borderSubtle pb-3">
            <div>
              <h2 className="font-mono text-[12px] font-semibold uppercase tracking-wider text-ink">
                x402 Solana HTTP 402 Challenge Demo (`/api/x402/signal`) &amp; Agent Registry
              </h2>
              <p className="mt-0.5 text-[12px] text-inkMuted">
                External AI agents pay $0.01 USDC on Solana via HTTP 402 for CapDesk&apos;s live
                CoinGecko + Multi-DEX stock signal — zero subscriptions or API keys.
              </p>
            </div>
            <a
              href="/.well-known/agent.json"
              target="_blank"
              rel="noreferrer"
              className="rounded-control border border-emeraldAccent/40 bg-emeraldBg px-3 py-1.5 font-mono text-[11px] font-semibold text-emeraldAccent hover:bg-emeraldAccent hover:text-[#06140F] transition-colors"
            >
              View Agent Registry Card (`/.well-known/agent.json`) →
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={x402Loading}
              onClick={() => testX402(false)}
              className="inline-flex items-center gap-1.5 rounded-control border border-amberWarn/40 bg-amberBg px-3 py-1.5 font-mono text-[11px] font-semibold text-amberWarn hover:bg-amberWarn hover:text-[#1A1202]"
            >
              <Play className="h-3 w-3" /> Test HTTP 402 Challenge
            </button>
            <button
              type="button"
              disabled={x402Loading}
              onClick={() => testX402(true)}
              className="inline-flex items-center gap-1.5 rounded-control border border-borderSubtle bg-obsidian px-3 py-1.5 font-mono text-[11px] text-emeraldAccent hover:border-emeraldAccent"
            >
              <Play className="h-3 w-3" /> Unlock Live Signal (Owner Key)
            </button>
            {x402Status !== null && (
              <span
                className={`ml-auto rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                  x402Status === 402
                    ? "bg-amberBg text-amberWarn"
                    : x402Status === 200
                    ? "bg-emeraldBg text-emeraldAccent"
                    : "bg-dangerBg text-dangerRed"
                }`}
              >
                HTTP {x402Status}
              </span>
            )}
          </div>

          {x402Output && (
            <pre className="max-h-[240px] overflow-auto rounded-control border border-borderSubtle bg-obsidian p-3 font-mono text-[11px] text-inkMuted">
              {x402Output}
            </pre>
          )}
        </section>
      </main>
    </div>
  );
}
