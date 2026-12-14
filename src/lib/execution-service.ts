import crypto from "crypto";
import { Connection, Keypair, VersionedTransaction } from "@solana/web3.js";
import { decryptSecretKey, encodeBase58 } from "./agent-vault";
import { fetchStockMarketSnapshot, type StockMarketSnapshot } from "./coingecko";
import { evaluateTradeGuardrails, type GuardrailEvaluation } from "./guardrails";
import { buildJupiterSwapTxWithMeta, fetchJupiterQuote, type JupiterQuote } from "./jupiter";
import { findStock, USDC_MINT, type StockMeta } from "./stocks";
import {
  acquireAccountLock,
  appendLog,
  applyPaperOrderOnAccount,
  computeRollingSpend,
  isMcpLiveTradingEnabled,
  loadAccountFromCloud,
  pruneExecutionsPreservingUnresolved,
  recordSpendEntry,
  releaseAccountLock,
  saveAccountToCloud,
  verifyAccountLockOwner,
  type AccountState,
  type ExecutionRecord,
  type ExecutionStatus,
  type StoredPendingTrigger,
} from "./store";

const SOLANA_RPC =
  process.env.SOLANA_RPC_URL?.trim() || "https://solana-rpc.publicnode.com";
const DEFAULT_MAX_SPREAD_PCT = 2.5;
const QUOTE_TTL_MS = 30_000;
const APPROVAL_TTL_MS = 15 * 60_000;

export interface PreparedLiveTx {
  txSig: string;
  serializedTxBase64: string;
  blockhash: string;
  lastValidBlockHeight: number;
  routeLabel: string;
  outAmount: string;
  minOutAmount?: string;
}

export type ReconcileStatusResult =
  | {
      status: "confirmed";
      filledShares?: number;
      feeUsd?: number;
      effectivePriceUsd?: number;
      accountingPending?: boolean;
    }
  | { status: "failed"; error: string }
  | { status: "expired"; currentBlockHeight: number }
  | { status: "pending" };

export interface ExecutionProviders {
  getMarketSnapshot: (stock: StockMeta, days: 1 | 7 | 30 | 90) => Promise<StockMarketSnapshot>;
  getJupiterQuote: (params: {
    inputMint: string;
    outputMint: string;
    amount: string;
    slippageBps?: number;
  }) => Promise<JupiterQuote>;
  prepareSignedLiveTx: (params: {
    encryptedSecretKey: string;
    quote: JupiterQuote;
  }) => Promise<PreparedLiveTx>;
  broadcastSignedTx: (serializedTxBase64: string) => Promise<string>;
  checkTxStatus: (params: {
    txSig: string;
    vaultPublicKey?: string;
    lastValidBlockHeight?: number;
    side: "buy" | "sell";
    stock: StockMeta;
    amountUsd: number;
    expectedOutAmount: string;
    spotUsd: number;
  }) => Promise<ReconcileStatusResult>;
  nowMs: () => number;
}

function isDefinitivePreBroadcastRejection(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("simulation failed") ||
    msg.includes("insufficient funds") ||
    msg.includes("accountnotfound") ||
    msg.includes("custom program error") ||
    msg.includes("blockhash not found") ||
    msg.includes("invalid account")
  );
}

async function assertLockHeld(accountId: string, lockToken: string): Promise<void> {
  const stillHeld = await verifyAccountLockOwner(accountId, lockToken);
  if (!stillHeld) {
    throw new Error(
      "LOCK_EXPIRED: Account lock expired before persistence; aborting write to prevent overwriting newer state."
    );
  }
}

function assertNotBroadcastingInTests() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    throw new Error(
      "SAFETY_BLOCK: Real Solana transaction signing/broadcasting is forbidden in test mode. Inject mock ExecutionProviders."
    );
  }
}

