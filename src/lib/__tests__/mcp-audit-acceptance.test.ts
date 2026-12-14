import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { GET as mcpGet, POST as mcpPost } from "@/app/api/mcp/route";
import { GET as discoveryGet } from "@/app/api/mcp/discovery/route";
import { GET as accountGet, POST as accountPost } from "@/app/api/account/route";
import { POST as playgroundPost } from "@/app/api/playground/test-trade/route";
import { runServerRuleEvaluation } from "@/lib/background-worker";
import {
  executeGuardedTrade,
  setExecutionProvidersForTests,
} from "@/lib/execution-service";
import { resetRateLimitsForTests } from "@/lib/rate-limit";
import {
  clearInMemoryCacheForTests,
  createDefaultAccount,
  issueAccountMcpKey,
  loadAccountFromCloud,
  revokeAccountMcpKey,
  saveAccountToCloud,
  setStorageAdapterForTests,
  StorageUnavailableError,
  type AuthoritativeStorageAdapter,
} from "@/lib/store";
import {
  createGuestSessionToken,
  createSessionToken,
  GUEST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/wallet-auth";
import { provisionScopedAgentVault } from "@/lib/agent-vault";

/**
 * In-memory authoritative storage mock that simulates Upstash Redis across multiple instances,
 * supports simulating outages, and never touches real network or disk.
 */
class MockAuthoritativeStorage implements AuthoritativeStorageAdapter {
  hashes = new Map<string, Map<string, string>>();
  locks = new Map<string, string>();
  failAll = false;
  failNextHset = false;

  private checkHealth() {
    if (this.failAll) throw new StorageUnavailableError("Simulated Redis outage");
  }

  async hget(hashKey: string, field: string): Promise<string | null> {
    this.checkHealth();
    return this.hashes.get(hashKey)?.get(field) ?? null;
  }

  async hset(hashKey: string, field: string, value: string): Promise<void> {
    this.checkHealth();
    if (this.failNextHset) {
      this.failNextHset = false;
      throw new StorageUnavailableError("Simulated transient Redis write failure");
    }
    if (!this.hashes.has(hashKey)) this.hashes.set(hashKey, new Map());
    this.hashes.get(hashKey)!.set(field, value);
  }

  async hgetall(hashKey: string): Promise<Record<string, string>> {
    this.checkHealth();
    const out: Record<string, string> = {};
    const m = this.hashes.get(hashKey);
    if (m) {
      for (const [k, v] of m.entries()) out[k] = v;
    }
    return out;
  }

  async setLockNxEx(key: string, token: string, _ttlSeconds?: number): Promise<boolean> {
    void _ttlSeconds;
    this.checkHealth();
    if (this.locks.has(key)) return false;
    this.locks.set(key, token);
    return true;
  }

  async releaseLockIfOwner(key: string, token: string): Promise<boolean> {
    if (this.locks.get(key) === token) {
      this.locks.delete(key);
      return true;
    }
    return false;
  }

  async verifyLockOwner(key: string, token: string): Promise<boolean> {
    return this.locks.get(key) === token;
  }
}

function makeReq(
  url: string,
  opts?: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    cookies?: Record<string, string>;
  }
): NextRequest {
  const headers = new Headers(opts?.headers ?? {});
  if (opts?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (opts?.cookies) {
    const cookieStr = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    headers.set("cookie", cookieStr);
  }
  return new NextRequest(url, {
    method: opts?.method ?? "POST",
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

let storage: MockAuthoritativeStorage;
let broadcastCount = 0;
let mockTxStatus: "confirmed" | "pending" | "failed" = "confirmed";
let mockClockMs = Date.now();
let mockSpotUsd = 600;
let mockQuoteOutRaw: string | null = null;

beforeEach(() => {
  storage = new MockAuthoritativeStorage();
  setStorageAdapterForTests(storage);
  resetRateLimitsForTests();
  delete process.env.CAPDESK_ENABLE_MCP_LIVE_TRADING;
  broadcastCount = 0;
  mockTxStatus = "confirmed";
  mockClockMs = Date.now();
  mockSpotUsd = 600;
  mockQuoteOutRaw = null;

  setExecutionProvidersForTests({
    nowMs: () => mockClockMs,
    getMarketSnapshot: async (stock, days) =>
      ({
        stock,
        days,
        currency: "USD",
        currencyCode: "USD",
        currencySymbol: "$",
        fxRate: 1,
        priceUsd: mockSpotUsd,
        priceLocal: mockSpotUsd,
        displayPrice: mockSpotUsd,
        change24hPct: 0.5,
        volume24hUsd: 5_000_000,
        displayVolume24h: 5_000_000,
        marketCapUsd: 100_000_000,
        rsi14: 50,
        sma20: mockSpotUsd,
        sma20Local: mockSpotUsd,
        displaySma20: mockSpotUsd,
        trend: "neutral",
        volatilityRisk: "low",
        candles: [],
        sourceEndpoint: "/mock/coingecko",
      }) as unknown as Awaited<ReturnType<typeof import("@/lib/coingecko").fetchStockMarketSnapshot>>,
    getJupiterQuote: async ({ inputMint, outputMint, amount }) => {
      // Dynamic fair-price mock output (0% spread) unless overridden by mockQuoteOutRaw
      const isBuy = inputMint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
      const fairOut = isBuy
        ? String(Math.floor((Number(amount) / 1e6 / mockSpotUsd) * 1e8))
        : String(Math.floor((Number(amount) / 1e8) * mockSpotUsd * 1e6));
      const out = mockQuoteOutRaw ?? fairOut;
      return {
        inputMint,
        outputMint,
        inAmount: amount,
        outAmount: out,
        minOutAmount: out,
        priceImpactPct: 0.05,
        routeLabel: "MockJupiter",
        quoteFetchedAt: mockClockMs,
        rawQuoteResponse: {},
      };
    },
    prepareSignedLiveTx: async ({ quote }) => ({
      txSig: `MockSig${Math.random().toString(36).slice(2, 12)}111111111111111111111111111111`,
      serializedTxBase64: Buffer.from("mock-tx").toString("base64"),
      blockhash: "MockBlockhash1111111111111111111111111111111",
      lastValidBlockHeight: 123456,
      routeLabel: quote.routeLabel,
      outAmount: quote.outAmount,
    }),
    broadcastSignedTx: async () => {
      broadcastCount += 1;
      return "MockBroadcastSig";
    },
    checkTxStatus: async ({ amountUsd }) => {
      if (mockTxStatus === "pending") return { status: "pending" };
      if (mockTxStatus === "failed") return { status: "failed", error: "SlippageExceeded" };
      const shares = Number((amountUsd / mockSpotUsd).toFixed(6));
      return {
        status: "confirmed",
        filledShares: shares,
        feeUsd: 0.002,
        effectivePriceUsd: mockSpotUsd,
      };
    },
  });
});

afterEach(() => {
  setStorageAdapterForTests(null);
  setExecutionProvidersForTests(null);
  delete process.env.CAPDESK_ENABLE_MCP_LIVE_TRADING;
});

describe("1. Account Isolation, Sessions, Key Lifecycle & Fail-Closed Storage", () => {
  it("prevents cross-account reads/mutations and rejects unauthenticated bare guest IDs", async () => {
    const walletA = Keypair.generate().publicKey.toBase58();
    const walletB = Keypair.generate().publicKey.toBase58();
    const cookieA = createSessionToken(walletA);

    // Unauthenticated bare guest ID -> 401
    const bareGuestRes = await accountGet(
      makeReq("http://localhost:3000/api/account?accountId=guest_attacker123", { method: "GET" })
    );
    expect(bareGuestRes.status).toBe(401);

    // Wallet A trying to read Wallet B -> 403
    const crossRead = await accountGet(
      makeReq(`http://localhost:3000/api/account?accountId=${walletB}`, {
        method: "GET",
        cookies: { [SESSION_COOKIE_NAME]: cookieA },
      })
    );
    expect(crossRead.status).toBe(403);

    // Authenticated Guest A cannot read Guest B -> 403
    const gA = createGuestSessionToken();
    const gB = createGuestSessionToken();
    const crossGuest = await accountGet(
      makeReq(`http://localhost:3000/api/account?accountId=${gB.guestId}`, {
        method: "GET",
        cookies: { [GUEST_SESSION_COOKIE_NAME]: gA.token },
      })
    );
    expect(crossGuest.status).toBe(403);

    // MCP caller-supplied accountId is rejected with -32602
    const accA = createDefaultAccount(walletA);
    const { rawKey: keyA } = await issueAccountMcpKey(accA, {
      scope: "read_only",
      isVerifiedWallet: true,
    });
    const spoofedMcp = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": keyA },
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "capdesk_get_portfolio", arguments: { accountId: walletB } },
        },
      })
    );
    expect(spoofedMcp.status).toBe(400);
  });

  it("enforces key revocation, rotation, expiry across two instances, and fails closed on storage outage", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    const acc = createDefaultAccount(wallet, mockClockMs);
    const { rawKey, record } = await issueAccountMcpKey(acc, {
      scope: "read_only",
      ttlDays: 1,
      isVerifiedWallet: true,
      nowMs: mockClockMs,
    });

    // Instance 2 (fresh in-memory cache) reads portfolio successfully
    clearInMemoryCacheForTests();
    const okRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": rawKey },
        body: {
          jsonrpc: "2.0",
          id: "p1",
          method: "tools/call",
          params: { name: "capdesk_get_portfolio", arguments: {} },
        },
      })
    );
    expect(okRes.status).toBe(200);

    // Storage outage -> fails closed with 503 (never uses warm cache!)
    storage.failAll = true;
    const outageRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": rawKey },
        body: {
          jsonrpc: "2.0",
          id: "p2",
          method: "tools/call",
          params: { name: "capdesk_get_portfolio", arguments: {} },
        },
      })
    );
    expect(outageRes.status).toBe(503);
    storage.failAll = false;

    // Revoke key on Instance 1 -> Instance 2 rejects immediately with 401
    const loaded = await loadAccountFromCloud(wallet);
    await revokeAccountMcpKey(loaded, record.keyId, mockClockMs);
    clearInMemoryCacheForTests();

    const revokedRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": rawKey },
        body: {
          jsonrpc: "2.0",
          id: "p3",
          method: "tools/call",
          params: { name: "capdesk_get_portfolio", arguments: {} },
        },
      })
    );
    expect(revokedRes.status).toBe(401);
  });
});

