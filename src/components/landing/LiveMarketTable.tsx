"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { SOLANA_STOCKS, type StockMeta } from "@/lib/stocks";

interface TickerRow {
  stock: StockMeta;
  priceUsd: number;
  change24hPct: number;
  volume24hUsd: number;
}

export function LiveMarketTable() {
  const [tickers, setTickers] = useState<TickerRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch("/api/stocks")
      .then((r) => r.json())
      .then((json) => {
        if (active && Array.isArray(json.tickers)) {
          setTickers(json.tickers as TickerRow[]);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const bySymbol = new Map(tickers.map((t) => [t.stock.symbol, t]));

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-inkMuted">
            Live Markets · Solana Mainnet
          </p>
          <h2 className="mt-1 text-[22px] font-semibold tracking-tight text-ink">
            Tokenized U.S. Equities (xStocks)
          </h2>
        </div>
        <Link
          href="/terminal"
          className="inline-flex items-center gap-1 font-mono text-[12px] text-emeraldAccent hover:underline"
        >
          Open Full Terminal
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="overflow-x-auto rounded-panel border border-borderSubtle bg-panel">
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className="border-b border-borderSubtle font-mono text-[11px] uppercase tracking-wider text-inkMuted">
              <th className="px-5 py-3.5 font-medium">Asset</th>
              <th className="px-4 py-3.5 font-medium">Sector</th>
              <th className="px-4 py-3.5 text-right font-medium">Spot (CoinGecko)</th>
              <th className="px-4 py-3.5 text-right font-medium">24h Change</th>
              <th className="px-4 py-3.5 text-right font-medium">24h Volume</th>
              <th className="px-5 py-3.5 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/70 text-[13px]">
            {SOLANA_STOCKS.map((stock) => {
              const live = bySymbol.get(stock.symbol);
              const isPos = (live?.change24hPct ?? 0) >= 0;
              return (
                <tr
                  key={stock.id}
                  className="group transition-colors hover:bg-obsidian/60"
                >
                  <td className="px-5 py-3.5">
                    <Link
                      href={`/terminal?symbol=${stock.symbol}`}
                      className="flex items-center gap-3"
                    >
                      <img
                        src={stock.logoUrl}
                        alt={stock.company}
                        className="h-7 w-7 rounded-full border border-borderSubtle object-cover shrink-0"
                      />
                      <div>
                        <div className="font-semibold text-ink group-hover:text-emeraldAccent transition-colors">
                          {stock.company}
                        </div>
                        <div className="font-mono text-[11px] text-inkMuted">{stock.symbol}</div>
                      </div>
                    </Link>
                  </td>
                  <td className="px-4 py-3.5 text-inkMuted">{stock.sector}</td>
                  <td className="px-4 py-3.5 text-right font-mono font-medium text-ink tabular-nums">
                    {live
                      ? `$${live.priceUsd.toLocaleString("en-US", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}`
                      : loading
                      ? "—"
                      : "—"}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                    {live ? (
                      <span className={isPos ? "text-emeraldAccent" : "text-dangerRed"}>
                        {isPos ? "+" : ""}
                        {live.change24hPct.toFixed(2)}%
                      </span>
                    ) : (
                      <span className="text-inkMuted">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono text-inkMuted tabular-nums">
                    {live && live.volume24hUsd > 0
                      ? `$${(live.volume24hUsd / 1e6).toFixed(2)}M`
                      : "—"}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <Link
                      href={`/terminal?symbol=${stock.symbol}`}
                      className="inline-flex items-center gap-1 rounded-control border border-borderSubtle bg-obsidian px-3 py-1.5 font-mono text-[11px] font-medium text-ink hover:border-emeraldAccent hover:text-emeraldAccent transition-colors"
                    >
                      Trade
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
