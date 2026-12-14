import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({
    openapi: "3.0.3",
    info: {
      title: "CapDesk — Guarded Autonomous U.S. Stocks Copilot on Solana",
      version: "1.0.0",
      description:
        "CoinGecko-powered Solana tokenized equities (xStocks) AI agent API with Jupiter Swap routing, RSI-14/SMA-20 technicals, and HitL anomaly guardrails.",
    },
    paths: {
      "/api/stocks": {
        get: {
          summary: "Fetch live CoinGecko Solana xStocks tickers or single-stock OHLCV + RSI-14/SMA-20",
          parameters: [
            { name: "symbol", in: "query", schema: { type: "string" } },
            { name: "days", in: "query", schema: { type: "integer", enum: [1, 7, 30, 90] } },
          ],
          responses: { "200": { description: "Live CoinGecko market snapshot" } },
        },
      },
      "/api/copilot": {
        post: {
          summary: "Run natural-language stock trading, DCA, analysis, or guardrail command",
          responses: { "200": { description: "Structured agent response + guardrail verdict" } },
        },
      },
      "/api/quote": {
        get: {
          summary: "Fetch live Solana Jupiter Swap quote for xStocks",
          responses: { "200": { description: "Live Jupiter quote" } },
        },
      },
      "/api/mcp/discovery": {
        get: {
          summary: "Public MCP Streamable HTTP discovery metadata (tool schemas, protocol versions, scopes)",
          responses: { "200": { description: "MCP discovery metadata" } },
        },
      },
      "/api/mcp": {
        post: {
          summary: "Model Context Protocol (MCP) Streamable HTTP JSON-RPC 2.0 endpoint (GET returns 405). Default key scope is read_only; live MCP trading is disabled by default.",
          responses: {
            "200": { description: "JSON-RPC 2.0 MCP response" },
            "202": { description: "Accepted notification (e.g. notifications/initialized)" },
          },
        },
      },
    },
  });
}
