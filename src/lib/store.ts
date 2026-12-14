import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  DEFAULT_GUARDRAIL_POLICY,
  type GuardrailPolicy,
  type GuardrailSpendState,
} from "./guardrails";
import { hashMcpApiKey, isRealSolanaWallet, redactSecrets } from "./wallet-auth";

export type McpKeyScope = "read_only" | "paper_trade" | "live_trade";

export interface McpKeyRecord {
  keyId: string;
  accountId: string;
  tokenHash: string;
  prefix: string;
  scope: McpKeyScope;
  label?: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
}

export interface PublicMcpKeyMeta {
  keyId: string;
  prefix: string;
  scope: McpKeyScope;
  label?: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
  status: "active" | "revoked" | "expired";
}

export interface StoredHolding {
  symbol: string;
  shares: number;
  avgCostUsd: number;
}

export interface StoredRule {
  id: string;
  accountId?: string;
  executionMode: "paper" | "live";
  createdByKeyId?: string;
  kind: "dca" | "dip_buy" | "take_profit";
  stockSymbol: string;
  stockId: string;
  amountUsd: number;
  intervalMinutes?: number;
  cadenceLabel?: string;
  triggerPriceUsd?: number;
  targetPct?: number;
  nextRunAt?: number;
  lastExecutedAt?: number;
  executionsCount: number;
  lastStatus?: string;
  summary: string;
  active: boolean;
  createdAt: number;
}

export interface StoredPendingTrigger {
  id: string;
  executionId?: string;
  ruleId: string;
  accountId?: string;
  mode: "paper" | "live";
  stockSymbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  livePriceUsd: number;
  reason: string;
  kind: "quarantined" | "vault_insufficient";
  status: "pending" | "approved" | "rejected" | "expired";
  expiresAt: number;
  deactivateAfterExec?: boolean;
  nextRunAt?: number;
  createdAt: number;
}

export interface StoredOrder {
  id: string;
  executionId?: string;
  mode: "paper" | "live";
  side: "buy" | "sell";
  symbol: string;
  amountUsd: number;
  shares: number;
  priceUsd: number;
  feeUsd?: number;
  txSig?: string;
  source: "copilot" | "manual" | "rule_engine" | "mcp" | "vault";
  timestamp: number;
}

export type ExecutionStatus =
  | "blocked"
  | "awaiting_approval"
  | "submitted"
  | "confirmed"
  | "failed"
  | "outcome_unknown";

