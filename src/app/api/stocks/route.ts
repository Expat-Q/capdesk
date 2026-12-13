import { NextRequest, NextResponse } from "next/server";
import { fetchAllStockTickers, fetchStockMarketSnapshot } from "@/lib/coingecko";
import { findStock, SOLANA_STOCKS } from "@/lib/stocks";

export async function GET(req: NextRequest) {
  try {
    const symbolParam = req.nextUrl.searchParams.get("symbol");
    const currencyParam = req.nextUrl.searchParams.get("currency") ?? "USD";
    const daysParam = Number(req.nextUrl.searchParams.get("days") ?? "30");
    const days: 1 | 7 | 30 | 90 =
      daysParam === 1 || daysParam === 7 || daysParam === 30 || daysParam === 90 ? daysParam : 30;

    if (symbolParam) {
      const stock = findStock(symbolParam) ?? SOLANA_STOCKS[0];
      const snapshot = await fetchStockMarketSnapshot(stock, days, currencyParam);
      return NextResponse.json({ snapshot });
    }

    const tickers = await fetchAllStockTickers();
    return NextResponse.json({ tickers, fetchedAt: Date.now() });
  } catch (err) {
    return NextResponse.json(
      {
        error: "STOCKS_FETCH_FAILED",
        message: err instanceof Error ? err.message : "Failed to load CoinGecko stock data.",
      },
      { status: 502 }
    );
  }
}
