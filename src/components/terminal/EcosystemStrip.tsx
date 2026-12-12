"use client";

import React, { useEffect, useState } from "react";
import { Activity, ExternalLink, Layers } from "lucide-react";
import type { EcosystemIntel } from "@/lib/solana-ecosystem";

interface EcosystemStripProps {
  symbol: string;
  priceUsd: number;
}

function fmtCompactUsd(n: number): string {
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

export function EcosystemStrip({ symbol, priceUsd }: EcosystemStripProps) {
  const [intel, setIntel] = useState<EcosystemIntel | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ symbol });
        if (priceUsd > 0) qs.set("priceUsd", String(priceUsd));
        const res = await fetch(`/api/ecosystem?${qs.toString()}`);
        const json = await res.json();
        if (active && json.intel) setIntel(json.intel as EcosystemIntel);
      } catch {
        // Non-fatal
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [symbol, priceUsd]);

  const spread = intel?.executionSpread;

  return (
    <div className="grid grid-cols-1 gap-3 border-t border-borderSubtle pt-4 md:grid-cols-2">
      {/* Live Solana DEX Execution vs CoinGecko Spot Spread Guardrail */}
      <div className="rounded-control border border-borderSubtle bg-obsidian p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-skyAccent">
            <Activity className="h-3.5 w-3.5" />
            On-Chain Spread Guardrail
          </span>
          {spread && (
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                spread.status === "quarantine"
                  ? "bg-dangerBg text-dangerRed"
                  : spread.status === "elevated"
                  ? "bg-amberBg text-amberWarn"
                  : "bg-emeraldBg text-emeraldAccent"
              }`}
            >
              {spread.spreadPct >= 0 ? "+" : ""}
              {spread.spreadPct.toFixed(2)}% ({spread.status})
            </span>
          )}
        </div>

        {loading ? (
          <div className="font-mono text-[11px] text-inkMuted">Checking Solana DEX execution spread...</div>
        ) : spread ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[12px] tabular-nums">
            <div>
              <span className="text-inkMuted">DEX Quote: </span>
              <strong className="text-ink">${spread.solanaDexPriceUsd.toFixed(2)}</strong>
            </div>
            <div className="text-[11px] text-inkMuted">
              Route: {spread.routeLabel} (impact {spread.priceImpactPct}%)
            </div>
          </div>
        ) : (
          <div className="font-mono text-[11px] text-inkMuted">
            Live spread check queued for next quote.
          </div>
        )}
      </div>

      {/* Multi-DEX Liquidity Radar (Raydium, Orca, Meteora) + Kamino */}
      <div className="rounded-control border border-borderSubtle bg-obsidian p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emeraldAccent">
            <Layers className="h-3.5 w-3.5" />
            Solana DEX Pools (
            <a
              href="https://www.coingecko.com/en/api?utm_source=capdesk&utm_medium=referral"
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-inkPrimary"
            >
              CoinGecko On-Chain
            </a>
            )
          </span>
          <a
            href={intel?.kaminoPortalUrl ?? "https://app.kamino.finance/"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-[10px] text-inkMuted hover:text-emeraldAccent"
          >
            Kamino Yield
            <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </div>

        {loading ? (
          <div className="font-mono text-[11px] text-inkMuted">Scanning Raydium, Orca &amp; Meteora...</div>
        ) : intel && intel.dexPools.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
            {intel.dexPools.slice(0, 3).map((p, idx) => (
              <span
                key={`${p.address}_${idx}`}
                className="rounded border border-borderSubtle bg-panel px-2 py-1 text-ink tabular-nums"
              >
                <strong className="text-emeraldAccent">{p.dex}</strong> · TVL{" "}
                {fmtCompactUsd(p.liquidityUsd)}
              </span>
            ))}
          </div>
        ) : (
          <div className="font-mono text-[11px] text-inkMuted">
            Routed across Solana DEX liquidity via Jupiter.
          </div>
        )}
      </div>
    </div>
  );
}
