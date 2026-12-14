"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { SOLANA_STOCKS } from "@/lib/stocks";
import type { LiveStockTicker } from "@/lib/coingecko";
import { useVeilAgent } from "@/context/VeilAgentContext";

interface StockDropdownProps {
  selectedSymbol: string;
  tickers: LiveStockTicker[];
  onSelect: (symbol: string) => void;
}

export function StockDropdown({ selectedSymbol, tickers, onSelect }: StockDropdownProps) {
  const { formatMoney } = useVeilAgent();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  const selected =
    SOLANA_STOCKS.find((s) => s.symbol.toLowerCase() === selectedSymbol.toLowerCase()) ??
    SOLANA_STOCKS[0];
  const selectedTick = tickers.find((t) => t.stock.symbol === selected.symbol);

  const filteredStocks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SOLANA_STOCKS;
    return SOLANA_STOCKS.filter(
      (s) =>
        s.symbol.toLowerCase().includes(q) ||
        s.ticker.toLowerCase().includes(q) ||
        s.company.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q)
    );
  }, [query]);

  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
        className={`flex items-center gap-3 rounded-control border px-3 py-2 text-left transition-colors ${
          open
            ? "border-emeraldAccent bg-panelAlt"
            : "border-borderSubtle bg-obsidian hover:border-inkMuted/60"
        }`}
      >
        <img
          src={selected.logoUrl}
          alt={selected.company}
          className="h-8 w-8 rounded-full border border-borderSubtle object-cover shrink-0"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-bold text-ink">{selected.company}</span>
            <span className="shrink-0 rounded bg-panelAlt px-1.5 py-0.5 font-mono text-[10px] font-semibold text-inkMuted">
              {selected.symbol}
            </span>
          </div>
          {selectedTick && (
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums whitespace-nowrap">
              <span className="text-ink">{formatMoney(selectedTick.priceUsd)}</span>
              <span
                className={
                  selectedTick.change24hPct >= 0 ? "text-emeraldAccent" : "text-dangerRed"
                }
              >
                {selectedTick.change24hPct >= 0 ? "+" : ""}
                {selectedTick.change24hPct.toFixed(2)}%
              </span>
            </div>
          )}
        </div>
        <ChevronDown
          className={`ml-1 h-4 w-4 shrink-0 text-inkMuted transition-transform ${open ? "rotate-180 text-emeraldAccent" : ""}`}
        />
      </button>

      {open && (
        <div className="absolute left-0 z-40 mt-1.5 w-[300px] sm:w-[340px] rounded-panel border border-borderSubtle bg-panel shadow-2xl overflow-hidden">
          <div className="border-b border-borderSubtle p-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-inkMuted" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${SOLANA_STOCKS.length} Solana xStocks...`}
                className="w-full rounded-control border border-borderSubtle bg-obsidian py-1.5 pl-8 pr-2.5 font-mono text-[11px] text-ink placeholder:text-inkMuted focus:border-emeraldAccent focus:outline-none"
              />
            </div>
          </div>
          <ul role="listbox" className="dark-scrollbar max-h-80 overflow-y-auto py-1">
            {filteredStocks.length === 0 ? (
              <li className="px-3 py-4 text-center font-mono text-[11px] text-inkMuted">
                No matching xStocks found.
              </li>
            ) : (
              filteredStocks.map((s) => {
                const tick = tickers.find((t) => t.stock.symbol === s.symbol);
                const isActive = s.symbol === selected.symbol;
                return (
                  <li key={s.id} role="option" aria-selected={isActive}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(s.symbol);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors ${
                        isActive ? "bg-panelAlt" : "hover:bg-obsidian"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <img
                          src={s.logoUrl}
                          alt={s.company}
                          className="h-6 w-6 rounded-full border border-borderSubtle object-cover shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-semibold text-ink">
                            {s.company}
                          </div>
                          <div className="truncate font-mono text-[10px] text-inkMuted">
                            {s.symbol} · {s.sector}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums whitespace-nowrap">
                        {tick && (
                          <div className="text-right">
                            <div className="text-ink">{formatMoney(tick.priceUsd)}</div>
                            <div
                              className={
                                tick.change24hPct >= 0 ? "text-emeraldAccent" : "text-dangerRed"
                              }
                            >
                              {tick.change24hPct >= 0 ? "+" : ""}
                              {tick.change24hPct.toFixed(1)}%
                            </div>
                          </div>
                        )}
                        {isActive && <Check className="h-3.5 w-3.5 text-emeraldAccent" />}
                      </div>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
