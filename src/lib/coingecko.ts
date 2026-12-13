import { SOLANA_STOCKS, type StockMeta } from "./stocks";

export interface OhlcCandle {
  time: number; // Unix seconds (lightweight-charts format)
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartCurrency {
  code: string;
  cgKey: string;
  symbol: string;
}

export const CHART_CURRENCIES: ChartCurrency[] = [
  { code: "USD", cgKey: "usd", symbol: "$" },
  { code: "NGN", cgKey: "ngn", symbol: "₦" },
  { code: "EUR", cgKey: "eur", symbol: "€" },
  { code: "GBP", cgKey: "gbp", symbol: "£" },
  { code: "INR", cgKey: "inr", symbol: "₹" },
  { code: "BRL", cgKey: "brl", symbol: "R$" },
  { code: "ARS", cgKey: "ars", symbol: "ARS$" },
  { code: "TRY", cgKey: "try", symbol: "₺" },
  { code: "PHP", cgKey: "php", symbol: "₱" },
  { code: "MXN", cgKey: "mxn", symbol: "MX$" },
];

export function resolveChartCurrency(code?: string | null): ChartCurrency {
  const upper = (code ?? "USD").toUpperCase();
  return CHART_CURRENCIES.find((c) => c.code === upper) ?? CHART_CURRENCIES[0];
}

export interface StockMarketSnapshot {
  stock: StockMeta;
  currencyCode: string;
  currencySymbol: string;
  fxRate: number;
  priceUsd: number;
  displayPrice: number;
  change24hPct: number;
  volume24hUsd: number;
  displayVolume24h: number;
  marketCapUsd: number;
  high24hUsd: number;
  low24hUsd: number;
  rsi14: number;
  sma20: number;
  trend: "bullish" | "bearish" | "neutral";
  volatilityRisk: "normal" | "elevated" | "extreme";
  candles: OhlcCandle[];
  sourceEndpoint: string;
  fetchedAt: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const memCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    memCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number) {
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getCoinGeckoConfig() {
  const apiKey = process.env.COINGECKO_API_KEY?.trim() ?? "";
  const baseUrl = (
    process.env.COINGECKO_API_BASE?.trim() ||
    (apiKey ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3")
  ).replace(/\/$/, "");
  const isPro = baseUrl.includes("pro-api.coingecko.com");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) {
    headers[isPro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = apiKey;
  }
  return { baseUrl, headers };
}

export function computeRsi14(closes: number[]): number {
  if (closes.length < 15) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - 14; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  if (losses === 0) return 100;
  const rs = gains / 14 / (losses / 14);
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

export function computeSma(closes: number[], period = 20): number {
  if (closes.length === 0) return 0;
  const slice = closes.slice(-period);
  const avg = slice.reduce((s, v) => s + v, 0) / slice.length;
  return Number(avg.toFixed(2));
}

export interface LiveStockTicker {
  stock: StockMeta;
  priceUsd: number;
  change24hPct: number;
  volume24hUsd: number;
  marketCapUsd: number;
  high24hUsd: number;
  low24hUsd: number;
}

export async function fetchAllStockTickers(): Promise<LiveStockTicker[]> {
  const cacheKey = "all-stock-tickers";
  const cached = getCached<LiveStockTicker[]>(cacheKey);
  if (cached) return cached;

  const { baseUrl, headers } = getCoinGeckoConfig();
  const ids = SOLANA_STOCKS.map((s) => s.id).join(",");
  const url = `${baseUrl}/coins/markets?vs_currency=usd&ids=${ids}&price_change_percentage=24h`;

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`CoinGecko markets failed (${res.status})`);
  }
  const rows = (await res.json()) as Array<{
    id: string;
    current_price?: number;
    price_change_percentage_24h?: number;
    total_volume?: number;
    market_cap?: number;
    high_24h?: number;
    low_24h?: number;
  }>;

  const byId = new Map(rows.map((r) => [r.id, r]));
  const result: LiveStockTicker[] = SOLANA_STOCKS.map((stock) => {
    const row = byId.get(stock.id);
    const price = Number(row?.current_price ?? 0);
    return {
      stock,
      priceUsd: price,
      change24hPct: Number(row?.price_change_percentage_24h ?? 0),
      volume24hUsd: Number(row?.total_volume ?? 0),
      marketCapUsd: Number(row?.market_cap ?? 0),
      high24hUsd: Number(row?.high_24h ?? price),
      low24hUsd: Number(row?.low_24h ?? price),
    };
  });

  setCached(cacheKey, result, 45_000);
  return result;
}

async function fetchUsdToFiatRate(cgKey: string): Promise<number> {
  if (cgKey === "usd") return 1;
  const cacheKey = `fx-rate:${cgKey}`;
  const cached = getCached<number>(cacheKey);
  if (cached) return cached;

  const { baseUrl, headers } = getCoinGeckoConfig();
  const res = await fetch(`${baseUrl}/simple/price?ids=usd-coin&vs_currencies=${cgKey}`, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return 1;
  const json = (await res.json()) as Record<string, Record<string, number>>;
  const rate = Number(json["usd-coin"]?.[cgKey] ?? 1);
  if (rate > 0) setCached(cacheKey, rate, 60_000);
  return rate > 0 ? rate : 1;
}

export async function fetchStockMarketSnapshot(
  stock: StockMeta,
  days: 1 | 7 | 30 | 90 = 30,
  currencyCode = "USD"
): Promise<StockMarketSnapshot> {
  const cur = resolveChartCurrency(currencyCode);
  const cacheKey = `snapshot:${stock.id}:${days}:${cur.cgKey}`;
  const cached = getCached<StockMarketSnapshot>(cacheKey);
  if (cached) return cached;

  const { baseUrl, headers } = getCoinGeckoConfig();
  const ohlcPath = `/coins/${stock.id}/ohlc?vs_currency=${cur.cgKey}&days=${days}`;

  const [tickers, ohlcRes, fxRate] = await Promise.all([
    fetchAllStockTickers(),
    fetch(`${baseUrl}${ohlcPath}`, { headers, signal: AbortSignal.timeout(10000) }),
    fetchUsdToFiatRate(cur.cgKey),
  ]);

  if (!ohlcRes.ok) {
    throw new Error(`CoinGecko OHLC failed (${ohlcRes.status})`);
  }

  const rawOhlc = (await ohlcRes.json()) as Array<[number, number, number, number, number]>;
  const seen = new Set<number>();
  const candles: OhlcCandle[] = [];
  for (const [tsMs, open, high, low, close] of rawOhlc) {
    const sec = Math.floor(tsMs / 1000);
    if (seen.has(sec)) continue;
    seen.add(sec);
    candles.push({ time: sec, open, high, low, close });
  }
  candles.sort((a, b) => a.time - b.time);

  const ticker = tickers.find((t) => t.stock.id === stock.id);
  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1] ?? 0;
  const priceUsd = ticker?.priceUsd || (fxRate > 0 ? lastClose / fxRate : lastClose);
  const displayPrice = cur.cgKey === "usd" ? priceUsd : Number((priceUsd * fxRate).toFixed(2));
  const change24hPct = ticker?.change24hPct ?? 0;
  const rsi14 = computeRsi14(closes);
  const sma20 = computeSma(closes, 20);

  const comparePrice = cur.cgKey === "usd" ? priceUsd : lastClose || displayPrice;
  const trend: "bullish" | "bearish" | "neutral" =
    comparePrice > sma20 * 1.005 ? "bullish" : comparePrice < sma20 * 0.995 ? "bearish" : "neutral";

  const absChange = Math.abs(change24hPct);
  const volatilityRisk: "normal" | "elevated" | "extreme" =
    absChange >= 8 ? "extreme" : absChange >= 4 ? "elevated" : "normal";

  const volume24hUsd = ticker?.volume24hUsd ?? 0;
  const snapshot: StockMarketSnapshot = {
    stock,
    currencyCode: cur.code,
    currencySymbol: cur.symbol,
    fxRate,
    priceUsd,
    displayPrice,
    change24hPct,
    volume24hUsd,
    displayVolume24h: volume24hUsd * fxRate,
    marketCapUsd: ticker?.marketCapUsd ?? 0,
    high24hUsd: ticker?.high24hUsd ?? priceUsd,
    low24hUsd: ticker?.low24hUsd ?? priceUsd,
    rsi14,
    sma20,
    trend,
    volatilityRisk,
    candles,
    sourceEndpoint: ohlcPath,
    fetchedAt: Date.now(),
  };

  setCached(cacheKey, snapshot, 60_000);
  return snapshot;
}
