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
}

function extractAmountUsd(text: string, ctx?: CurrencyContext): number | null {
  const clean = text.replace(/,/g, "");
  const fx = ctx?.fxRate && ctx.fxRate > 0 ? ctx.fxRate : 1;
  const isLocal = Boolean(ctx?.currencyCode && ctx.currencyCode.toUpperCase() !== "USD" && fx > 0);

  // Explicit USD ($20 or 20 USD/USDC)
  const dollarMatch = clean.match(/\$\s*(\d+(?:\.\d+)?)/);
  if (dollarMatch && !/R\$\s*\d|ARS\$\s*\d|MX\$\s*\d/i.test(clean)) {
    return Number(dollarMatch[1]);
  }
  const usdWordMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(?:usd|usdc|dollars?)\b/i);
  if (usdWordMatch) return Number(usdWordMatch[1]);

  // Explicit local currency symbols (₦, €, £, ₹, R$, ₺, ₱, ARS$, MX$) or codes
  const localSymMatch = clean.match(/(?:₦|€|£|₹|₺|₱|R\$|ARS\$|MX\$)\s*(\d+(?:\.\d+)?)/i);
  if (localSymMatch) {
    const rawLocal = Number(localSymMatch[1]);
    return Number((rawLocal / (isLocal ? fx : 1)).toFixed(2));
  }
  const localCodeMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(?:ngn|eur|gbp|inr|brl|ars|try|php|mxn)\b/i);
  if (localCodeMatch) {
    const rawLocal = Number(localCodeMatch[1]);
    return Number((rawLocal / (isLocal ? fx : 1)).toFixed(2));
  }

  // Fallback numeric amount (interprets in active displayCurrency when non-USD)
  const numMatch = clean.match(/\b(\d+(?:\.\d+)?)\b/);
  if (numMatch) {
    const raw = Number(numMatch[1]);
    return isLocal ? Number((raw / fx).toFixed(2)) : raw;
  }
  return null;
}

export function parseFastPathIntent(rawPrompt: string, ctx?: CurrencyContext): CopilotIntent {
  const text = rawPrompt.trim();
  const lower = text.toLowerCase();

  // Emergency freeze / unfreeze
  if (/\bunfreeze\b|\bresume\s+trading\b/.test(lower)) {
    return { kind: "FREEZE", freeze: false };
  }
  if (/\bfreeze\b|\bemergency\s+stop\b|\bkill\s*switch\b|\block\s+wallet\b/.test(lower)) {
    return { kind: "FREEZE", freeze: true };
  }

  // Guardrail limit updates
  if (/\b(limit|cap)\b/.test(lower)) {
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

  const stock = extractStockFromText(text);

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

    const amt = extractAmountUsd(cleanedForAmount, ctx) ?? 25;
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

  // Market buy or sell
  if (/\b(buy|purchase|long|invest)\b/.test(lower) && stock) {
    const amt = extractAmountUsd(text, ctx) ?? 20;
    return { kind: "TRADE", side: "buy", stock, amountUsd: amt };
  }
  if (/\b(sell|close|exit)\b/.test(lower) && stock) {
    const amt = extractAmountUsd(text, ctx) ?? 20;
    return { kind: "TRADE", side: "sell", stock, amountUsd: amt };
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
