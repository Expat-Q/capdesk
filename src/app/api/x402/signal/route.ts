import { NextRequest, NextResponse } from "next/server";
import { fetchStockMarketSnapshot } from "@/lib/coingecko";
import { getEcosystemIntel } from "@/lib/solana-ecosystem";
import { findStock, USDC_MINT } from "@/lib/stocks";
import { findAccountByMcpKey, getOrCreateAccount } from "@/lib/store";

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

  const paymentHeader = req.headers.get("x-payment") ?? req.headers.get("X-PAYMENT");
  const apiKey = req.headers.get("x-capdesk-api-key") ?? "";
  const ownerAccount = apiKey ? findAccountByMcpKey(apiKey) : undefined;

  const defaultAccount = getOrCreateAccount("paper-demo");
  const payTo =
    defaultAccount.agentVault?.publicKey ??
    process.env.X402_PAY_TO_ADDRESS ??
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  if (!paymentHeader && !ownerAccount) {
    return NextResponse.json(
      {
        x402Version: 1,
        error:
          "Payment Required — attach Solana USDC X-PAYMENT proof ($0.01 USDC) to unlock live CoinGecko + Pyth + Multi-DEX signal.",
        accepts: [
          {
            scheme: "exact",
            network: SOLANA_MAINNET_CAIP2,
            maxAmountRequired: PRICE_MICRO_USDC,
            asset: USDC_MINT,
            payTo,
            resource: req.nextUrl.toString(),
            description: `CapDesk Guarded AI Signal for ${stock.symbol} (CoinGecko OHLCV + Pyth Wall Street Spread + Raydium/Orca/Meteora Pools)`,
            mimeType: "application/json",
            maxTimeoutSeconds: 60,
            extra: {
              currency: "USDC",
              displayPrice: "$0.01 USDC",
              protocol: "x402-solana",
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
        settledBy: ownerAccount ? "capdesk-owner-key" : "x402-payment-header",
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