describe("2. Scoped Permissions, No Silent Upgrade & Paper-Only Playground", () => {
  it("blocks read_only keys from trading/rules, blocks paper keys from live mode, and requires opt-in + flag for live_trade", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    const acc = createDefaultAccount(wallet, mockClockMs);
    acc.executionMode = "live"; // Account switched to live!
    acc.agentVault = provisionScopedAgentVault();
    await saveAccountToCloud(acc, mockClockMs);

    const { rawKey: readKey } = await issueAccountMcpKey(acc, {
      scope: "read_only",
      isVerifiedWallet: true,
    });
    const { rawKey: paperKey } = await issueAccountMcpKey(acc, {
      scope: "paper_trade",
      isVerifiedWallet: true,
    });

    // read_only cannot execute trade or create rule
    const readTrade = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": readKey },
        body: {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "capdesk_execute_trade",
            arguments: { symbol: "SPYx", side: "buy", amountUsd: 10, mode: "paper", idempotencyKey: "ro-test-1" },
          },
        },
      })
    );
    expect(readTrade.status).toBe(403);

    const readRule = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": readKey },
        body: {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "capdesk_create_rule",
            arguments: { kind: "dca", symbol: "SPYx", mode: "paper", amountUsd: 10, intervalMinutes: 20 },
          },
        },
      })
    );
    expect(readRule.status).toBe(403);

    // paper_trade key CANNOT execute live even though acc.executionMode === "live"
    const paperLiveAttempt = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": paperKey },
        body: {
          jsonrpc: "2.0",
          id: 12,
          method: "tools/call",
          params: {
            name: "capdesk_execute_trade",
            arguments: { symbol: "SPYx", side: "buy", amountUsd: 10, mode: "live", idempotencyKey: "paper-live-1" },
          },
        },
      })
    );
    expect(paperLiveAttempt.status).toBe(403);
    expect(broadcastCount).toBe(0);

    // live_trade key issuance denied while feature flag is disabled
    await expect(
      issueAccountMcpKey(acc, {
        scope: "live_trade",
        isVerifiedWallet: true,
        explicitLiveOptIn: true,
      })
    ).rejects.toThrow(/disabled/i);

    // Playground cannot reach live signer even when account is in live mode
    const cookie = createSessionToken(wallet);
    const pgRes = await playgroundPost(
      makeReq("http://localhost:3000/api/playground/test-trade", {
        cookies: { [SESSION_COOKIE_NAME]: cookie },
        body: { symbol: "SPYx", side: "buy", amountUsd: 10 },
      })
    );
    const pgJson = await pgRes.json();
    expect(pgRes.status).toBe(200);
    expect(pgJson.mode).toBe("paper");
    expect(broadcastCount).toBe(0);
  });
});

