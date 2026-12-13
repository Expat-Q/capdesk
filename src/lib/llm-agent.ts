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
  history?: Array<{ role: "user" | "agent"; text: string }>;
  currencyCode?: string;
  fxRate?: number;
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

  const currencyCode = (params.currencyCode || "USD").toUpperCase();
  const fxRate = params.fxRate && params.fxRate > 0 ? params.fxRate : 1;
  const isLocal = currencyCode !== "USD" && fxRate > 0;

  const marketLines = params.tickers
    .map((t) => {
      const localPart = isLocal
        ? ` (~${(t.priceUsd * fxRate).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currencyCode})`
        : "";
      return `- ${t.stock.symbol} (${t.stock.company}, ${t.stock.sector}): $${t.priceUsd.toFixed(2)}${localPart}, 24h: ${t.change24hPct >= 0 ? "+" : ""}${t.change24hPct.toFixed(2)}%, 24h Vol: $${(t.volume24hUsd / 1e6).toFixed(2)}M`;
    })
    .join("\n");

  const techBlock = params.focusedTechnicals
    ? `\nDetailed CoinGecko 30D Technicals for ${params.focusedTechnicals.symbol}: RSI-14 = ${params.focusedTechnicals.rsi14}, SMA-20 = $${params.focusedTechnicals.sma20.toFixed(2)}, Trend = ${params.focusedTechnicals.trend}, Volatility Risk = ${params.focusedTechnicals.volatilityRisk}.`
    : "";

  const currencyBlock = isLocal
    ? `\nUSER DISPLAY CURRENCY: ${currencyCode} (CoinGecko live FX: 1 USD = ${fxRate} ${currencyCode}). When quoting prices or amounts in "reply", show ${currencyCode} (and optionally USD). In the JSON "action" object, ALWAYS convert amounts to USD for amountUsd, triggerPriceUsd, and limitUsd (divide ${currencyCode} amount by ${fxRate}).`
    : `\nUSER DISPLAY CURRENCY: USD.`;

  const systemInstruction = `You are CapDesk, an intelligent, conversational AI Trading Copilot for Solana tokenized U.S. stocks (xStocks), powered by live CoinGecko API market data and Jupiter Swap v1.

LIVE COINGECKO SOLANA XSTOCKS DATA (REAL-TIME):
${marketLines}${techBlock}${currencyBlock}

ACTIVE USER GUARDRAIL POLICY:
- Per-Tx Auto-Approve Ceiling: $${params.policy.perTxQuarantineMaxUsd} (orders above this are quarantined for Human-in-the-Loop approval)
- Daily Spend Cap: $${params.spend.dailySpentUsd.toFixed(2)} / $${params.policy.dailyLimitUsd}
- Weekly Spend Cap: $${params.spend.weeklySpentUsd.toFixed(2)} / $${params.policy.weeklyLimitUsd}
- CoinGecko 24h Volatility Quarantine Threshold: ±${params.policy.maxVolatility24hPct}%
- Emergency Freeze Active: ${params.policy.isFrozen ? "YES" : "NO"}
${params.portfolioSummary ? `\nUSER PORTFOLIO CONTEXT:\n${params.portfolioSummary}` : ""}

RULES:
1. Understand natural language, follow-up references ("it", "that one", "same amount", "actually make it $15"), typos, and multi-turn context from the conversation history.
2. Always ground your answer in the exact live CoinGecko numbers above. Never invent prices or tickers. Supported xStocks are strictly: NVDAx, SPYx, AAPLx, TSLAx, MSFTx, AMZNx, GOOGLx, METAx.
3. Keep replies crisp, helpful, plain-English, and actionable (2-5 sentences max unless comparing multiple stocks).
4. You MUST respond with valid JSON matching this exact schema:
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
5. Only set action.type != "NONE" when the user clearly intends to execute a trade, create a DCA/dip-buy/take-profit rule, change a spend limit, or freeze/unfreeze. If they are asking a question ("should I buy?", "compare X vs Y", "what's my balance?", "how does this work?"), set action.type = "NONE" and answer thoughtfully.
6. If the user says "buy it" or "DCA $20 into it" referring to a stock discussed in previous messages, resolve the exact stock symbol from conversation history!`;

  // Build multi-turn Gemini contents array from recent chat history
  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
  if (params.history && params.history.length > 0) {
    for (const turn of params.history.slice(-8)) {
      const text = (turn.text || "").trim();
      if (!text) continue;
      contents.push({
        role: turn.role === "user" ? "user" : "model",
        parts: [{ text: text.slice(0, 600) }],
      });
    }
  }
  contents.push({ role: "user", parts: [{ text: params.prompt }] });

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
          contents,
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 600,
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
