"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { DEFAULT_GUARDRAIL_POLICY, type GuardrailPolicy } from "@/lib/guardrails";
import { resolveChartCurrency } from "@/lib/coingecko";
import type {
  ActivityLogEntry,
  McpKeyScope,
  PublicAccountState,
  PublicMcpKeyMeta,
  StoredHolding,
  StoredOrder,
  StoredPendingTrigger,
  StoredRule,
} from "@/lib/store";
import type { VaultBalances } from "@/lib/agent-vault";
import type { StockMeta } from "@/lib/stocks";
import type { JupiterQuote } from "@/lib/jupiter";

export interface LiveQuotePreview {
  side: "buy" | "sell";
  stock: StockMeta;
  amountUsd: number;
  priceUsd: number;
  quote: JupiterQuote;
  resolved?: "signed" | "cancelled";
}

export interface QuarantineAction {
  type: "QUARANTINE_TRADE";
  side: "buy" | "sell";
  stock: StockMeta;
  amountUsd: number;
  estimatedShares: number;
  priceUsd: number;
  change24hPct: number;
  resolved?: "approved" | "rejected";
}

export interface CopilotChatItem {
  id: string;
  role: "user" | "agent";
  text: string;
  engine?: string;
  sourceEndpoint?: string;
  quarantine?: QuarantineAction;
  liveQuote?: LiveQuotePreview;
  reasons?: string[];
  txSig?: string;
}

const DEFAULT_WELCOME_MESSAGE: CopilotChatItem = {
  id: "welcome",
  role: "agent",
  engine: "Gemini LLM + CoinGecko Guarded Copilot",
  text: 'Ask any market question (powered by Gemini + live CoinGecko data), place a guarded trade (<= $25 auto-approved, > $25 quarantined for approval), or create an automated DCA / dip-buy rule.',
};

interface VeilAgentContextValue {
  accountId: string;
  isWalletConnected: boolean;
  isWalletVerified: boolean;
  verifyingWallet: boolean;
  verifyWalletOwnership: () => Promise<boolean>;
  loadingAccount: boolean;
  displayCurrency: string;
  currencySymbol: string;
  fxRate: number;
  setDisplayCurrency: (code: string) => void;
  formatMoney: (usdAmount: number) => string;
  formatCompactMoney: (usdAmount: number) => string;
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
  mcpKeyPrefix: string;
  mcpKeys: PublicMcpKeyMeta[];
  mcpLiveTradingEnabled: boolean;
  rotateMcpKey: (scope?: McpKeyScope) => Promise<string | null>;
  issueMcpKey: (opts?: {
    scope?: McpKeyScope;
    label?: string;
    ttlDays?: number;
    explicitLiveOptIn?: boolean;
  }) => Promise<{ ok: boolean; rawKey?: string; error?: string }>;
  revokeMcpKey: (keyId: string) => Promise<void>;
  agentVault?: { publicKey: string; createdAt: number };
  vaultBalances: VaultBalances | null;
  walletBalances: VaultBalances | null;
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
  chatMessages: CopilotChatItem[];
  setChatMessages: React.Dispatch<React.SetStateAction<CopilotChatItem[]>>;
  clearChat: () => void;
}

const VeilAgentContext = createContext<VeilAgentContextValue | null>(null);

