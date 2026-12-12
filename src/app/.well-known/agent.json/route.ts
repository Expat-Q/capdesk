import { NextRequest, NextResponse } from "next/server";
import { SOLANA_STOCKS, USDC_MINT } from "@/lib/stocks";
import { getOrCreateAccount } from "@/lib/store";

/**
 * Solana Agent Registry & A2A (Agent-to-Agent) Discovery Card
 * Served at /.well-known/agent.json
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const account = getOrCreateAccount("paper-demo");

  return NextResponse.json(
    {
      schema: "solana-agent-registry/v1",
      a2aVersion: "0.2",
      id: "capdesk-stocks-copilot",
      name: "CapDesk — Guarded Autonomous U.S. Stocks Copilot on Solana",
      description:
        "Multi-protocol Solana AI agent for fractional tokenized U.S. stocks (xStocks). Combines CoinGecko Analyst OHLCV & On-Chain Pools, Pyth Network Wall Street equity oracles, Raydium/Orca/Meteora liquidity checks, Jupiter Swap execution, 24/7 server-side DCA/Dip-Buy automation, Scoped Agent Vaults, MCP JSON-RPC 2.0, and x402 USDC micropayments.",
      url: origin,
      solana: {
        network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        agentVaultPublicKey: account.agentVault?.publicKey ?? null,
        settlementAsset: { symbol: "USDC", mint: USDC_MINT },
        supportedProtocols: [
          "CoinGecko Analyst & On-Chain API",
          "Pyth Network Hermes Equity Oracles",
          "Raydium CLMM",
          "Orca Whirlpools",
          "Meteora DLMM",
          "Jupiter Swap API v1",
          "Kamino Finance (Yield & xStocks Collateral)",
          "Solana Pay",
          "x402 Micropayments",
          "Model Context Protocol (MCP)",
        ],
        supportedAssets: SOLANA_STOCKS.map((s) => ({
          symbol: s.symbol,
          company: s.company,
          mint: s.mint,
        })),
      },
      endpoints: {
        mcp: `${origin}/api/mcp`,
        openapi: `${origin}/api/openapi.json`,
        x402Signal: `${origin}/api/x402/signal?symbol=NVDAx`,
        ecosystemIntel: `${origin}/api/ecosystem?symbol=NVDAx`,
        terminal: `${origin}/terminal`,
      },
      guardrails: {
        enforcedServerSide: true,
        perTxQuarantineMaxUsd: account.policy.perTxQuarantineMaxUsd,
        dailyLimitUsd: account.policy.dailyLimitUsd,
        weeklyLimitUsd: account.policy.weeklyLimitUsd,
        maxVolatility24hPct: account.policy.maxVolatility24hPct,
        pythSpreadQuarantinePct: 2.5,
      },
    },
    {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    }
  );
}
