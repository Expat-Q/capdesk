import { findStock, USDC_MINT } from "./stocks";
import { fetchJupiterQuote } from "./jupiter";

export interface ExecutionSpreadCheck {
  symbol: string;
  coinGeckoSpotUsd: number;
  solanaDexPriceUsd: number;
  spreadPct: number;
  priceImpactPct: number;
  routeLabel: string;
  status: "fair" | "elevated" | "quarantine";
  checkedAt: number;
}

export interface SolanaDexPool {
  dex: string;
  pairName: string;
  address: string;
  liquidityUsd: number;
  volume24hUsd: number;
}

export interface EcosystemIntel {
  symbol: string;
  executionSpread: ExecutionSpreadCheck | null;
  dexPools: SolanaDexPool[];
  totalDexLiquidityUsd: number;
  topDexName: string | null;
  kaminoPortalUrl: string;
  fetchedAt: number;
}

const spreadCache = new Map<string, { exp: number; data: ExecutionSpreadCheck }>();
const poolCache = new Map<string, { exp: number; data: SolanaDexPool[] }>();

export async function fetchExecutionSpreadCheck(
  symbol: string,
  coinGeckoSpotUsd: number
): Promise<ExecutionSpreadCheck | null> {
  const stock = findStock(symbol);
  if (!stock || coinGeckoSpotUsd <= 0) return null;

  const now = Date.now();
  const cached = spreadCache.get(stock.symbol);
  if (cached && cached.exp > now) return cached.data;

  try {
    // Quote $100 USDC -> xStock on Solana Mainnet via Jupiter to measure true executable DEX price
    const probeUsd = 100;
    const quote = await fetchJupiterQuote({
      inputMint: USDC_MINT,
      outputMint: stock.mint,
      amount: String(probeUsd * 1_000_000),
      slippageBps: 100,
    });

    const outShares = Number(quote.outAmount) / 10 ** stock.decimals;
    if (!Number.isFinite(outShares) || outShares <= 0) return null;

    const solanaDexPriceUsd = Number((probeUsd / outShares).toFixed(2));
    const spreadPct = Number(
      (((solanaDexPriceUsd - coinGeckoSpotUsd) / coinGeckoSpotUsd) * 100).toFixed(2)
    );
    const absSpread = Math.abs(spreadPct);
    const status: ExecutionSpreadCheck["status"] =
      absSpread > 2.5 ? "quarantine" : absSpread > 1.25 ? "elevated" : "fair";

    const result: ExecutionSpreadCheck = {
      symbol: stock.symbol,
      coinGeckoSpotUsd: Number(coinGeckoSpotUsd.toFixed(2)),
      solanaDexPriceUsd,
      spreadPct,
      priceImpactPct: Number(quote.priceImpactPct.toFixed(3)),
      routeLabel: quote.routeLabel,
      status,
      checkedAt: now,
    };

    spreadCache.set(stock.symbol, { exp: now + 30_000, data: result });
    return result;
  } catch {
    return null;
  }
}

function formatDexName(raw: string): string {
  const s = raw.toLowerCase();
  if (s.includes("raydium")) return "Raydium CLMM";
  if (s.includes("orca")) return "Orca Whirlpools";
  if (s.includes("meteora")) return "Meteora DLMM";
  if (s.includes("phoenix")) return "Phoenix CLOB";
  if (s.includes("lifinity")) return "Lifinity";
  return raw.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function fetchSolanaDexPools(mint: string): Promise<SolanaDexPool[]> {
  const now = Date.now();
  const cached = poolCache.get(mint);
  if (cached && cached.exp > now) return cached.data;

  const apiKey = process.env.COINGECKO_API_KEY?.trim() ?? "";
  const apiBase = (
    process.env.COINGECKO_API_BASE?.trim() || "https://pro-api.coingecko.com/api/v3"
  ).replace(/\/+$/, "");
  const isPro = apiBase.includes("pro-api.coingecko.com");
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey) headers[isPro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = apiKey;

  try {
    const res = await fetch(
      `${apiBase}/onchain/networks/solana/tokens/${mint}/pools?page=1`,
      { headers, cache: "no-store", signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        attributes?: {
          name?: string;
          address?: string;
          reserve_in_usd?: string;
          volume_usd?: { h24?: string };
        };
        relationships?: {
          dex?: { data?: { id?: string } };
        };
      }>;
    };

    const pools: SolanaDexPool[] = (json.data ?? [])
      .map((item) => ({
        dex: formatDexName(item.relationships?.dex?.data?.id ?? "Solana DEX"),
        pairName: item.attributes?.name ?? "xStock / USDC",
        address: item.attributes?.address ?? "",
        liquidityUsd: Number(item.attributes?.reserve_in_usd ?? 0) || 0,
        volume24hUsd: Number(item.attributes?.volume_usd?.h24 ?? 0) || 0,
      }))
      .filter((p) => p.liquidityUsd > 0)
      .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
      .slice(0, 4);

    poolCache.set(mint, { exp: now + 60_000, data: pools });
    return pools;
  } catch {
    return [];
  }
}

export async function getEcosystemIntel(
  symbol: string,
  coinGeckoSpotUsd: number
): Promise<EcosystemIntel> {
  const stock = findStock(symbol);
  const resolvedSym = stock?.symbol ?? symbol;
  const [executionSpread, dexPools] = await Promise.all([
    fetchExecutionSpreadCheck(resolvedSym, coinGeckoSpotUsd),
    stock ? fetchSolanaDexPools(stock.mint) : Promise.resolve([]),
  ]);

  const totalDexLiquidityUsd = dexPools.reduce((sum, p) => sum + p.liquidityUsd, 0);

  return {
    symbol: resolvedSym,
    executionSpread,
    dexPools,
    totalDexLiquidityUsd,
    topDexName: dexPools[0]?.dex ?? null,
    kaminoPortalUrl: "https://app.kamino.finance/",
    fetchedAt: Date.now(),
  };
}
