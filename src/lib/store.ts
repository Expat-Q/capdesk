import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  DEFAULT_GUARDRAIL_POLICY,
  type GuardrailPolicy,
  type GuardrailSpendState,
} from "./guardrails";
import { hashMcpApiKey } from "./wallet-auth";

export interface StoredHolding {
  symbol: string;
  shares: number;
  avgCostUsd: number;
}

export interface StoredRule {
  id: string;
  kind: "dca" | "dip_buy" | "take_profit";
  stockSymbol: string;
  stockId: string;
  amountUsd: number;
  intervalMinutes?: number; // Supports 5m, 20m, 60m, 1440m (daily), 10080m (weekly)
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
  ruleId: string;
  stockSymbol: string;
  side: "buy" | "sell";
  amountUsd: number;
  livePriceUsd: number;
  reason: string;
  kind: "quarantined" | "vault_insufficient";
  deactivateAfterExec?: boolean;
  nextRunAt?: number;
  createdAt: number;
}

export interface StoredOrder {
  id: string;
  mode: "paper" | "live";
  side: "buy" | "sell";
  symbol: string;
  amountUsd: number;
  shares: number;
  priceUsd: number;
  txSig?: string;
  source: "copilot" | "manual" | "rule_engine" | "mcp";
  timestamp: number;
}

export interface SpendLedgerEntry {
  ts: number;
  amountUsd: number;
  mode: "paper" | "live";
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
  rules: StoredRule[];
  pendingTriggers: StoredPendingTrigger[];
  orders: StoredOrder[];
  activityLog: ActivityLogEntry[];
  policy: GuardrailPolicy;
  spend: GuardrailSpendState;
  spendLedger?: SpendLedgerEntry[];
  /** Legacy plaintext key migrated to mcpApiKeyHash on load; never returned in PublicAccountState */
  mcpApiKey?: string;
  mcpApiKeyHash?: string;
  mcpKeyPrefix?: string;
  agentVault?: StoredAgentVault;
  lastRuleCheckAt: number | null;
  updatedAt: number;
}

export interface PublicAccountState
  extends Omit<AccountState, "agentVault" | "mcpApiKey" | "mcpApiKeyHash" | "spendLedger"> {
  hasMcpKey: boolean;
  mcpKeyPrefix?: string;
  agentVault?: {
    publicKey: string;
    createdAt: number;
  };
}

const DATA_DIR = path.join(process.cwd(), ".veilsol-data");
const DATA_FILE = path.join(DATA_DIR, "accounts.json");
const REDIS_HASH_KEY = "capdesk:accounts:v2";
const ONE_DAY_MS = 24 * 60 * 60_000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;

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

async function redisCommand<T = unknown>(
  command: (string | number)[],
  opts?: { throwOnFailure?: boolean }
): Promise<T | null> {
  const redis = getRedisConfig();
  if (!redis) return null;
  try {
    const res = await fetch(redis.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redis.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      if (opts?.throwOnFailure) {
        throw new Error(`Upstash Redis HTTP ${res.status}`);
      }
      return null;
    }
    const json = (await res.json()) as { result?: T; error?: string };
    if (json.error && opts?.throwOnFailure) {
      throw new Error(`Upstash Redis error: ${json.error}`);
    }
    return json.result ?? null;
  } catch (err) {
    if (opts?.throwOnFailure) throw err;
    return null;
  }
}

const globalStore = globalThis as unknown as {
  __capdeskAccounts?: Map<string, AccountState>;
  __capdeskLoaded?: boolean;
  __capdeskLocks?: Map<string, string>;
};

function getLocalLocks(): Map<string, string> {
  if (!globalStore.__capdeskLocks) {
    globalStore.__capdeskLocks = new Map();
  }
  return globalStore.__capdeskLocks;
}

/**
 * Atomic per-account distributed lock (Upstash Redis SET NX EX + local mutex fallback)
 * to prevent overlapping cron / manual evaluations from double-executing the same rule.
 */
export async function acquireAccountLock(
  accountId: string,
  ttlSeconds = 45
): Promise<string | null> {
  const token = crypto.randomBytes(12).toString("hex");
  const locks = getLocalLocks();
  if (locks.has(accountId)) return null;
  locks.set(accountId, token);

  const redis = getRedisConfig();
  if (redis) {
    const res = await redisCommand<string>([
      "SET",
      `capdesk:lock:${accountId}`,
      token,
      "NX",
      "EX",
      ttlSeconds,
    ]);
    if (res !== "OK") {
      locks.delete(accountId);
      return null;
    }
  }
  return token;
}

