"use client";

import React, { useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Send, ShieldAlert, CheckCircle2, XCircle, ExternalLink } from "lucide-react";
import { useVeilAgent } from "@/context/VeilAgentContext";
import { USDC_MINT, type StockMeta } from "@/lib/stocks";
import type { JupiterQuote } from "@/lib/jupiter";

interface LiveQuotePreview {
  side: "buy" | "sell";
  stock: StockMeta;
  amountUsd: number;
  priceUsd: number;
  quote: JupiterQuote;
  resolved?: "signed" | "cancelled";
}

interface QuarantineAction {
  type: "QUARANTINE_TRADE";
  side: "buy" | "sell";
  stock: StockMeta;
  amountUsd: number;
  estimatedShares: number;
  priceUsd: number;
  change24hPct: number;
  resolved?: "approved" | "rejected";
}

interface ChatItem {
  id: string;
  role: "user" | "agent";
  text: string;
  engine?: string;
  sourceEndpoint?: string;
  quarantine?: QuarantineAction;
  liveQuote?: LiveQuotePreview;
  reasons?: string[];
  txSig?: string;
}

const QUICK_PROMPTS = [
  "Compare NVDAx vs SPYx right now",
  "Buy $20 SPYx now",
  "Buy $100 TSLAx now",
  "DCA $20 into NVDAx every 20 mins",
];

