import { findStock, SOLANA_STOCKS, type StockMeta } from "./stocks";

export type CopilotIntent =
  | {
      kind: "TRADE";
      side: "buy" | "sell";
      stock: StockMeta;
      amountUsd: number;
    }
  | {
      kind: "DCA_RULE";
      stock: StockMeta;
      amountUsd: number;
      intervalMinutes: number;
      cadenceLabel: string;
    }
  | {
      kind: "DIP_BUY_RULE";
      stock: StockMeta;
      amountUsd: number;
      triggerPriceUsd: number;
    }
  | {
      kind: "TAKE_PROFIT_RULE";
      stock: StockMeta;
      targetPct: number;
    }
  | {
      kind: "ANALYZE";
      stock: StockMeta;
    }
  | {
      kind: "SET_LIMIT";
      scope: "daily" | "weekly" | "per_tx";
      limitUsd: number;
    }
  | {
      kind: "FREEZE";
      freeze: boolean;
    }
  | {
      kind: "MARKET_OVERVIEW";
    }
  | {
      kind: "HELP";
    };

function extractStockFromText(text: string): StockMeta | undefined {
  const tokens = text.toUpperCase().replace(/[^A-Z0-9\s]/g, " ").split(/\s+/);
  for (const tok of tokens) {
    if (!tok) continue;
    const hit = findStock(tok);
    if (hit) return hit;
  }
  const lower = text.toLowerCase();
  for (const s of SOLANA_STOCKS) {
    if (lower.includes(s.company.toLowerCase())) return s;
  }
  return undefined;
}

export interface CurrencyContext {
  currencyCode?: string;
  fxRate?: number;
  /** Server-resolved CoinGecko FX rates keyed by uppercase ISO code (e.g., { NGN: 1480, EUR: 0.92 }) */
  fxRatesByCode?: Record<string, number>;
}

const SYMBOL_TO_ISO: Array<{ regex: RegExp; code: string }> = [
  { regex: /ARS\$\s*(\d+(?:\.\d+)?)/i, code: "ARS" },
  { regex: /MX\$\s*(\d+(?:\.\d+)?)/i, code: "MXN" },
  { regex: /R\$\s*(\d+(?:\.\d+)?)/i, code: "BRL" },
  { regex: /₦\s*(\d+(?:\.\d+)?)/, code: "NGN" },
  { regex: /€\s*(\d+(?:\.\d+)?)/, code: "EUR" },
  { regex: /£\s*(\d+(?:\.\d+)?)/, code: "GBP" },
  { regex: /₹\s*(\d+(?:\.\d+)?)/, code: "INR" },
  { regex: /₺\s*(\d+(?:\.\d+)?)/, code: "TRY" },
  { regex: /₱\s*(\d+(?:\.\d+)?)/, code: "PHP" },
];

export function detectExplicitCurrencyCode(text: string): string | null {
  const clean = text.replace(/,/g, "");
  for (const { regex, code } of SYMBOL_TO_ISO) {
    if (regex.test(clean)) return code;
  }
  const codeMatch = clean.match(/\b\d+(?:\.\d+)?\s*(ngn|eur|gbp|inr|brl|ars|try|php|mxn)\b/i);
  if (codeMatch) return codeMatch[1].toUpperCase();
  return null;
}

function resolveRateForCode(code: string, ctx?: CurrencyContext): number | null {
  const upper = code.toUpperCase();
  if (upper === "USD") return 1;
  const fromMap = ctx?.fxRatesByCode?.[upper];
  if (fromMap && fromMap > 0) return fromMap;
  if (ctx?.currencyCode?.toUpperCase() === upper && ctx?.fxRate && ctx.fxRate > 0) {
    return ctx.fxRate;
  }
  // Never silently return 1 for an explicit non-USD currency (prevents ₦27,000 becoming $27,000!)
  return null;
}