const defaultProviders: ExecutionProviders = {
  getMarketSnapshot: (stock, days) => fetchStockMarketSnapshot(stock, days),
  getJupiterQuote: (params) => fetchJupiterQuote(params),
  async prepareSignedLiveTx({ encryptedSecretKey, quote }) {
    assertNotBroadcastingInTests();
    const secret = decryptSecretKey(encryptedSecretKey);
    const kp = Keypair.fromSecretKey(secret);
    const built = await buildJupiterSwapTxWithMeta({
      userPublicKey: kp.publicKey.toBase58(),
      quoteResponse: quote.rawQuoteResponse,
    });
    const tx = VersionedTransaction.deserialize(Buffer.from(built.swapTransaction, "base64"));
    tx.sign([kp]);
    const txSig = encodeBase58(tx.signatures[0]);
    // Extract the ACTUAL blockhash embedded in the signed transaction + Jupiter's matching lastValidBlockHeight
    const actualBlockhash = tx.message.recentBlockhash;
    let lastValidBlockHeight = built.lastValidBlockHeight;
    if (!lastValidBlockHeight || lastValidBlockHeight <= 0) {
      const conn = new Connection(SOLANA_RPC, "confirmed");
      const latest = await conn.getLatestBlockhash("confirmed");
      lastValidBlockHeight = latest.lastValidBlockHeight;
    }
    return {
      txSig,
      serializedTxBase64: Buffer.from(tx.serialize()).toString("base64"),
      blockhash: actualBlockhash,
      lastValidBlockHeight,
      routeLabel: quote.routeLabel,
      outAmount: quote.outAmount,
    };
  },
  async broadcastSignedTx(serializedTxBase64) {
    assertNotBroadcastingInTests();
    const conn = new Connection(SOLANA_RPC, "confirmed");
    return conn.sendRawTransaction(Buffer.from(serializedTxBase64, "base64"), {
      skipPreflight: false,
      maxRetries: 2,
    });
  },
  async checkTxStatus({ txSig, vaultPublicKey, lastValidBlockHeight, stock, amountUsd, spotUsd }) {
    assertNotBroadcastingInTests();
    const conn = new Connection(SOLANA_RPC, "confirmed");
    const res = await conn.getSignatureStatuses([txSig], { searchTransactionHistory: true });
    const st = res.value[0];
    if (!st) {
      // Only treat as expired when chain block height reliably exceeds tx's lastValidBlockHeight
      if (lastValidBlockHeight && lastValidBlockHeight > 0) {
        try {
          const currentBlockHeight = await conn.getBlockHeight("confirmed");
          if (currentBlockHeight > lastValidBlockHeight) {
            return { status: "expired", currentBlockHeight };
          }
        } catch {
          // Keep pending if block height cannot be verified
        }
      }
      return { status: "pending" };
    }
    if (st.err) return { status: "failed", error: JSON.stringify(st.err) };
    if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") {
      try {
        const parsed = await conn.getParsedTransaction(txSig, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        if (!parsed?.meta) {
          return { status: "confirmed", accountingPending: true };
        }
        const feeUsd = Number(((parsed.meta.fee / 1e9) * 150).toFixed(4));
        const pre = parsed.meta.preTokenBalances ?? [];
        const post = parsed.meta.postTokenBalances ?? [];
        // Strictly attribute token deltas to the vault owner (not arbitrary pool/ATA accounts)
        const matchOwner = (b: { mint: string; owner?: string }) =>
          b.mint === stock.mint && (!vaultPublicKey || b.owner === vaultPublicKey);
        const stockPost = post.find(matchOwner);
        const stockPre = pre.find(matchOwner);
        if (!stockPost && !stockPre) {
          return { status: "confirmed", feeUsd, accountingPending: true };
        }
        const filledShares = Math.abs(
          Number(stockPost?.uiTokenAmount?.uiAmount ?? 0) -
            Number(stockPre?.uiTokenAmount?.uiAmount ?? 0)
        );
        const effectivePriceUsd =
          filledShares > 0 ? Number((amountUsd / filledShares).toFixed(4)) : spotUsd;
        return { status: "confirmed", filledShares, feeUsd, effectivePriceUsd, accountingPending: false };
      } catch {
        // Chain metadata temporarily unavailable -> mark accountingPending rather than inventing fills
        return { status: "confirmed", accountingPending: true };
      }
    }
    return { status: "pending" };
  },
  nowMs: () => Date.now(),
};

const gExec = globalThis as unknown as {
  __capdeskExecProviders?: ExecutionProviders;
};

export function setExecutionProvidersForTests(overrides: Partial<ExecutionProviders> | null) {
  if (!overrides) {
    gExec.__capdeskExecProviders = undefined;
    return;
  }
  gExec.__capdeskExecProviders = { ...defaultProviders, ...overrides };
}

function getProviders(): ExecutionProviders {
  return gExec.__capdeskExecProviders ?? defaultProviders;
}

export function computeTwoWaySpreadPct(params: {
  side: "buy" | "sell";
  amountUsd: number;
  spotUsd: number;
  outAmountRaw: string;
  stockDecimals: number;
}): { impliedPriceUsd: number; spreadPct: number; estimatedOutUi: number } {
  const { side, amountUsd, spotUsd, outAmountRaw, stockDecimals } = params;
  if (side === "buy") {
    const outShares = Number(outAmountRaw) / 10 ** stockDecimals;
    const impliedPriceUsd = outShares > 0 ? amountUsd / outShares : 0;
    const spreadPct =
      spotUsd > 0 && impliedPriceUsd > 0
        ? Math.abs((impliedPriceUsd - spotUsd) / spotUsd) * 100
        : 100;
    return {
      impliedPriceUsd: Number(impliedPriceUsd.toFixed(4)),
      spreadPct: Number(spreadPct.toFixed(2)),
      estimatedOutUi: Number(outShares.toFixed(6)),
    };
  }
  // Sell: input is (amountUsd / spotUsd) shares of xStock -> output is USDC (6 decimals)
  const inShares = spotUsd > 0 ? amountUsd / spotUsd : 0;
  const outUsdc = Number(outAmountRaw) / 1e6;
  const impliedPriceUsd = inShares > 0 ? outUsdc / inShares : 0;
  const spreadPct =
    spotUsd > 0 && impliedPriceUsd > 0
      ? Math.abs((impliedPriceUsd - spotUsd) / spotUsd) * 100
      : 100;
  return {
    impliedPriceUsd: Number(impliedPriceUsd.toFixed(4)),
    spreadPct: Number(spreadPct.toFixed(2)),
    estimatedOutUi: Number(outUsdc.toFixed(2)),
  };
}

