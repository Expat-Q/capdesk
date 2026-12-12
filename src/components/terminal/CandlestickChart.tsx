"use client";

import React, { useEffect, useRef } from "react";
import { createChart, CandlestickSeries, ColorType, type UTCTimestamp } from "lightweight-charts";
import type { OhlcCandle } from "@/lib/coingecko";

interface CandlestickChartProps {
  candles: OhlcCandle[];
  symbol: string;
}

export function CandlestickChart({ candles, symbol }: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: "#13171D" },
        textColor: "#94A3B8",
        fontFamily: "var(--font-jetbrains-mono), monospace",
      },
      grid: {
        vertLines: { color: "#1D2430" },
        horzLines: { color: "#1D2430" },
      },
      rightPriceScale: {
        borderColor: "#242C38",
      },
      timeScale: {
        borderColor: "#242C38",
        timeVisible: true,
      },
      width: el.clientWidth,
      height: 320,
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#10B981",
      downColor: "#EF4444",
      borderUpColor: "#10B981",
      borderDownColor: "#EF4444",
      wickUpColor: "#10B981",
      wickDownColor: "#EF4444",
    });

    series.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    chart.timeScale().fitContent();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        chart.applyOptions({ width: Math.floor(entry.contentRect.width) });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [candles, symbol]);

  if (candles.length === 0) {
    return (
      <div className="flex h-[320px] items-center justify-center rounded-panel border border-borderSubtle bg-panel font-mono text-[12px] text-inkMuted">
        No OHLCV candles returned for {symbol}.
      </div>
    );
  }

  return <div ref={containerRef} className="relative z-0 w-full overflow-hidden rounded-control" />;
}