export async function releaseAccountLock(accountId: string, token: string): Promise<void> {
  const locks = getLocalLocks();
  if (locks.get(accountId) === token) {
    locks.delete(accountId);
  }
  if (getRedisConfig()) {
    await redisCommand(["DEL", `capdesk:lock:${accountId}`]);
  }
}

/**
 * Computes rolling 24h and 7d spend for a specific execution mode ("paper" | "live"),
 * automatically expiring entries older than 24h / 7d so caps actually roll over.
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
  return {
    dailySpentUsd: Number(daily.toFixed(2)),
    weeklySpentUsd: Number(weekly.toFixed(2)),
  };
}

export function recordSpendEntry(
  acc: AccountState,
  params: { amountUsd: number; mode: "paper" | "live"; nowMs?: number }
) {
  const nowMs = params.nowMs ?? Date.now();
  if (!Array.isArray(acc.spendLedger)) acc.spendLedger = [];
  acc.spendLedger.push({
    ts: nowMs,
    amountUsd: Number(params.amountUsd.toFixed(2)),
    mode: params.mode,
  });
  // Prune entries older than 7 days
  acc.spendLedger = acc.spendLedger.filter((e) => nowMs - e.ts <= SEVEN_DAYS_MS);
  acc.spend = computeRollingSpend(acc, acc.executionMode, nowMs);
}

function normalizeAccount(acc: AccountState): AccountState {
  if (!Array.isArray(acc.spendLedger)) acc.spendLedger = [];
  // Migrate any legacy plaintext mcpApiKey to SHA-256 hash
  if (acc.mcpApiKey && !acc.mcpApiKeyHash) {
    acc.mcpApiKeyHash = hashMcpApiKey(acc.mcpApiKey);
    acc.mcpKeyPrefix = `${acc.mcpApiKey.slice(0, 9)}...`;
    delete acc.mcpApiKey;
  }
  acc.spend = computeRollingSpend(acc, acc.executionMode);
  return acc;
}

export function rotateAccountMcpKey(acc: AccountState): string {
  const rawKey = `cdsk_${crypto.randomBytes(20).toString("hex")}`;
  acc.mcpApiKeyHash = hashMcpApiKey(rawKey);
  acc.mcpKeyPrefix = `${rawKey.slice(0, 9)}...`;
  delete acc.mcpApiKey;
  return rawKey;
}

/**
 * Always reads the latest authoritative state for a single accountId from Upstash Redis.
 * Fails closed in production if Redis is configured and unreachable.
 */
export async function loadAccountFromCloud(accountId = "paper-demo"): Promise<AccountState> {
  const cleanId = (accountId || "paper-demo").trim() || "paper-demo";
  const redis = getRedisConfig();
  if (redis) {
    const raw = await redisCommand<string>(["HGET", REDIS_HASH_KEY, cleanId], {
      throwOnFailure: process.env.NODE_ENV === "production",
    });
    if (typeof raw === "string" && raw.length > 2) {
      const parsed = normalizeAccount(JSON.parse(raw) as AccountState);
      if (parsed && parsed.accountId) {
        getMap().set(cleanId, parsed);
        return parsed;
      }
    }
  }
  const acc = getOrCreateAccount(cleanId);
  if (redis) {
    await saveAccountToCloud(acc);
  }
  return acc;
}

/**
 * Strictly awaited per-account save to Upstash Redis + local disk fallback.
 * Throws if Redis write fails in production so callers never falsely report success.
 */
export async function saveAccountToCloud(acc: AccountState): Promise<void> {
  acc.spend = computeRollingSpend(acc, acc.executionMode);
  acc.updatedAt = Date.now();
  getMap().set(acc.accountId, acc);
  persistStore();
  if (getRedisConfig()) {
    await redisCommand(["HSET", REDIS_HASH_KEY, acc.accountId, JSON.stringify(acc)], {
      throwOnFailure: process.env.NODE_ENV === "production",
    });
  }
}

