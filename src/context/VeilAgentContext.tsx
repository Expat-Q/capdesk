"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { DEFAULT_GUARDRAIL_POLICY, type GuardrailPolicy } from "@/lib/guardrails";
import { resolveChartCurrency } from "@/lib/coingecko";
import type {
  ActivityLogEntry,
  PublicAccountState,
  StoredHolding,
  StoredOrder,
  StoredPendingTrigger,
  StoredRule,
} from "@/lib/store";
import type { VaultBalances } from "@/lib/agent-vault";

interface VeilAgentContextValue {
  accountId: string;
  loadingAccount: boolean;
  displayCurrency: string;
  currencySymbol: string;
  fxRate: number;
  setDisplayCurrency: (code: string) => void;
  formatMoney: (usdAmount: number) => string;
  executionMode: "paper" | "live";
  paperCashUsd: number;
  holdings: Record<string, StoredHolding>;
  rules: StoredRule[];
  pendingTriggers: StoredPendingTrigger[];
  orders: StoredOrder[];
  activityLog: ActivityLogEntry[];
  policy: GuardrailPolicy;
  spend: { dailySpentUsd: number; weeklySpentUsd: number };
  mcpApiKey: string;
  agentVault?: { publicKey: string; createdAt: number };
  vaultBalances: VaultBalances | null;
  evaluatingRules: boolean;
  lastRuleCheckAt: number | null;
  refreshAccount: () => Promise<void>;
  setExecutionMode: (m: "paper" | "live") => Promise<void>;
  updatePolicy: (partial: Partial<GuardrailPolicy>) => Promise<void>;
  executePaperOrder: (params: {
    side: "buy" | "sell";
    symbol: string;
    amountUsd: number;
    priceUsd: number;
    source?: "copilot" | "manual" | "rule_engine" | "mcp";
  }) => Promise<{ ok: boolean; message: string }>;
  recordLiveOrder: (params: {
    side: "buy" | "sell";
    symbol: string;
    amountUsd: number;
    shares: number;
    priceUsd: number;
    txSig: string;
    source?: "copilot" | "manual" | "rule_engine" | "mcp";
  }) => Promise<void>;
  addRule: (rule: {
    kind: "dca" | "dip_buy" | "take_profit";
    stockSymbol: string;
    stockId: string;
    amountUsd: number;
    intervalMinutes?: number;
    cadenceLabel?: string;
    triggerPriceUsd?: number;
    targetPct?: number;
    summary: string;
    executeImmediately?: boolean;
  }) => Promise<void>;
  removeRule: (id: string) => Promise<void>;
  evaluateRulesNow: (opts?: { forceDueDca?: boolean }) => Promise<void>;
  approvePendingPaperTrigger: (triggerId: string) => Promise<{ ok: boolean; message: string }>;
  dismissPendingTrigger: (triggerId: string) => Promise<void>;
  provisionVault: () => Promise<void>;
  refreshVaultBalances: () => Promise<void>;
  sweepVaultSol: () => Promise<{ ok: boolean; message: string }>;
  resetSandbox: () => Promise<void>;
}

const VeilAgentContext = createContext<VeilAgentContextValue | null>(null);

