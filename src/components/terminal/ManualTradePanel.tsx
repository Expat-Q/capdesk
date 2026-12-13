"use client";

import React, { useState } from "react";
import { Clock, TrendingDown, Zap } from "lucide-react";
import { useVeilAgent } from "@/context/VeilAgentContext";
import { findStock, SOLANA_STOCKS } from "@/lib/stocks";

interface ManualTradePanelProps {
  selectedSymbol: string;
  livePriceUsd: number;
}

const DCA_INTERVALS = [
  { label: "5m", mins: 5 },
  { label: "20m", mins: 20 },
  { label: "1h", mins: 60 },
  { label: "Daily", mins: 1440 },
  { label: "Weekly", mins: 10080 },
];

export function ManualTradePanel({ selectedSymbol, livePriceUsd }: ManualTradePanelProps) {
  const {
    executePaperOrder,
    addRule,
    policy,
    displayCurrency,
    currencySymbol,
    fxRate,
    formatMoney,
  } = useVeilAgent();
  const stock = findStock(selectedSymbol) ?? SOLANA_STOCKS[0];

  const [mode, setMode] = useState<"instant" | "dca" | "dip">("dca");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amountInput, setAmountInput] = useState<string>("20");
  const [intervalMinutes, setIntervalMinutes] = useState<number>(20);
  const [executeFirstNow, setExecuteFirstNow] = useState<boolean>(true);
  const [dipPrice, setDipPrice] = useState<string>(
    livePriceUsd > 0 ? (livePriceUsd * 0.97).toFixed(2) : "125"
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const numericLocal = Math.max(0, Number(amountInput) || 0);
  const computedUsd = displayCurrency === "USD" ? numericLocal : Number((numericLocal / Math.max(0.0001, fxRate)).toFixed(2));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const amt = Math.max(1, computedUsd);
    const localTag =
      displayCurrency === "USD"
        ? `$${amt.toFixed(2)}`
        : `${currencySymbol}${numericLocal.toLocaleString("en-US")} (~$${amt.toFixed(2)})`;
    setBusy(true);
    setStatusMsg(null);
    try {
      if (mode === "instant") {
        if (policy.isFrozen) {
          setStatusMsg("Blocked: Emergency Freeze is active.");
          return;
        }
        const res = await executePaperOrder({
          side,
          symbol: stock.symbol,
          amountUsd: amt,
          priceUsd: livePriceUsd,
          source: "manual",
        });
        setStatusMsg(res.message);
      } else if (mode === "dca") {
        const label =
          intervalMinutes < 60
            ? `every ${intervalMinutes}m`
            : intervalMinutes < 1440
            ? `every ${Math.round(intervalMinutes / 60)}h`
            : intervalMinutes === 1440
            ? "daily"
            : "weekly";
        await addRule({
          kind: "dca",
          stockSymbol: stock.symbol,
          stockId: stock.id,
          amountUsd: amt,
          intervalMinutes,
          cadenceLabel: label,
          summary: `DCA ${localTag} into ${stock.symbol} (${label})`,
          executeImmediately: executeFirstNow,
        });
        setStatusMsg(
          executeFirstNow
            ? `24/7 DCA rule saved (${localTag} ${label}) & first buy evaluated immediately!`
            : `24/7 DCA rule saved (${localTag} ${label}) — server worker will run it even if you close this tab.`
        );
      } else {
        const target = Math.max(0.01, Number(dipPrice) || livePriceUsd * 0.97);
        await addRule({
          kind: "dip_buy",
          stockSymbol: stock.symbol,
          stockId: stock.id,
          amountUsd: amt,
          triggerPriceUsd: target,
          summary: `Buy ${localTag} ${stock.symbol} below $${target.toFixed(2)}`,
        });
        setStatusMsg(`Dip-Buy rule saved — server worker monitors CoinGecko spot 24/7.`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 p-4">
      {/* Sub-mode switcher */}
      <div className="grid grid-cols-3 gap-1 rounded-control border border-borderSubtle bg-obsidian p-1 font-mono text-[10px]">
        <button
          type="button"
          onClick={() => setMode("dca")}
          className={`flex items-center justify-center gap-1 rounded-[3px] py-2 font-semibold uppercase ${
            mode === "dca" ? "bg-panelAlt text-emeraldAccent" : "text-inkMuted hover:text-ink"
          }`}
        >
          <Clock className="h-3 w-3" /> 24/7 DCA
        </button>
        <button
          type="button"
          onClick={() => setMode("dip")}
          className={`flex items-center justify-center gap-1 rounded-[3px] py-2 font-semibold uppercase ${
            mode === "dip" ? "bg-panelAlt text-emeraldAccent" : "text-inkMuted hover:text-ink"
          }`}
        >
          <TrendingDown className="h-3 w-3" /> Dip-Buy
        </button>
        <button
          type="button"
          onClick={() => setMode("instant")}
          className={`flex items-center justify-center gap-1 rounded-[3px] py-2 font-semibold uppercase ${
            mode === "instant" ? "bg-panelAlt text-emeraldAccent" : "text-inkMuted hover:text-ink"
          }`}
        >
          <Zap className="h-3 w-3" /> Instant
        </button>
      </div>

      <div className="rounded-control border border-borderSubtle bg-obsidian px-3 py-2 flex items-center justify-between font-mono text-[12px]">
        <span className="text-inkMuted">Selected Stock</span>
        <span className="font-bold text-ink">
          {stock.symbol} · {livePriceUsd > 0 ? formatMoney(livePriceUsd) : "—"}
        </span>
      </div>

      {mode === "instant" && (
        <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
          {(["buy", "sell"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSide(s)}
              className={`h-9 rounded-control border font-bold uppercase ${
                side === s
                  ? s === "buy"
                    ? "border-emeraldAccent bg-emeraldBg text-emeraldAccent"
                    : "border-dangerRed bg-dangerBg text-dangerRed"
                  : "border-borderSubtle bg-obsidian text-inkMuted"
              }`}
            >
              {s} {stock.symbol}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[12px] text-inkMuted">
          <label>
            Order Amount ({displayCurrency} {currencySymbol})
          </label>
          {displayCurrency !== "USD" && (
            <span className="font-mono text-[11px] text-emeraldAccent">
              ≈ ${computedUsd.toFixed(2)} USDC
            </span>
          )}
        </div>
        <input
          type="number"
          min={1}
          step="any"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
        />
      </div>

      {mode === "dca" && (
        <>
          <div className="space-y-1.5">
            <label className="block text-[12px] text-inkMuted">Autonomous Interval</label>
            <div className="grid grid-cols-5 gap-1 font-mono text-[11px]">
              {DCA_INTERVALS.map((iv) => (
                <button
                  key={iv.mins}
                  type="button"
                  onClick={() => setIntervalMinutes(iv.mins)}
                  className={`h-9 rounded-control border font-semibold ${
                    intervalMinutes === iv.mins
                      ? "border-emeraldAccent bg-emeraldAccent text-[#06140F]"
                      : "border-borderSubtle bg-obsidian text-inkMuted hover:text-ink"
                  }`}
                >
                  {iv.label}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-[12px] text-inkMuted cursor-pointer">
            <input
              type="checkbox"
              checked={executeFirstNow}
              onChange={(e) => setExecuteFirstNow(e.target.checked)}
              className="accent-emeraldAccent"
            />
            Execute first DCA buy immediately (then repeat automatically)
          </label>
        </>
      )}

      {mode === "dip" && (
        <div className="space-y-1.5">
          <label className="block text-[12px] text-inkMuted">
            Trigger Buy When CoinGecko Price Drops Below (USD)
          </label>
          <input
            type="number"
            min={0.01}
            step="any"
            value={dipPrice}
            onChange={(e) => setDipPrice(e.target.value)}
            className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
          />
        </div>
      )}

      <button
        type="submit"
        disabled={busy}
        className="h-11 w-full rounded-control bg-emeraldAccent font-mono text-[12px] font-bold uppercase text-[#06140F] hover:bg-emerald-400 disabled:opacity-40"
      >
        {busy
          ? "Saving..."
          : mode === "instant"
          ? `Execute ${side.toUpperCase()} ${currencySymbol}${amountInput} ${stock.symbol}`
          : mode === "dca"
          ? `Start 24/7 DCA (${currencySymbol}${amountInput} ${stock.symbol})`
          : `Create 24/7 Dip-Buy Rule`}
      </button>

      {statusMsg && (
        <div
          className={`rounded-control border p-3 text-[12px] ${
            statusMsg.toLowerCase().startsWith("blocked")
              ? "border-dangerRed/50 bg-dangerBg text-dangerRed"
              : "border-emeraldAccent/30 bg-emeraldBg/70 text-emeraldAccent"
          }`}
        >
          {statusMsg}
        </div>
      )}
    </form>
  );
}
