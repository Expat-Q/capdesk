import { NextRequest, NextResponse } from "next/server";
import { fetchAllStockTickers } from "@/lib/coingecko";
import { DEFAULT_GUARDRAIL_POLICY, type GuardrailPolicy, type GuardrailSpendState } from "@/lib/guardrails";
import { evaluateActiveRules, type EvaluableRule } from "@/lib/rule-evaluator";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      rules?: EvaluableRule[];
      holdingsBySymbol?: Record<string, { shares: number; avgCostUsd: number }>;
      policy?: GuardrailPolicy;
      spend?: GuardrailSpendState;
      forceDueDca?: boolean;
    };

    const rules = Array.isArray(body.rules) ? body.rules : [];
    const tickers = await fetchAllStockTickers();

    const decisions = evaluateActiveRules({
      rules,
      tickers: tickers.map((t) => ({
        symbol: t.stock.symbol,
        priceUsd: t.priceUsd,
        change24hPct: t.change24hPct,
      })),
      holdingsBySymbol: body.holdingsBySymbol ?? {},
      policy: body.policy ?? DEFAULT_GUARDRAIL_POLICY,
      spend: body.spend ?? { dailySpentUsd: 0, weeklySpentUsd: 0 },
      forceDueDca: Boolean(body.forceDueDca),
    });

    return NextResponse.json({
      evaluatedAt: Date.now(),
      sourceEndpoint: "/coins/markets?vs_currency=usd&ids=...(8 xStocks)",
      decisions,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "RULE_EVAL_FAILED",
        message: err instanceof Error ? err.message : "Failed to evaluate rules.",
      },
      { status: 502 }
    );
  }
}
