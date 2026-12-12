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

function extractDollarAmount(text: string): number | null {
  const dollarMatch = text.match(/\$\s*(\d+(?:\.\d+)?)/);
  if (dollarMatch) return Number(dollarMatch[1]);
  const numMatch = text.match(/\b(\d+(?:\.\d+)?)\s*(?:usd|usdc|dollars?)?\b/i);
  if (numMatch) return Number(numMatch[1]);
  return null;
}

export function parseFastPathIntent(rawPrompt: string): CopilotIntent {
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
    const amt = extractDollarAmount(text);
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

  // DCA schedule (supports minutes, hours, daily, weekly — e.g. "DCA $15 into NVDAx every 20 mins")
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

    const amt = extractDollarAmount(cleanedForAmount) ?? 25;
    return { kind: "DCA_RULE", stock, amountUsd: amt, intervalMinutes, cadenceLabel };
  }

  // Dip buy / limit below price
  const belowMatch = lower.match(/(?:below|under|drops?\s+to|at)\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (belowMatch && stock && /\b(buy|dip|limit)\b/.test(lower)) {
    const triggerPriceUsd = Number(belowMatch[1]);
    const amt = extractDollarAmount(text.replace(belowMatch[0], "")) ?? 50;
    return { kind: "DIP_BUY_RULE", stock, amountUsd: amt, triggerPriceUsd };
  }

  // Take profit rule
  const tpMatch = lower.match(/(?:take\s*profit|tp).*?(\d+(?:\.\d+)?)\s*%/);
  if (tpMatch && stock) {
    return { kind: "TAKE_PROFIT_RULE", stock, targetPct: Number(tpMatch[1]) };
  }

  // Market buy or sell
  if (/\b(buy|purchase|long|invest)\b/.test(lower) && stock) {
    const amt = extractDollarAmount(text) ?? 20;
    return { kind: "TRADE", side: "buy", stock, amountUsd: amt };
  }
  if (/\b(sell|close|exit)\b/.test(lower) && stock) {
    const amt = extractDollarAmount(text) ?? 20;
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
