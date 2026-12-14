"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { CHART_CURRENCIES } from "@/lib/coingecko";

const CURRENCY_NAMES: Record<string, string> = {
  USD: "US Dollar",
  NGN: "Nigerian Naira",
  EUR: "Euro",
  GBP: "British Pound",
  INR: "Indian Rupee",
  BRL: "Brazilian Real",
  ARS: "Argentine Peso",
  TRY: "Turkish Lira",
  PHP: "Philippine Peso",
  MXN: "Mexican Peso",
};

interface CurrencyDropdownProps {
  value: string;
  onChange: (code: string) => void;
}

export function CurrencyDropdown({ value, onChange }: CurrencyDropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const selected =
    CHART_CURRENCIES.find((c) => c.code === value.toUpperCase()) ?? CHART_CURRENCIES[0];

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
        aria-label="Chart Display Currency"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${
          open
            ? "border-emeraldAccent bg-panelAlt text-emeraldAccent"
            : "border-borderSubtle bg-obsidian text-ink hover:border-inkMuted/60"
        }`}
      >
        <Globe className="h-3.5 w-3.5 text-inkMuted shrink-0" />
        <span>{selected.code}</span>
        <span className="text-inkMuted">({selected.symbol})</span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-inkMuted transition-transform ${
            open ? "rotate-180 text-emeraldAccent" : ""
          }`}
        />
      </button>

      {open && (
        <ul
          role="listbox"
          className="dark-scrollbar absolute right-0 z-40 mt-1.5 w-52 max-h-72 overflow-y-auto rounded-panel border border-borderSubtle bg-panel py-1 shadow-2xl"
        >
          {CHART_CURRENCIES.map((c) => {
            const isActive = c.code === selected.code;
            return (
              <li key={c.code} role="option" aria-selected={isActive}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(c.code);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                    isActive ? "bg-panelAlt" : "hover:bg-obsidian"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-ink">
                      <span>{c.code}</span>
                      <span className="text-inkMuted">{c.symbol}</span>
                    </div>
                    <div className="truncate text-[11px] text-inkMuted">
                      {CURRENCY_NAMES[c.code] ?? c.code}
                    </div>
                  </div>
                  {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emeraldAccent" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
