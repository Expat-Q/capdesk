import { NextRequest, NextResponse } from "next/server";
import { detectExplicitCurrencyCode, parseFastPathIntent } from "@/lib/ai-copilot";
import { fetchAllStockTickers, fetchStockMarketSnapshot } from "@/lib/coingecko";
import {
  DEFAULT_GUARDRAIL_POLICY,
  evaluateTradeGuardrails,
  type GuardrailPolicy,
  type GuardrailSpendState,
} from "@/lib/guardrails";
import { runGeminiStockAgent } from "@/lib/llm-agent";
import { SOLANA_STOCKS, type StockMeta } from "@/lib/stocks";
import { computeRollingSpend, loadAccountFromCloud } from "@/lib/store";
import { resolveAuthorizedAccount } from "@/lib/wallet-auth";

async function buildTradeResponse(params: {
  engine: string;
  side: "buy" | "sell";
  stock: StockMeta;
  amountUsd: number;
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
  llmPrefix?: string;
}) {
  const snap = await fetchStockMarketSnapshot(params.stock, 30);
  const evaluation = evaluateTradeGuardrails({
    amountUsd: params.amountUsd,
    change24hPct: snap.change24hPct,
    policy: params.policy,
    spend: params.spend,
  });
  const estimatedShares = snap.priceUsd > 0 ? params.amountUsd / snap.priceUsd : 0;

  const marketSnapshot = {
    priceUsd: snap.priceUsd,
    change24hPct: snap.change24hPct,
    rsi14: snap.rsi14,
    sma20: snap.sma20,
    sourceEndpoint: snap.sourceEndpoint,
  };

  if (evaluation.status === "BLOCKED_FROZEN" || evaluation.status === "BLOCKED_CAP_EXCEEDED") {
    return NextResponse.json({
      engine: params.engine,
      intent: { kind: "TRADE", stock: params.stock },
      reply: `HARD STOP — Blocked by Guardrails: ${evaluation.reasons.join(" ")}`,
      guardrail: evaluation,
      marketSnapshot,
    });
  }

  if (evaluation.status === "QUARANTINED") {
    return NextResponse.json({
      engine: params.engine,
      intent: { kind: "TRADE", stock: params.stock },
      reply: `${params.llmPrefix ? `${params.llmPrefix}\n\n` : ""}Order Quarantined for Human-in-the-Loop approval. ${evaluation.reasons.join(" ")}`,
      guardrail: evaluation,
      action: {
        type: "QUARANTINE_TRADE",
        side: params.side,
        stock: params.stock,
        amountUsd: params.amountUsd,
        estimatedShares,
        priceUsd: snap.priceUsd,
        change24hPct: snap.change24hPct,
      },
      marketSnapshot,
    });
  }

  return NextResponse.json({
    engine: params.engine,
    intent: { kind: "TRADE", stock: params.stock },
    reply: `${params.llmPrefix ? `${params.llmPrefix}\n\n` : ""}Guardrails Passed — Ready to ${params.side.toUpperCase()} $${params.amountUsd.toFixed(2)} of ${params.stock.company} (${params.stock.symbol}) at ~$${snap.priceUsd.toFixed(2)} (~${estimatedShares.toFixed(5)} shares). RSI-14 is ${snap.rsi14} (${snap.trend}).`,
    guardrail: evaluation,
    action: {
      type: "EXECUTE_TRADE",
      side: params.side,
      stock: params.stock,
      amountUsd: params.amountUsd,
      estimatedShares,
      priceUsd: snap.priceUsd,
    },
    marketSnapshot,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      accountId?: string;
      prompt?: string;
      history?: Array<{ role: "user" | "agent"; text: string }>;
      currencyCode?: string;
      fxRate?: number;
      policy?: GuardrailPolicy;
      spend?: GuardrailSpendState;
      portfolioSummary?: string;
    };

    const prompt = (body.prompt ?? "").trim();
    if (!prompt) {
      return NextResponse.json({ error: "EMPTY_PROMPT", message: "Prompt is required." }, { status: 400 });
    }

    const auth = resolveAuthorizedAccount(req, body.accountId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error, message: auth.message }, { status: auth.status });
    }

    // Always use authoritative server-side policy & rolling spend from Upstash Redis
    const serverAcc = await loadAccountFromCloud(auth.accountId);
    const policy = serverAcc.policy ?? DEFAULT_GUARDRAIL_POLICY;
    const spend = computeRollingSpend(serverAcc, serverAcc.executionMode);

    // Resolve server-side CoinGecko FX rate for any explicit currency symbol in the prompt
    // (prevents ₦27,000 in USD mode from becoming $27,000 or €20 in NGN mode from using NGN rate!)
    const fxRatesByCode: Record<string, number> = {};
    const explicitCode = detectExplicitCurrencyCode(prompt);
    const codesToResolve = new Set<string>();
    if (explicitCode && explicitCode !== "USD") codesToResolve.add(explicitCode);
    if (body.currencyCode && body.currencyCode.toUpperCase() !== "USD") {
      codesToResolve.add(body.currencyCode.toUpperCase());
    }
    for (const code of codesToResolve) {
      try {
        const fxSnap = await fetchStockMarketSnapshot(SOLANA_STOCKS[0], 1, code);
        if (fxSnap.fxRate && fxSnap.fxRate > 0) {
          fxRatesByCode[code] = fxSnap.fxRate;
        }
      } catch {
        // Leave unset so parser refuses to misprice with a fake rate of 1
      }
    }

    const activeCode = (body.currencyCode || "USD").toUpperCase();
    const resolvedActiveFx = activeCode === "USD" ? 1 : fxRatesByCode[activeCode];

    const intent = parseFastPathIntent(prompt, {
      currencyCode: activeCode,
      fxRate: resolvedActiveFx,
      fxRatesByCode,
    });

    // Tier 1 FastPath: Instant deterministic execution for explicit commands
    if (intent.kind === "FREEZE") {
      return NextResponse.json({
        engine: "FastPath Guardrail Engine",
        intent,
        reply: intent.freeze
          ? "Emergency Freeze activated. All autonomous rules and copilot stock orders are now halted until you unfreeze."
          : "Emergency Freeze lifted. Your guardrails are active and trading is resumed.",
        action: { type: "SET_FREEZE", freeze: intent.freeze },
      });
    }

    if (intent.kind === "SET_LIMIT") {
      const label =
        intent.scope === "daily"
          ? "Daily Spend Cap"
          : intent.scope === "weekly"
          ? "Weekly Spend Cap"
          : "Per-Tx Quarantine Ceiling";
      return NextResponse.json({
        engine: "FastPath Guardrail Engine",
        intent,
        reply: `Updated ${label} to $${intent.limitUsd.toLocaleString()}. All future orders will be validated against this ceiling.`,
        action: { type: "SET_LIMIT", scope: intent.scope, limitUsd: intent.limitUsd },
      });
    }

    if (intent.kind === "TRADE") {
      return buildTradeResponse({
        engine: "FastPath + CoinGecko Guardrail",
        side: intent.side,
        stock: intent.stock,
        amountUsd: intent.amountUsd,
        policy,
        spend,
      });
    }

    if (intent.kind === "DCA_RULE") {
      const snap = await fetchStockMarketSnapshot(intent.stock, 30);
      const intervalMs = intent.intervalMinutes * 60_000;
      return NextResponse.json({
        engine: "FastPath Rule Engine",
        intent,
        reply: `Created ${intent.cadenceLabel} DCA rule: invest $${intent.amountUsd} into ${intent.stock.company} (${intent.stock.symbol}) ${intent.cadenceLabel} (current CoinGecko spot: $${snap.priceUsd.toFixed(2)}). Saved to the 24/7 server scheduler — it keeps running even if you close this tab.`,
        action: {
          type: "ADD_RULE",
          rule: {
            kind: "dca",
            stockSymbol: intent.stock.symbol,
            stockId: intent.stock.id,
            amountUsd: intent.amountUsd,
            intervalMinutes: intent.intervalMinutes,
            cadenceLabel: intent.cadenceLabel,
            nextRunAt: Date.now() + intervalMs,
            summary: `DCA $${intent.amountUsd} into ${intent.stock.symbol} (${intent.cadenceLabel})`,
          },
        },
        marketSnapshot: {
          priceUsd: snap.priceUsd,
          change24hPct: snap.change24hPct,
          rsi14: snap.rsi14,
          sma20: snap.sma20,
          sourceEndpoint: snap.sourceEndpoint,
        },
      });
    }

    if (intent.kind === "DIP_BUY_RULE") {
      const snap = await fetchStockMarketSnapshot(intent.stock, 30);
      return NextResponse.json({
        engine: "FastPath Rule Engine",
        intent,
        reply: `Created Dip-Buy rule: buy $${intent.amountUsd} of ${intent.stock.symbol} when CoinGecko spot drops below $${intent.triggerPriceUsd.toFixed(2)} (current spot: $${snap.priceUsd.toFixed(2)}). The live rule evaluator will monitor CoinGecko every 30s.`,
        action: {
          type: "ADD_RULE",
          rule: {
            kind: "dip_buy",
            stockSymbol: intent.stock.symbol,
            stockId: intent.stock.id,
            amountUsd: intent.amountUsd,
            triggerPriceUsd: intent.triggerPriceUsd,
            summary: `Buy $${intent.amountUsd} ${intent.stock.symbol} below $${intent.triggerPriceUsd.toFixed(2)}`,
          },
        },
        marketSnapshot: {
          priceUsd: snap.priceUsd,
          change24hPct: snap.change24hPct,
          rsi14: snap.rsi14,
          sma20: snap.sma20,
          sourceEndpoint: snap.sourceEndpoint,
        },
      });
    }

    if (intent.kind === "TAKE_PROFIT_RULE") {
      const snap = await fetchStockMarketSnapshot(intent.stock, 30);
      const targetPrice = Number((snap.priceUsd * (1 + intent.targetPct / 100)).toFixed(2));
      return NextResponse.json({
        engine: "FastPath Rule Engine",
        intent,
        reply: `Created Take-Profit rule: sell ${intent.stock.symbol} at +${intent.targetPct}% (~$${targetPrice} vs current $${snap.priceUsd.toFixed(2)}).`,
        action: {
          type: "ADD_RULE",
          rule: {
            kind: "take_profit",
            stockSymbol: intent.stock.symbol,
            stockId: intent.stock.id,
            amountUsd: 0,
            targetPct: intent.targetPct,
            triggerPriceUsd: targetPrice,
            summary: `Take profit on ${intent.stock.symbol} at +${intent.targetPct}% ($${targetPrice})`,
          },
        },
        marketSnapshot: {
          priceUsd: snap.priceUsd,
          change24hPct: snap.change24hPct,
          rsi14: snap.rsi14,
          sma20: snap.sma20,
          sourceEndpoint: snap.sourceEndpoint,
        },
      });
    }

    // Tier 2: Real Gemini LLM Agent grounded in live CoinGecko market data
    const tickers = await fetchAllStockTickers();
    let focusedSnap = null;
    if (intent.kind === "ANALYZE") {
      focusedSnap = await fetchStockMarketSnapshot(intent.stock, 30);
    }

    const llmRes = await runGeminiStockAgent({
      prompt,
      history: body.history,
      currencyCode: body.currencyCode,
      fxRate: body.fxRate,
      tickers,
      focusedTechnicals: focusedSnap
        ? {
            symbol: focusedSnap.stock.symbol,
            rsi14: focusedSnap.rsi14,
            sma20: focusedSnap.sma20,
            trend: focusedSnap.trend,
            volatilityRisk: focusedSnap.volatilityRisk,
          }
        : undefined,
      policy,
      spend,
      portfolioSummary: body.portfolioSummary,
    });

    if (llmRes) {
      const engineLabel = `Gemini LLM (${llmRes.model}) + CoinGecko`;

      // Even if Gemini proposes an action, it STILL passes through deterministic Guardrails!
      if (llmRes.action.type === "TRADE" && llmRes.mentionedStock && llmRes.action.amountUsd) {
        return buildTradeResponse({
          engine: engineLabel,
          side: llmRes.action.side === "sell" ? "sell" : "buy",
          stock: llmRes.mentionedStock,
          amountUsd: Math.max(1, llmRes.action.amountUsd),
          policy,
          spend,
          llmPrefix: llmRes.reply,
        });
      }

      if (llmRes.action.type === "DCA_RULE" && llmRes.mentionedStock && llmRes.action.amountUsd) {
        const intervalMinutes =
          llmRes.action.intervalMinutes && llmRes.action.intervalMinutes > 0
            ? llmRes.action.intervalMinutes
            : llmRes.action.cadence === "daily"
            ? 1440
            : 10080;
        const cadenceLabel =
          intervalMinutes < 60
            ? `every ${intervalMinutes}m`
            : intervalMinutes < 1440
            ? `every ${Math.round(intervalMinutes / 60)}h`
            : intervalMinutes === 1440
            ? "daily"
            : "weekly";
        return NextResponse.json({
          engine: engineLabel,
          intent: { kind: "DCA_RULE", stock: llmRes.mentionedStock },
          reply: llmRes.reply,
          action: {
            type: "ADD_RULE",
            rule: {
              kind: "dca",
              stockSymbol: llmRes.mentionedStock.symbol,
              stockId: llmRes.mentionedStock.id,
              amountUsd: llmRes.action.amountUsd,
              intervalMinutes,
              cadenceLabel,
              nextRunAt: Date.now() + intervalMinutes * 60_000,
              summary: `DCA $${llmRes.action.amountUsd} into ${llmRes.mentionedStock.symbol} (${cadenceLabel})`,
            },
          },
        });
      }

      if (
        llmRes.action.type === "DIP_BUY_RULE" &&
        llmRes.mentionedStock &&
        llmRes.action.amountUsd &&
        llmRes.action.triggerPriceUsd
      ) {
        return NextResponse.json({
          engine: engineLabel,
          intent: { kind: "DIP_BUY_RULE", stock: llmRes.mentionedStock },
          reply: llmRes.reply,
          action: {
            type: "ADD_RULE",
            rule: {
              kind: "dip_buy",
              stockSymbol: llmRes.mentionedStock.symbol,
              stockId: llmRes.mentionedStock.id,
              amountUsd: llmRes.action.amountUsd,
              triggerPriceUsd: llmRes.action.triggerPriceUsd,
              summary: `Buy $${llmRes.action.amountUsd} ${llmRes.mentionedStock.symbol} below $${llmRes.action.triggerPriceUsd.toFixed(2)}`,
            },
          },
        });
      }

      if (
        llmRes.action.type === "TAKE_PROFIT_RULE" &&
        llmRes.mentionedStock &&
        llmRes.action.targetPct
      ) {
        const snap = await fetchStockMarketSnapshot(llmRes.mentionedStock, 30);
        const targetPrice = Number((snap.priceUsd * (1 + llmRes.action.targetPct / 100)).toFixed(2));
        return NextResponse.json({
          engine: engineLabel,
          intent: { kind: "TAKE_PROFIT_RULE", stock: llmRes.mentionedStock },
          reply: llmRes.reply,
          action: {
            type: "ADD_RULE",
            rule: {
              kind: "take_profit",
              stockSymbol: llmRes.mentionedStock.symbol,
              stockId: llmRes.mentionedStock.id,
              amountUsd: 0,
              targetPct: llmRes.action.targetPct,
              triggerPriceUsd: targetPrice,
              summary: `Take profit on ${llmRes.mentionedStock.symbol} at +${llmRes.action.targetPct}% ($${targetPrice})`,
            },
          },
        });
      }

      if (llmRes.action.type === "FREEZE" && typeof llmRes.action.freeze === "boolean") {
        return NextResponse.json({
          engine: engineLabel,
          reply: llmRes.reply,
          action: { type: "SET_FREEZE", freeze: llmRes.action.freeze },
        });
      }

      if (llmRes.action.type === "SET_LIMIT" && llmRes.action.scope && llmRes.action.limitUsd) {
        return NextResponse.json({
          engine: engineLabel,
          reply: llmRes.reply,
          action: {
            type: "SET_LIMIT",
            scope: llmRes.action.scope,
            limitUsd: llmRes.action.limitUsd,
          },
        });
      }

      const fallbackStock = llmRes.mentionedStock ?? (intent.kind === "ANALYZE" ? intent.stock : undefined);
      return NextResponse.json({
        engine: engineLabel,
        intent: fallbackStock ? { kind: "ANALYZE", stock: fallbackStock } : { kind: "LLM_CHAT" },
        reply: llmRes.reply,
        marketSnapshot: focusedSnap
          ? {
              priceUsd: focusedSnap.priceUsd,
              change24hPct: focusedSnap.change24hPct,
              rsi14: focusedSnap.rsi14,
              sma20: focusedSnap.sma20,
              sourceEndpoint: focusedSnap.sourceEndpoint,
            }
          : { sourceEndpoint: "/coins/markets?vs_currency=usd&ids=...(8 xStocks)" },
      });
    }

    // Fallback if GEMINI_API_KEY is missing or unreachable
    if (focusedSnap) {
      const rsiNote =
        focusedSnap.rsi14 >= 70
          ? "Overbought zone"
          : focusedSnap.rsi14 <= 30
          ? "Oversold dip zone"
          : "Balanced momentum";
      return NextResponse.json({
        engine: "CoinGecko Market Analyst",
        intent,
        reply: `${focusedSnap.stock.company} (${focusedSnap.stock.symbol}) — Live CoinGecko Spot: $${focusedSnap.priceUsd.toFixed(2)} (${focusedSnap.change24hPct >= 0 ? "+" : ""}${focusedSnap.change24hPct.toFixed(2)}% 24h). RSI-14: ${focusedSnap.rsi14} (${rsiNote}) · SMA-20: $${focusedSnap.sma20.toFixed(2)} · Trend: ${focusedSnap.trend.toUpperCase()}.`,
        marketSnapshot: {
          priceUsd: focusedSnap.priceUsd,
          change24hPct: focusedSnap.change24hPct,
          rsi14: focusedSnap.rsi14,
          sma20: focusedSnap.sma20,
          sourceEndpoint: focusedSnap.sourceEndpoint,
        },
      });
    }

    const lines = tickers
      .map(
        (t) =>
          `${t.stock.symbol}: $${t.priceUsd.toFixed(2)} (${t.change24hPct >= 0 ? "+" : ""}${t.change24hPct.toFixed(2)}%)`
      )
      .join(" · ");

    return NextResponse.json({
      engine: "CapDesk Copilot (Offline LLM Fallback)",
      intent,
      reply: `Live CoinGecko Solana xStocks:\n${lines}\n\nSet GEMINI_API_KEY in .env.local for full conversational LLM reasoning, or use commands like "Buy $20 SPYx now", "DCA $25 into SPYx weekly", or "Analyze NVDAx".`,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "COPILOT_ERROR",
        message: err instanceof Error ? err.message : "Copilot request failed.",
      },
      { status: 500 }
    );
  }
}