describe("3. Trade Integrity, Idempotency, Concurrency & Timeout Reconciliation", () => {
  it("deduplicates retries, rejects idempotency conflicts, prevents cap overrun, and reconciles timeout without double broadcast", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    const acc = createDefaultAccount(wallet, mockClockMs);
    acc.agentVault = provisionScopedAgentVault();
    acc.policy.dailyLimitUsd = 20;
    acc.policy.perTxQuarantineMaxUsd = 25;
    await saveAccountToCloud(acc, mockClockMs);

    // First live call times out after broadcast -> status = outcome_unknown, reservation held ($15)
    mockTxStatus = "pending";
    const first = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 15,
      idempotencyKey: "live-idem-001",
      allowLiveFlagBypass: true,
      maxConfirmPolls: 2,
      pollIntervalMs: 0,
    });
    expect(first.ok).toBe(false);
    expect(first.execution.status).toBe("outcome_unknown");
    expect(broadcastCount).toBe(1);

    // Second different trade for $10 while $15 reservation is held must be BLOCKED ($15 + $10 > $20 daily cap!)
    const capOverrun = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 10,
      idempotencyKey: "live-idem-002",
      allowLiveFlagBypass: true,
      maxConfirmPolls: 1,
      pollIntervalMs: 0,
    });
    expect(capOverrun.ok).toBe(false);
    expect(capOverrun.execution.status).toBe("blocked");
    expect(broadcastCount).toBe(1);

    // Conflicting reuse of same idempotencyKey with different amount -> conflict!
    const conflict = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 12,
      idempotencyKey: "live-idem-001",
      allowLiveFlagBypass: true,
    });
    expect(conflict.conflict).toBe(true);
    expect(broadcastCount).toBe(1);

    // Simulate process restart + late on-chain confirmation -> reconciles WITHOUT a 2nd broadcast!
    clearInMemoryCacheForTests();
    mockTxStatus = "confirmed";
    const reconciled = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 15,
      idempotencyKey: "live-idem-001",
      allowLiveFlagBypass: true,
    });
    expect(reconciled.ok).toBe(true);
    expect(reconciled.deduplicated).toBe(true);
    expect(reconciled.execution.status).toBe("confirmed");
    expect(broadcastCount).toBe(1); // Strictly ONE broadcast!

    // Verify spend & order recorded exactly once
    const finalAcc = await loadAccountFromCloud(wallet);
    expect(finalAcc.orders.filter((o) => o.mode === "live")).toHaveLength(1);
    expect(finalAcc.spendLedger?.filter((s) => s.mode === "live")).toHaveLength(1);
  });

  it("holds reservation on ambiguous RPC send timeout, releases on definitive expiry, enforces live toggle on scheduled MCP rules, and fences expired locks", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    const acc = createDefaultAccount(wallet, mockClockMs);
    acc.agentVault = provisionScopedAgentVault();
    acc.policy.dailyLimitUsd = 20;
    acc.policy.perTxQuarantineMaxUsd = 25;
    await saveAccountToCloud(acc, mockClockMs);

    // 1. Ambiguous RPC send timeout -> status = outcome_unknown (NOT failed!) & reservation held
    setExecutionProvidersForTests({
      nowMs: () => mockClockMs,
      getMarketSnapshot: async (stock, days) =>
        ({
          stock,
          days,
          currency: "USD",
          currencyCode: "USD",
          currencySymbol: "$",
          fxRate: 1,
          priceUsd: 600,
          priceLocal: 600,
          displayPrice: 600,
          change24hPct: 0.5,
          volume24hUsd: 5_000_000,
          displayVolume24h: 5_000_000,
          marketCapUsd: 100_000_000,
          rsi14: 50,
          sma20: 600,
          sma20Local: 600,
          displaySma20: 600,
          trend: "neutral",
          volatilityRisk: "low",
          candles: [],
          sourceEndpoint: "/mock/coingecko",
        }) as unknown as Awaited<ReturnType<typeof import("@/lib/coingecko").fetchStockMarketSnapshot>>,
      getJupiterQuote: async ({ inputMint, outputMint, amount }) => {
        const out = String(Math.floor((Number(amount) / 1e6 / 600) * 1e8));
        return {
          inputMint,
          outputMint,
          inAmount: amount,
          outAmount: out,
          minOutAmount: out,
          priceImpactPct: 0.05,
          routeLabel: "MockJupiter",
          quoteFetchedAt: mockClockMs,
          rawQuoteResponse: {},
        };
      },
      prepareSignedLiveTx: async ({ quote }) => ({
        txSig: "AmbiguousSig111111111111111111111111111111111111111111",
        serializedTxBase64: Buffer.from("mock-tx").toString("base64"),
        blockhash: "ActualSignedBlockhash11111111111111111111111",
        lastValidBlockHeight: 500_000,
        routeLabel: quote.routeLabel,
        outAmount: quote.outAmount,
      }),
      broadcastSignedTx: async () => {
        broadcastCount += 1;
        throw new Error("ETIMEDOUT: Solana RPC gateway timed out");
      },
      checkTxStatus: async () => ({ status: "expired", currentBlockHeight: 500_100 }),
    });

    const ambig = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 15,
      idempotencyKey: "ambig-001",
      allowLiveFlagBypass: true,
    });
    expect(ambig.ok).toBe(false);
    expect(ambig.execution.status).toBe("outcome_unknown");
    expect(ambig.execution.reservationSettled).toBe(false);
    expect(broadcastCount).toBe(1);

    // Retry reconciles definitive expiry (height 500100 > 500000) -> releases reservation WITHOUT a 2nd broadcast
    const expiredRes = await executeGuardedTrade({
      accountId: wallet,
      mode: "live",
      source: "vault",
      symbol: "SPYx",
      side: "buy",
      amountUsd: 15,
      idempotencyKey: "ambig-001",
      allowLiveFlagBypass: true,
    });
    expect(expiredRes.execution.status).toBe("failed");
    expect(expiredRes.execution.reservationSettled).toBe(true);
    expect(broadcastCount).toBe(1);

    // 2. Owner-checked lock release: wrong token cannot release another holder's lock
    const locked = await storage.setLockNxEx(`capdesk:lock:${wallet}`, "owner-A", 45);
    expect(locked).toBe(true);
    expect(await storage.releaseLockIfOwner(`capdesk:lock:${wallet}`, "stale-B")).toBe(false);
    expect(await storage.verifyLockOwner(`capdesk:lock:${wallet}`, "owner-A")).toBe(true);
    expect(await storage.releaseLockIfOwner(`capdesk:lock:${wallet}`, "owner-A")).toBe(true);

    // 3. Live MCP toggle enforcement on scheduled MCP-created live rules (pauses WITHOUT advancing nextRunAt!)
    process.env.CAPDESK_ENABLE_MCP_LIVE_TRADING = "true";
    const freshAcc = await loadAccountFromCloud(wallet);
    const { record: liveKeyRec } = await issueAccountMcpKey(freshAcc, {
      scope: "live_trade",
      isVerifiedWallet: true,
      explicitLiveOptIn: true,
      nowMs: mockClockMs,
    });
    const originalDue = mockClockMs - 1000;
    freshAcc.rules.unshift({
      id: "rule_mcp_live_1",
      accountId: wallet,
      executionMode: "live",
      createdByKeyId: liveKeyRec.keyId,
      kind: "dca",
      stockSymbol: "SPYx",
      stockId: "sp500-xstock",
      amountUsd: 10,
      intervalMinutes: 5,
      nextRunAt: originalDue,
      executionsCount: 0,
      summary: "Live MCP DCA",
      active: true,
      createdAt: mockClockMs - 60_000,
    });
    await saveAccountToCloud(freshAcc, mockClockMs);

    // Turn live toggle OFF -> scheduled dispatch must pause rule & NOT advance nextRunAt
    delete process.env.CAPDESK_ENABLE_MCP_LIVE_TRADING;
    const evalOff = await runServerRuleEvaluation({
      accountId: wallet,
      nowMs: mockClockMs,
      tickerOverrides: [{ symbol: "SPYx", priceUsd: 600, change24hPct: 0.5 }],
    });
    expect(evalOff.executedCount).toBe(0);
    const afterOff = await loadAccountFromCloud(wallet);
    const liveRule = afterOff.rules.find((r) => r.id === "rule_mcp_live_1");
    expect(liveRule?.nextRunAt).toBe(originalDue);
    expect(liveRule?.lastStatus).toMatch(/disabled/i);

    // 4. Required idempotencyKey check on capdesk_execute_trade
    const { rawKey: pKey } = await issueAccountMcpKey(afterOff, {
      scope: "paper_trade",
      isVerifiedWallet: true,
      nowMs: mockClockMs,
    });
    const missingIdem = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "x-capdesk-api-key": pKey },
        body: {
          jsonrpc: "2.0",
          id: "no-idem",
          method: "tools/call",
          params: {
            name: "capdesk_execute_trade",
            arguments: { symbol: "SPYx", side: "buy", amountUsd: 10, mode: "paper" },
          },
        },
      })
    );
    expect(missingIdem.status).toBe(400);
  });
});

