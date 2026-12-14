import { fetchAllStockTickers } from "./coingecko";
import { evaluateActiveRules, type RuleEvalDecision } from "./rule-evaluator";
import {
  acquireAccountLock,
  appendLog,
  applyPaperOrderOnAccount,
  computeRollingSpend,
  ensureCloudStoreHydrated,
  getAllAccounts,
  loadAccountFromCloud,
  recordSpendEntry,
  releaseAccountLock,
  saveAccountToCloud,
  type AccountState,
} from "./store";
import { executeAutonomousVaultSwap } from "./agent-vault";
import { findStock, USDC_MINT } from "./stocks";

export async function runServerRuleEvaluation(params?: {
  accountId?: string;
  forceDueDca?: boolean;
}): Promise<{
  accountsChecked: number;
  executedCount: number;
  quarantinedCount: number;
  decisions: Array<{ accountId: string; decision: RuleEvalDecision }>;
}> {
  let accounts: AccountState[];
  if (params?.accountId) {
    accounts = [await loadAccountFromCloud(params.accountId)];
  } else {
    await ensureCloudStoreHydrated();
    accounts = getAllAccounts();
  }

  const accountsWithRules = accounts.filter((a) => a.rules.some((r) => r.active));
  if (accountsWithRules.length === 0) {
    return { accountsChecked: accounts.length, executedCount: 0, quarantinedCount: 0, decisions: [] };
  }

  const tickers = await fetchAllStockTickers();
  const tickerQuotes = tickers.map((t) => ({
    symbol: t.stock.symbol,
    priceUsd: t.priceUsd,
    change24hPct: t.change24hPct,
  }));

  let executedCount = 0;
  let quarantinedCount = 0;
  const allDecisions: Array<{ accountId: string; decision: RuleEvalDecision }> = [];

  for (const rawAcc of accountsWithRules) {
    const lockToken = await acquireAccountLock(rawAcc.accountId, 45);
    if (!lockToken) continue;

    try {
      const acc = await loadAccountFromCloud(rawAcc.accountId);
      const currentSpend = computeRollingSpend(acc, acc.executionMode);
      const decisions = evaluateActiveRules({
        rules: acc.rules,
        tickers: tickerQuotes,
        holdingsBySymbol: acc.holdings,
        policy: acc.policy,
        spend: currentSpend,
        forceDueDca: Boolean(params?.forceDueDca),
      });

      acc.lastRuleCheckAt = Date.now();

      for (const d of decisions) {
        allDecisions.push({ accountId: acc.accountId, decision: d });
        const rule = acc.rules.find((r) => r.id === d.ruleId);
        if (!rule) continue;

        if (d.outcome === "EXECUTE") {
          if (acc.executionMode === "paper") {
            const fill = applyPaperOrderOnAccount(acc, {
              side: d.side,
              symbol: d.stockSymbol,
              amountUsd: d.amountUsd,
              priceUsd: d.livePriceUsd,
              source: "rule_engine",
            });
            if (fill.ok) {
              executedCount++;
              rule.executionsCount += 1;
              rule.lastExecutedAt = Date.now();
              if (d.nextRunAt) rule.nextRunAt = d.nextRunAt;
              if (d.deactivateAfterExec) rule.active = false;
              rule.lastStatus = `Auto-executed at $${d.livePriceUsd.toFixed(2)} (${new Date().toLocaleTimeString()})`;
              appendLog(acc, {
                source: "worker",
                level: "success",
                message: `Autonomous ${rule.kind.toUpperCase()} filled: ${d.side.toUpperCase()} $${d.amountUsd.toFixed(2)} ${d.stockSymbol} @ $${d.livePriceUsd.toFixed(2)} (Cash: $${acc.paperCashUsd.toFixed(2)}).`,
              });
            } else {
              rule.lastStatus = `Skipped: ${fill.message}`;
              appendLog(acc, {
                source: "worker",
                level: "warn",
                message: `Rule ${rule.summary} skipped — ${fill.message}`,
              });
            }
          } else {
            const stockMeta = findStock(d.stockSymbol);
            if (!acc.agentVault || !stockMeta) {
              rule.lastStatus = "Live mode requires a funded Scoped Agent Vault (provision in Vault tab).";
              appendLog(acc, {
                source: "worker",
                level: "warn",
                message: `Rule ${rule.summary} triggered at $${d.livePriceUsd.toFixed(2)} — provision & fund your Scoped Agent Vault for autonomous Solana signing.`,
              });
            } else {
              try {
                const inputMint = d.side === "buy" ? USDC_MINT : stockMeta.mint;
                const outputMint = d.side === "buy" ? stockMeta.mint : USDC_MINT;
                const rawAmount =
                  d.side === "buy"
                    ? String(Math.floor(d.amountUsd * 1e6))
                    : String(Math.floor((d.amountUsd / d.livePriceUsd) * 10 ** stockMeta.decimals));

                const swapRes = await executeAutonomousVaultSwap({
                  encryptedSecretKey: acc.agentVault.encryptedSecretKey,
                  inputMint,
                  outputMint,
                  rawAmount,
                  expectedSpotUsd: d.livePriceUsd,
                  outputDecimals: stockMeta.decimals,
                  maxSpreadPct: 2.5,
                });

                const shares =
                  d.side === "buy"
                    ? Number(swapRes.outAmount) / 10 ** stockMeta.decimals
                    : d.amountUsd / d.livePriceUsd;

                executedCount++;
                rule.executionsCount += 1;
                rule.lastExecutedAt = Date.now();
                if (d.nextRunAt) rule.nextRunAt = d.nextRunAt;
                if (d.deactivateAfterExec) rule.active = false;
                rule.lastStatus = `Live Solana swap confirmed (${swapRes.txSig.slice(0, 8)}...)`;

                if (d.side === "buy") {
                  recordSpendEntry(acc, { amountUsd: d.amountUsd, mode: "live" });
                }
                acc.orders.unshift({
                  id: `live_${Date.now()}`,
                  mode: "live",
                  side: d.side,
                  symbol: d.stockSymbol,
                  amountUsd: d.amountUsd,
                  shares,
                  priceUsd: d.livePriceUsd,
                  txSig: swapRes.txSig,
                  source: "rule_engine",
                  timestamp: Date.now(),
                });
                appendLog(acc, {
                  source: "worker",
                  level: "success",
                  message: `Autonomous Vault Swap confirmed on Solana: ${d.side.toUpperCase()} $${d.amountUsd} ${d.stockSymbol} via ${swapRes.routeLabel} (${swapRes.txSig.slice(0, 8)}...).`,
                });
              } catch (err) {
                const msg = err instanceof Error ? err.message : "Vault swap failed (check USDC/SOL balance).";
                rule.lastStatus = `Vault execution paused: ${msg}`;
                appendLog(acc, {
                  source: "worker",
                  level: "error",
                  message: `Autonomous Vault Swap failed for ${d.stockSymbol}: ${msg}`,
                });
              }
            }
          }
        } else if (d.outcome === "QUARANTINE") {
          quarantinedCount++;
          rule.lastStatus = `Quarantined: ${d.reason}`;
          const alreadyQueued = acc.pendingTriggers.some((t) => t.ruleId === d.ruleId);
          if (!alreadyQueued) {
            acc.pendingTriggers.unshift({
              id: `trg_${d.ruleId}_${Date.now()}`,
              ruleId: d.ruleId,
              stockSymbol: d.stockSymbol,
              side: d.side,
              amountUsd: d.amountUsd,
              livePriceUsd: d.livePriceUsd,
              reason: d.reason,
              kind: "quarantined",
              deactivateAfterExec: d.deactivateAfterExec,
              nextRunAt: d.nextRunAt,
              createdAt: Date.now(),
            });
          }
          appendLog(acc, {
            source: "worker",
            level: "warn",
            message: `HitL Quarantine triggered on ${rule.summary}: ${d.reason}`,
          });
        } else if (d.outcome === "BLOCKED_CAP" || d.outcome === "BLOCKED_FROZEN") {
          const nextStatus = `Paused (Hard Guardrail): ${d.reason}`;
          if (rule.lastStatus !== nextStatus) {
            rule.lastStatus = nextStatus;
            appendLog(acc, {
              source: "worker",
              level: "warn",
              message: `Hard Stop on ${rule.summary} — ${d.reason}`,
            });
          }
        } else {
          rule.lastStatus = d.reason;
        }
      }

      await saveAccountToCloud(acc);
    } finally {
      await releaseAccountLock(rawAcc.accountId, lockToken);
    }
  }

  return {
    accountsChecked: accountsWithRules.length,
    executedCount,
    quarantinedCount,
    decisions: allDecisions,
  };
}

// In-process 60-second background worker (keeps running on Node / Render even when all browser tabs are closed!)
const globalWorker = globalThis as unknown as {
  __capdeskWorkerStarted?: boolean;
};

export function ensureBackgroundWorkerStarted() {
  if (globalWorker.__capdeskWorkerStarted) return;
  globalWorker.__capdeskWorkerStarted = true;

  const timer = setInterval(() => {
    runServerRuleEvaluation().catch(() => {
      // Non-fatal background tick error
    });
  }, 60_000);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
}