export function VeilAgentProvider({ children }: { children: React.ReactNode }) {
  const { publicKey } = useWallet();
  const accountId = publicKey ? publicKey.toBase58() : "paper-demo";

  const [account, setAccount] = useState<PublicAccountState | null>(null);
  const [loadingAccount, setLoadingAccount] = useState<boolean>(true);
  const [vaultBalances, setVaultBalances] = useState<VaultBalances | null>(null);
  const [evaluatingRules, setEvaluatingRules] = useState<boolean>(false);
  const [displayCurrency, setDisplayCurrencyState] = useState<string>("USD");
  const [fxRate, setFxRate] = useState<number>(1);

  const curMeta = resolveChartCurrency(displayCurrency);

  const setDisplayCurrency = useCallback((code: string) => {
    const next = resolveChartCurrency(code);
    setDisplayCurrencyState(next.code);
    if (next.code === "USD") {
      setFxRate(1);
      return;
    }
    fetch(`/api/stocks?symbol=NVDAx&days=1&currency=${encodeURIComponent(next.code)}`)
      .then((r) => r.json())
      .then((j) => {
        const rate = Number(j?.snapshot?.fxRate ?? 0);
        if (rate > 0) setFxRate(rate);
      })
      .catch(() => {});
  }, []);

  const formatMoney = useCallback(
    (usdAmount: number) => {
      const converted = usdAmount * fxRate;
      const abs = Math.abs(converted);
      const sign = converted < 0 ? "-" : "";
      const formatted =
        abs >= 1000 && curMeta.code !== "USD"
          ? Math.round(abs).toLocaleString("en-US")
          : abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return `${sign}${curMeta.symbol}${formatted}`;
    },
    [fxRate, curMeta]
  );

  const refreshAccount = useCallback(async () => {
    try {
      const res = await fetch(`/api/account?accountId=${encodeURIComponent(accountId)}`);
      const json = await res.json();
      if (res.ok && json.account) {
        setAccount(json.account as PublicAccountState);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingAccount(false);
    }
  }, [accountId]);

  useEffect(() => {
    setLoadingAccount(true);
    refreshAccount();
    // Auto-sync every 15s so background server DCA fills appear live!
    const interval = setInterval(refreshAccount, 15_000);
    return () => clearInterval(interval);
  }, [refreshAccount]);

  const postAccountAction = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      const res = await fetch("/api/account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, action, payload }),
      });
      const json = await res.json();
      if (json.account) {
        setAccount(json.account as PublicAccountState);
      }
      return json;
    },
    [accountId]
  );

  const setExecutionMode = useCallback(
    async (mode: "paper" | "live") => {
      await postAccountAction("SET_MODE", { mode });
    },
    [postAccountAction]
  );

  const updatePolicy = useCallback(
    async (partial: Partial<GuardrailPolicy>) => {
      await postAccountAction("UPDATE_POLICY", { policy: partial });
    },
    [postAccountAction]
  );

  const executePaperOrder = useCallback(
    async (params: {
      side: "buy" | "sell";
      symbol: string;
      amountUsd: number;
      priceUsd: number;
      source?: "copilot" | "manual" | "rule_engine" | "mcp";
    }) => {
      const json = await postAccountAction("EXECUTE_PAPER_ORDER", params);
      return {
        ok: Boolean(json.ok),
        message: String(json.message ?? "Order processed."),
      };
    },
    [postAccountAction]
  );

  const recordLiveOrder = useCallback(
    async (params: {
      side: "buy" | "sell";
      symbol: string;
      amountUsd: number;
      shares: number;
      priceUsd: number;
      txSig: string;
      source?: "copilot" | "manual" | "rule_engine" | "mcp";
    }) => {
      await postAccountAction("RECORD_LIVE_ORDER", params);
    },
    [postAccountAction]
  );

  const addRule = useCallback(
    async (rule: {
      kind: "dca" | "dip_buy" | "take_profit";
      stockSymbol: string;
      stockId: string;
      amountUsd: number;
      intervalMinutes?: number;
      cadenceLabel?: string;
      triggerPriceUsd?: number;
      targetPct?: number;
      summary: string;
      executeImmediately?: boolean;
    }) => {
      await postAccountAction("ADD_RULE", rule);
    },
    [postAccountAction]
  );

  const removeRule = useCallback(
    async (id: string) => {
      await postAccountAction("REMOVE_RULE", { id });
    },
    [postAccountAction]
  );

  const evaluateRulesNow = useCallback(
    async (opts?: { forceDueDca?: boolean }) => {
      setEvaluatingRules(true);
      try {
        const res = await fetch("/api/cron/evaluate-rules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountId, forceDueDca: Boolean(opts?.forceDueDca) }),
        });
        const json = await res.json();
        if (json.account) {
          setAccount(json.account as PublicAccountState);
        }
      } finally {
        setEvaluatingRules(false);
      }
    },
    [accountId]
  );

  const approvePendingPaperTrigger = useCallback(
    async (triggerId: string) => {
      const json = await postAccountAction("APPROVE_TRIGGER", { triggerId });
      return { ok: Boolean(json.ok), message: String(json.message ?? "Approved.") };
    },
    [postAccountAction]
  );

  const dismissPendingTrigger = useCallback(
    async (triggerId: string) => {
      await postAccountAction("DISMISS_TRIGGER", { triggerId });
    },
    [postAccountAction]
  );

  const refreshVaultBalances = useCallback(async () => {
    try {
      const res = await fetch(`/api/vault?accountId=${encodeURIComponent(accountId)}`);
      const json = await res.json();
      if (res.ok && json.provisioned && json.balances) {
        setVaultBalances(json.balances as VaultBalances);
      }
    } catch {
      // Non-fatal
    }
  }, [accountId]);

  const provisionVault = useCallback(async () => {
    const res = await fetch("/api/vault", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, action: "PROVISION" }),
    });
    const json = await res.json();
    if (json.account) setAccount(json.account as PublicAccountState);
    if (json.balances) setVaultBalances(json.balances as VaultBalances);
  }, [accountId]);

  const sweepVaultSol = useCallback(async () => {
    const res = await fetch("/api/vault", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId,
        action: "SWEEP_SOL",
        destinationAddress: publicKey ? publicKey.toBase58() : "",
      }),
    });
    const json = await res.json();
    if (json.account) setAccount(json.account as PublicAccountState);
    if (!res.ok) return { ok: false, message: json.message || "Sweep failed." };
    await refreshVaultBalances();
    return { ok: true, message: `Swept ${Number(json.sweptSol ?? 0).toFixed(4)} SOL back to your wallet.` };
  }, [accountId, publicKey, refreshVaultBalances]);

  const resetSandbox = useCallback(async () => {
    await postAccountAction("RESET_SANDBOX");
  }, [postAccountAction]);

  return (
    <VeilAgentContext.Provider
      value={{
        accountId,
        loadingAccount,
        displayCurrency: curMeta.code,
        currencySymbol: curMeta.symbol,
        fxRate,
        setDisplayCurrency,
        formatMoney,
        executionMode: account?.executionMode ?? "paper",
        paperCashUsd: account?.paperCashUsd ?? 10000,
        holdings: account?.holdings ?? {},
        rules: account?.rules ?? [],
        pendingTriggers: account?.pendingTriggers ?? [],
        orders: account?.orders ?? [],
        activityLog: account?.activityLog ?? [],
        policy: account?.policy ?? DEFAULT_GUARDRAIL_POLICY,
        spend: account?.spend ?? { dailySpentUsd: 0, weeklySpentUsd: 0 },
        mcpApiKey: account?.mcpApiKey ?? "",
        agentVault: account?.agentVault,
        vaultBalances,
        evaluatingRules,
        lastRuleCheckAt: account?.lastRuleCheckAt ?? null,
        refreshAccount,
        setExecutionMode,
        updatePolicy,
        executePaperOrder,
        recordLiveOrder,
        addRule,
        removeRule,
        evaluateRulesNow,
        approvePendingPaperTrigger,
        dismissPendingTrigger,
        provisionVault,
        refreshVaultBalances,
        sweepVaultSol,
        resetSandbox,
      }}
    >
      {children}
    </VeilAgentContext.Provider>
  );
}

export function useVeilAgent() {
  const ctx = useContext(VeilAgentContext);
  if (!ctx) throw new Error("useVeilAgent must be used inside VeilAgentProvider");
  return ctx;
}