export interface GuardedQuoteResult {
  quoteId: string;
  symbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  spotPriceUsd: number;
  impliedExecutionPriceUsd: number;
  estimatedReceive: number;
  receiveUnit: string;
  minReceive: number;
  slippageBps: number;
  priceImpactPct: number;
  spreadPct: number;
  spreadVerdict: "PASS" | "BLOCKED";
  routeLabel: string;
  expiresAt: number;
  guardrail: GuardrailEvaluation | null;
}

export async function quoteGuardedTrade(params: {
  symbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  slippageBps?: number;
  account?: AccountState;
  mode?: "paper" | "live";
}): Promise<GuardedQuoteResult> {
  const providers = getProviders();
  const nowMs = providers.nowMs();
  const stock = findStock(params.symbol);
  if (!stock) throw new Error(`Unknown xStock symbol: ${params.symbol}`);
  if (!Number.isFinite(params.amountUsd) || params.amountUsd < 1) {
    throw new Error("amountUsd must be a finite number >= 1.");
  }

  const slippageBps = Math.min(500, Math.max(10, Number(params.slippageBps ?? 100)));
  const snap = await providers.getMarketSnapshot(stock, 30);
  if (!Number.isFinite(snap.priceUsd) || snap.priceUsd <= 0) {
    throw new Error("Live CoinGecko market price is unavailable; refusing to quote.");
  }

  const inputMint = params.side === "buy" ? USDC_MINT : stock.mint;
  const outputMint = params.side === "buy" ? stock.mint : USDC_MINT;
  const rawAmount =
    params.side === "buy"
      ? String(Math.floor(params.amountUsd * 1e6))
      : String(Math.max(1, Math.floor((params.amountUsd / snap.priceUsd) * 10 ** stock.decimals)));

  const quote = await providers.getJupiterQuote({
    inputMint,
    outputMint,
    amount: rawAmount,
    slippageBps,
  });

  const spread = computeTwoWaySpreadPct({
    side: params.side,
    amountUsd: params.amountUsd,
    spotUsd: snap.priceUsd,
    outAmountRaw: quote.outAmount,
    stockDecimals: stock.decimals,
  });

  const minReceive = Number((spread.estimatedOutUi * (1 - slippageBps / 10_000)).toFixed(6));
  const spreadVerdict = spread.spreadPct <= DEFAULT_MAX_SPREAD_PCT ? "PASS" : "BLOCKED";

  let guardrail: GuardrailEvaluation | null = null;
  if (params.account) {
    const evalMode = params.mode ?? params.account.executionMode;
    if (params.side === "buy") {
      guardrail = evaluateTradeGuardrails({
        amountUsd: params.amountUsd,
        change24hPct: snap.change24hPct,
        policy: params.account.policy,
        spend: computeRollingSpend(params.account, evalMode, nowMs),
      });
    } else {
      // Sell guardrails: freeze + volatility quarantine (sells do not consume buy spend caps)
      guardrail = evaluateSellGuardrails({
        change24hPct: snap.change24hPct,
        policy: params.account.policy,
      });
    }
  }

  return {
    quoteId: `q_${crypto.randomBytes(6).toString("hex")}`,
    symbol: stock.symbol,
    side: params.side,
    amountUsd: Number(params.amountUsd.toFixed(2)),
    spotPriceUsd: snap.priceUsd,
    impliedExecutionPriceUsd: spread.impliedPriceUsd,
    estimatedReceive: spread.estimatedOutUi,
    receiveUnit: params.side === "buy" ? stock.symbol : "USDC",
    minReceive,
    slippageBps,
    priceImpactPct: quote.priceImpactPct,
    spreadPct: spread.spreadPct,
    spreadVerdict,
    routeLabel: quote.routeLabel,
    expiresAt: nowMs + QUOTE_TTL_MS,
    guardrail,
  };
}

export function evaluateSellGuardrails(params: {
  change24hPct?: number;
  policy: AccountState["policy"];
}): GuardrailEvaluation {
  if (params.policy.isFrozen) {
    return {
      status: "BLOCKED_FROZEN",
      reasons: ["Emergency Freeze is active. All autonomous and copilot trades are halted."],
      riskLevel: "critical",
    };
  }
  const chg = params.change24hPct ?? 0;
  if (Math.abs(chg) >= params.policy.maxVolatility24hPct) {
    return {
      status: "QUARANTINED",
      reasons: [
        `CoinGecko Volatility Guardrail triggered on sell: 24h move is ${chg >= 0 ? "+" : ""}${chg.toFixed(2)}% (threshold ±${params.policy.maxVolatility24hPct}%).`,
      ],
      riskLevel: "amber",
    };
  }
  return {
    status: "AUTO_APPROVED",
    reasons: ["Sell passed Freeze & Volatility guardrails (sells do not consume buy spend caps)."],
    riskLevel: "low",
  };
}

