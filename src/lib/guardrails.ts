export interface GuardrailPolicy {
  dailyLimitUsd: number;
  weeklyLimitUsd: number;
  perTxQuarantineMaxUsd: number;
  maxVolatility24hPct: number; // CoinGecko volatility guardrail
  isFrozen: boolean;
}

export interface GuardrailSpendState {
  dailySpentUsd: number;
  weeklySpentUsd: number;
}

export interface GuardrailEvaluation {
  status: "AUTO_APPROVED" | "QUARANTINED" | "BLOCKED_CAP_EXCEEDED" | "BLOCKED_FROZEN";
  reasons: string[];
  riskLevel: "low" | "amber" | "critical";
}

export const DEFAULT_GUARDRAIL_POLICY: GuardrailPolicy = {
  dailyLimitUsd: 150,
  weeklyLimitUsd: 500,
  perTxQuarantineMaxUsd: 25,
  maxVolatility24hPct: 8,
  isFrozen: false,
};

export function evaluateTradeGuardrails(params: {
  amountUsd: number;
  change24hPct?: number;
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
}): GuardrailEvaluation {
  const { amountUsd, change24hPct = 0, policy, spend } = params;

  // 1. HARD BLOCK: Emergency Freeze
  if (policy.isFrozen) {
    return {
      status: "BLOCKED_FROZEN",
      reasons: [
        "Emergency Freeze is active. All autonomous and copilot trades are halted until you unfreeze.",
      ],
      riskLevel: "critical",
    };
  }

  // 2. HARD BLOCK: Daily or Weekly Spend Cap Exceeded (cannot be bypassed without raising cap)
  const capReasons: string[] = [];
  if (spend.dailySpentUsd + amountUsd > policy.dailyLimitUsd + 0.001) {
    const remaining = Math.max(0, policy.dailyLimitUsd - spend.dailySpentUsd);
    capReasons.push(
      `Daily Spend Cap reached ($${spend.dailySpentUsd.toFixed(2)} / $${policy.dailyLimitUsd} used, $${remaining.toFixed(2)} remaining). Raise your Daily Cap in Set Caps to continue.`
    );
  }
  if (spend.weeklySpentUsd + amountUsd > policy.weeklyLimitUsd + 0.001) {
    const remaining = Math.max(0, policy.weeklyLimitUsd - spend.weeklySpentUsd);
    capReasons.push(
      `Weekly Spend Cap reached ($${spend.weeklySpentUsd.toFixed(2)} / $${policy.weeklyLimitUsd} used, $${remaining.toFixed(2)} remaining).`
    );
  }
  if (capReasons.length > 0) {
    return {
      status: "BLOCKED_CAP_EXCEEDED",
      reasons: capReasons,
      riskLevel: "critical",
    };
  }

  // 3. SOFT HitL QUARANTINE: Exceeds Per-Tx Auto-Approve Ceiling or CoinGecko Volatility Threshold
  const quarantineReasons: string[] = [];
  if (amountUsd > policy.perTxQuarantineMaxUsd + 0.001) {
    quarantineReasons.push(
      `Order ($${amountUsd.toFixed(2)}) exceeds your Per-Tx Auto-Approval ceiling ($${policy.perTxQuarantineMaxUsd}).`
    );
  }
  if (Math.abs(change24hPct) >= policy.maxVolatility24hPct) {
    quarantineReasons.push(
      `CoinGecko Volatility Guardrail triggered: 24h move is ${change24hPct >= 0 ? "+" : ""}${change24hPct.toFixed(2)}% (threshold ±${policy.maxVolatility24hPct}%).`
    );
  }

  if (quarantineReasons.length > 0) {
    return {
      status: "QUARANTINED",
      reasons: quarantineReasons,
      riskLevel: "amber",
    };
  }

  return {
    status: "AUTO_APPROVED",
    reasons: [
      `Within all guardrails ($${amountUsd.toFixed(2)} <= $${policy.perTxQuarantineMaxUsd} per-tx cap, Daily $${(spend.dailySpentUsd + amountUsd).toFixed(2)}/$${policy.dailyLimitUsd}).`,
    ],
    riskLevel: "low",
  };
}
