import { NextRequest, NextResponse } from "next/server";
import { fetchAllStockTickers, fetchStockMarketSnapshot } from "@/lib/coingecko";
import { evaluateTradeGuardrails } from "@/lib/guardrails";
import { fetchJupiterQuote } from "@/lib/jupiter";
import { findStock, SOLANA_STOCKS, USDC_MINT } from "@/lib/stocks";
import {
  acquireAccountLock,
  appendLog,
  applyPaperOrderOnAccount,
  computeRollingSpend,
  ensureCloudStoreHydrated,
  findAccountByMcpKey,
  loadAccountFromCloud,
  recordSpendEntry,
  releaseAccountLock,
  saveAccountToCloud,
  toPublicAccount,
} from "@/lib/store";
import { executeAutonomousVaultSwap } from "@/lib/agent-vault";
import { ensureBackgroundWorkerStarted } from "@/lib/background-worker";

const MCP_TOOLS = [
  {
    name: "capdesk_list_stocks",
    description:
      "List all 8 verified Solana tokenized U.S. stocks (xStocks) with live CoinGecko USD prices, 24h change, and SPL mint addresses.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "capdesk_analyze_stock",
    description:
      "Analyze a Solana tokenized U.S. stock using CoinGecko OHLCV candles, computing live RSI-14, SMA-20, trend, and 24h volatility risk.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Ticker or symbol e.g. NVDAx, SPYx, AAPL, TSLA" },
        days: { type: "number", description: "OHLC lookback days (1, 7, 30, or 90)" },
      },
      required: ["symbol"],
    },
  },
  {
    name: "capdesk_get_portfolio",
    description:
      "Read the authenticated user's CapDesk cash balance, stock holdings, active 24/7 DCA rules, guardrail spend caps, and Scoped Agent Vault address.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "capdesk_execute_trade",
    description:
      "Autonomously execute a guarded buy or sell of a Solana xStock (runs in Paper Sandbox OR signs via the user's Scoped Solana Agent Vault in Live mode — zero browser popup!). Enforces daily/weekly/per-tx/volatility guardrails.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Stock symbol e.g. SPYx, NVDAx" },
        side: { type: "string", enum: ["buy", "sell"] },
        amountUsd: { type: "number", description: "USD amount" },
        paperOnly: { type: "boolean", description: "If true, forces Paper Sandbox execution even in Live mode" },
        idempotencyKey: { type: "string", description: "Optional unique key to prevent duplicate execution on retries" },
      },
      required: ["symbol", "side", "amountUsd"],
    },
  },
  {
    name: "capdesk_create_rule",
    description:
      "Create a 24/7 server-monitored DCA (supports minute intervals like 20m, hourly, daily, weekly) or Dip-Buy rule.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["dca", "dip_buy"] },
        symbol: { type: "string" },
        amountUsd: { type: "number" },
        intervalMinutes: { type: "number", description: "For DCA: e.g. 20, 60, 1440, 10080" },
        triggerPriceUsd: { type: "number", description: "For dip_buy: USD trigger price" },
      },
      required: ["kind", "symbol", "amountUsd"],
    },
  },
  {
    name: "capdesk_quote_trade",
    description:
      "Fetch a live Solana Jupiter Swap quote for buying a tokenized U.S. stock with USDC and evaluate CapDesk HitL guardrails.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string" },
        amountUsd: { type: "number" },
      },
      required: ["symbol", "amountUsd"],
    },
  },
];

export async function GET() {
  ensureBackgroundWorkerStarted();
  return NextResponse.json({
    name: "capdesk-mcp",
    version: "2.0.0",
    protocol: "MCP JSON-RPC 2.0",
    authHeader: "x-capdesk-api-key (generate/rotate in /guardrails; required for portfolio, trade, and rule tools)",
    tools: MCP_TOOLS,
  });
}