function buildRequestFingerprint(params: {
  accountId: string;
  mode: "paper" | "live";
  symbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  occurrenceId?: string;
}): string {
  const canonical = `${params.accountId}|${params.mode}|${params.symbol.toUpperCase()}|${params.side}|${Number(params.amountUsd).toFixed(2)}|${params.occurrenceId ?? ""}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function applyConfirmedLiveFill(acc: AccountState, rec: ExecutionRecord, nowMs: number) {
  if (rec.reservationSettled) return; // Exactly-once guard!
  rec.reservationSettled = true;
  rec.status = "confirmed";
  rec.updatedAt = nowMs;

  const shares = rec.filledShares ?? 0;
  const price = rec.effectivePriceUsd ?? 0;
  if (!acc.liveHoldings) acc.liveHoldings = {};

  if (rec.side === "buy") {
    recordSpendEntry(acc, {
      amountUsd: rec.amountUsd,
      mode: "live",
      executionId: rec.executionId,
      nowMs,
    });
    const existing = acc.liveHoldings[rec.symbol];
    if (!existing) {
      acc.liveHoldings[rec.symbol] = { symbol: rec.symbol, shares, avgCostUsd: price };
    } else if (shares > 0) {
      const total = existing.shares + shares;
      const avg = (existing.shares * existing.avgCostUsd + shares * price) / total;
      acc.liveHoldings[rec.symbol] = { symbol: rec.symbol, shares: total, avgCostUsd: avg };
    }
  } else {
    const existing = acc.liveHoldings[rec.symbol];
    if (existing) {
      const next = Math.max(0, existing.shares - shares);
      if (next < 1e-6) delete acc.liveHoldings[rec.symbol];
      else acc.liveHoldings[rec.symbol] = { ...existing, shares: next };
    }
  }

  if (!acc.orders.some((o) => o.executionId === rec.executionId)) {
    acc.orders.unshift({
      id: `ord_${rec.executionId}`,
      executionId: rec.executionId,
      mode: "live",
      side: rec.side,
      symbol: rec.symbol,
      amountUsd: rec.amountUsd,
      shares,
      priceUsd: price,
      feeUsd: rec.feeUsd,
      txSig: rec.txSig,
      source: rec.source,
      timestamp: nowMs,
    });
    if (acc.orders.length > 60) acc.orders = acc.orders.slice(0, 60);
  }
}

export interface ExecuteTradeOutcome {
  ok: boolean;
  deduplicated?: boolean;
  conflict?: boolean;
  execution: ExecutionRecord;
  guardrail?: GuardrailEvaluation;
  retryGuidance?: string;
  message: string;
}

/**
 * Reconciles an existing submitted/outcome_unknown execution against on-chain status.
 * Never broadcasts a replacement transaction while the original signature is unresolved!
 */
export async function reconcileExecutionOnAccount(
  acc: AccountState,
  rec: ExecutionRecord
): Promise<ExecutionRecord> {
  if (rec.status !== "submitted" && rec.status !== "outcome_unknown" && !rec.accountingPending) return rec;
  if (!rec.txSig) {
    rec.status = "failed";
    rec.reservationSettled = true;
    rec.reason = "Missing transaction signature for reconciliation.";
    return rec;
  }

  const providers = getProviders();
  const nowMs = providers.nowMs();
  const stock = findStock(rec.symbol);
  if (!stock) return rec;

  const check = await providers.checkTxStatus({
    txSig: rec.txSig,
    vaultPublicKey: acc.agentVault?.publicKey,
    lastValidBlockHeight: rec.lastValidBlockHeight,
    side: rec.side,
    stock,
    amountUsd: rec.amountUsd,
    expectedOutAmount: "0",
    spotUsd: rec.effectivePriceUsd ?? 1,
  });

  if (check.status === "confirmed") {
    if (check.accountingPending) {
      rec.status = "confirmed";
      rec.accountingPending = true;
      rec.updatedAt = nowMs;
      if (rec.side === "buy" && !rec.reservationSettled) {
        rec.reservationSettled = true;
        recordSpendEntry(acc, { amountUsd: rec.amountUsd, mode: "live", executionId: rec.executionId, nowMs });
      }
      rec.reason = "Confirmed on-chain; awaiting parsed token-delta metadata for final fill accounting.";
    } else {
      rec.accountingPending = false;
      rec.filledShares = check.filledShares;
      rec.feeUsd = check.feeUsd;
      rec.effectivePriceUsd = check.effectivePriceUsd;
      applyConfirmedLiveFill(acc, rec, nowMs);
      appendLog(
        acc,
        {
          source: rec.source === "rule_engine" ? "worker" : rec.source,
          level: "success",
          message: `Reconciled confirmed live ${rec.side.toUpperCase()} ${rec.symbol} (${rec.executionId}, tx ${rec.txSig.slice(0, 8)}...).`,
        },
        nowMs
      );
    }
  } else if (check.status === "failed") {
    rec.status = "failed";
    rec.reservationSettled = true;
    rec.reason = `On-chain failure: ${check.error}`;
    rec.updatedAt = nowMs;
    appendLog(
      acc,
      {
        source: rec.source === "rule_engine" ? "worker" : rec.source,
        level: "error",
        message: `Live ${rec.symbol} tx failed on-chain; reservation released (${rec.executionId}).`,
      },
      nowMs
    );
  } else if (check.status === "expired") {
    rec.status = "failed";
    rec.reservationSettled = true;
    rec.reason = `Transaction expired definitively (block height ${check.currentBlockHeight} > lastValidBlockHeight ${rec.lastValidBlockHeight}); reservation released.`;
    rec.updatedAt = nowMs;
    appendLog(
      acc,
      {
        source: rec.source === "rule_engine" ? "worker" : rec.source,
        level: "warn",
        message: `Live ${rec.symbol} tx expired without landing; reservation released (${rec.executionId}).`,
      },
      nowMs
    );
  } else {
    rec.status = "outcome_unknown";
    rec.updatedAt = nowMs;
    rec.reason = "Transaction still pending/unconfirmed on Solana; holding reservation until reconciled.";
  }

  return rec;
}

/**
 * Shared Authorization & Execution Service used by MCP, Vault, Cron Worker, and Playground.
 */
export async function executeGuardedTrade(params: {
  accountId: string;
  mode: "paper" | "live";
  source: ExecutionRecord["source"];
  symbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  idempotencyKey: string;
  ruleId?: string;
  occurrenceId?: string;
  createdByMcpKey?: boolean;
  allowLiveFlagBypass?: boolean; // false for MCP & MCP-created rules; true only for direct verified owner vault swap
  maxConfirmPolls?: number;
  pollIntervalMs?: number;
}): Promise<ExecuteTradeOutcome> {
  const providers = getProviders();
  const nowMs = providers.nowMs();
  const stock = findStock(params.symbol);
  if (!stock) {
    throw new Error(`Unknown xStock symbol: ${params.symbol}`);
  }
  if (!Number.isFinite(params.amountUsd) || params.amountUsd < 1) {
    throw new Error("amountUsd must be a finite number >= 1.");
  }

  // Enforce server-side live MCP feature flag for BOTH direct MCP calls AND MCP-created scheduled rules!
  const isMcpOriginated = params.source === "mcp" || Boolean(params.createdByMcpKey);
  if (params.mode === "live" && isMcpOriginated && !params.allowLiveFlagBypass && !isMcpLiveTradingEnabled()) {
    const blockedRec: ExecutionRecord = {
      executionId: `exec_${crypto.randomBytes(6).toString("hex")}`,
      idempotencyKey: params.idempotencyKey,
      requestFingerprint: buildRequestFingerprint(params),
      accountId: params.accountId,
      mode: "live",
      source: params.source,
      symbol: stock.symbol,
      side: params.side,
      amountUsd: params.amountUsd,
      status: "blocked",
      reservationUsd: 0,
      reservationSettled: true,
      reason: "Live MCP trading is disabled by server policy.",
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    return {
      ok: false,
      execution: blockedRec,
      retryGuidance: "Use mode='paper' or enable CAPDESK_ENABLE_MCP_LIVE_TRADING with a verified live_trade key.",
      message: blockedRec.reason!,
    };
  }

  const fingerprint = buildRequestFingerprint({
    accountId: params.accountId,
    mode: params.mode,
    symbol: stock.symbol,
    side: params.side,
    amountUsd: params.amountUsd,
    occurrenceId: params.occurrenceId,
  });

  const lockToken = await acquireAccountLock(params.accountId, 45);
  if (!lockToken) {
    throw new Error("ACCOUNT_BUSY: Another execution is currently in progress for this account. Retry with the same idempotencyKey.");
  }

  try {
    const acc = await loadAccountFromCloud(params.accountId, { failClosed: true, nowMs });
    if (!Array.isArray(acc.executions)) acc.executions = [];

    // 1. Durable Idempotency Check (reuse original result or reject conflicting reuse)
    const existing = acc.executions.find((e) => e.idempotencyKey === params.idempotencyKey);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) {
        return {
          ok: false,
          conflict: true,
          execution: existing,
          retryGuidance: "Generate a new idempotencyKey for different trade parameters.",
          message: `Idempotency conflict: key "${params.idempotencyKey}" was already used with different parameters.`,
        };
      }
      if (existing.status === "submitted" || existing.status === "outcome_unknown" || existing.accountingPending) {
        await reconcileExecutionOnAccount(acc, existing);
        await assertLockHeld(params.accountId, lockToken);
        await saveAccountToCloud(acc, nowMs);
      }
      return {
        ok: existing.status === "confirmed",
        deduplicated: true,
        execution: existing,
        retryGuidance:
          existing.status === "outcome_unknown"
            ? "Retry with the exact same idempotencyKey to re-check on-chain status; do not submit a new order."
            : undefined,
        message: `Returned existing execution ${existing.executionId} (status: ${existing.status}).`,
      };
    }

    // 2. Fetch fresh market snapshot & evaluate guardrails against rolling spend + active reservations
    const snap = await providers.getMarketSnapshot(stock, 30);
    if (!Number.isFinite(snap.priceUsd) || snap.priceUsd <= 0) {
      throw new Error("Market price unavailable from CoinGecko; deferring execution.");
    }

    const effectiveSpend = computeRollingSpend(acc, params.mode, nowMs);
    const guard: GuardrailEvaluation =
      params.side === "buy"
        ? evaluateTradeGuardrails({
            amountUsd: params.amountUsd,
            change24hPct: snap.change24hPct,
            policy: acc.policy,
            spend: effectiveSpend,
          })
        : evaluateSellGuardrails({
            change24hPct: snap.change24hPct,
            policy: acc.policy,
          });

    const executionId = `exec_${crypto.randomBytes(8).toString("hex")}`;

    if (guard.status === "BLOCKED_FROZEN" || guard.status === "BLOCKED_CAP_EXCEEDED") {
      const rec: ExecutionRecord = {
        executionId,
        idempotencyKey: params.idempotencyKey,
        requestFingerprint: fingerprint,
        accountId: acc.accountId,
        mode: params.mode,
        source: params.source,
        symbol: stock.symbol,
        side: params.side,
        amountUsd: params.amountUsd,
        status: "blocked",
        reservationUsd: 0,
        reservationSettled: true,
        ruleId: params.ruleId,
        occurrenceId: params.occurrenceId,
        reason: guard.reasons.join(" "),
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      acc.executions.unshift(rec);
      appendLog(acc, { source: params.source === "rule_engine" ? "worker" : params.source, level: "warn", message: `Blocked ${params.mode} ${params.side} $${params.amountUsd} ${stock.symbol}: ${rec.reason}` }, nowMs);
      await saveAccountToCloud(acc, nowMs);
      return { ok: false, execution: rec, guardrail: guard, message: rec.reason! };
    }

    if (guard.status === "QUARANTINED") {
      const approvalId = `appr_${crypto.randomBytes(6).toString("hex")}`;
      const trigger: StoredPendingTrigger = {
        id: approvalId,
        executionId,
        ruleId: params.ruleId ?? "direct_trade",
        accountId: acc.accountId,
        mode: params.mode,
        stockSymbol: stock.symbol,
        side: params.side,
        amountUsd: params.amountUsd,
        livePriceUsd: snap.priceUsd,
        reason: guard.reasons.join(" "),
        kind: "quarantined",
        status: "pending",
        expiresAt: nowMs + APPROVAL_TTL_MS,
        createdAt: nowMs,
      };
      const rec: ExecutionRecord = {
        executionId,
        idempotencyKey: params.idempotencyKey,
        requestFingerprint: fingerprint,
        accountId: acc.accountId,
        mode: params.mode,
        source: params.source,
        symbol: stock.symbol,
        side: params.side,
        amountUsd: params.amountUsd,
        status: "awaiting_approval",
        reservationUsd: 0,
        reservationSettled: true,
        approvalId,
        ruleId: params.ruleId,
        occurrenceId: params.occurrenceId,
        reason: guard.reasons.join(" "),
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      acc.pendingTriggers.unshift(trigger);
      acc.executions.unshift(rec);
      appendLog(acc, { source: params.source === "rule_engine" ? "worker" : params.source, level: "warn", message: `Quarantined ${params.mode} ${params.side} $${params.amountUsd} ${stock.symbol} (approval ${approvalId}).` }, nowMs);
      await saveAccountToCloud(acc, nowMs);
      return {
        ok: false,
        execution: rec,
        guardrail: guard,
        retryGuidance: `Approve pending trigger ${approvalId} in CapDesk before expiration.`,
        message: `Awaiting approval (${approvalId}): ${rec.reason}`,
      };
    }

    // 3. PAPER MODE EXECUTION
    if (params.mode === "paper") {
      const fill = applyPaperOrderOnAccount(acc, {
        side: params.side,
        symbol: stock.symbol,
        amountUsd: params.amountUsd,
        priceUsd: snap.priceUsd,
        source: params.source,
        executionId,
        nowMs,
      });

      const status: ExecutionStatus = fill.ok ? "confirmed" : "failed";
      const rec: ExecutionRecord = {
        executionId,
        idempotencyKey: params.idempotencyKey,
        requestFingerprint: fingerprint,
        accountId: acc.accountId,
        mode: "paper",
        source: params.source,
        symbol: stock.symbol,
        side: params.side,
        amountUsd: params.amountUsd,
        status,
        reservationUsd: 0,
        reservationSettled: true,
        filledShares: fill.ok ? fill.shares : 0,
        feeUsd: 0,
        effectivePriceUsd: snap.priceUsd,
        ruleId: params.ruleId,
        occurrenceId: params.occurrenceId,
        reason: fill.message,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      acc.executions.unshift(rec);
      acc.executions = pruneExecutionsPreservingUnresolved(acc.executions, 100);
      appendLog(acc, { source: params.source === "rule_engine" ? "worker" : params.source, level: fill.ok ? "success" : "warn", message: fill.message }, nowMs);
      await assertLockHeld(params.accountId, lockToken);
      await saveAccountToCloud(acc, nowMs);
      return { ok: fill.ok, execution: rec, guardrail: guard, message: fill.message };
    }

    // 4. LIVE MODE EXECUTION (Persist reservation + signed tx BEFORE broadcast, then reconcile!)
    if (!acc.agentVault) {
      throw new Error("No Scoped Agent Vault provisioned for live execution.");
    }

    const inputMint = params.side === "buy" ? USDC_MINT : stock.mint;
    const outputMint = params.side === "buy" ? stock.mint : USDC_MINT;
    const rawAmount =
      params.side === "buy"
        ? String(Math.floor(params.amountUsd * 1e6))
        : String(Math.max(1, Math.floor((params.amountUsd / snap.priceUsd) * 10 ** stock.decimals)));

    const quote = await providers.getJupiterQuote({
      inputMint,
      outputMint,
      amount: rawAmount,
      slippageBps: 100,
    });

    // Enforce 2-way spread guardrail on the EXACT quote about to be signed
    const spread = computeTwoWaySpreadPct({
      side: params.side,
      amountUsd: params.amountUsd,
      spotUsd: snap.priceUsd,
      outAmountRaw: quote.outAmount,
      stockDecimals: stock.decimals,
    });
    if (spread.spreadPct > DEFAULT_MAX_SPREAD_PCT) {
      const reason = `Blocked by 2-Way Spread Guardrail: ${params.side.toUpperCase()} implied price ($${spread.impliedPriceUsd}) deviates ${spread.spreadPct}% from CoinGecko spot ($${snap.priceUsd.toFixed(2)}, max ${DEFAULT_MAX_SPREAD_PCT}%).`;
      const rec: ExecutionRecord = {
        executionId,
        idempotencyKey: params.idempotencyKey,
        requestFingerprint: fingerprint,
        accountId: acc.accountId,
        mode: "live",
        source: params.source,
        symbol: stock.symbol,
        side: params.side,
        amountUsd: params.amountUsd,
        status: "blocked",
        reservationUsd: 0,
        reservationSettled: true,
        ruleId: params.ruleId,
        occurrenceId: params.occurrenceId,
        reason,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      acc.executions.unshift(rec);
      await saveAccountToCloud(acc, nowMs);
      return { ok: false, execution: rec, guardrail: guard, message: reason };
    }

    const prepared = await providers.prepareSignedLiveTx({
      encryptedSecretKey: acc.agentVault.encryptedSecretKey,
      quote,
    });

    // PERSIST BEFORE BROADCAST: locks spend reservation + txSig durably before hitting Solana RPC!
    const liveRec: ExecutionRecord = {
      executionId,
      idempotencyKey: params.idempotencyKey,
      requestFingerprint: fingerprint,
      accountId: acc.accountId,
      mode: "live",
      source: params.source,
      symbol: stock.symbol,
      side: params.side,
      amountUsd: params.amountUsd,
      status: "submitted",
      reservationUsd: params.side === "buy" ? params.amountUsd : 0,
      reservationSettled: false,
      txSig: prepared.txSig,
      blockhash: prepared.blockhash,
      lastValidBlockHeight: prepared.lastValidBlockHeight,
      routeLabel: prepared.routeLabel,
      effectivePriceUsd: snap.priceUsd,
      ruleId: params.ruleId,
      occurrenceId: params.occurrenceId,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    acc.executions.unshift(liveRec);
    acc.executions = pruneExecutionsPreservingUnresolved(acc.executions, 100);
    await assertLockHeld(params.accountId, lockToken);
    await saveAccountToCloud(acc, nowMs);

    // Broadcast signed transaction
    try {
      await providers.broadcastSignedTx(prepared.serializedTxBase64);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Broadcast error";
      if (isDefinitivePreBroadcastRejection(err)) {
        liveRec.status = "failed";
        liveRec.reservationSettled = true;
        liveRec.reason = `Definitive pre-broadcast rejection: ${errMsg}`;
      } else {
        // AMBIGUOUS SEND (timeout / network / 5xx): tx may have landed! Keep outcome_unknown & HOLD reservation!
        liveRec.status = "outcome_unknown";
        liveRec.reservationSettled = false;
        liveRec.reason = `Ambiguous RPC send error (${errMsg}); tx ${prepared.txSig.slice(0, 10)}... may have landed. Reservation held pending reconciliation.`;
      }
      liveRec.updatedAt = providers.nowMs();
      await assertLockHeld(params.accountId, lockToken);
      await saveAccountToCloud(acc, liveRec.updatedAt);
      return {
        ok: false,
        execution: liveRec,
        guardrail: guard,
        retryGuidance:
          liveRec.status === "outcome_unknown"
            ? `Do NOT submit a replacement tx. Retry with idempotencyKey="${params.idempotencyKey}" to reconcile tx ${prepared.txSig}.`
            : undefined,
        message: liveRec.reason,
      };
    }

    // Poll for confirmation (reconcile)
    const maxPolls = params.maxConfirmPolls ?? 10;
    const pollMs = params.pollIntervalMs ?? 1200;
    for (let i = 0; i < maxPolls; i++) {
      const check = await providers.checkTxStatus({
        txSig: prepared.txSig,
        vaultPublicKey: acc.agentVault.publicKey,
        lastValidBlockHeight: prepared.lastValidBlockHeight,
        side: params.side,
        stock,
        amountUsd: params.amountUsd,
        expectedOutAmount: prepared.outAmount,
        spotUsd: snap.priceUsd,
      });

      if (check.status === "confirmed") {
        if (check.accountingPending) {
          liveRec.status = "confirmed";
          liveRec.accountingPending = true;
          if (liveRec.side === "buy" && !liveRec.reservationSettled) {
            liveRec.reservationSettled = true;
            recordSpendEntry(acc, {
              amountUsd: liveRec.amountUsd,
              mode: "live",
              executionId: liveRec.executionId,
              nowMs: providers.nowMs(),
            });
          }
          liveRec.reason = "Confirmed on-chain; awaiting parsed token-delta metadata.";
        } else {
          liveRec.accountingPending = false;
          liveRec.filledShares = check.filledShares;
          liveRec.feeUsd = check.feeUsd;
          liveRec.effectivePriceUsd = check.effectivePriceUsd;
          applyConfirmedLiveFill(acc, liveRec, providers.nowMs());
        }
        appendLog(
          acc,
          {
            source: params.source === "rule_engine" ? "worker" : params.source,
            level: "success",
            message: `Confirmed Live ${params.side.toUpperCase()} $${params.amountUsd} ${stock.symbol} via ${prepared.routeLabel} (${prepared.txSig.slice(0, 8)}...).`,
          },
          providers.nowMs()
        );
        await assertLockHeld(params.accountId, lockToken);
        await saveAccountToCloud(acc, providers.nowMs());
        return {
          ok: true,
          execution: liveRec,
          guardrail: guard,
          message: liveRec.accountingPending
            ? `Confirmed on-chain (${prepared.txSig.slice(0, 8)}...); fill accounting pending metadata.`
            : `Confirmed live ${params.side.toUpperCase()} ${liveRec.filledShares?.toFixed(5)} ${stock.symbol} at $${liveRec.effectivePriceUsd?.toFixed(2)}.`,
        };
      }

      if (check.status === "failed" || check.status === "expired") {
        liveRec.status = "failed";
        liveRec.reservationSettled = true;
        liveRec.reason =
          check.status === "expired"
            ? `Transaction expired definitively (height ${check.currentBlockHeight} > ${prepared.lastValidBlockHeight}); reservation released.`
            : `Solana tx failed: ${check.error}`;
        liveRec.updatedAt = providers.nowMs();
        await assertLockHeld(params.accountId, lockToken);
        await saveAccountToCloud(acc, liveRec.updatedAt);
        return {
          ok: false,
          execution: liveRec,
          guardrail: guard,
          message: liveRec.reason,
        };
      }

      if (pollMs > 0 && i < maxPolls - 1) {
        await new Promise((r) => setTimeout(r, pollMs));
      }
    }

    // Timeout after broadcast -> mark outcome_unknown & HOLD spend reservation until reconciled!
    liveRec.status = "outcome_unknown";
    liveRec.reason = `Transaction ${prepared.txSig.slice(0, 10)}... was submitted but confirmation timed out. Reservation held pending reconciliation.`;
    liveRec.updatedAt = providers.nowMs();
    await assertLockHeld(params.accountId, lockToken);
    await saveAccountToCloud(acc, liveRec.updatedAt);

    return {
      ok: false,
      execution: liveRec,
      guardrail: guard,
      retryGuidance: `Do NOT submit a new order. Retry with idempotencyKey="${params.idempotencyKey}" to reconcile tx ${prepared.txSig}.`,
      message: liveRec.reason,
    };
  } finally {
    await releaseAccountLock(params.accountId, lockToken);
  }
}