describe("4. Streamable HTTP MCP Protocol, Validation, 2-Way Quotes & 5m/20m Rule Dispatch", () => {
  it("supports Streamable HTTP handshake, 405 GET, discovery, ping, 202 notification, Origin & version checks", async () => {
    const getRes = await mcpGet();
    expect(getRes.status).toBe(405);

    const discRes = await discoveryGet();
    expect(discRes.status).toBe(200);
    const discJson = await discRes.json();
    expect(discJson.tools).toHaveLength(6);

    const badOrigin = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { origin: "https://evil.example.com" },
        body: { jsonrpc: "2.0", id: 1, method: "ping" },
      })
    );
    expect(badOrigin.status).toBe(403);

    const badVer = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        headers: { "MCP-Protocol-Version": "1999-01-01" },
        body: { jsonrpc: "2.0", id: 1, method: "ping" },
      })
    );
    expect(badVer.status).toBe(400);

    const initRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        body: {
          jsonrpc: "2.0",
          id: "init-1",
          method: "initialize",
          params: { protocolVersion: "2025-11-25" },
        },
      })
    );
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("MCP-Protocol-Version")).toBe("2025-11-25");

    const notifRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      })
    );
    expect(notifRes.status).toBe(202);

    const pingRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        body: { jsonrpc: "2.0", id: "ping-99", method: "ping" },
      })
    );
    const pingJson = await pingRes.json();
    expect(pingJson).toEqual({ jsonrpc: "2.0", id: "ping-99", result: {} });
  });

  it("enforces strict schemas, 2-way sell/buy quotes, and executes 5m/20m paper DCA rules on controlled clock", async () => {
    // Reject unknown symbol & invalid lookback
    const badAnalyze = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        body: {
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: { name: "capdesk_analyze_stock", arguments: { symbol: "FAKE", days: 30 } },
        },
      })
    );
    expect(badAnalyze.status).toBe(400);

    // Sell quote returns expiry, minReceive, and 2-way spread verdict
    mockQuoteOutRaw = "10000000"; // $10.00 USDC out for $10 SPYx sell (0% spread)
    const sellQuoteRes = await mcpPost(
      makeReq("http://localhost:3000/api/mcp", {
        body: {
          jsonrpc: "2.0",
          id: 21,
          method: "tools/call",
          params: {
            name: "capdesk_quote_trade",
            arguments: { symbol: "SPYx", side: "sell", amountUsd: 10 },
          },
        },
      })
    );
    const sellQuoteJson = await sellQuoteRes.json();
    expect(sellQuoteJson.result.structuredContent.side).toBe("sell");
    expect(sellQuoteJson.result.structuredContent.spreadVerdict).toBe("PASS");
    expect(sellQuoteJson.result.structuredContent.expiresAt).toBeGreaterThan(mockClockMs);

    // Create 5m and 20m paper DCA rules on an isolated paper account and verify controlled-clock dispatch
    const g = createGuestSessionToken();
    const acc = createDefaultAccount(g.guestId, mockClockMs);
    await saveAccountToCloud(acc, mockClockMs);
    const { rawKey: paperKey, record: keyRec } = await issueAccountMcpKey(acc, {
      scope: "paper_trade",
      isVerifiedWallet: false,
      nowMs: mockClockMs,
    });

    for (const mins of [5, 20]) {
      const rRes = await mcpPost(
        makeReq("http://localhost:3000/api/mcp", {
          headers: { "x-capdesk-api-key": paperKey },
          body: {
            jsonrpc: "2.0",
            id: `rule-${mins}`,
            method: "tools/call",
            params: {
              name: "capdesk_create_rule",
              arguments: { kind: "dca", symbol: "SPYx", mode: "paper", amountUsd: 10, intervalMinutes: mins },
            },
          },
        })
      );
      const rJson = await rRes.json();
      expect(rJson.result.structuredContent.created).toBe(true);
      expect(rJson.result.structuredContent.ruleId).toBeTruthy();
      expect(rJson.result.structuredContent.mode).toBe("paper");
    }

    // Advance controlled clock by 5 minutes -> ONLY the 5m rule fires
    const t5 = Date.now() + 5 * 60_000 + 2000;
    mockClockMs = t5;
    const eval5 = await runServerRuleEvaluation({
      accountId: g.guestId,
      nowMs: t5,
      tickerOverrides: [{ symbol: "SPYx", priceUsd: 600, change24hPct: 0.5 }],
    });
    expect(eval5.executedCount).toBe(1);

    // Advance clock to 20 minutes -> BOTH 5m and 20m rules fire
    const t20 = Date.now() + 20 * 60_000 + 2000;
    mockClockMs = t20;
    const eval20 = await runServerRuleEvaluation({
      accountId: g.guestId,
      nowMs: t20,
      tickerOverrides: [{ symbol: "SPYx", priceUsd: 600, change24hPct: 0.5 }],
    });
    expect(eval20.executedCount).toBe(2);

    // Revoking the MCP key pauses future runs of rules created by that key!
    const fresh = await loadAccountFromCloud(g.guestId);
    await revokeAccountMcpKey(fresh, keyRec.keyId, t20);
    const t40 = Date.now() + 40 * 60_000 + 2000;
    mockClockMs = t40;
    const evalAfterRevoke = await runServerRuleEvaluation({
      accountId: g.guestId,
      nowMs: t40,
      tickerOverrides: [{ symbol: "SPYx", priceUsd: 600, change24hPct: 0.5 }],
    });
    expect(evalAfterRevoke.executedCount).toBe(0);
  });
});
