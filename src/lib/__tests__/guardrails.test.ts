import { describe, it, expect } from "vitest";
import { DEFAULT_GUARDRAIL_POLICY, evaluateTradeGuardrails } from "../guardrails";
import { computeRsi14, computeSma } from "../coingecko";
import { parseFastPathIntent } from "../ai-copilot";
import { evaluateActiveRules } from "../rule-evaluator";

describe("CapDesk Guardrails & AI Engine", () => {
  it("auto-approves orders within per-tx, daily, weekly, and volatility caps", () => {
    const res = evaluateTradeGuardrails({
      amountUsd: 20,
      change24hPct: 1.5,
      policy: DEFAULT_GUARDRAIL_POLICY,
      spend: { dailySpentUsd: 30, weeklySpentUsd: 100 },
    });
    expect(res.status).toBe("AUTO_APPROVED");
  });

  it("quarantines orders exceeding per-tx ceiling or CoinGecko 24h volatility threshold", () => {
    const res = evaluateTradeGuardrails({
      amountUsd: 100,
      change24hPct: -9.4,
      policy: DEFAULT_GUARDRAIL_POLICY,
      spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
    });
    expect(res.status).toBe("QUARANTINED");
    expect(res.reasons.length).toBeGreaterThanOrEqual(2);
  });

  it("hard-blocks trades and DCA rules when Daily Spend Cap is exceeded", () => {
    const direct = evaluateTradeGuardrails({
      amountUsd: 10,
      change24hPct: 0.5,
      policy: { ...DEFAULT_GUARDRAIL_POLICY, dailyLimitUsd: 50 },
      spend: { dailySpentUsd: 45, weeklySpentUsd: 45 },
    });
    expect(direct.status).toBe("BLOCKED_CAP_EXCEEDED");

    const decisions = evaluateActiveRules({
      rules: [
        {
          id: "r_cap",
          kind: "dca",
          stockSymbol: "NVDAx",
          stockId: "nvidia-xstock",
          amountUsd: 10,
          intervalMinutes: 20,
          nextRunAt: Date.now() - 1000,
          active: true,
        },
      ],
      tickers: [{ symbol: "NVDAx", priceUsd: 135, change24hPct: 0.4 }],
      holdingsBySymbol: {},
      policy: { ...DEFAULT_GUARDRAIL_POLICY, dailyLimitUsd: 50 },
      spend: { dailySpentUsd: 45, weeklySpentUsd: 45 },
    });
    expect(decisions[0].outcome).toBe("BLOCKED_CAP");
  });

  it("blocks all trades when Emergency Freeze is active", () => {
    const res = evaluateTradeGuardrails({
      amountUsd: 5,
      change24hPct: 0.2,
      policy: { ...DEFAULT_GUARDRAIL_POLICY, isFrozen: true },
      spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
    });
    expect(res.status).toBe("BLOCKED_FROZEN");
  });

  it("parses natural-language stock commands deterministically", () => {
    const buy = parseFastPathIntent("Buy $50 NVDAx now");
    expect(buy.kind).toBe("TRADE");
    const dca = parseFastPathIntent("DCA $25 into SPYx every 20 mins");
    expect(dca.kind).toBe("DCA_RULE");
    const freeze = parseFastPathIntent("Freeze wallet immediately");
    expect(freeze.kind).toBe("FREEZE");
  });

  it("computes RSI-14 and SMA-20 cleanly", () => {
    const rising = Array.from({ length: 20 }, (_, i) => 100 + i * 2);
    expect(computeRsi14(rising)).toBe(100);
    expect(computeSma(rising, 20)).toBe(119);
  });

  it("evaluates Dip-Buy and DCA rules against live prices and guardrails", () => {
    const decisions = evaluateActiveRules({
      rules: [
        {
          id: "r1",
          kind: "dip_buy",
          stockSymbol: "NVDAx",
          stockId: "nvidia-xstock",
          amountUsd: 20,
          triggerPriceUsd: 135,
          active: true,
        },
        {
          id: "r2",
          kind: "dca",
          stockSymbol: "SPYx",
          stockId: "sp500-xstock",
          amountUsd: 50,
          intervalMinutes: 10080,
          nextRunAt: Date.now() - 1000,
          active: true,
        },
      ],
      tickers: [
        { symbol: "NVDAx", priceUsd: 130, change24hPct: -1.2 },
        { symbol: "SPYx", priceUsd: 720, change24hPct: 0.5 },
      ],
      holdingsBySymbol: {},
      policy: DEFAULT_GUARDRAIL_POLICY,
      spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
    });

    expect(decisions[0].outcome).toBe("EXECUTE");
    expect(decisions[1].outcome).toBe("QUARANTINE");
  });
});