export function CopilotPanel({ onSelectStock }: { onSelectStock?: (symbol: string) => void }) {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const {
    accountId,
    displayCurrency,
    currencySymbol,
    fxRate,
    executionMode,
    paperCashUsd,
    holdings,
    rules,
    policy,
    spend,
    updatePolicy,
    executePaperOrder,
    recordLiveOrder,
    addRule,
  } = useVeilAgent();

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: "welcome",
      role: "agent",
      engine: "Gemini LLM + CoinGecko Guarded Copilot",
      text: 'Ask any market question (powered by Gemini + live CoinGecko data), place a guarded trade (<= $25 auto-approved, > $25 quarantined for approval), or create an automated DCA / dip-buy rule.',
    },
  ]);

  async function prepareOrExecuteTrade(params: {
    side: "buy" | "sell";
    stock: StockMeta;
    amountUsd: number;
    priceUsd: number;
  }): Promise<{
    ok: boolean;
    message: string;
    liveQuote?: LiveQuotePreview;
  }> {
    if (executionMode === "paper") {
      return await executePaperOrder({
        side: params.side,
        symbol: params.stock.symbol,
        amountUsd: params.amountUsd,
        priceUsd: params.priceUsd,
        source: "copilot",
      });
    }

    // Live Solana mode: fetch live Jupiter quote FIRST so user sees exact output/impact before wallet popup
    const inputMint = params.side === "buy" ? USDC_MINT : params.stock.mint;
    const outputMint = params.side === "buy" ? params.stock.mint : USDC_MINT;
    const rawAmount =
      params.side === "buy"
        ? String(Math.floor(params.amountUsd * 1e6))
        : String(Math.floor((params.amountUsd / params.priceUsd) * 10 ** params.stock.decimals));

    const qs = new URLSearchParams({
      inputMint,
      outputMint,
      amount: rawAmount,
      slippageBps: "100",
    });
    const res = await fetch(`/api/quote?${qs.toString()}`);
    const quote = await res.json();
    if (!res.ok) {
      return { ok: false, message: quote.message || "Could not fetch Jupiter quote." };
    }

    return {
      ok: true,
      message: "Live Jupiter route ready — review the exact output and sign in your Solana wallet:",
      liveQuote: {
        side: params.side,
        stock: params.stock,
        amountUsd: params.amountUsd,
        priceUsd: params.priceUsd,
        quote: quote as JupiterQuote,
      },
    };
  }

  async function handleSignLiveQuote(msgId: string, lq: LiveQuotePreview) {
    if (!connected || !publicKey) {
      setMessages((prev) => [
        ...prev,
        {
          id: `w_${Date.now()}`,
          role: "agent",
          engine: "Solana Wallet",
          text: "Connect your Phantom, Solflare, or Backpack wallet in the top bar first to sign this Jupiter swap.",
        },
      ]);
      return;
    }

    setBusy(true);
    try {
      const inputMint = lq.side === "buy" ? USDC_MINT : lq.stock.mint;
      const outputMint = lq.side === "buy" ? lq.stock.mint : USDC_MINT;
      const res = await fetch("/api/swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account: publicKey.toBase58(),
          inputMint,
          outputMint,
          amount: lq.quote.inAmount,
          slippageBps: 100,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Swap build failed.");

      const bytes = Uint8Array.from(atob(data.transaction), (c) => c.charCodeAt(0));
      const tx = VersionedTransaction.deserialize(bytes);
      const sig = await sendTransaction(tx, connection, { skipPreflight: false });

      const outShares =
        lq.side === "buy"
          ? Number(lq.quote.outAmount) / 10 ** lq.stock.decimals
          : lq.amountUsd / lq.priceUsd;

      recordLiveOrder({
        side: lq.side,
        symbol: lq.stock.symbol,
        amountUsd: lq.amountUsd,
        shares: outShares,
        priceUsd: lq.priceUsd,
        txSig: sig,
        source: "copilot",
      });

      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === msgId && m.liveQuote
            ? { ...m, liveQuote: { ...m.liveQuote, resolved: "signed" as const } }
            : m
        ),
        {
          id: `sig_${Date.now()}`,
          role: "agent",
          engine: "Jupiter Solana Mainnet",
          text: `Live Solana Swap Confirmed — ${lq.side.toUpperCase()} $${lq.amountUsd.toFixed(2)} ${lq.stock.symbol}.`,
          txSig: sig,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `sigerr_${Date.now()}`,
          role: "agent",
          engine: "Solana Wallet",
          text: err instanceof Error ? err.message : "Transaction cancelled or failed.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function sendPrompt(promptText: string) {
    const clean = promptText.trim();
    if (!clean || busy) return;

    setMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: "user", text: clean }]);
    setInput("");
    setBusy(true);

    const holdingSummary =
      Object.values(holdings)
        .map((h) => `${h.symbol}: ${h.shares.toFixed(4)} sh (avg $${h.avgCostUsd.toFixed(2)})`)
        .join(", ") || "None";
    const portfolioSummary = `Paper Cash: $${paperCashUsd.toFixed(2)} | Holdings: ${holdingSummary} | Active Rules: ${rules.filter((r) => r.active).length}`;

    try {
      const res = await fetch("/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          prompt: clean,
          currencyCode: displayCurrency,
          fxRate,
          policy,
          spend,
          portfolioSummary,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Copilot request failed.");

      if (data.intent?.stock?.symbol && onSelectStock) {
        onSelectStock(data.intent.stock.symbol);
      }

      if (data.action?.type === "SET_FREEZE") {
        await updatePolicy({ isFrozen: Boolean(data.action.freeze) });
      } else if (data.action?.type === "SET_LIMIT") {
        await updatePolicy({
          dailyLimitUsd: data.action.scope === "daily" ? data.action.limitUsd : policy.dailyLimitUsd,
          weeklyLimitUsd: data.action.scope === "weekly" ? data.action.limitUsd : policy.weeklyLimitUsd,
          perTxQuarantineMaxUsd:
            data.action.scope === "per_tx" ? data.action.limitUsd : policy.perTxQuarantineMaxUsd,
        });
      } else if (data.action?.type === "ADD_RULE" && data.action.rule) {
        await addRule(data.action.rule);
      } else if (data.action?.type === "EXECUTE_TRADE") {
        const exec = await prepareOrExecuteTrade({
          side: data.action.side,
          stock: data.action.stock,
          amountUsd: data.action.amountUsd,
          priceUsd: data.action.priceUsd,
        });
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: "agent",
            engine: data.engine,
            text: `${data.reply}\n\n${exec.message}`,
            sourceEndpoint: data.marketSnapshot?.sourceEndpoint,
            liveQuote: exec.liveQuote,
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: "agent",
          engine: data.engine,
          text: data.reply,
          sourceEndpoint: data.marketSnapshot?.sourceEndpoint,
          quarantine: data.action?.type === "QUARANTINE_TRADE" ? data.action : undefined,
          reasons: data.guardrail?.reasons,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: "agent",
          engine: "System",
          text: err instanceof Error ? err.message : "Failed to process command.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveQuarantine(msgId: string, q: QuarantineAction, approve: boolean) {
    if (!approve) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.quarantine
            ? { ...m, quarantine: { ...m.quarantine, resolved: "rejected" } }
            : m
        )
      );
      return;
    }

    setBusy(true);
    try {
      const exec = await prepareOrExecuteTrade({
        side: q.side,
        stock: q.stock,
        amountUsd: q.amountUsd,
        priceUsd: q.priceUsd,
      });

      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === msgId && m.quarantine
            ? { ...m, quarantine: { ...m.quarantine, resolved: "approved" as const } }
            : m
        ),
        {
          id: `qres_${Date.now()}`,
          role: "agent",
          engine: "HitL Approved Execution",
          text: exec.message,
          liveQuote: exec.liveQuote,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex h-[640px] flex-col rounded-panel border border-borderSubtle bg-panel">
      <div className="flex items-center justify-between border-b border-borderSubtle px-4 py-3">
        <div>
          <h2 className="font-mono text-[12px] font-semibold uppercase tracking-wider text-ink">
            AI Stock Copilot (Gemini)
          </h2>
          <p className="text-[11px] text-inkMuted">
            Mode:{" "}
            <span className={executionMode === "live" ? "text-emeraldAccent" : "text-skyAccent"}>
              {executionMode === "live" ? "Live Solana (Jupiter)" : "Paper Sandbox ($10k)"}
            </span>
          </p>
        </div>
        <span className="rounded-control border border-borderSubtle bg-obsidian px-2 py-0.5 font-mono text-[10px] text-inkMuted">
          Cap ≤ ${policy.perTxQuarantineMaxUsd}/tx
        </span>
      </div>

      {/* Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
          >
            <div
              className={`max-w-[94%] rounded-panel px-3.5 py-2.5 text-[13px] leading-relaxed ${
                m.role === "user"
                  ? "bg-emeraldAccent text-[#06140F] font-medium"
                  : "border border-borderSubtle bg-obsidian text-ink"
              }`}
            >
              {m.engine && (
                <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-emeraldAccent">
                  {m.engine}
                </div>
              )}
              <div className="whitespace-pre-line">{m.text}</div>

              {m.sourceEndpoint && (
                <div className="mt-2 border-t border-borderSubtle pt-1.5 font-mono text-[10px] text-inkMuted break-all">
                  CoinGecko Proof: {m.sourceEndpoint}
                </div>
              )}

              {m.txSig && (
                <a
                  href={`https://solscan.io/tx/${m.txSig}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-mono text-[11px] text-emeraldAccent underline"
                >
                  View on Solscan ({m.txSig.slice(0, 8)}...)
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}

              {/* Live Jupiter Pre-Sign Quote Card */}
              {m.liveQuote && (
                <div className="mt-3 rounded-control border border-emeraldAccent/40 bg-emeraldBg/60 p-3 space-y-2 font-mono text-[11px]">
                  <div className="font-bold uppercase text-emeraldAccent">
                    Live Jupiter Swap Quote (Pre-Sign)
                  </div>
                  <div className="flex justify-between">
                    <span className="text-inkMuted">Order</span>
                    <span className="text-ink">
                      {m.liveQuote.side.toUpperCase()} ${m.liveQuote.amountUsd.toFixed(2)}{" "}
                      {m.liveQuote.stock.symbol}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-inkMuted">Est. Output</span>
                    <span className="text-emeraldAccent">
                      {m.liveQuote.side === "buy"
                        ? `${(
                            Number(m.liveQuote.quote.outAmount) /
                            10 ** m.liveQuote.stock.decimals
                          ).toFixed(6)} ${m.liveQuote.stock.symbol}`
                        : `${(Number(m.liveQuote.quote.outAmount) / 1e6).toFixed(2)} USDC`}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-inkMuted">Route / Impact</span>
                    <span className="text-ink">
                      {m.liveQuote.quote.routeLabel} ({m.liveQuote.quote.priceImpactPct.toFixed(2)}%)
                    </span>
                  </div>

                  {m.liveQuote.resolved === "signed" ? (
                    <div className="text-emeraldAccent">Signed &amp; Broadcasted</div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSignLiveQuote(m.id, m.liveQuote!)}
                      className="mt-1 h-9 w-full rounded-control bg-emeraldAccent font-bold uppercase text-[#06140F] hover:bg-emerald-400"
                    >
                      Sign Swap in Solana Wallet
                    </button>
                  )}
                </div>
              )}

              {/* Amber HitL Quarantine Approval Card */}
              {m.quarantine && (
                <div className="mt-3 rounded-control border border-amberWarn/50 bg-amberBg p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-amberWarn">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    HitL Quarantine — Human Approval Required
                  </div>
                  {m.reasons && (
                    <ul className="list-disc pl-4 text-[11px] text-amber-200/90 space-y-0.5">
                      {m.reasons.map((r, idx) => (
                        <li key={idx}>{r}</li>
                      ))}
                    </ul>
                  )}
                  <div className="flex items-center justify-between font-mono text-[11px] text-ink">
                    <span>
                      {m.quarantine.side.toUpperCase()} ${m.quarantine.amountUsd.toFixed(2)}{" "}
                      {m.quarantine.stock.symbol}
                    </span>
                    <span className="text-inkMuted">
                      ~{m.quarantine.estimatedShares.toFixed(5)} shares
                    </span>
                  </div>

                  {m.quarantine.resolved ? (
                    <div className="font-mono text-[11px] uppercase">
                      {m.quarantine.resolved === "approved" ? (
                        <span className="inline-flex items-center gap-1 text-emeraldAccent">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approved &amp; Executed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-inkMuted">
                          <XCircle className="h-3.5 w-3.5" /> Rejected by User
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleResolveQuarantine(m.id, m.quarantine!, true)}
                        className="flex-1 rounded-control bg-amberWarn px-3 py-1.5 font-mono text-[11px] font-bold uppercase text-[#1A1202] hover:bg-amber-400"
                      >
                        Approve Execution
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleResolveQuarantine(m.id, m.quarantine!, false)}
                        className="rounded-control border border-borderSubtle bg-panel px-3 py-1.5 font-mono text-[11px] font-semibold uppercase text-inkMuted hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="font-mono text-[11px] text-inkMuted animate-pulse">
            Querying Gemini LLM &amp; live CoinGecko market data...
          </div>
        )}
      </div>

      {/* Quick Prompts (localized to selected displayCurrency) */}
      <div className="flex flex-wrap gap-1.5 border-t border-borderSubtle px-3 py-2">
        {[
          "Compare NVDAx vs SPYx right now",
          `Buy ${currencySymbol}${Math.round(20 * fxRate).toLocaleString("en-US")} SPYx now`,
          `Buy ${currencySymbol}${Math.round(100 * fxRate).toLocaleString("en-US")} TSLAx now`,
          `DCA ${currencySymbol}${Math.round(20 * fxRate).toLocaleString("en-US")} into NVDAx every 20 mins`,
        ].map((q) => (
          <button
            key={q}
            type="button"
            disabled={busy}
            onClick={() => sendPrompt(q)}
            className="rounded-control border border-borderSubtle bg-obsidian px-2 py-1 font-mono text-[10px] text-inkMuted hover:border-emeraldAccent hover:text-emeraldAccent transition-colors"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendPrompt(input);
        }}
        className="flex items-center gap-2 border-t border-borderSubtle p-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask Gemini anything or type "Buy $50 NVDAx below $135"...'
          className="h-10 flex-1 rounded-control border border-borderSubtle bg-obsidian px-3 text-[13px] text-ink placeholder:text-inkMuted/60 focus:border-emeraldAccent focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-emeraldAccent text-[#06140F] hover:bg-emerald-400 disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </section>
  );
}