export function VeilAgentProvider({ children }: { children: React.ReactNode }) {
  const { publicKey, signMessage } = useWallet();
  const [guestId, setGuestId] = useState<string>("paper-demo");
  const [verifiedWallet, setVerifiedWallet] = useState<string | null>(null);
  const [verifyingWallet, setVerifyingWallet] = useState<boolean>(false);
  const [ephemeralMcpKey, setEphemeralMcpKey] = useState<string>("");

  useEffect(() => {
    try {
      const existing = window.localStorage.getItem("capdesk_guest_id");
      if (existing && existing.startsWith("guest_")) {
        setGuestId(existing);
        return;
      }
      const fresh = `guest_${
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().slice(0, 12)
          : Math.random().toString(36).slice(2, 14)
      }`;
      window.localStorage.setItem("capdesk_guest_id", fresh);
      setGuestId(fresh);
    } catch {
      // Fallback to paper-demo if storage is blocked
    }
  }, []);

  const isWalletConnected = Boolean(publicKey);
  const walletAddr = publicKey ? publicKey.toBase58() : null;
  const isWalletVerified = Boolean(walletAddr && verifiedWallet === walletAddr);
  const accountId = isWalletVerified && walletAddr ? walletAddr : guestId;

  // Clear displayed MCP key secret whenever accountId changes
  useEffect(() => {
    setEphemeralMcpKey("");
  }, [accountId]);

  // Clear server session cookie on wallet disconnect
  useEffect(() => {
    if (!walletAddr && verifiedWallet) {
      setVerifiedWallet(null);
      setEphemeralMcpKey("");
      fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    }
  }, [walletAddr, verifiedWallet]);

  const verifyWalletOwnership = useCallback(async (): Promise<boolean> => {
    if (!walletAddr || !signMessage) return false;
    setVerifyingWallet(true);
    try {
      const nonceRes = await fetch(`/api/auth/nonce?wallet=${encodeURIComponent(walletAddr)}`);
      const nonceJson = await nonceRes.json();
      if (!nonceRes.ok || !nonceJson.message) return false;

      const msgBytes = new TextEncoder().encode(String(nonceJson.message));
      const sigBytes = await signMessage(msgBytes);
      let binary = "";
      for (let i = 0; i < sigBytes.length; i++) binary += String.fromCharCode(sigBytes[i]);
      const signatureBase64 = btoa(binary);

      const verifyRes = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: walletAddr, signatureBase64 }),
      });
      if (!verifyRes.ok) return false;
      setVerifiedWallet(walletAddr);
      return true;
    } catch {
      return false;
    } finally {
      setVerifyingWallet(false);
    }
  }, [walletAddr, signMessage]);

  const [account, setAccount] = useState<PublicAccountState | null>(null);
  const [loadingAccount, setLoadingAccount] = useState<boolean>(true);
  const [vaultBalances, setVaultBalances] = useState<VaultBalances | null>(null);
  const [walletBalances, setWalletBalances] = useState<VaultBalances | null>(null);
  const [evaluatingRules, setEvaluatingRules] = useState<boolean>(false);
  const [displayCurrency, setDisplayCurrencyState] = useState<string>("USD");
  const [fxRate, setFxRate] = useState<number>(1);
  const [chatMessages, setChatMessagesState] = useState<CopilotChatItem[]>([DEFAULT_WELCOME_MESSAGE]);

  // Hydrate persisted Copilot chat history per accountId (survives page navigation & browser refreshes)
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`capdesk_chat_${accountId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as CopilotChatItem[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setChatMessagesState(parsed);
          return;
        }
      }
    } catch {
      // Ignore malformed localStorage
    }
    setChatMessagesState([DEFAULT_WELCOME_MESSAGE]);
  }, [accountId]);

  const setChatMessages: React.Dispatch<React.SetStateAction<CopilotChatItem[]>> = useCallback(
    (updater) => {
      setChatMessagesState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        const trimmed = next.slice(-60);
        try {
          window.localStorage.setItem(`capdesk_chat_${accountId}`, JSON.stringify(trimmed));
        } catch {
          // Ignore storage quota errors
        }
        return trimmed;
      });
    },
    [accountId]
  );

  const clearChat = useCallback(() => {
    const fresh = [DEFAULT_WELCOME_MESSAGE];
    setChatMessagesState(fresh);
    try {
      window.localStorage.setItem(`capdesk_chat_${accountId}`, JSON.stringify(fresh));
    } catch {
      // Ignore
    }
  }, [accountId]);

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

  const formatCompactMoney = useCallback(
    (usdAmount: number) => {
      const converted = usdAmount * fxRate;
      const abs = Math.abs(converted);
      const sign = converted < 0 ? "-" : "";
      if (abs >= 1_000_000) {
        return `${sign}${curMeta.symbol}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
      }
      if (abs >= 10_000) {
        return `${sign}${curMeta.symbol}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
      }
      if (abs === 0) {
        return `${curMeta.symbol}0`;
      }
      const formatted =
        abs >= 1000 && curMeta.code !== "USD"
          ? Math.round(abs).toLocaleString("en-US")
          : abs.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
      return `${sign}${curMeta.symbol}${formatted}`;
    },
    [fxRate, curMeta]
  );

  const refreshAccount = useCallback(async () => {
    try {
      // Check if an existing verified wallet session matches the connected wallet
      if (walletAddr && verifiedWallet !== walletAddr) {
        const probe = await fetch(`/api/account?accountId=${encodeURIComponent(walletAddr)}`);
        if (probe.ok) {
          const pj = await probe.json();
          if (pj.authenticatedWallet === walletAddr && pj.account) {
            setVerifiedWallet(walletAddr);
            setAccount(pj.account as PublicAccountState);
            setLoadingAccount(false);
            return;
          }
        }
      }
      let res = await fetch(`/api/account`);
      if (res.status === 401) {
        // Bootstrap an authenticated, paper-only HttpOnly guest session cookie
        const gRes = await fetch("/api/auth/guest", { method: "POST" });
        if (gRes.ok) {
          const gj = await gRes.json();
          if (typeof gj.guestId === "string") setGuestId(gj.guestId);
          res = await fetch(`/api/account`);
        }
      }
      const json = await res.json();
      if (res.ok && json.account) {
        setAccount(json.account as PublicAccountState);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingAccount(false);
    }
  }, [walletAddr, verifiedWallet]);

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
      if (mode === "live" && !isWalletVerified) {
        const ok = await verifyWalletOwnership();
        if (!ok) return;
      }
      await postAccountAction("SET_MODE", { mode });
    },
    [postAccountAction, isWalletVerified, verifyWalletOwnership]
  );

  const rotateMcpKey = useCallback(
    async (scope: McpKeyScope = "read_only"): Promise<string | null> => {
      const json = await postAccountAction("ROTATE_MCP_KEY", { scope });
      if (typeof json?.mcpApiKey === "string") {
        setEphemeralMcpKey(json.mcpApiKey);
        return json.mcpApiKey;
      }
      return null;
    },
    [postAccountAction]
  );

  const issueMcpKey = useCallback(
    async (opts?: {
      scope?: McpKeyScope;
      label?: string;
      ttlDays?: number;
      explicitLiveOptIn?: boolean;
    }): Promise<{ ok: boolean; rawKey?: string; error?: string }> => {
      const json = await postAccountAction("ISSUE_MCP_KEY", {
        scope: opts?.scope ?? "read_only",
        label: opts?.label,
        ttlDays: opts?.ttlDays ?? 30,
        explicitLiveOptIn: Boolean(opts?.explicitLiveOptIn),
      });
      if (typeof json?.mcpApiKey === "string") {
        setEphemeralMcpKey(json.mcpApiKey);
        return { ok: true, rawKey: json.mcpApiKey };
      }
      return { ok: false, error: String(json?.message ?? "Could not issue MCP key.") };
    },
    [postAccountAction]
  );

  const revokeMcpKey = useCallback(
    async (keyId: string) => {
      await postAccountAction("REVOKE_MCP_KEY", { keyId });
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
    if (!isWalletVerified) {
      setVaultBalances(null);
      setWalletBalances(null);
      return;
    }
    try {
      const res = await fetch(`/api/vault?accountId=${encodeURIComponent(accountId)}`);
      const json = await res.json();
      if (res.ok) {
        setVaultBalances(json.provisioned && json.balances ? (json.balances as VaultBalances) : null);
        setWalletBalances(json.walletBalances ? (json.walletBalances as VaultBalances) : null);
      }
    } catch {
      // Non-fatal
    }
  }, [accountId, isWalletVerified]);

  const effectiveExecutionMode: "paper" | "live" = isWalletVerified
    ? (account?.executionMode ?? "paper")
    : "paper";

  useEffect(() => {
    if (effectiveExecutionMode === "live" && isWalletVerified) {
      refreshVaultBalances();
    } else if (!isWalletVerified) {
      setVaultBalances(null);
      setWalletBalances(null);
    }
  }, [effectiveExecutionMode, isWalletVerified, refreshVaultBalances]);

  const provisionVault = useCallback(async () => {
    if (!isWalletVerified) return;
    const res = await fetch("/api/vault", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, action: "PROVISION" }),
    });
    const json = await res.json();
    if (json.account) setAccount(json.account as PublicAccountState);
    if (json.balances) setVaultBalances(json.balances as VaultBalances);
  }, [accountId, isWalletVerified]);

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
        isWalletConnected,
        isWalletVerified,
        verifyingWallet,
        verifyWalletOwnership,
        loadingAccount,
        displayCurrency: curMeta.code,
        currencySymbol: curMeta.symbol,
        fxRate,
        setDisplayCurrency,
        formatMoney,
        formatCompactMoney,
        executionMode: effectiveExecutionMode,
        paperCashUsd: account?.paperCashUsd ?? 10000,
        holdings: account?.holdings ?? {},
        rules: account?.rules ?? [],
        pendingTriggers: account?.pendingTriggers ?? [],
        orders: account?.orders ?? [],
        activityLog: account?.activityLog ?? [],
        policy: account?.policy ?? DEFAULT_GUARDRAIL_POLICY,
        spend: account?.spend ?? { dailySpentUsd: 0, weeklySpentUsd: 0 },
        mcpApiKey: ephemeralMcpKey,
        mcpKeyPrefix: account?.mcpKeyPrefix ?? "",
        mcpKeys: account?.mcpKeys ?? [],
        mcpLiveTradingEnabled: account?.mcpLiveTradingEnabled ?? false,
        rotateMcpKey,
        issueMcpKey,
        revokeMcpKey,
        agentVault: account?.agentVault,
        vaultBalances,
        walletBalances,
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
        chatMessages,
        setChatMessages,
        clearChat,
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
