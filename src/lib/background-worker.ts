import { fetchAllStockTickers } from "./coingecko";
import { executeGuardedTrade } from "./execution-service";
import { evaluateActiveRules, type RuleEvalDecision } from "./rule-evaluator";
import {
  appendLog,
  computeRollingSpend,
  ensureCloudStoreHydrated,
  getAllAccounts,
  isMcpKeyRecordActive,
  loadAccountFromCloud,
  saveAccountToCloud,
  type AccountState,
} from "./store";

export async function runServerRuleEvaluation(params?: {
  accountId?: string;
  forceDueDca?: boolean;
  nowMs?: number;
  tickerOverrides?: Array<{ symbol: string; priceUsd: number; change24hPct: number }>;
}): Promise<{
  accountsChecked: number;
  executedCount: number;
  quarantinedCount: number;
  decisions: Array<{ accountId: string; decision: RuleEvalDecision }>;
}> {
  const nowMs = params?.nowMs ?? Date.now();
  let accounts: AccountState[];
  if (params?.accountId) {
    accounts = [await loadAccountFromCloud(params.accountId, { nowMs })];
  } else {
    await ensureCloudStoreHydrated();
    accounts = getAllAccounts();
  }

  const accountsWithRules = accounts.filter((a) => a.rules.some((r) => r.active));
  if (accountsWithRules.length === 0) {
    return { accountsChecked: accounts.length, executedCount: 0, quarantinedCount: 0, decisions: [] };
  }

  const tickerQuotes =
    params?.tickerOverrides ??
    (await fetchAllStockTickers()).map((t) => ({
      symbol: t.stock.symbol,
      priceUsd: t.priceUsd,
      change24hPct: t.change24hPct,
    }));

  let executedCount = 0;
  let quarantinedCount = 0;
  const allDecisions: Array<{ accountId: string; decision: RuleEvalDecision }> = [];

  for (const rawAcc of accountsWithRules) {
    const acc = await loadAccountFromCloud(rawAcc.accountId, { nowMs });

    // Evaluate each rule strictly in its own bound executionMode (never silently upgrade paper -> live!)
    const eligibleRules = [];
    let modified = false;
    for (const r of acc.rules) {
      if (!r.active) continue;
      // If rule was created via an MCP key, verify that key has not been revoked or expired
      if (r.createdByKeyId) {
        const keyRec = acc.mcpKeys?.find((k) => k.keyId === r.createdByKeyId);
        if (!isMcpKeyRecordActive(keyRec, nowMs)) {
          r.lastStatus = "Paused: MCP key that created this rule was revoked or expired.";
          modified = true;
          continue;
        }
      }
      eligibleRules.push(r);
    }

    if (modified) {
      await saveAccountToCloud(acc, nowMs);
    }

    // Group by rule.executionMode so paper rules use paper spend/holdings and live rules use live spend/holdings
    for (const ruleMode of ["paper", "live"] as const) {
      const modeRules = eligibleRules.filter((r) => (r.executionMode ?? "paper") === ruleMode);
      if (modeRules.length === 0) continue;

      const freshAcc = await loadAccountFromCloud(acc.accountId, { nowMs });
      const holdingsForMode = ruleMode === "live" ? (freshAcc.liveHoldings ?? {}) : freshAcc.holdings;
      const spendForMode = computeRollingSpend(freshAcc, ruleMode, nowMs);

      const decisions = evaluateActiveRules({
        rules: modeRules,
        tickers: tickerQuotes,
        holdingsBySymbol: holdingsForMode,
        policy: freshAcc.policy,
        spend: spendForMode,
        nowMs,
        forceDueDca: Boolean(params?.forceDueDca),
      });

      for (const d of decisions) {
        allDecisions.push({ accountId: acc.accountId, decision: d });
        const rule = freshAcc.rules.find((r) => r.id === d.ruleId);
        if (!rule) continue;

        if (d.outcome === "EXECUTE") {
          // Stable rule-occurrence ID guarantees overlapping cron/manual ticks execute at most once!
          const scheduledAnchor = rule.nextRunAt ?? nowMs;
          const occurrenceId = `occ_${acc.accountId}_${rule.id}_${scheduledAnchor}`;

          try {
            const outcome = await executeGuardedTrade({
              accountId: acc.accountId,
              mode: ruleMode,
              source: "rule_engine",
              symbol: d.stockSymbol,
              side: d.side,
              amountUsd: d.amountUsd,
              idempotencyKey: occurrenceId,
              ruleId: rule.id,
              occurrenceId,
            });

            const afterAcc = await loadAccountFromCloud(acc.accountId, { nowMs });
            const afterRule = afterAcc.rules.find((r) => r.id === rule.id);
            if (afterRule) {
              if (outcome.ok && !outcome.deduplicated) {
                executedCount++;
                afterRule.executionsCount += 1;
                afterRule.lastExecutedAt = nowMs;
                if (d.nextRunAt) afterRule.nextRunAt = d.nextRunAt;
                if (d.deactivateAfterExec) afterRule.active = false;
                afterRule.lastStatus = `Confirmed (${ruleMode}) at $${d.livePriceUsd.toFixed(2)}`;
              } else if (outcome.execution.status === "awaiting_approval") {
                quarantinedCount++;
                afterRule.lastStatus = `Awaiting approval (${outcome.execution.approvalId})`;
              } else if (outcome.execution.status === "outcome_unknown") {
                afterRule.lastStatus = `Pending reconciliation (${outcome.execution.executionId})`;
              } else if (!outcome.ok) {
                afterRule.lastStatus = `Paused: ${outcome.message}`;
              }
              afterAcc.lastRuleCheckAt = nowMs;
              await saveAccountToCloud(afterAcc, nowMs);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Rule execution error";
            const afterAcc = await loadAccountFromCloud(acc.accountId, { nowMs });
            const afterRule = afterAcc.rules.find((r) => r.id === rule.id);
            if (afterRule) {
              afterRule.lastStatus = `Paused: ${msg}`;
              appendLog(afterAcc, { source: "worker", level: "error", message: `Rule ${afterRule.summary}: ${msg}` }, nowMs);
              await saveAccountToCloud(afterAcc, nowMs);
            }
          }
        } else if (d.outcome === "QUARANTINE") {
          quarantinedCount++;
          const latest = await loadAccountFromCloud(acc.accountId, { nowMs });
          const rTarget = latest.rules.find((r) => r.id === rule.id);
          if (rTarget) rTarget.lastStatus = `Quarantined: ${d.reason}`;
          const alreadyQueued = latest.pendingTriggers.some(
            (t) => t.ruleId === d.ruleId && t.status === "pending"
          );
          if (!alreadyQueued) {
            latest.pendingTriggers.unshift({
              id: `trg_${d.ruleId}_${nowMs}`,
              ruleId: d.ruleId,
              accountId: acc.accountId,
              mode: ruleMode,
              stockSymbol: d.stockSymbol,
              side: d.side,
              amountUsd: d.amountUsd,
              livePriceUsd: d.livePriceUsd,
              reason: d.reason,
              kind: "quarantined",
              status: "pending",
              expiresAt: nowMs + 15 * 60_000,
              deactivateAfterExec: d.deactivateAfterExec,
              nextRunAt: d.nextRunAt,
              createdAt: nowMs,
            });
          }
          latest.lastRuleCheckAt = nowMs;
          await saveAccountToCloud(latest, nowMs);
        } else if (d.outcome === "BLOCKED_CAP" || d.outcome === "BLOCKED_FROZEN") {
          const latest = await loadAccountFromCloud(acc.accountId, { nowMs });
          const rTarget = latest.rules.find((r) => r.id === rule.id);
          if (rTarget) rTarget.lastStatus = `Paused (Hard Guardrail): ${d.reason}`;
          latest.lastRuleCheckAt = nowMs;
          await saveAccountToCloud(latest, nowMs);
        } else {
          const latest = await loadAccountFromCloud(acc.accountId, { nowMs });
          const rTarget = latest.rules.find((r) => r.id === rule.id);
          if (rTarget) rTarget.lastStatus = d.reason;
          latest.lastRuleCheckAt = nowMs;
          await saveAccountToCloud(latest, nowMs);
        }
      }
    }
  }

  return {
    accountsChecked: accountsWithRules.length,
    executedCount,
    quarantinedCount,
    decisions: allDecisions,
  };
}

const globalWorker = globalThis as unknown as {
  __capdeskWorkerStarted?: boolean;
};

export function ensureBackgroundWorkerStarted() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return;
  if (globalWorker.__capdeskWorkerStarted) return;
  globalWorker.__capdeskWorkerStarted = true;

  const timer = setInterval(() => {
    runServerRuleEvaluation().catch(() => {});
  }, 60_000);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
}