export interface ExecutionRecord {
  executionId: string;
  idempotencyKey: string;
  requestFingerprint: string;
  accountId: string;
  mode: "paper" | "live";
  source: "copilot" | "manual" | "rule_engine" | "mcp" | "vault";
  symbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  status: ExecutionStatus;
  reservationUsd: number;
  reservationSettled: boolean;
  txSig?: string;
  blockhash?: string;
  lastValidBlockHeight?: number;
  filledShares?: number;
  feeUsd?: number;
  effectivePriceUsd?: number;
  accountingPending?: boolean;
  ruleAdvanced?: boolean;
  routeLabel?: string;
  approvalId?: string;
  ruleId?: string;
  occurrenceId?: string;
  reason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SpendLedgerEntry {
  ts: number;
  amountUsd: number;
  mode: "paper" | "live";
  executionId?: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: number;
  source: "worker" | "copilot" | "manual" | "mcp" | "vault";
  level: "info" | "success" | "warn" | "error";
  message: string;
}

export interface StoredAgentVault {
  publicKey: string;
  encryptedSecretKey: string;
  createdAt: number;
}

export interface AccountState {
  accountId: string;
  executionMode: "paper" | "live";
  paperCashUsd: number;
  holdings: Record<string, StoredHolding>;
  liveHoldings?: Record<string, StoredHolding>;
  rules: StoredRule[];
  pendingTriggers: StoredPendingTrigger[];
  orders: StoredOrder[];
  executions?: ExecutionRecord[];
  activityLog: ActivityLogEntry[];
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
  spendLedger?: SpendLedgerEntry[];
  /** Legacy fields migrated to mcpKeys (read_only) on load; never serialized publicly */
  mcpApiKey?: string;
  mcpApiKeyHash?: string;
  mcpKeyPrefix?: string;
  mcpKeys?: McpKeyRecord[];
  agentVault?: StoredAgentVault;
  lastRuleCheckAt: number | null;
  updatedAt: number;
}

export interface PublicAccountState
  extends Omit<
    AccountState,
    "agentVault" | "mcpApiKey" | "mcpApiKeyHash" | "mcpKeys" | "spendLedger" | "executions"
  > {
  hasMcpKey: boolean;
  mcpKeyPrefix?: string;
  mcpKeys: PublicMcpKeyMeta[];
  paperSpend: GuardrailSpendState;
  liveSpend: GuardrailSpendState;
  mcpLiveTradingEnabled: boolean;
  agentVault?: {
    publicKey: string;
    createdAt: number;
  };
}

export class StorageUnavailableError extends Error {
  readonly code = "STORAGE_UNAVAILABLE";
  constructor(message = "Authoritative storage is unavailable. Failing closed.") {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

export interface AuthoritativeStorageAdapter {
  hget(hashKey: string, field: string): Promise<string | null>;
  hset(hashKey: string, field: string, value: string): Promise<void>;
  hgetall(hashKey: string): Promise<Record<string, string>>;
  setLockNxEx(key: string, token: string, ttlSeconds: number): Promise<boolean>;
  /** Atomic owner-checked release (only deletes if lock value === token) */
  releaseLockIfOwner(key: string, token: string): Promise<boolean>;
  /** Fencing check: verifies caller still holds the active lock before writing */
  verifyLockOwner(key: string, token: string): Promise<boolean>;
}

const DATA_DIR = path.join(process.cwd(), ".veilsol-data");
const DATA_FILE = path.join(DATA_DIR, "accounts.json");
const TOKEN_INDEX_FILE = path.join(DATA_DIR, "mcp-tokens.json");
export const REDIS_ACCOUNTS_HASH = "capdesk:accounts:v2";
export const REDIS_MCP_TOKENS_HASH = "capdesk:mcp_tokens:v1";
const ONE_DAY_MS = 24 * 60 * 60_000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const DEFAULT_KEY_TTL_MS = 30 * ONE_DAY_MS;

export function isMcpLiveTradingEnabled(): boolean {
  return process.env.CAPDESK_ENABLE_MCP_LIVE_TRADING === "true";
}

function getRedisConfig(): { url: string; token: string } | null {
  const url = (
    process.env.KV_REST_API_URL?.trim() ||
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    ""
  ).replace(/\/$/, "");
  const token =
    process.env.KV_REST_API_TOKEN?.trim() ||
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    "";
  return url && token ? { url, token } : null;
}

async function rawRedisCommand<T = unknown>(command: (string | number)[]): Promise<T | null> {
  const redis = getRedisConfig();
  if (!redis) throw new StorageUnavailableError("Redis credentials are not configured.");
  let res: Response;
  try {
    res = await fetch(redis.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redis.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    throw new StorageUnavailableError(
      err instanceof Error ? `Storage network error: ${err.message}` : "Storage unreachable."
    );
  }
  if (!res.ok) {
    throw new StorageUnavailableError(`Authoritative storage HTTP ${res.status}`);
  }
  const json = (await res.json()) as { result?: T; error?: string };
  if (json.error) {
    throw new StorageUnavailableError(`Authoritative storage error: ${json.error}`);
  }
  return json.result ?? null;
}

const upstashStorageAdapter: AuthoritativeStorageAdapter = {
  async hget(hashKey, field) {
    const res = await rawRedisCommand<string>(["HGET", hashKey, field]);
    return typeof res === "string" ? res : null;
  },
  async hset(hashKey, field, value) {
    await rawRedisCommand(["HSET", hashKey, field, value]);
  },
  async hgetall(hashKey) {
    const flat = await rawRedisCommand<string[] | Record<string, string>>(["HGETALL", hashKey]);
    const out: Record<string, string> = {};
    if (Array.isArray(flat)) {
      for (let i = 0; i < flat.length; i += 2) {
        if (flat[i] && typeof flat[i + 1] === "string") {
          out[flat[i]] = flat[i + 1];
        }
      }
    } else if (flat && typeof flat === "object") {
      for (const [k, v] of Object.entries(flat)) {
        if (typeof v === "string") out[k] = v;
      }
    }
    return out;
  },
  async setLockNxEx(key, token, ttlSeconds) {
    const res = await rawRedisCommand<string>(["SET", key, token, "NX", "EX", ttlSeconds]);
    return res === "OK";
  },
  async releaseLockIfOwner(key, token) {
    const script =
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
    const res = await rawRedisCommand<number>(["EVAL", script, 1, key, token]);
    return Number(res) === 1;
  },
  async verifyLockOwner(key, token) {
    const cur = await rawRedisCommand<string>(["GET", key]);
    return cur === token;
  },
};

const globalStore = globalThis as unknown as {
  __capdeskAccounts?: Map<string, AccountState>;
  __capdeskTokenIndex?: Map<string, McpKeyRecord>;
  __capdeskLoaded?: boolean;
  __capdeskLocks?: Map<string, string>;
  __capdeskTestStorage?: AuthoritativeStorageAdapter | null;
};

export function setStorageAdapterForTests(adapter: AuthoritativeStorageAdapter | null) {
  globalStore.__capdeskTestStorage = adapter;
  globalStore.__capdeskAccounts = new Map();
  globalStore.__capdeskTokenIndex = new Map();
  globalStore.__capdeskLocks = new Map();
  globalStore.__capdeskLoaded = true;
}

export function clearInMemoryCacheForTests() {
  globalStore.__capdeskAccounts = new Map();
  globalStore.__capdeskTokenIndex = new Map();
  globalStore.__capdeskLocks = new Map();
  globalStore.__capdeskLoaded = true;
}

function getActiveStorageAdapter(): AuthoritativeStorageAdapter | null {
  if (globalStore.__capdeskTestStorage) return globalStore.__capdeskTestStorage;
  if (getRedisConfig()) return upstashStorageAdapter;
  return null;
}

function getLocalLocks(): Map<string, string> {
  if (!globalStore.__capdeskLocks) globalStore.__capdeskLocks = new Map();
  return globalStore.__capdeskLocks;
}

function getTokenMap(): Map<string, McpKeyRecord> {
  if (!globalStore.__capdeskTokenIndex) globalStore.__capdeskTokenIndex = new Map();
  return globalStore.__capdeskTokenIndex;
}

/**
 * Atomic per-account distributed lock (Authoritative storage SET NX EX + local mutex).
 */
export async function acquireAccountLock(
  accountId: string,
  ttlSeconds = 45
): Promise<string | null> {
  const token = crypto.randomBytes(12).toString("hex");
  const storage = getActiveStorageAdapter();
  if (storage) {
    const ok = await storage.setLockNxEx(`capdesk:lock:${accountId}`, token, ttlSeconds);
    return ok ? token : null;
  }

  const locks = getLocalLocks();
  if (locks.has(accountId)) return null;
  locks.set(accountId, token);
  return token;
}

export async function releaseAccountLock(accountId: string, token: string): Promise<boolean> {
  const storage = getActiveStorageAdapter();
  if (storage) {
    return storage.releaseLockIfOwner(`capdesk:lock:${accountId}`, token).catch(() => false);
  }
  const locks = getLocalLocks();
  if (locks.get(accountId) === token) {
    locks.delete(accountId);
    return true;
  }
  return false;
}

export async function verifyAccountLockOwner(accountId: string, token: string): Promise<boolean> {
  const storage = getActiveStorageAdapter();
  if (storage) {
    return storage.verifyLockOwner(`capdesk:lock:${accountId}`, token);
  }
  return getLocalLocks().get(accountId) === token;
}

/**
 * Retains ALL unresolved executions (submitted / outcome_unknown / unsettled reservation / pending accounting)
 * even as resolved execution history grows beyond 100 entries.
 */
export function pruneExecutionsPreservingUnresolved(
  executions: ExecutionRecord[],
  maxResolved = 100
): ExecutionRecord[] {
  const unresolved: ExecutionRecord[] = [];
  const resolved: ExecutionRecord[] = [];
  for (const ex of executions) {
    if (
      ex.status === "submitted" ||
      ex.status === "outcome_unknown" ||
      !ex.reservationSettled ||
      ex.accountingPending
    ) {
      unresolved.push(ex);
    } else {
      resolved.push(ex);
    }
  }
  return [...unresolved, ...resolved.slice(0, maxResolved)];
}

/**
 * Computes rolling 24h and 7d spend for a specific execution mode ("paper" | "live"),
 * INCLUDING active unsettled spend reservations so concurrent requests cannot exceed caps.
 */
export function computeRollingSpend(
  acc: AccountState,
  mode: "paper" | "live" = acc.executionMode,
  nowMs = Date.now()
): GuardrailSpendState {
  const ledger = Array.isArray(acc.spendLedger) ? acc.spendLedger : [];
  let daily = 0;
  let weekly = 0;
  for (const entry of ledger) {
    if (entry.mode !== mode) continue;
    const age = nowMs - entry.ts;
    if (age <= SEVEN_DAYS_MS && age >= -60_000) {
      weekly += entry.amountUsd;
      if (age <= ONE_DAY_MS) {
        daily += entry.amountUsd;
      }
    }
  }
  // Include active unsettled reservations (submitted / outcome_unknown)
  const executions = Array.isArray(acc.executions) ? acc.executions : [];
  for (const ex of executions) {
    if (
      ex.mode === mode &&
      ex.side === "buy" &&
      !ex.reservationSettled &&
      ex.reservationUsd > 0 &&
      (ex.status === "submitted" || ex.status === "outcome_unknown")
    ) {
      daily += ex.reservationUsd;
      weekly += ex.reservationUsd;
    }
  }
  return {
    dailySpentUsd: Number(daily.toFixed(2)),
    weeklySpentUsd: Number(weekly.toFixed(2)),
  };
}

export function recordSpendEntry(
  acc: AccountState,
  params: { amountUsd: number; mode: "paper" | "live"; executionId?: string; nowMs?: number }
) {
  const nowMs = params.nowMs ?? Date.now();
  if (!Array.isArray(acc.spendLedger)) acc.spendLedger = [];
  if (
    params.executionId &&
    acc.spendLedger.some((e) => e.executionId === params.executionId)
  ) {
    return; // Idempotent spend recording — never double-count!
  }
  acc.spendLedger.push({
    ts: nowMs,
    amountUsd: Number(params.amountUsd.toFixed(2)),
    mode: params.mode,
    executionId: params.executionId,
  });
  acc.spendLedger = acc.spendLedger.filter((e) => nowMs - e.ts <= SEVEN_DAYS_MS);
  acc.spend = computeRollingSpend(acc, acc.executionMode, nowMs);
}

/**
 * Safe migration for legacy accounts, keys, and rules:
 * - Legacy plaintext or un-scoped keys migrate strictly to "read_only" (never live_trade).
 * - Legacy rules without executionMode migrate strictly to "paper" (never silently live).
 */
export function normalizeAccount(acc: AccountState, nowMs = Date.now()): AccountState {
  if (!Array.isArray(acc.spendLedger)) acc.spendLedger = [];
  if (!Array.isArray(acc.executions)) acc.executions = [];
  if (!Array.isArray(acc.mcpKeys)) acc.mcpKeys = [];
  if (!acc.liveHoldings) acc.liveHoldings = {};

  // Migrate legacy single key into scoped mcpKeys as read_only
  if (acc.mcpApiKey && !acc.mcpApiKeyHash) {
    acc.mcpApiKeyHash = hashMcpApiKey(acc.mcpApiKey);
    acc.mcpKeyPrefix = `${acc.mcpApiKey.slice(0, 9)}...`;
    delete acc.mcpApiKey;
  }
  if (acc.mcpApiKeyHash && !acc.mcpKeys.some((k) => k.tokenHash === acc.mcpApiKeyHash)) {
    const migrated: McpKeyRecord = {
      keyId: `key_legacy_${acc.mcpApiKeyHash.slice(0, 8)}`,
      accountId: acc.accountId,
      tokenHash: acc.mcpApiKeyHash,
      prefix: acc.mcpKeyPrefix || "cdsk_leg...",
      scope: "read_only",
      label: "Migrated Legacy Key (Read-Only)",
      createdAt: acc.updatedAt || nowMs,
      expiresAt: nowMs + DEFAULT_KEY_TTL_MS,
    };
    acc.mcpKeys.push(migrated);
  }
  delete acc.mcpApiKey;

  // Migrate legacy rules to explicit paper mode & bind accountId
  for (const r of acc.rules) {
    if (!r.accountId) r.accountId = acc.accountId;
    if (r.executionMode !== "paper" && r.executionMode !== "live") {
      r.executionMode = "paper";
    }
  }

  // Migrate legacy pending triggers
  for (const t of acc.pendingTriggers) {
    if (!t.accountId) t.accountId = acc.accountId;
    if (t.mode !== "paper" && t.mode !== "live") t.mode = "paper";
    if (!t.status) t.status = "pending";
    if (!t.expiresAt) t.expiresAt = (t.createdAt || nowMs) + 30 * 60_000;
  }

  acc.spend = computeRollingSpend(acc, acc.executionMode, nowMs);
  return acc;
}

export function isMcpKeyRecordActive(rec: McpKeyRecord | undefined, nowMs = Date.now()): boolean {
  if (!rec) return false;
  if (rec.revokedAt) return false;
  if (nowMs >= rec.expiresAt) return false;
  return true;
}

export async function issueAccountMcpKey(
  acc: AccountState,
  params: {
    scope?: McpKeyScope;
    label?: string;
    ttlDays?: number;
    isVerifiedWallet: boolean;
    explicitLiveOptIn?: boolean;
    nowMs?: number;
  }
): Promise<{ rawKey: string; record: McpKeyRecord }> {
  const nowMs = params.nowMs ?? Date.now();
  const scope: McpKeyScope = params.scope ?? "read_only";

  if (scope === "live_trade") {
    if (!isMcpLiveTradingEnabled()) {
      throw new Error(
        "MCP live trading is disabled by server policy (CAPDESK_ENABLE_MCP_LIVE_TRADING is not enabled)."
      );
    }
    if (!params.isVerifiedWallet || !isRealSolanaWallet(acc.accountId)) {
      throw new Error("Live-trade MCP keys require a verified Solana wallet owner session.");
    }
    if (!params.explicitLiveOptIn) {
      throw new Error("Explicit live opt-in confirmation is required to issue a live-trade MCP key.");
    }
  }

  const ttlDays = Math.min(90, Math.max(1, Number(params.ttlDays ?? 30)));
  const rawKey = `cdsk_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashMcpApiKey(rawKey);
  const record: McpKeyRecord = {
    keyId: `key_${crypto.randomBytes(8).toString("hex")}`,
    accountId: acc.accountId,
    tokenHash,
    prefix: `${rawKey.slice(0, 10)}...`,
    scope,
    label: params.label?.trim().slice(0, 48) || undefined,
    createdAt: nowMs,
    expiresAt: nowMs + ttlDays * ONE_DAY_MS,
  };

  if (!Array.isArray(acc.mcpKeys)) acc.mcpKeys = [];
  acc.mcpKeys.unshift(record);
  acc.mcpApiKeyHash = tokenHash;
  acc.mcpKeyPrefix = record.prefix;
  delete acc.mcpApiKey;

  const storage = getActiveStorageAdapter();
  if (storage) {
    await storage.hset(REDIS_MCP_TOKENS_HASH, tokenHash, JSON.stringify(record));
  } else {
    getTokenMap().set(tokenHash, record);
    persistLocalTokenIndex();
  }

  await saveAccountToCloud(acc);
  return { rawKey, record };
}

export async function revokeAccountMcpKey(
  acc: AccountState,
  keyId: string,
  nowMs = Date.now()
): Promise<McpKeyRecord | null> {
  if (!Array.isArray(acc.mcpKeys)) return null;
  const target = acc.mcpKeys.find((k) => k.keyId === keyId);
  if (!target) return null;
  target.revokedAt = nowMs;

  const storage = getActiveStorageAdapter();
  if (storage) {
    await storage.hset(REDIS_MCP_TOKENS_HASH, target.tokenHash, JSON.stringify(target));
  } else {
    getTokenMap().set(target.tokenHash, target);
    persistLocalTokenIndex();
  }

  await saveAccountToCloud(acc);
  return target;
}

/**
 * Legacy helper preserved for backwards compatibility in tests; issues a read_only key synchronously in memory.
 */
export function rotateAccountMcpKey(acc: AccountState): string {
  const rawKey = `cdsk_${crypto.randomBytes(20).toString("hex")}`;
  const tokenHash = hashMcpApiKey(rawKey);
  const nowMs = Date.now();
  const record: McpKeyRecord = {
    keyId: `key_${crypto.randomBytes(8).toString("hex")}`,
    accountId: acc.accountId,
    tokenHash,
    prefix: `${rawKey.slice(0, 10)}...`,
    scope: "read_only",
    createdAt: nowMs,
    expiresAt: nowMs + DEFAULT_KEY_TTL_MS,
  };
  if (!Array.isArray(acc.mcpKeys)) acc.mcpKeys = [];
  acc.mcpKeys.unshift(record);
  acc.mcpApiKeyHash = tokenHash;
  acc.mcpKeyPrefix = record.prefix;
  delete acc.mcpApiKey;
  getTokenMap().set(tokenHash, record);
  return rawKey;
}

/**
 * Authoritative direct token-hash lookup for MCP requests:
 * - Looks up tokenHash directly in REDIS_MCP_TOKENS_HASH (no full-account hydration, no warm-cache fallback).
 * - Fails closed with StorageUnavailableError if authoritative storage is unreachable.
 * - Rejects revoked or expired keys.
 * - Loads ONLY the single bound account from authoritative storage.
 */
export async function lookupMcpCredentialAuthoritative(
  rawKey: string,
  nowMs = Date.now()
): Promise<
  | { ok: true; key: McpKeyRecord; account: AccountState }
  | { ok: false; code: "MISSING_KEY" | "INVALID_KEY" | "REVOKED_KEY" | "EXPIRED_KEY"; message: string }
> {
  const clean = (rawKey || "").trim();
  if (!clean) {
    return { ok: false, code: "MISSING_KEY", message: "Missing x-capdesk-api-key header." };
  }

  const tokenHash = hashMcpApiKey(clean);
  const storage = getActiveStorageAdapter();

  let record: McpKeyRecord | null = null;
  if (storage) {
    const raw = await storage.hget(REDIS_MCP_TOKENS_HASH, tokenHash);
    if (raw) {
      try {
        record = JSON.parse(raw) as McpKeyRecord;
      } catch {
        return { ok: false, code: "INVALID_KEY", message: "Corrupted credential record." };
      }
    }
  } else {
    if (process.env.NODE_ENV === "production") {
      throw new StorageUnavailableError("Production storage is required for MCP authentication.");
    }
    loadLocalTokenIndex();
    record = getTokenMap().get(tokenHash) ?? null;
  }

  if (!record) {
    return { ok: false, code: "INVALID_KEY", message: "Invalid or unrecognized MCP API key." };
  }
  if (record.revokedAt) {
    return { ok: false, code: "REVOKED_KEY", message: "This MCP API key has been revoked." };
  }
  if (nowMs >= record.expiresAt) {
    return { ok: false, code: "EXPIRED_KEY", message: "This MCP API key has expired." };
  }

  // Load ONLY the authenticated account directly from authoritative storage
  const account = await loadAccountFromCloud(record.accountId, { failClosed: true, nowMs });

  // Double-check against the account's own key list (in case revoked on account)
  const accKey = account.mcpKeys?.find((k) => k.keyId === record!.keyId);
  if (accKey && accKey.revokedAt) {
    return { ok: false, code: "REVOKED_KEY", message: "This MCP API key has been revoked." };
  }

  return { ok: true, key: record, account };
}

/**
 * Always reads the latest authoritative state for a single accountId from storage.
 * Fails closed when authoritative storage is configured and unreachable.
 */
export async function loadAccountFromCloud(
  accountId: string,
  opts?: { failClosed?: boolean; nowMs?: number }
): Promise<AccountState> {
  const cleanId = (accountId || "").trim();
  if (!cleanId) throw new Error("accountId is required.");
  const nowMs = opts?.nowMs ?? Date.now();
  const storage = getActiveStorageAdapter();

  if (storage) {
    const raw = await storage.hget(REDIS_ACCOUNTS_HASH, cleanId);
    if (typeof raw === "string" && raw.length > 2) {
      const parsed = normalizeAccount(JSON.parse(raw) as AccountState, nowMs);
      if (parsed && parsed.accountId === cleanId) {
        getMap().set(cleanId, parsed);
        return parsed;
      }
    }
    const fresh = createDefaultAccount(cleanId, nowMs);
    await saveAccountToCloud(fresh);
    return fresh;
  }

  if (opts?.failClosed && process.env.NODE_ENV === "production") {
    throw new StorageUnavailableError("Production storage is not configured.");
  }

  return getOrCreateAccount(cleanId);
}

/**
 * Strictly awaited per-account save to authoritative storage.
 * Throws StorageUnavailableError on failure so callers never falsely report success.
 */
export async function saveAccountToCloud(acc: AccountState, nowMs = Date.now()): Promise<void> {
  acc.spend = computeRollingSpend(acc, acc.executionMode, nowMs);
  acc.updatedAt = nowMs;
  const storage = getActiveStorageAdapter();
  if (storage) {
    await storage.hset(REDIS_ACCOUNTS_HASH, acc.accountId, JSON.stringify(acc));
    getMap().set(acc.accountId, acc);
    return;
  }
  if (process.env.NODE_ENV === "production") {
    throw new StorageUnavailableError("Production storage is not configured.");
  }
  getMap().set(acc.accountId, acc);
  persistStore();
}

export async function ensureCloudStoreHydrated(): Promise<void> {
  const storage = getActiveStorageAdapter();
  if (!storage) return;
  const all = await storage.hgetall(REDIS_ACCOUNTS_HASH);
  const map = getMap();
  for (const [key, val] of Object.entries(all)) {
    try {
      const parsed = normalizeAccount(JSON.parse(val) as AccountState);
      if (parsed && parsed.accountId) map.set(key, parsed);
    } catch {
      // skip malformed
    }
  }
}

export async function flushCloudStore(): Promise<void> {
  const storage = getActiveStorageAdapter();
  if (!storage) return;
  const entries = Array.from(getMap().entries());
  await Promise.all(
    entries.map(([id, acc]) => storage.hset(REDIS_ACCOUNTS_HASH, id, JSON.stringify(acc)))
  );
}

function getMap(): Map<string, AccountState> {
  if (!globalStore.__capdeskAccounts) {
    globalStore.__capdeskAccounts = new Map<string, AccountState>();
  }
  if (!globalStore.__capdeskLoaded) {
    globalStore.__capdeskLoaded = true;
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, "utf8");
        const parsed = JSON.parse(raw) as Record<string, AccountState>;
        for (const [k, v] of Object.entries(parsed)) {
          globalStore.__capdeskAccounts.set(k, normalizeAccount(v));
        }
      }
    } catch {
      // Fresh store on first run
    }
    loadLocalTokenIndex();
  }
  return globalStore.__capdeskAccounts;
}

function loadLocalTokenIndex() {
  try {
    if (fs.existsSync(TOKEN_INDEX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TOKEN_INDEX_FILE, "utf8")) as Record<
        string,
        McpKeyRecord
      >;
      const tmap = getTokenMap();
      for (const [k, v] of Object.entries(parsed)) {
        tmap.set(k, v);
      }
    }
  } catch {
    // Ignore
  }
}

function persistLocalTokenIndex() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const obj: Record<string, McpKeyRecord> = {};
    for (const [k, v] of getTokenMap().entries()) obj[k] = v;
    fs.writeFileSync(TOKEN_INDEX_FILE, JSON.stringify(obj, null, 2), "utf8");
  } catch {
    // Ignore on read-only fs
  }
}

export function persistStore() {
  const obj: Record<string, AccountState> = {};
  for (const [k, v] of getMap().entries()) obj[k] = v;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(obj, null, 2), "utf8");
  } catch {
    // Ignore on read-only fs
  }
}

export function createDefaultAccount(accountId: string, nowMs = Date.now()): AccountState {
  return {
    accountId,
    executionMode: "paper",
    paperCashUsd: 10000,
    holdings: {},
    liveHoldings: {},
    rules: [],
    pendingTriggers: [],
    orders: [],
    executions: [],
    activityLog: [
      {
        id: `log_init_${nowMs}`,
        timestamp: nowMs,
        source: "worker",
        level: "info",
        message: "CapDesk Autonomous Account initialized ($10,000 Paper Sandbox + Guardrails active).",
      },
    ],
    policy: { ...DEFAULT_GUARDRAIL_POLICY },
    spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
    spendLedger: [],
    mcpKeys: [],
    lastRuleCheckAt: null,
    updatedAt: nowMs,
  };
}

export function getOrCreateAccount(accountId = "paper-demo"): AccountState {
  const cleanId = (accountId || "paper-demo").trim() || "paper-demo";
  const map = getMap();
  let acc = map.get(cleanId);
  if (!acc) {
    acc = createDefaultAccount(cleanId);
    map.set(cleanId, acc);
    persistStore();
  }
  return acc;
}

export function getAllAccounts(): AccountState[] {
  return Array.from(getMap().values());
}

/**
 * Public account serializer: strips encrypted vault secrets, raw MCP tokens, and token hashes.
 */
export function toPublicAccount(acc: AccountState, nowMs = Date.now()): PublicAccountState {
  const {
    agentVault,
    mcpApiKey: _rawKey,
    mcpApiKeyHash: _hash,
    mcpKeys,
    spendLedger: _ledger,
    executions: _execs,
    ...rest
  } = acc;
  void _rawKey;
  void _hash;
  void _ledger;
  void _execs;

  const publicKeys: PublicMcpKeyMeta[] = (mcpKeys ?? []).map((k) => ({
    keyId: k.keyId,
    prefix: k.prefix,
    scope: k.scope,
    label: k.label,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    revokedAt: k.revokedAt,
    status: k.revokedAt ? "revoked" : nowMs >= k.expiresAt ? "expired" : "active",
  }));

  const paperSpend = computeRollingSpend(acc, "paper", nowMs);
  const liveSpend = computeRollingSpend(acc, "live", nowMs);

  return {
    ...rest,
    spend: acc.executionMode === "live" ? liveSpend : paperSpend,
    paperSpend,
    liveSpend,
    hasMcpKey: publicKeys.some((k) => k.status === "active"),
    mcpKeyPrefix: publicKeys.find((k) => k.status === "active")?.prefix,
    mcpKeys: publicKeys,
    mcpLiveTradingEnabled: isMcpLiveTradingEnabled(),
    agentVault: agentVault
      ? { publicKey: agentVault.publicKey, createdAt: agentVault.createdAt }
      : undefined,
  };
}

export function appendLog(
  acc: AccountState,
  entry: Omit<ActivityLogEntry, "id" | "timestamp">,
  nowMs = Date.now()
) {
  acc.activityLog.unshift({
    id: `log_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowMs,
    ...entry,
    message: redactSecrets(entry.message),
  });
  if (acc.activityLog.length > 60) {
    acc.activityLog = acc.activityLog.slice(0, 60);
  }
}

export function applyPaperOrderOnAccount(
  acc: AccountState,
  params: {
    side: "buy" | "sell";
    symbol: string;
    amountUsd: number;
    priceUsd: number;
    source: StoredOrder["source"];
    executionId?: string;
    nowMs?: number;
  }
): { ok: boolean; message: string; shares: number } {
  const { side, symbol, amountUsd, priceUsd, source, executionId } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (!Number.isFinite(priceUsd) || !Number.isFinite(amountUsd) || priceUsd <= 0 || amountUsd <= 0) {
    return { ok: false, message: "Invalid price or amount.", shares: 0 };
  }
  const shares = amountUsd / priceUsd;

  if (side === "buy") {
    if (amountUsd > acc.paperCashUsd + 0.01) {
      return {
        ok: false,
        message: `Insufficient Paper Cash ($${acc.paperCashUsd.toFixed(2)} available).`,
        shares: 0,
      };
    }
    acc.paperCashUsd = Number(Math.max(0, acc.paperCashUsd - amountUsd).toFixed(2));
    const existing = acc.holdings[symbol];
    if (!existing) {
      acc.holdings[symbol] = { symbol, shares, avgCostUsd: priceUsd };
    } else {
      const totalShares = existing.shares + shares;
      const avgCostUsd =
        (existing.shares * existing.avgCostUsd + shares * priceUsd) / totalShares;
      acc.holdings[symbol] = { symbol, shares: totalShares, avgCostUsd };
    }
    recordSpendEntry(acc, { amountUsd, mode: "paper", executionId, nowMs });
  } else {
    const existing = acc.holdings[symbol];
    if (!existing || existing.shares * priceUsd < amountUsd * 0.98) {
      return {
        ok: false,
        message: `Insufficient ${symbol} paper position to sell $${amountUsd.toFixed(2)}.`,
        shares: 0,
      };
    }
    const nextShares = Math.max(0, existing.shares - shares);
    acc.paperCashUsd = Number((acc.paperCashUsd + amountUsd).toFixed(2));
    if (nextShares < 1e-6) delete acc.holdings[symbol];
    else acc.holdings[symbol] = { ...existing, shares: nextShares };
  }

  acc.orders.unshift({
    id: executionId ? `ord_${executionId}` : `ord_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    executionId,
    mode: "paper",
    side,
    symbol,
    amountUsd: Number(amountUsd.toFixed(2)),
    shares,
    priceUsd,
    source,
    timestamp: nowMs,
  });
  if (acc.orders.length > 60) acc.orders = acc.orders.slice(0, 60);

  return {
    ok: true,
    shares,
    message: `Executed Paper ${side.toUpperCase()} — ${shares.toFixed(5)} ${symbol} at $${priceUsd.toFixed(2)} (Cash left: $${acc.paperCashUsd.toFixed(2)}).`,
  };
}
