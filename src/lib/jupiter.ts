export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  minOutAmount: string;
  priceImpactPct: number;
  routeLabel: string;
  quoteFetchedAt: number;
  rawQuoteResponse: unknown;
}

const JUP_BASE = process.env.JUPITER_API_KEY
  ? "https://api.jup.ag/swap/v1"
  : "https://lite-api.jup.ag/swap/v1";

function jupHeaders(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (process.env.JUPITER_API_KEY) {
    h["x-api-key"] = process.env.JUPITER_API_KEY;
  }
  return h;
}

export async function fetchJupiterQuote(params: {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps?: number;
}): Promise<JupiterQuote> {
  const qs = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.amount,
    slippageBps: String(params.slippageBps ?? 100),
  });

  const res = await fetch(`${JUP_BASE}/quote?${qs.toString()}`, {
    headers: jupHeaders(),
    signal: AbortSignal.timeout(10000),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || data.message || `Jupiter quote failed (${res.status})`);
  }

  const routeLabel =
    Array.isArray(data.routePlan) && data.routePlan.length > 0
      ? data.routePlan
          .map((r: { swapInfo?: { label?: string } }) => r.swapInfo?.label)
          .filter(Boolean)
          .slice(0, 2)
          .join(" → ") || "Jupiter"
      : "Jupiter";

  return {
    inputMint: data.inputMint,
    outputMint: data.outputMint,
    inAmount: String(data.inAmount),
    outAmount: String(data.outAmount),
    minOutAmount: String(data.otherAmountThreshold ?? data.outAmount),
    priceImpactPct: Math.abs(Number(data.priceImpactPct ?? 0)) * 100,
    routeLabel,
    quoteFetchedAt: Date.now(),
    rawQuoteResponse: data,
  };
}

export interface BuiltJupiterSwap {
  swapTransaction: string;
  lastValidBlockHeight: number;
}

export async function buildJupiterSwapTxWithMeta(params: {
  userPublicKey: string;
  quoteResponse: unknown;
}): Promise<BuiltJupiterSwap> {
  const res = await fetch(`${JUP_BASE}/swap`, {
    method: "POST",
    headers: jupHeaders(),
    body: JSON.stringify({
      quoteResponse: params.quoteResponse,
      userPublicKey: params.userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: "auto",
    }),
    signal: AbortSignal.timeout(10000),
  });

  const data = await res.json();
  if (!res.ok || !data.swapTransaction) {
    throw new Error(data.error || data.message || "Failed to build Jupiter swap transaction.");
  }

  return {
    swapTransaction: data.swapTransaction as string,
    lastValidBlockHeight: Number(data.lastValidBlockHeight ?? 0),
  };
}

export async function buildJupiterSwapTx(params: {
  userPublicKey: string;
  quoteResponse: unknown;
}): Promise<string> {
  const built = await buildJupiterSwapTxWithMeta(params);
  return built.swapTransaction;
}