export async function ensureCloudStoreHydrated(): Promise<void> {
  if (!getRedisConfig()) return;
  const flat = await redisCommand<string[]>(["HGETALL", REDIS_HASH_KEY]);
  if (!Array.isArray(flat) || flat.length === 0) return;
  const map = getMap();
  for (let i = 0; i < flat.length; i += 2) {
    const key = flat[i];
    const val = flat[i + 1];
    if (!key || !val) continue;
    try {
      const parsed = normalizeAccount(JSON.parse(val) as AccountState);
      if (parsed && parsed.accountId) {
        map.set(key, parsed);
      }
    } catch {
      // skip malformed
    }
  }
}

export async function flushCloudStore(): Promise<void> {
  if (!getRedisConfig()) return;
  const entries = Array.from(getMap().entries());
  await Promise.all(
    entries.map(([id, acc]) => redisCommand(["HSET", REDIS_HASH_KEY, id, JSON.stringify(acc)]))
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
      // Fresh store on first run or read-only filesystem
    }
  }
  return globalStore.__capdeskAccounts;
}

export function persistStore() {
  const obj: Record<string, AccountState> = {};
  for (const [k, v] of getMap().entries()) {
    obj[k] = v;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(obj, null, 2), "utf8");
  } catch {
    // On read-only serverless fs, awaited saveAccountToCloud() handles Upstash Redis persistence
  }
}

export function createDefaultAccount(accountId: string): AccountState {
  const initialKey = `cdsk_${crypto.randomBytes(20).toString("hex")}`;
  return {
    accountId,
    executionMode: "paper",
    paperCashUsd: 10000,
    holdings: {},
    rules: [],
    pendingTriggers: [],
    orders: [],
    activityLog: [
      {
        id: `log_init_${Date.now()}`,
        timestamp: Date.now(),
        source: "worker",
        level: "info",
        message: "CapDesk Autonomous Account initialized ($10,000 Paper Sandbox + Guardrails active).",
      },
    ],
    policy: { ...DEFAULT_GUARDRAIL_POLICY },
    spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
    spendLedger: [],
    mcpApiKeyHash: hashMcpApiKey(initialKey),
    mcpKeyPrefix: `${initialKey.slice(0, 9)}...`,
    lastRuleCheckAt: null,
    updatedAt: Date.now(),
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

export function findAccountByMcpKey(apiKey: string): AccountState | undefined {
  const clean = apiKey.trim();
  if (!clean) return undefined;
  const incomingHash = hashMcpApiKey(clean);
  for (const acc of getMap().values()) {
    if (acc.mcpApiKeyHash && acc.mcpApiKeyHash === incomingHash) return acc;
    if (acc.mcpApiKey && acc.mcpApiKey === clean) return acc;
  }
  return undefined;
}

export function saveAccount(acc: AccountState) {
  acc.spend = computeRollingSpend(acc, acc.executionMode);
  acc.updatedAt = Date.now();
  getMap().set(acc.accountId, acc);
  persistStore();
}

/**
 * Public account serializer: strips encrypted vault secrets AND MCP API credentials.
 */
export function toPublicAccount(acc: AccountState): PublicAccountState {
  const { agentVault, mcpApiKey: _rawKey, mcpApiKeyHash, spendLedger: _ledger, ...rest } = acc;
  void _rawKey;
  void _ledger;
  return {
    ...rest,
    spend: computeRollingSpend(acc, acc.executionMode),
    hasMcpKey: Boolean(mcpApiKeyHash),
    mcpKeyPrefix: acc.mcpKeyPrefix,
    agentVault: agentVault
      ? { publicKey: agentVault.publicKey, createdAt: agentVault.createdAt }
      : undefined,
  };
}

export function appendLog(
  acc: AccountState,
  entry: Omit<ActivityLogEntry, "id" | "timestamp">
) {
  acc.activityLog.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    ...entry,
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
  }
): { ok: boolean; message: string; shares: number } {
  const { side, symbol, amountUsd, priceUsd, source } = params;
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
    recordSpendEntry(acc, { amountUsd, mode: "paper" });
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
    id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    mode: "paper",
    side,
    symbol,
    amountUsd: Number(amountUsd.toFixed(2)),
    shares,
    priceUsd,
    source,
    timestamp: Date.now(),
  });
  if (acc.orders.length > 60) acc.orders = acc.orders.slice(0, 60);

  return {
    ok: true,
    shares,
    message: `Executed Paper ${side.toUpperCase()} — ${shares.toFixed(5)} ${symbol} at $${priceUsd.toFixed(2)} (Cash left: $${acc.paperCashUsd.toFixed(2)}).`,
  };
}
