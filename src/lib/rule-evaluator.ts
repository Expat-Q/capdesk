import {
  evaluateTradeGuardrails,
  type GuardrailEvaluation,
  type GuardrailPolicy,
  type GuardrailSpendState,
} from "./guardrails";

export interface EvaluableRule {
  id: string;
  kind: "dca" | "dip_buy" | "take_profit";
  stockSymbol: string;
  stockId: string;
  amountUsd: number;
  intervalMinutes?: number;
  cadence?: "daily" | "weekly";
  triggerPriceUsd?: number;
  targetPct?: number;
  nextRunAt?: number;
  active: boolean;
}

export interface TickerQuote {
  symbol: string;
  priceUsd: number;
  change24hPct: number;
}

export interface RuleEvalDecision {
  ruleId: string;
  stockSymbol: string;
  kind: EvaluableRule["kind"];
  side: "buy" | "sell";
  livePriceUsd: number;
  change24hPct: number;
  amountUsd: number;
  outcome: "WAITING" | "EXECUTE" | "QUARANTINE" | "BLOCKED_CAP" | "BLOCKED_FROZEN";
  reason: string;
  guardrail?: GuardrailEvaluation;
  nextRunAt?: number;
  deactivateAfterExec?: boolean;
}

export function evaluateActiveRules(params: {
  rules: EvaluableRule[];
  tickers: TickerQuote[];
  holdingsBySymbol: Record<string, { shares: number; avgCostUsd: number }>;
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
  nowMs?: number;
  forceDueDca?: boolean;
}): RuleEvalDecision[] {
  const nowMs = params.nowMs ?? Date.now();
  const bySym = new Map(params.tickers.map((t) => [t.symbol.toUpperCase(), t]));
  const runningSpend: GuardrailSpendState = { ...params.spend };
  const decisions: RuleEvalDecision[] = [];

  for (const rule of params.rules) {
    if (!rule.active) continue;
    const tick = bySym.get(rule.stockSymbol.toUpperCase());
    if (!tick || tick.priceUsd <= 0) {
      decisions.push({
        ruleId: rule.id,
        stockSymbol: rule.stockSymbol,
        kind: rule.kind,
        side: rule.kind === "take_profit" ? "sell" : "buy",
        livePriceUsd: 0,
        change24hPct: 0,
        amountUsd: rule.amountUsd,
        outcome: "WAITING",
        reason: "Waiting for live CoinGecko quote.",
      });
      continue;
    }

    if (rule.kind === "dca") {
      // 15s lookahead tolerance prevents a rule due seconds after a tick from slipping a full cycle
      const due =
        Boolean(params.forceDueDca) || !rule.nextRunAt || nowMs + 15_000 >= rule.nextRunAt;
      if (!due) {
        const minsLeft = Math.max(1, Math.round(((rule.nextRunAt ?? nowMs) - nowMs) / 60_000));
        const etaLabel = minsLeft >= 120 ? `~${Math.round(minsLeft / 60)}h` : `~${minsLeft}m`;
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dca",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome: "WAITING",
          reason: `Scheduled — next automatic run in ${etaLabel} (CoinGecko spot: $${tick.priceUsd.toFixed(2)}).`,
        });
        continue;
      }

      const guard = evaluateTradeGuardrails({
        amountUsd: rule.amountUsd,
        change24hPct: tick.change24hPct,
        policy: params.policy,
        spend: runningSpend,
      });
      const intervalMin =
        rule.intervalMinutes ?? (rule.cadence === "daily" ? 1440 : 7 * 1440);
      const intervalMs = Math.max(1, intervalMin) * 60_000;

      // Anchor-preserving cadence grid: advance from rule.nextRunAt (not nowMs) to prevent cumulative drift
      let anchoredNextRunAt = (rule.nextRunAt ?? nowMs) + intervalMs;
      while (anchoredNextRunAt <= nowMs + 15_000) {
        anchoredNextRunAt += intervalMs;
      }

      if (guard.status === "AUTO_APPROVED") {
        runningSpend.dailySpentUsd += rule.amountUsd;
        runningSpend.weeklySpentUsd += rule.amountUsd;
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dca",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome: "EXECUTE",
          reason: `DCA triggered at live CoinGecko spot $${tick.priceUsd.toFixed(2)} — passed all guardrails.`,
          guardrail: guard,
          nextRunAt: anchoredNextRunAt,
        });
      } else {
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dca",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome:
            guard.status === "BLOCKED_FROZEN"
              ? "BLOCKED_FROZEN"
              : guard.status === "BLOCKED_CAP_EXCEEDED"
              ? "BLOCKED_CAP"
              : "QUARANTINE",
          reason: guard.reasons.join(" "),
          guardrail: guard,
          nextRunAt: anchoredNextRunAt,
        });
      }
      continue;
    }

    if (rule.kind === "dip_buy") {
      const target = rule.triggerPriceUsd ?? 0;
      if (target <= 0 || tick.priceUsd > target) {
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dip_buy",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome: "WAITING",
          reason: `Watching CoinGecko spot ($${tick.priceUsd.toFixed(2)} > trigger $${target.toFixed(2)}).`,
        });
        continue;
      }

      const guard = evaluateTradeGuardrails({
        amountUsd: rule.amountUsd,
        change24hPct: tick.change24hPct,
        policy: params.policy,
        spend: runningSpend,
      });

      if (guard.status === "AUTO_APPROVED") {
        runningSpend.dailySpentUsd += rule.amountUsd;
        runningSpend.weeklySpentUsd += rule.amountUsd;
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dip_buy",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome: "EXECUTE",
          reason: `Dip-Buy triggered! CoinGecko spot ($${tick.priceUsd.toFixed(2)}) <= $${target.toFixed(2)}.`,
          guardrail: guard,
          deactivateAfterExec: true,
        });
      } else {
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "dip_buy",
          side: "buy",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: rule.amountUsd,
          outcome:
            guard.status === "BLOCKED_FROZEN"
              ? "BLOCKED_FROZEN"
              : guard.status === "BLOCKED_CAP_EXCEEDED"
              ? "BLOCKED_CAP"
              : "QUARANTINE",
          reason:
            guard.status === "BLOCKED_CAP_EXCEEDED"
              ? `Dip-Buy paused (Hard Cap): ${guard.reasons.join(" ")}`
              : `Dip-Buy target hit ($${tick.priceUsd.toFixed(2)} <= $${target.toFixed(2)}), but quarantined: ${guard.reasons.join(" ")}`,
          guardrail: guard,
          deactivateAfterExec: guard.status === "QUARANTINED",
        });
      }
      continue;
    }

    if (rule.kind === "take_profit") {
      const target = rule.triggerPriceUsd ?? 0;
      const holding = params.holdingsBySymbol[rule.stockSymbol];
      if (!holding || holding.shares <= 0) {
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "take_profit",
          side: "sell",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: 0,
          outcome: "WAITING",
          reason: `No ${rule.stockSymbol} position held yet to take profit on.`,
        });
        continue;
      }
      if (target <= 0 || tick.priceUsd < target) {
        decisions.push({
          ruleId: rule.id,
          stockSymbol: rule.stockSymbol,
          kind: "take_profit",
          side: "sell",
          livePriceUsd: tick.priceUsd,
          change24hPct: tick.change24hPct,
          amountUsd: Number((holding.shares * tick.priceUsd).toFixed(2)),
          outcome: "WAITING",
          reason: `Watching CoinGecko spot ($${tick.priceUsd.toFixed(2)} < target $${target.toFixed(2)}).`,
        });
        continue;
      }

      const sellUsd = Number((holding.shares * tick.priceUsd).toFixed(2));
      decisions.push({
        ruleId: rule.id,
        stockSymbol: rule.stockSymbol,
        kind: "take_profit",
        side: "sell",
        livePriceUsd: tick.priceUsd,
        change24hPct: tick.change24hPct,
        amountUsd: sellUsd,
        outcome: params.policy.isFrozen ? "BLOCKED_FROZEN" : "EXECUTE",
        reason: params.policy.isFrozen
          ? "Take-profit target hit, but Emergency Freeze is active."
          : `Take-Profit triggered! CoinGecko spot ($${tick.priceUsd.toFixed(2)}) >= $${target.toFixed(2)}.`,
        deactivateAfterExec: true,
      });
    }
  }

  return decisions;
}
