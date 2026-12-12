import type { GuardrailPolicy, GuardrailSpendState } from "./guardrails";
import type { LiveStockTicker } from "./coingecko";
import { findStock, type StockMeta } from "./stocks";

export interface LlmStructuredAction {
  type: "NONE" | "TRADE" | "DCA_RULE" | "DIP_BUY_RULE" | "TAKE_PROFIT_RULE" | "SET_LIMIT" | "FREEZE";
  side?: "buy" | "sell";
  symbol?: string;
  amountUsd?: number;
  cadence?: "daily" | "weekly";
  intervalMinutes?: number;
  triggerPriceUsd?: number;
  targetPct?: number;
  scope?: "daily" | "weekly" | "per_tx";
  limitUsd?: number;
  freeze?: boolean;
}

export interface LlmAgentResult {
  reply: string;
  model: string;
  action: LlmStructuredAction;
  mentionedStock?: StockMeta;
}

export async function runGeminiStockAgent(params: {
  prompt: string;
  tickers: LiveStockTicker[];
  focusedTechnicals?: {
    symbol: string;
    rsi14: number;
    sma20: number;
    trend: string;
    volatilityRisk: string;
  };
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
  portfolioSummary?: string;
}): Promise<LlmAgentResult | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const marketLines = params.tickers
    .map(
      (t) =>
        `- ${t.stock.symbol} (${t.stock.company}, ${t.stock.sector}): $${t.priceUsd.toFixed(2)}, 24h: ${t.change24hPct >= 0 ? "+" : ""}${t.change24hPct.toFixed(2)}%, 24h Vol: $${(t.volume24hUsd / 1e6).toFixed(2)}M`
    )
    .join("\n");

  const techBlock = params.focusedTechnicals
    ? `\nDetailed CoinGecko 30D Technicals for ${params.focusedTechnicals.symbol}: RSI-14 = ${params.focusedTechnicals.rsi14}, SMA-20 = $${params.focusedTechnicals.sma20.toFixed(2)}, Trend = ${params.focusedTechnicals.trend}, Volatility Risk = ${params.focusedTechnicals.volatilityRisk}.`
    : "";

  const systemInstruction = `You are CapDesk, a sharp, concise AI Trading Copilot for Solana tokenized U.S. stocks (xStocks), powered by live CoinGecko API market data and Jupiter Swap v1.

LIVE COINGECKO SOLANA XSTOCKS DATA (REAL-TIME):
${marketLines}${techBlock}

ACTIVE USER GUARDRAIL POLICY:
- Per-Tx Auto-Approve Ceiling: $${params.policy.perTxQuarantineMaxUsd} (orders above this are quarantined for Human-in-the-Loop approval)
- Daily Spend Cap: $${params.spend.dailySpentUsd.toFixed(2)} / $${params.policy.dailyLimitUsd}
- Weekly Spend Cap: $${params.spend.weeklySpentUsd.toFixed(2)} / $${params.policy.weeklyLimitUsd}
- CoinGecko 24h Volatility Quarantine Threshold: ±${params.policy.maxVolatility24hPct}%
- Emergency Freeze Active: ${params.policy.isFrozen ? "YES" : "NO"}
${params.portfolioSummary ? `\nUSER PORTFOLIO CONTEXT:\n${params.portfolioSummary}` : ""}

RULES:
1. Always ground your answer in the exact live CoinGecko numbers above. Never invent prices.
2. Keep replies crisp, plain-English, and actionable (2-5 sentences max unless comparing multiple stocks).
3. You MUST respond with valid JSON matching this exact schema:
{
  "reply": "Your concise plain-English response citing exact CoinGecko numbers.",
  "action": {
    "type": "NONE" | "TRADE" | "DCA_RULE" | "DIP_BUY_RULE" | "TAKE_PROFIT_RULE" | "SET_LIMIT" | "FREEZE",
    "side": "buy" | "sell",
    "symbol": "NVDAx" | "SPYx" | "AAPLx" | "TSLAx" | "MSFTx" | "AMZNx" | "GOOGLx" | "METAx",
    "amountUsd": number,
    "cadence": "daily" | "weekly",
    "intervalMinutes": number,
    "triggerPriceUsd": number,
    "targetPct": number,
    "scope": "daily" | "weekly" | "per_tx",
    "limitUsd": number,
    "freeze": boolean
  }
}
4. Only set action.type != "NONE" when the user explicitly asks to execute a trade, create a DCA/dip-buy/take-profit rule, change a limit, or freeze/unfreeze.`;

  const modelsToTry = [
    process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
    "gemini-2.0-flash",
  ];

  for (const model of modelsToTry) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: params.prompt }] }],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 512,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) continue;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;

      const parsed = JSON.parse(rawText) as {
        reply?: string;
        action?: LlmStructuredAction;
      };

      if (!parsed.reply) continue;
      const action: LlmStructuredAction = parsed.action ?? { type: "NONE" };
      const mentionedStock = action.symbol ? findStock(action.symbol) : undefined;

      return {
        reply: parsed.reply,
        model,
        action,
        mentionedStock,
      };
    } catch {
      continue;
    }
  }

  return null;
}
