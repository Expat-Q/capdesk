import { NextRequest, NextResponse } from "next/server";
import { fetchStockMarketSnapshot } from "@/lib/coingecko";
import { getEcosystemIntel } from "@/lib/solana-ecosystem";
import { findStock } from "@/lib/stocks";

export async function GET(req: NextRequest) {
  try {
    const symbol = req.nextUrl.searchParams.get("symbol") ?? "NVDAx";
    const priceParam = Number(req.nextUrl.searchParams.get("priceUsd") ?? 0);
    const stock = findStock(symbol);
    if (!stock) {
      return NextResponse.json({ message: `Unsupported symbol: ${symbol}` }, { status: 400 });
    }

    let onChainPrice = priceParam;
    if (!Number.isFinite(onChainPrice) || onChainPrice <= 0) {
      const snap = await fetchStockMarketSnapshot(stock, 1);
      onChainPrice = snap.priceUsd;
    }

    const intel = await getEcosystemIntel(stock.symbol, onChainPrice);
    return NextResponse.json({ intel });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load Solana ecosystem intel.";
    return NextResponse.json({ message }, { status: 500 });
  }
}
