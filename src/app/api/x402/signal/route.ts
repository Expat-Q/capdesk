import { NextRequest, NextResponse } from "next/server";
import { fetchStockMarketSnapshot } from "@/lib/coingecko";
import { getEcosystemIntel } from "@/lib/solana-ecosystem";
import { findStock, USDC_MINT } from "@/lib/stocks";
import { lookupMcpCredentialAuthoritative } from "@/lib/store";

const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PRICE_MICRO_USDC = "10000"; // $0.01 USDC (6 decimals)

/**
 * x402 Protocol on Solana (HTTP 402 Payment Required)
 * Enables external AI agents to pay $0.01 USDC on Solana per call for CapDesk's
 * live CoinGecko + Pyth Wall Street Spread + Raydium/Orca/Meteora liquidity signal.
 */
export async function GET(req: NextRequest) {
  const symbol = req.nextUrl.searchParams.get("symbol") ?? "NVDAx";
  const stock = findStock(symbol);
  if (!stock) {
    return NextResponse.json({ message: `Unknown stock symbol: ${symbol}` }, { status: 400 });
  }

  const apiKey = (req.headers.get("x-capdesk-api-key") ?? "").trim();
  const lookup = apiKey ? await lookupMcpCredentialAuthoritative(apiKey).catch(() => null) : null;
  const ownerAccount = lookup && lookup.ok ? lookup.account : undefined;
  const payTo = process.env.X402_PAY_TO_ADDRESS?.trim() || "Configure_X402_PAY_TO_ADDRESS_in_env";

  // Challenge Demo: returns spec-compliant HTTP 402 unless unlocked with a valid owner MCP key.
  // Full on-chain x402 facilitator verification is required before accepting external X-PAYMENT headers.
  if (!ownerAccount) {
    return NextResponse.json(
      {
        x402Version: 1,
        mode: "challenge-demo",
        error:
          "Payment Required — HTTP 402 challenge demo ($0.01 USDC on Solana). Unlock with your scoped x-capdesk-api-key or integrate an x402 Solana facilitator for live settlement.",
        accepts: [
          {
            scheme: "exact",
            network: SOLANA_MAINNET_CAIP2,
            maxAmountRequired: PRICE_MICRO_USDC,
            asset: USDC_MINT,
            payTo,
            resource: req.nextUrl.toString(),
            description: `CapDesk Guarded AI Signal for ${stock.symbol} (CoinGecko OHLCV + Execution Spread + Raydium/Orca/Meteora Pools)`,
            mimeType: "application/json",
            maxTimeoutSeconds: 60,
            extra: {
              currency: "USDC",
              displayPrice: "$0.01 USDC",
              protocol: "x402-solana-challenge-demo",
            },
          },
        ],
      },
      {
        status: 402,
        headers: {
          "X-Payment-Protocol": "x402",
          "X-Payment-Network": SOLANA_MAINNET_CAIP2,
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }

  try {
    const snap = await fetchStockMarketSnapshot(stock, 30);
    const intel = await getEcosystemIntel(stock.symbol, snap.priceUsd);

    const signalAction =
      intel.executionSpread?.status === "quarantine"
        ? "QUARANTINE_PREMIUM_SPREAD"
        : snap.rsi14 < 38
        ? "ACCUMULATE_DIP"
        : snap.rsi14 > 68
        ? "TRIM_OR_WAIT"
        : "DCA_STEADY";

    return NextResponse.json(
      {
        protocol: "x402-solana",
        settledBy: "capdesk-owner-key",
        symbol: stock.symbol,
        company: stock.company,
        solanaMint: stock.mint,
        signal: {
          action: signalAction,
          coinGeckoPriceUsd: snap.priceUsd,
          change24hPct: snap.change24hPct,
          rsi14: snap.rsi14,
          sma20: snap.sma20,
          trend: snap.trend,
          volatilityRisk: snap.volatilityRisk,
          executionSpread: intel.executionSpread,
          topSolanaDexPools: intel.dexPools,
        },
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          "X-Payment-Protocol": "x402",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { message: err instanceof Error ? err.message : "Failed to generate x402 signal." },
      { status: 500 }
    );
  }
}