function extractAmountUsd(text: string, ctx?: CurrencyContext): number | null {
  const clean = text.replace(/,/g, "");

  // 1. Explicit non-USD currency symbols (parsed independently of active displayCurrency!)
  for (const { regex, code } of SYMBOL_TO_ISO) {
    const m = clean.match(regex);
    if (m) {
      const rate = resolveRateForCode(code, ctx);
      if (!rate) return null; // Refuse to misprice when FX rate for that symbol is unavailable
      return Number((Number(m[1]) / rate).toFixed(2));
    }
  }

  // 2. Explicit non-USD ISO codes (e.g. "25000 NGN", "20 EUR")
  const localCodeMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(ngn|eur|gbp|inr|brl|ars|try|php|mxn)\b/i);
  if (localCodeMatch) {
    const rate = resolveRateForCode(localCodeMatch[2], ctx);
    if (!rate) return null;
    return Number((Number(localCodeMatch[1]) / rate).toFixed(2));
  }

  // 3. Explicit USD ($20 or 20 USD/USDC)
  const dollarMatch = clean.match(/\$\s*(\d+(?:\.\d+)?)/);
  if (dollarMatch) {
    return Number(dollarMatch[1]);
  }
  const usdWordMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(?:usd|usdc|dollars?)\b/i);
  if (usdWordMatch) return Number(usdWordMatch[1]);

  // 4. Bare numeric amount (interprets in active displayCurrency when non-USD)
  const activeCode = (ctx?.currencyCode || "USD").toUpperCase();
  const numMatch = clean.match(/\b(\d+(?:\.\d+)?)\b/);
  if (numMatch) {
    const rate = resolveRateForCode(activeCode, ctx);
    if (!rate) return null;
    return Number((Number(numMatch[1]) / rate).toFixed(2));
  }
  return null;
}

