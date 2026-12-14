import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { fetchAllStockTickers, fetchStockMarketSnapshot } from "@/lib/coingecko";
import { executeGuardedTrade, quoteGuardedTrade } from "@/lib/execution-service";
import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  MCP_TOOLS,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from "@/lib/mcp-schema";
import { checkSlidingWindowRateLimit } from "@/lib/rate-limit";
import { findStock } from "@/lib/stocks";
import {
  appendLog,
  computeRollingSpend,
  isMcpLiveTradingEnabled,
  lookupMcpCredentialAuthoritative,
  saveAccountToCloud,
  StorageUnavailableError,
  toPublicAccount,
  type McpKeyRecord,
} from "@/lib/store";
import { isRealSolanaWallet, redactSecrets } from "@/lib/wallet-auth";

const ALLOWED_LOOKBACKS = new Set([1, 7, 30, 90]);
const ALLOWED_RULE_KINDS = new Set(["dca", "dip_buy", "take_profit"]);
const ALLOWED_SIDES = new Set(["buy", "sell"]);
const ALLOWED_MODES = new Set(["paper", "live"]);

function validateOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // Non-browser MCP clients (SDK / CLI / Claude Desktop) omit Origin
  try {
    const originUrl = new URL(origin);
    const reqHost = (req.headers.get("host") || "").toLowerCase();
    if (originUrl.host.toLowerCase() === reqHost) return true;
    if (originUrl.hostname === "localhost" || originUrl.hostname === "127.0.0.1") return true;
    const allowlist = (process.env.CAPDESK_ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allowlist.includes(origin.toLowerCase())) return true;
    return false;
  } catch {
    return false;
  }
}

function negotiateProtocolVersion(headerVal: string | null, clientParamVersion?: string): {
  ok: boolean;
  version: string;
} {
  const requested = (headerVal || clientParamVersion || "").trim();
  if (!requested) {
    return { ok: true, version: DEFAULT_MCP_PROTOCOL_VERSION };
  }
  if ((SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return { ok: true, version: requested };
  }
  if (headerVal) {
    return { ok: false, version: DEFAULT_MCP_PROTOCOL_VERSION };
  }
  // During initialize, negotiate down to our latest supported version if client asks for newer
  return { ok: true, version: DEFAULT_MCP_PROTOCOL_VERSION };
}

function mcpHeaders(protocolVersion: string): Record<string, string> {
  return {
    "MCP-Protocol-Version": protocolVersion,
    "Cache-Control": "no-store",
  };
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  status: number,
  protocolVersion: string,
  data?: Record<string, unknown>
) {
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message: redactSecrets(message),
        ...(data ? { data } : {}),
      },
    },
    { status, headers: mcpHeaders(protocolVersion) }
  );
}

function jsonRpcToolResult(
  id: string | number | null,
  payload: Record<string, unknown>,
  protocolVersion: string,
  isError = false
) {
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id,
      result: {
        isError,
        structuredContent: payload,
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      },
    },
    { status: 200, headers: mcpHeaders(protocolVersion) }
  );
}

function canKeyMutateMode(key: McpKeyRecord, mode: "paper" | "live", accountId: string): {
  ok: boolean;
  reason?: string;
} {
  if (key.scope === "read_only") {
    return {
      ok: false,
      reason: "Permission denied: read_only MCP keys cannot execute trades or create rules.",
    };
  }
  if (mode === "paper") {
    if (key.scope === "paper_trade" || key.scope === "live_trade") {
      return { ok: true };
    }
    return { ok: false, reason: "Permission denied for paper execution." };
  }
  // mode === "live"
  if (key.scope !== "live_trade") {
    return {
      ok: false,
      reason: `Permission denied: ${key.scope} keys cannot execute live trades or create live rules.`,
    };
  }
  if (!isMcpLiveTradingEnabled()) {
    return {
      ok: false,
      reason: "Live MCP trading is disabled by server policy (CAPDESK_ENABLE_MCP_LIVE_TRADING != true).",
    };
  }
  if (!isRealSolanaWallet(accountId)) {
    return {
      ok: false,
      reason: "Live mode requires a verified Solana wallet account; guest accounts are paper-only.",
    };
  }
  return { ok: true };
}