export async function POST(req: NextRequest) {
  ensureBackgroundWorkerStarted();
  try {
    await ensureCloudStoreHydrated();
    const apiKey = (req.headers.get("x-capdesk-api-key") ?? "").trim();
    const acc = apiKey ? findAccountByMcpKey(apiKey) : undefined;

    const rpc = (await req.json()) as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };

    const id = rpc.id ?? null;

    if (rpc.method === "notifications/initialized") {
      return new NextResponse(null, { status: 202 });
    }

    if (rpc.method === "ping") {
      return NextResponse.json({ jsonrpc: "2.0", id, result: {} });
    }

    if (rpc.method === "initialize") {
      return NextResponse.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "capdesk-mcp", version: "2.0.0" },
        },
      });
    }

    if (rpc.method === "tools/list") {
      return NextResponse.json({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
    }

    if (rpc.method === "tools/call") {
      const toolName = rpc.params?.name ?? "";
      const args = rpc.params?.arguments ?? {};

      if (toolName === "capdesk_list_stocks") {
        const tickers = await fetchAllStockTickers();
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(tickers, null, 2) }] },
        });
      }

      if (toolName === "capdesk_analyze_stock") {
        const stock = findStock(String(args.symbol ?? ""));
        if (!stock) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown xStock symbol: ${String(args.symbol ?? "")}` },
          });
        }
        const daysNum = Number(args.days ?? 30);
        const days: 1 | 7 | 30 | 90 =
          daysNum === 1 || daysNum === 7 || daysNum === 30 || daysNum === 90 ? daysNum : 30;
        const snap = await fetchStockMarketSnapshot(stock, days);
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    symbol: snap.stock.symbol,
                    company: snap.stock.company,
                    mint: snap.stock.mint,
                    priceUsd: snap.priceUsd,
                    change24hPct: snap.change24hPct,
                    rsi14: snap.rsi14,
                    sma20: snap.sma20,
                    trend: snap.trend,
                    volatilityRisk: snap.volatilityRisk,
                    sourceEndpoint: snap.sourceEndpoint,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        });
      }

      if (toolName === "capdesk_get_portfolio") {
        if (!acc) {
          return NextResponse.json(
            { jsonrpc: "2.0", id, error: { code: -32001, message: "Unauthorized: valid x-capdesk-api-key required." } },
            { status: 401 }
          );
        }
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(toPublicAccount(acc), null, 2) }],
          },
        });
      }

      if (toolName === "capdesk_execute_trade") {
        if (!acc) {
          return NextResponse.json(
            { jsonrpc: "2.0", id, error: { code: -32001, message: "Unauthorized: valid x-capdesk-api-key required." } },
            { status: 401 }
          );
        }
        const stock = findStock(String(args.symbol ?? ""));
        if (!stock) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown xStock symbol: ${String(args.symbol ?? "")}` },
          });
        }
        const side = args.side === "sell" ? "sell" : "buy";
        const amountUsd = Number(args.amountUsd ?? 0);
        const paperOnly = Boolean(args.paperOnly);
        const idempotencyKey = typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim() : "";
        if (!Number.isFinite(amountUsd) || amountUsd < 1) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "amountUsd must be a finite number >= 1." },
          });
        }

        const lockToken = await acquireAccountLock(acc.accountId, 45);
        if (!lockToken) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32002, message: "Account is busy processing another trade or rule tick. Retry shortly." },
          });
        }

        try {
          const freshAcc = await loadAccountFromCloud(acc.accountId);
          if (idempotencyKey && freshAcc.orders.some((o) => o.id === `idem_${idempotencyKey}`)) {
            const existing = freshAcc.orders.find((o) => o.id === `idem_${idempotencyKey}`);
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify({ executed: true, deduplicated: true, order: existing }, null, 2) }],
              },
            });
          }

          const snap = await fetchStockMarketSnapshot(stock, 30);
          const effectiveMode: "paper" | "live" = paperOnly ? "paper" : freshAcc.executionMode;

          const guard = evaluateTradeGuardrails({
            amountUsd,
            change24hPct: snap.change24hPct,
            policy: freshAcc.policy,
            spend: computeRollingSpend(freshAcc, effectiveMode),
          });

          if (guard.status !== "AUTO_APPROVED") {
            appendLog(freshAcc, {
              source: "mcp",
              level: "warn",
              message: `MCP ${side.toUpperCase()} $${amountUsd} ${stock.symbol} blocked/quarantined: ${guard.reasons.join(" ")}`,
            });
            await saveAccountToCloud(freshAcc);
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ executed: false, guardrail: guard }, null, 2),
                  },
                ],
              },
            });
          }

          if (effectiveMode === "paper") {
            const fill = applyPaperOrderOnAccount(freshAcc, {
              side,
              symbol: stock.symbol,
              amountUsd,
              priceUsd: snap.priceUsd,
              source: "mcp",
            });
            if (fill.ok && idempotencyKey && freshAcc.orders[0]) {
              freshAcc.orders[0].id = `idem_${idempotencyKey}`;
            }
            appendLog(freshAcc, {
              source: "mcp",
              level: fill.ok ? "success" : "warn",
              message: `MCP Autonomous Trade (Paper): ${fill.message}`,
            });
            await saveAccountToCloud(freshAcc);
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify(
                      { executed: fill.ok, mode: "paper", message: fill.message, paperCashUsd: freshAcc.paperCashUsd },
                      null,
                      2
                    ),
                  },
                ],
              },
            });
          }

          // Live Solana Autonomous Execution via Scoped Agent Vault
          if (!freshAcc.agentVault) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      executed: false,
                      error: "No Scoped Agent Vault provisioned. Provision & fund your Agent Vault in CapDesk first.",
                    }),
                  },
                ],
              },
            });
          }

          const inputMint = side === "buy" ? USDC_MINT : stock.mint;
          const outputMint = side === "buy" ? stock.mint : USDC_MINT;
          const rawAmount =
            side === "buy"
              ? String(Math.floor(amountUsd * 1e6))
              : String(Math.floor((amountUsd / snap.priceUsd) * 10 ** stock.decimals));
          const swap = await executeAutonomousVaultSwap({
            encryptedSecretKey: freshAcc.agentVault.encryptedSecretKey,
            inputMint,
            outputMint,
            rawAmount,
            expectedSpotUsd: snap.priceUsd,
            outputDecimals: stock.decimals,
            maxSpreadPct: 2.5,
          });
          const shares =
            side === "buy" ? Number(swap.outAmount) / 10 ** stock.decimals : amountUsd / snap.priceUsd;
          if (side === "buy") {
            recordSpendEntry(freshAcc, { amountUsd, mode: "live" });
          }
          freshAcc.orders.unshift({
            id: idempotencyKey ? `idem_${idempotencyKey}` : `mcp_${Date.now()}`,
            mode: "live",
            side,
            symbol: stock.symbol,
            amountUsd,
            shares,
            priceUsd: snap.priceUsd,
            txSig: swap.txSig,
            source: "mcp",
            timestamp: Date.now(),
          });
          appendLog(freshAcc, {
            source: "mcp",
            level: "success",
            message: `MCP Live Solana Vault Swap: ${side.toUpperCase()} $${amountUsd} ${stock.symbol} (${swap.txSig.slice(0, 8)}...).`,
          });
          await saveAccountToCloud(freshAcc);
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ executed: true, mode: "live", ...swap }, null, 2) }],
            },
          });
        } finally {
          await releaseAccountLock(acc.accountId, lockToken);
        }
      }

      if (toolName === "capdesk_create_rule") {
        if (!acc) {
          return NextResponse.json(
            { jsonrpc: "2.0", id, error: { code: -32001, message: "Unauthorized: valid x-capdesk-api-key required." } },
            { status: 401 }
          );
        }
        const stock = findStock(String(args.symbol ?? ""));
        if (!stock) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown xStock symbol: ${String(args.symbol ?? "")}` },
          });
        }
        const kind = args.kind === "dip_buy" ? "dip_buy" : "dca";
        const amountUsd = Number(args.amountUsd ?? 0);
        const intervalMinutes = Number(args.intervalMinutes ?? 60);
        const triggerPriceUsd = args.triggerPriceUsd !== undefined ? Number(args.triggerPriceUsd) : undefined;
        if (!Number.isFinite(amountUsd) || amountUsd < 1) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "amountUsd must be a finite number >= 1." },
          });
        }
        if (kind === "dca" && (!Number.isFinite(intervalMinutes) || intervalMinutes < 1)) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "intervalMinutes must be a finite number >= 1." },
          });
        }
        if (kind === "dip_buy" && (!Number.isFinite(triggerPriceUsd) || (triggerPriceUsd ?? 0) <= 0)) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "triggerPriceUsd must be a positive number for dip_buy rules." },
          });
        }
        const cadenceLabel =
          intervalMinutes < 60
            ? `every ${intervalMinutes}m`
            : intervalMinutes < 1440
            ? `every ${Math.round(intervalMinutes / 60)}h`
            : intervalMinutes === 1440
            ? "daily"
            : "weekly";
        const summary =
          kind === "dca"
            ? `DCA $${amountUsd} into ${stock.symbol} (${cadenceLabel})`
            : `Buy $${amountUsd} ${stock.symbol} below $${(triggerPriceUsd ?? 0).toFixed(2)}`;

        const ruleId = `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const nextRunAt = kind === "dca" ? Date.now() + intervalMinutes * 60_000 : undefined;
        acc.rules.unshift({
          id: ruleId,
          kind,
          stockSymbol: stock.symbol,
          stockId: stock.id,
          amountUsd,
          intervalMinutes,
          cadenceLabel,
          triggerPriceUsd,
          nextRunAt,
          executionsCount: 0,
          lastStatus: "Created via MCP — monitored 24/7 by server worker",
          summary,
          active: true,
          createdAt: Date.now(),
        });
        appendLog(acc, { source: "mcp", level: "info", message: `MCP created rule: ${summary}` });
        await saveAccountToCloud(acc);

        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ created: true, ruleId, nextRunAt, summary }, null, 2),
              },
            ],
          },
        });
      }

      if (toolName === "capdesk_quote_trade") {
        const stock = findStock(String(args.symbol ?? ""));
        if (!stock) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown xStock symbol: ${String(args.symbol ?? "")}` },
          });
        }
        const amountUsd = Math.max(1, Number(args.amountUsd ?? 10));
        const snap = await fetchStockMarketSnapshot(stock, 30);
        const guardrail = acc
          ? evaluateTradeGuardrails({
              amountUsd,
              change24hPct: snap.change24hPct,
              policy: acc.policy,
              spend: computeRollingSpend(acc, acc.executionMode),
            })
          : null;
        const quote = await fetchJupiterQuote({
          inputMint: USDC_MINT,
          outputMint: stock.mint,
          amount: String(Math.floor(amountUsd * 1e6)),
        });
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    symbol: stock.symbol,
                    amountUsd,
                    estimatedShares: Number(quote.outAmount) / 10 ** stock.decimals,
                    priceImpactPct: quote.priceImpactPct,
                    route: quote.routeLabel,
                    guardrail,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        });
      }

      return NextResponse.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      });
    }

    return NextResponse.json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${rpc.method}` },
    });
  } catch (err) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: err instanceof Error ? err.message : "MCP internal error" },
      },
      { status: 500 }
    );
  }
}