export function parseFastPathIntent(rawPrompt: string, ctx?: CurrencyContext): CopilotIntent {
  const text = rawPrompt.trim();
  const lower = text.toLowerCase();
  const stock = extractStockFromText(text);

  // Never let FastPath regex hijack questions, advice, comparisons, or conversational follow-ups!
  // Route them directly to Tier-2 Gemini 2.5 Flash with live CoinGecko data + conversation history.
  const isQuestionOrAdvisory =
    text.includes("?") ||
    /^(should\s+i|what|why|how|compare|explain|tell\s+me|which|can\s+you|is\s+it|would\s+it|do\s+you|could\s+you|recommend|suggest|best|analy[sz]e|is\s+[a-z]+\s+a\s+good)\b/i.test(
      lower
    ) ||
    /\b(should\s+i|worth\s+buying|good\s+time\s+to|thoughts\s+on|opinion\s+on|compare|versus|\bvs\.?\b)\b/i.test(
      lower
    );

  if (isQuestionOrAdvisory) {
    return stock ? { kind: "ANALYZE", stock } : { kind: "HELP" };
  }

  // Emergency freeze / unfreeze
  if (/^(please\s+)?(\bunfreeze\b|\bresume\s+trading\b)/.test(lower)) {
    return { kind: "FREEZE", freeze: false };
  }
  if (/^(please\s+)?(\bfreeze\b|\bemergency\s+stop\b|\bkill\s*switch\b|\block\s+wallet\b)/.test(lower)) {
    return { kind: "FREEZE", freeze: true };
  }

  // Guardrail limit updates (explicit imperative command)
  if (/^(please\s+)?(set|update|change|raise|lower)\b.*\b(limit|cap)\b/.test(lower)) {
    const amt = extractAmountUsd(text, ctx);
    if (amt && amt > 0) {
      const scope: "daily" | "weekly" | "per_tx" = lower.includes("week")
        ? "weekly"
        : lower.includes("tx") || lower.includes("transaction") || lower.includes("quarantine")
        ? "per_tx"
        : "daily";
      return { kind: "SET_LIMIT", scope, limitUsd: amt };
    }
  }

  // DCA schedule (supports minutes, hours, daily, weekly — e.g. "DCA ₦25,000 into NVDAx every 20 mins")
  if (/\bdca\b|\bevery\s+\d*\s*(min|minute|hr|hour|day|week)|\bdaily\b|\bweekly\b|\bhourly\b/.test(lower) && stock) {
    let intervalMinutes = 7 * 1440;
    let cadenceLabel = "weekly";
    let cleanedForAmount = text;

    const minMatch = lower.match(/every\s+(\d+)\s*(?:min|mins|minute|minutes)\b/);
    const hrMatch = lower.match(/every\s+(\d+)\s*(?:hr|hrs|hour|hours)\b/);
    if (minMatch) {
      intervalMinutes = Math.max(1, Number(minMatch[1]));
      cadenceLabel = `every ${intervalMinutes}m`;
      cleanedForAmount = text.replace(minMatch[0], "");
    } else if (hrMatch) {
      const hrs = Math.max(1, Number(hrMatch[1]));
      intervalMinutes = hrs * 60;
      cadenceLabel = `every ${hrs}h`;
      cleanedForAmount = text.replace(hrMatch[0], "");
    } else if (/\bhourly\b|\bevery\s+hour\b/.test(lower)) {
      intervalMinutes = 60;
      cadenceLabel = "every 1h";
    } else if (/\bdaily\b|\bevery\s+day\b/.test(lower)) {
      intervalMinutes = 1440;
      cadenceLabel = "daily";
    }

    const amt = extractAmountUsd(cleanedForAmount, ctx);
    if (amt === null) {
      if (detectExplicitCurrencyCode(cleanedForAmount)) return { kind: "HELP" };
      return { kind: "DCA_RULE", stock, amountUsd: 25, intervalMinutes, cadenceLabel };
    }
    return { kind: "DCA_RULE", stock, amountUsd: amt, intervalMinutes, cadenceLabel };
  }

  // Dip buy / limit below price
  const belowMatch = lower.match(/(?:below|under|drops?\s+to|at)\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (belowMatch && stock && /\b(buy|dip|limit)\b/.test(lower)) {
    const triggerPriceUsd = Number(belowMatch[1]);
    const amt = extractAmountUsd(text.replace(belowMatch[0], ""), ctx) ?? 50;
    return { kind: "DIP_BUY_RULE", stock, amountUsd: amt, triggerPriceUsd };
  }

  // Take profit rule
  const tpMatch = lower.match(/(?:take\s*profit|tp).*?(\d+(?:\.\d+)?)\s*%/);
  if (tpMatch && stock) {
    return { kind: "TAKE_PROFIT_RULE", stock, targetPct: Number(tpMatch[1]) };
  }

  // Market buy or sell (only fast-path explicit imperative commands with an amount; otherwise let Gemini reason!)
  const explicitAmt = extractAmountUsd(text, ctx);
  if (/^(please\s+)?(buy|purchase|long|invest)\b/.test(lower) && stock && explicitAmt && explicitAmt > 0) {
    return { kind: "TRADE", side: "buy", stock, amountUsd: explicitAmt };
  }
  if (/^(please\s+)?(sell|close|exit)\b/.test(lower) && stock && explicitAmt && explicitAmt > 0) {
    return { kind: "TRADE", side: "sell", stock, amountUsd: explicitAmt };
  }

  // Analyze specific stock
  if (stock && /\b(analy[sz]e|rsi|chart|price|quote|trend|signal|check|how\s+is|status)\b/.test(lower)) {
    return { kind: "ANALYZE", stock };
  }
  if (stock) {
    return { kind: "ANALYZE", stock };
  }

  // Broad market scan
  if (/\b(market|stocks|overview|movers|top|all|list|best)\b/.test(lower)) {
    return { kind: "MARKET_OVERVIEW" };
  }

  return { kind: "HELP" };
}
