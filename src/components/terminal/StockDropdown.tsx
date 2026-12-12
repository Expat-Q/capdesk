"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { SOLANA_STOCKS } from "@/lib/stocks";
import type { LiveStockTicker } from "@/lib/coingecko";

interface StockDropdownProps {
  selectedSymbol: string;
  tickers: LiveStockTicker[];
  onSelect: (symbol: string) => void;
}

export function StockDropdown({ selectedSymbol, tickers, onSelect }: StockDropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const selected =
    SOLANA_STOCKS.find((s) => s.symbol.toLowerCase() === selectedSymbol.toLowerCase()) ??
    SOLANA_STOCKS[0];
  const selectedTick = tickers.find((t) => t.stock.symbol === selected.symbol);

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
        onClick={() => setOpen((v) => !v)}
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
            <span className="text-[15px] font-bold text-ink">{selected.company}</span>
            <span className="rounded bg-panelAlt px-1.5 py-0.5 font-mono text-[10px] font-semibold text-inkMuted">
              {selected.symbol}
            </span>
          </div>
          {selectedTick && (
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
              <span className="text-ink">${selectedTick.priceUsd.toFixed(2)}</span>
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
          className={`ml-1 h-4 w-4 text-inkMuted transition-transform ${open ? "rotate-180 text-emeraldAccent" : ""}`}
        />
      </button>

      {open && (
        <ul
          role="listbox"
          className="absolute left-0 z-40 mt-1.5 w-[290px] sm:w-[320px] max-h-80 overflow-y-auto rounded-panel border border-borderSubtle bg-panel py-1 shadow-2xl"
        >
          {SOLANA_STOCKS.map((s) => {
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
                      <div className="font-mono text-[10px] text-inkMuted">{s.symbol}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums">
                    {tick && (
                      <div className="text-right">
                        <div className="text-ink">${tick.priceUsd.toFixed(2)}</div>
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
          })}
        </ul>
      )}
    </div>
  );
}
