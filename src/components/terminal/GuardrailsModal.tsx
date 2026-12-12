"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ShieldAlert, Snowflake, X } from "lucide-react";
import { useVeilAgent } from "@/context/VeilAgentContext";

interface GuardrailsModalProps {
  open: boolean;
  onClose: () => void;
}

export function GuardrailsModal({ open, onClose }: GuardrailsModalProps) {
  const { policy, spend, updatePolicy } = useVeilAgent();

  const [perTx, setPerTx] = useState(policy.perTxQuarantineMaxUsd);
  const [daily, setDaily] = useState(policy.dailyLimitUsd);
  const [weekly, setWeekly] = useState(policy.weeklyLimitUsd);
  const [volPct, setVolPct] = useState(policy.maxVolatility24hPct);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setPerTx(policy.perTxQuarantineMaxUsd);
      setDaily(policy.dailyLimitUsd);
      setWeekly(policy.weeklyLimitUsd);
      setVolPct(policy.maxVolatility24hPct);
    }
  }, [open, policy]);

  if (!open || typeof document === "undefined") return null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await updatePolicy({
        perTxQuarantineMaxUsd: Math.max(1, perTx),
        dailyLimitUsd: Math.max(1, daily),
        weeklyLimitUsd: Math.max(1, weekly),
        maxVolatility24hPct: Math.max(1, volPct),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-[480px] rounded-panel border border-borderSubtle bg-panel p-6 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-borderSubtle pb-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amberWarn" />
            <h2 className="font-mono text-[13px] font-bold uppercase tracking-wider text-ink">
              Edit Agent Spend Caps &amp; Guardrails
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-inkMuted hover:text-ink"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-control border border-borderSubtle bg-obsidian p-3 font-mono text-[11px] flex justify-between">
          <span className="text-inkMuted">Rolling 24h Spend</span>
          <span className="text-ink tabular-nums">
            ${spend.dailySpentUsd.toFixed(2)} / ${policy.dailyLimitUsd}
          </span>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-[12px] text-inkMuted">
                Per-Tx Auto-Approve Cap ($)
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
              <label className="block text-[12px] text-inkMuted">Daily Spend Cap ($)</label>
              <input
                type="number"
                min={1}
                value={daily}
                onChange={(e) => setDaily(Number(e.target.value) || 0)}
                className="h-10 w-full rounded-control border border-borderSubtle bg-obsidian px-3 font-mono text-[14px] text-ink focus:border-emeraldAccent focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[12px] text-inkMuted">Weekly Spend Cap ($)</label>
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
                CoinGecko 24h Volatility Cap (±%)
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

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-borderSubtle pt-4">
            <button
              type="button"
              onClick={() => updatePolicy({ isFrozen: !policy.isFrozen })}
              className={`inline-flex h-10 items-center gap-1.5 rounded-control px-3 font-mono text-[11px] font-bold uppercase ${
                policy.isFrozen
                  ? "bg-emeraldAccent text-[#06140F]"
                  : "border border-dangerRed bg-dangerBg text-dangerRed hover:bg-dangerRed hover:text-white"
              }`}
            >
              <Snowflake className="h-3.5 w-3.5" />
              {policy.isFrozen ? "Unfreeze Agent" : "Emergency Freeze"}
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-control border border-borderSubtle px-4 text-[13px] text-inkMuted hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-10 rounded-control bg-emeraldAccent px-4 font-mono text-[12px] font-bold uppercase text-[#06140F] hover:bg-emerald-400"
              >
                {saving ? "Saving..." : "Save Caps"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