/**
 * Streamable HTTP transport: GET returns 405 Method Not Allowed (discovery JSON lives at /api/mcp/discovery).
 */
export async function GET() {
  return NextResponse.json(
    {
      error: "METHOD_NOT_ALLOWED",
      message: "Use POST /api/mcp for MCP Streamable HTTP JSON-RPC 2.0. Discovery metadata is at GET /api/mcp/discovery.",
    },
    {
      status: 405,
      headers: { Allow: "POST, OPTIONS", "Cache-Control": "no-store" },
    }
  );
}

export async function OPTIONS(req: NextRequest) {
  if (!validateOrigin(req)) {
    return new NextResponse(null, { status: 403 });
  }
  return new NextResponse(null, {
    status: 204,
    headers: {
      Allow: "POST, OPTIONS",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-capdesk-api-key, MCP-Protocol-Version",
    },
  });
}

export async function POST(req: NextRequest) {
  if (!validateOrigin(req)) {
    return NextResponse.json(
      { error: "FORBIDDEN_ORIGIN", message: "Origin header is not allowed." },
      { status: 403 }
    );
  }

  const headerProto = req.headers.get("mcp-protocol-version");
  const headerCheck = negotiateProtocolVersion(headerProto);
  if (!headerCheck.ok) {
    return NextResponse.json(
      {
        error: "UNSUPPORTED_PROTOCOL_VERSION",
        message: `Unsupported MCP-Protocol-Version "${headerProto}". Supported: ${SUPPORTED_MCP_PROTOCOL_VERSIONS.join(", ")}`,
      },
      { status: 400 }
    );
  }

  let rpc: {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: {
      protocolVersion?: string;
      name?: string;
      arguments?: Record<string, unknown>;
    };
  };
  try {
    rpc = await req.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON body.", 400, headerCheck.version);
  }

  if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    return jsonRpcError(
      rpc.id ?? null,
      -32600,
      "Invalid Request: jsonrpc='2.0' and string method are required.",
      400,
      headerCheck.version
    );
  }

  const id = rpc.id !== undefined ? rpc.id : null;
  const protoVersion = negotiateProtocolVersion(headerProto, rpc.params?.protocolVersion).version;

  // Notifications (e.g., notifications/initialized) return empty 202 Accepted
  if (rpc.method === "notifications/initialized" || (rpc.method.startsWith("notifications/") && rpc.id === undefined)) {
    return new NextResponse(null, { status: 202, headers: mcpHeaders(protoVersion) });
  }

  if (rpc.method === "ping") {
    return NextResponse.json(
      { jsonrpc: "2.0", id, result: {} },
      { status: 200, headers: mcpHeaders(protoVersion) }
    );
  }

  if (rpc.method === "initialize") {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: protoVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "capdesk-mcp", version: "2.1.0" },
        },
      },
      { status: 200, headers: mcpHeaders(protoVersion) }
    );
  }

  if (rpc.method === "tools/list") {
    return NextResponse.json(
      { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } },
      { status: 200, headers: mcpHeaders(protoVersion) }
    );
  }

  if (rpc.method !== "tools/call") {
    return jsonRpcError(id, -32601, `Method not found: ${rpc.method}`, 404, protoVersion);
  }

  const toolName = String(rpc.params?.name ?? "");
  const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
  const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

  // Reject caller-supplied accountId selectors to enforce strict credential-scoped isolation
  if (args.accountId !== undefined) {
    return jsonRpcError(
      id,
      -32602,
      "Invalid params: accountId cannot be supplied by caller; accounts are resolved strictly from x-capdesk-api-key.",
      400,
      protoVersion
    );
  }

  try {
    // --- PUBLIC TOOLS (zero private storage access, rate-limited) ---
    if (toolName === "capdesk_list_stocks") {
      const rl = checkSlidingWindowRateLimit({ key: `mcp:pub:${clientIp}`, limit: 60, windowMs: 60_000 });
      if (!rl.allowed) {
        return jsonRpcError(id, -32005, `Rate limit exceeded. Retry in ${rl.retryAfterSeconds}s.`, 429, protoVersion);
      }
      const tickers = await fetchAllStockTickers();
      return jsonRpcToolResult(
        id,
        {
          fetchedAt: new Date().toISOString(),
          count: tickers.length,
          stocks: tickers.map((t) => ({
            symbol: t.stock.symbol,
            company: t.stock.company,
            sector: t.stock.sector,
            mint: t.stock.mint,
            priceUsd: t.priceUsd,
            change24hPct: t.change24hPct,
            volume24hUsd: t.volume24hUsd,
          })),
        },
        protoVersion
      );
    }

    if (toolName === "capdesk_analyze_stock") {
      const rl = checkSlidingWindowRateLimit({ key: `mcp:pub:${clientIp}`, limit: 60, windowMs: 60_000 });
      if (!rl.allowed) {
        return jsonRpcError(id, -32005, `Rate limit exceeded. Retry in ${rl.retryAfterSeconds}s.`, 429, protoVersion);
      }
      const symbolRaw = typeof args.symbol === "string" ? args.symbol.trim() : "";
      const stock = findStock(symbolRaw);
      if (!stock) {
        return jsonRpcError(id, -32602, `Invalid params: unknown xStock symbol "${symbolRaw}".`, 400, protoVersion);
      }
      const daysVal = args.days === undefined ? 30 : Number(args.days);
      if (!Number.isInteger(daysVal) || !ALLOWED_LOOKBACKS.has(daysVal)) {
        return jsonRpcError(id, -32602, "Invalid params: days must be one of 1, 7, 30, or 90.", 400, protoVersion);
      }
      const snap = await fetchStockMarketSnapshot(stock, daysVal as 1 | 7 | 30 | 90);
      return jsonRpcToolResult(
        id,
        {
          symbol: snap.stock.symbol,
          company: snap.stock.company,
          mint: snap.stock.mint,
          days: daysVal,
          priceUsd: snap.priceUsd,
          change24hPct: snap.change24hPct,
          rsi14: snap.rsi14,
          sma20: snap.sma20,
          trend: snap.trend,
          volatilityRisk: snap.volatilityRisk,
          sourceEndpoint: snap.sourceEndpoint,
          fetchedAt: new Date().toISOString(),
        },
        protoVersion
      );
    }

    if (toolName === "capdesk_quote_trade") {
      const rl = checkSlidingWindowRateLimit({ key: `mcp:pub:${clientIp}`, limit: 60, windowMs: 60_000 });
      if (!rl.allowed) {
        return jsonRpcError(id, -32005, `Rate limit exceeded. Retry in ${rl.retryAfterSeconds}s.`, 429, protoVersion);
      }
      const symbolRaw = typeof args.symbol === "string" ? args.symbol.trim() : "";
      if (!findStock(symbolRaw)) {
        return jsonRpcError(id, -32602, `Invalid params: unknown xStock symbol "${symbolRaw}".`, 400, protoVersion);
      }
      const sideRaw = args.side === undefined ? "buy" : String(args.side);
      if (!ALLOWED_SIDES.has(sideRaw)) {
        return jsonRpcError(id, -32602, 'Invalid params: side must be "buy" or "sell".', 400, protoVersion);
      }
      const amountUsd = Number(args.amountUsd);
      if (!Number.isFinite(amountUsd) || amountUsd < 1) {
        return jsonRpcError(id, -32602, "Invalid params: amountUsd must be a finite number >= 1.", 400, protoVersion);
      }
      const modeRaw = args.mode === undefined ? undefined : String(args.mode);
      if (modeRaw !== undefined && !ALLOWED_MODES.has(modeRaw)) {
        return jsonRpcError(id, -32602, 'Invalid params: mode must be "paper" or "live".', 400, protoVersion);
      }

      // Optional authentication for policy-aware guardrail preview
      const rawKey = (req.headers.get("x-capdesk-api-key") ?? "").trim();
      let authedAccount;
      if (rawKey) {
        const lookup = await lookupMcpCredentialAuthoritative(rawKey);
        if (!lookup.ok) {
          return jsonRpcError(id, -32001, lookup.message, 401, protoVersion, { code: lookup.code });
        }
        authedAccount = lookup.account;
      }

      const quote = await quoteGuardedTrade({
        symbol: symbolRaw,
        side: sideRaw as "buy" | "sell",
        amountUsd,
        slippageBps: args.slippageBps !== undefined ? Number(args.slippageBps) : 100,
        account: authedAccount,
        mode: modeRaw as "paper" | "live" | undefined,
      });

      return jsonRpcToolResult(id, quote as unknown as Record<string, unknown>, protoVersion);
    }

    // --- PRIVATE TOOLS (strict direct token-hash lookup in authoritative storage) ---
    const rawKey = (req.headers.get("x-capdesk-api-key") ?? "").trim();
    const auth = await lookupMcpCredentialAuthoritative(rawKey);
    if (!auth.ok) {
      return jsonRpcError(id, -32001, auth.message, 401, protoVersion, { code: auth.code });
    }
    const { key: keyRec, account: acc } = auth;

    if (toolName === "capdesk_get_portfolio") {
      const pub = toPublicAccount(acc);
      return jsonRpcToolResult(
        id,
        {
          accountId: pub.accountId,
          keyScope: keyRec.scope,
          activeMode: pub.executionMode,
          policy: pub.policy,
          paperPortfolio: {
            cashUsd: pub.paperCashUsd,
            holdings: pub.holdings,
            rollingSpend: pub.paperSpend,
          },
          livePortfolio: {
            vaultPublicKey: pub.agentVault?.publicKey ?? null,
            reconciledHoldings: pub.liveHoldings ?? {},
            rollingSpend: pub.liveSpend,
            mcpLiveTradingEnabled: pub.mcpLiveTradingEnabled,
          },
          rules: pub.rules.map((r) => ({
            ruleId: r.id,
            kind: r.kind,
            mode: r.executionMode,
            symbol: r.stockSymbol,
            amountUsd: r.amountUsd,
            active: r.active,
            nextRunAt: r.nextRunAt ?? null,
            lastStatus: r.lastStatus ?? null,
          })),
        },
        protoVersion
      );
    }

    if (toolName === "capdesk_execute_trade") {
      const symbolRaw = typeof args.symbol === "string" ? args.symbol.trim() : "";
      if (!findStock(symbolRaw)) {
        return jsonRpcError(id, -32602, `Invalid params: unknown xStock symbol "${symbolRaw}".`, 400, protoVersion);
      }
      const sideRaw = String(args.side ?? "");
      if (!ALLOWED_SIDES.has(sideRaw)) {
        return jsonRpcError(id, -32602, 'Invalid params: side must be "buy" or "sell".', 400, protoVersion);
      }
      const modeRaw = String(args.mode ?? "");
      if (!ALLOWED_MODES.has(modeRaw)) {
        return jsonRpcError(id, -32602, 'Invalid params: explicit mode ("paper" or "live") is required.', 400, protoVersion);
      }
      const amountUsd = Number(args.amountUsd);
      if (!Number.isFinite(amountUsd) || amountUsd < 1) {
        return jsonRpcError(id, -32602, "Invalid params: amountUsd must be a finite number >= 1.", 400, protoVersion);
      }

      const perm = canKeyMutateMode(keyRec, modeRaw as "paper" | "live", acc.accountId);
      if (!perm.ok) {
        return jsonRpcError(id, -32003, perm.reason!, 403, protoVersion, { scope: keyRec.scope, mode: modeRaw });
      }

      const idempotencyKey =
        typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim() : "";
      if (idempotencyKey.length < 4 || idempotencyKey.length > 128) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: a stable caller-supplied idempotencyKey (4-128 chars) is required for capdesk_execute_trade.",
          400,
          protoVersion
        );
      }

      const outcome = await executeGuardedTrade({
        accountId: acc.accountId,
        mode: modeRaw as "paper" | "live",
        source: "mcp",
        symbol: symbolRaw,
        side: sideRaw as "buy" | "sell",
        amountUsd,
        idempotencyKey,
      });

      if (outcome.conflict) {
        return jsonRpcError(id, -32602, outcome.message, 409, protoVersion, {
          executionId: outcome.execution.executionId,
          retryGuidance: outcome.retryGuidance,
        });
      }

      return jsonRpcToolResult(
        id,
        {
          ok: outcome.ok,
          deduplicated: Boolean(outcome.deduplicated),
          executionId: outcome.execution.executionId,
          idempotencyKey: outcome.execution.idempotencyKey,
          status: outcome.execution.status,
          mode: outcome.execution.mode,
          symbol: outcome.execution.symbol,
          side: outcome.execution.side,
          amountUsd: outcome.execution.amountUsd,
          filledShares: outcome.execution.filledShares ?? null,
          effectivePriceUsd: outcome.execution.effectivePriceUsd ?? null,
          feeUsd: outcome.execution.feeUsd ?? null,
          accountingPending: Boolean(outcome.execution.accountingPending),
          txSig: outcome.execution.txSig ?? null,
          approvalId: outcome.execution.approvalId ?? null,
          guardrail: outcome.guardrail ?? null,
          retryGuidance: outcome.retryGuidance ?? null,
          message: outcome.message,
        },
        protoVersion,
        !outcome.ok
      );
    }

    if (toolName === "capdesk_create_rule") {
      const kindRaw = String(args.kind ?? "");
      if (!ALLOWED_RULE_KINDS.has(kindRaw)) {
        return jsonRpcError(
          id,
          -32602,
          'Invalid params: kind must be "dca", "dip_buy", or "take_profit".',
          400,
          protoVersion
        );
      }
      const symbolRaw = typeof args.symbol === "string" ? args.symbol.trim() : "";
      const stock = findStock(symbolRaw);
      if (!stock) {
        return jsonRpcError(id, -32602, `Invalid params: unknown xStock symbol "${symbolRaw}".`, 400, protoVersion);
      }
      const modeRaw = String(args.mode ?? "");
      if (!ALLOWED_MODES.has(modeRaw)) {
        return jsonRpcError(id, -32602, 'Invalid params: explicit mode ("paper" or "live") is required.', 400, protoVersion);
      }
      const amountUsd = Number(args.amountUsd);
      if (!Number.isFinite(amountUsd) || amountUsd < 1) {
        return jsonRpcError(id, -32602, "Invalid params: amountUsd must be a finite number >= 1.", 400, protoVersion);
      }

      const perm = canKeyMutateMode(keyRec, modeRaw as "paper" | "live", acc.accountId);
      if (!perm.ok) {
        return jsonRpcError(id, -32003, perm.reason!, 403, protoVersion, { scope: keyRec.scope, mode: modeRaw });
      }

      const intervalMinutes = args.intervalMinutes !== undefined ? Number(args.intervalMinutes) : undefined;
      const triggerPriceUsd = args.triggerPriceUsd !== undefined ? Number(args.triggerPriceUsd) : undefined;
      const targetPct = args.targetPct !== undefined ? Number(args.targetPct) : undefined;

      if (kindRaw === "dca") {
        if (!Number.isInteger(intervalMinutes) || (intervalMinutes ?? 0) < 1 || (intervalMinutes ?? 0) > 43200) {
          return jsonRpcError(
            id,
            -32602,
            "Invalid params: intervalMinutes must be an integer between 1 and 43200 for dca rules.",
            400,
            protoVersion
          );
        }
      } else if (kindRaw === "dip_buy") {
        if (!Number.isFinite(triggerPriceUsd) || (triggerPriceUsd ?? 0) <= 0) {
          return jsonRpcError(
            id,
            -32602,
            "Invalid params: triggerPriceUsd must be a finite positive number for dip_buy rules.",
            400,
            protoVersion
          );
        }
      } else if (kindRaw === "take_profit") {
        if (!Number.isFinite(targetPct) || (targetPct ?? 0) <= 0) {
          return jsonRpcError(
            id,
            -32602,
            "Invalid params: targetPct must be a finite positive number for take_profit rules.",
            400,
            protoVersion
          );
        }
      }

      const nowMs = Date.now();
      const ruleId = `rule_${crypto.randomBytes(6).toString("hex")}`;
      const cadenceLabel =
        kindRaw === "dca" && intervalMinutes
          ? intervalMinutes < 60
            ? `every ${intervalMinutes}m`
            : intervalMinutes < 1440
            ? `every ${Math.round(intervalMinutes / 60)}h`
            : intervalMinutes === 1440
            ? "daily"
            : "weekly"
          : undefined;
      const nextRunAt = kindRaw === "dca" && intervalMinutes ? nowMs + intervalMinutes * 60_000 : undefined;
      const summary =
        kindRaw === "dca"
          ? `DCA $${amountUsd} into ${stock.symbol} (${cadenceLabel}, ${modeRaw})`
          : kindRaw === "dip_buy"
          ? `Buy $${amountUsd} ${stock.symbol} below $${triggerPriceUsd!.toFixed(2)} (${modeRaw})`
          : `Take profit on ${stock.symbol} at +${targetPct}% (${modeRaw})`;

      acc.rules.unshift({
        id: ruleId,
        accountId: acc.accountId,
        executionMode: modeRaw as "paper" | "live",
        createdByKeyId: keyRec.keyId,
        kind: kindRaw as "dca" | "dip_buy" | "take_profit",
        stockSymbol: stock.symbol,
        stockId: stock.id,
        amountUsd,
        intervalMinutes,
        cadenceLabel,
        triggerPriceUsd,
        targetPct,
        nextRunAt,
        executionsCount: 0,
        lastStatus: `Active (${modeRaw}) — bound to key ${keyRec.keyId}`,
        summary,
        active: true,
        createdAt: nowMs,
      });

      appendLog(acc, { source: "mcp", level: "info", message: `MCP created ${modeRaw} rule ${ruleId}: ${summary}` }, nowMs);
      await saveAccountToCloud(acc, nowMs);

      return jsonRpcToolResult(
        id,
        {
          created: true,
          ruleId,
          mode: modeRaw,
          status: "active",
          nextRunAt: nextRunAt ?? null,
          summary,
          rollingSpend: computeRollingSpend(acc, modeRaw as "paper" | "live", nowMs),
        },
        protoVersion
      );
    }

    return jsonRpcError(id, -32601, `Unknown tool: ${toolName}`, 404, protoVersion);
  } catch (err) {
    if (err instanceof StorageUnavailableError) {
      return jsonRpcError(
        id,
        -32004,
        "Authoritative storage is temporarily unavailable; request rejected (fail-closed).",
        503,
        protoVersion,
        { retryGuidance: "Retry once storage recovers using the same idempotencyKey." }
      );
    }
    const safeMsg = redactSecrets(err instanceof Error ? err.message : "Internal MCP provider error.");
    return jsonRpcError(id, -32000, safeMsg, 500, protoVersion, {
      retryGuidance: "Verify input parameters and retry with the same idempotencyKey if a trade was attempted.",
    });
  }
}
