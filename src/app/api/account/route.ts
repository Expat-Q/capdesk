import { NextRequest, NextResponse } from "next/server";
import {
  appendLog,
  applyPaperOrderOnAccount,
  createDefaultAccount,
  loadAccountFromCloud,
  saveAccountToCloud,
  toPublicAccount,
  type StoredRule,
} from "@/lib/store";
import { ensureBackgroundWorkerStarted, runServerRuleEvaluation } from "@/lib/background-worker";
import {
  DEFAULT_GUARDRAIL_POLICY,
  evaluateTradeGuardrails,
  type GuardrailPolicy,
} from "@/lib/guardrails";

export async function GET(req: NextRequest) {
  ensureBackgroundWorkerStarted();
  const accountId = req.nextUrl.searchParams.get("accountId") || "paper-demo";
  const acc = await loadAccountFromCloud(accountId);
  return NextResponse.json({ account: toPublicAccount(acc) });
}

export async function POST(req: NextRequest) {
  ensureBackgroundWorkerStarted();
  try {
    const body = (await req.json()) as {
      accountId?: string;
      action?: string;
      payload?: Record<string, unknown>;
    };
    const accountId = body.accountId || "paper-demo";
    const acc = await loadAccountFromCloud(accountId);
    const p = body.payload ?? {};

    if (body.action === "SET_MODE") {
      const isRealWallet =
        accountId !== "paper-demo" &&
        !accountId.startsWith("guest_") &&
        /^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(accountId);
      if (p.mode === "live" && !isRealWallet) {
        return NextResponse.json(
          {
            error: "WALLET_REQUIRED",
            message: "Connect your Solana wallet first to enable Live Solana mode.",
            account: toPublicAccount(acc),
          },
          { status: 401 }
        );
      }
      acc.executionMode = p.mode === "live" ? "live" : "paper";
      appendLog(acc, {
        source: "manual",
        level: "info",
        message: `Switched execution mode to ${acc.executionMode === "live" ? "Live Solana (Scoped Agent Vault)" : "Paper Sandbox ($10k)"}.`,
      });
      await saveAccountToCloud(acc);
      return NextResponse.json({ account: toPublicAccount(acc) });
    }

    if (body.action === "UPDATE_POLICY") {
      const next = p.policy as Partial<GuardrailPolicy> | undefined;
      if (next) {
        acc.policy = {
          dailyLimitUsd: Math.max(1, Number(next.dailyLimitUsd ?? acc.policy.dailyLimitUsd)),
          weeklyLimitUsd: Math.max(1, Number(next.weeklyLimitUsd ?? acc.policy.weeklyLimitUsd)),
          perTxQuarantineMaxUsd: Math.max(
            1,
            Number(next.perTxQuarantineMaxUsd ?? acc.policy.perTxQuarantineMaxUsd)
          ),
          maxVolatility24hPct: Math.max(
            1,
            Number(next.maxVolatility24hPct ?? acc.policy.maxVolatility24hPct)
          ),
          isFrozen: typeof next.isFrozen === "boolean" ? next.isFrozen : acc.policy.isFrozen,
        };
        appendLog(acc, {
          source: "manual",
          level: acc.policy.isFrozen ? "warn" : "info",
          message: acc.policy.isFrozen
            ? "Emergency Freeze activated — all autonomous execution halted."
            : `Guardrail caps saved: $${acc.policy.perTxQuarantineMaxUsd}/tx · $${acc.policy.dailyLimitUsd}/day · $${acc.policy.weeklyLimitUsd}/wk · ±${acc.policy.maxVolatility24hPct}% vol.`,
        });
        await saveAccountToCloud(acc);
      }
      return NextResponse.json({ account: toPublicAccount(acc) });
    }

    if (body.action === "EXECUTE_PAPER_ORDER") {
      const side = p.side === "sell" ? "sell" : "buy";
      const amountUsd = Number(p.amountUsd ?? 0);

      // Strict server-side hard guardrail check on ALL buys (Freeze + Daily/Weekly Cap)
      if (side === "buy") {
        const guard = evaluateTradeGuardrails({
          amountUsd,
          policy: acc.policy,
          spend: acc.spend,
        });
        if (guard.status === "BLOCKED_FROZEN" || guard.status === "BLOCKED_CAP_EXCEEDED") {
          const msg = `Blocked by Guardrails: ${guard.reasons.join(" ")}`;
          appendLog(acc, {
            source: p.source === "copilot" ? "copilot" : "manual",
            level: "warn",
            message: msg,
          });
          await saveAccountToCloud(acc);
          return NextResponse.json({
            ok: false,
            blocked: true,
            guardrail: guard,
            message: msg,
            account: toPublicAccount(acc),
          });
        }
      }

      const res = applyPaperOrderOnAccount(acc, {
        side,
        symbol: String(p.symbol ?? ""),
        amountUsd,
        priceUsd: Number(p.priceUsd ?? 0),
        source: (p.source as "copilot" | "manual" | "rule_engine" | "mcp") ?? "manual",
      });
      appendLog(acc, {
        source: p.source === "copilot" ? "copilot" : "manual",
        level: res.ok ? "success" : "warn",
        message: res.message,
      });
      await saveAccountToCloud(acc);
      return NextResponse.json({ ok: res.ok, message: res.message, account: toPublicAccount(acc) });
    }

    if (body.action === "RECORD_LIVE_ORDER") {
      const side = p.side === "sell" ? "sell" : "buy";
      const amountUsd = Number(p.amountUsd ?? 0);
      if (side === "buy") {
        acc.spend.dailySpentUsd = Number((acc.spend.dailySpentUsd + amountUsd).toFixed(2));
        acc.spend.weeklySpentUsd = Number((acc.spend.weeklySpentUsd + amountUsd).toFixed(2));
      }
      acc.orders.unshift({
        id: `live_${Date.now()}`,
        mode: "live",
        side,
        symbol: String(p.symbol ?? ""),
        amountUsd,
        shares: Number(p.shares ?? 0),
        priceUsd: Number(p.priceUsd ?? 0),
        txSig: String(p.txSig ?? ""),
        source: (p.source as "copilot" | "manual" | "rule_engine" | "mcp") ?? "copilot",
        timestamp: Date.now(),
      });
      appendLog(acc, {
        source: "vault",
        level: "success",
        message: `Live Solana ${side.toUpperCase()} confirmed: $${amountUsd.toFixed(2)} ${String(p.symbol ?? "")}.`,
      });
      await saveAccountToCloud(acc);
      return NextResponse.json({ account: toPublicAccount(acc) });
    }

    if (body.action === "ADD_RULE") {
      const intervalMinutes = Number(p.intervalMinutes ?? 10080);
      const executeImmediately = Boolean(p.executeImmediately);
      const rule: StoredRule = {
        id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: (p.kind as StoredRule["kind"]) ?? "dca",
        stockSymbol: String(p.stockSymbol ?? "SPYx"),
        stockId: String(p.stockId ?? "sp500-xstock"),
        amountUsd: Number(p.amountUsd ?? 25),
        intervalMinutes,
        cadenceLabel: String(p.cadenceLabel ?? (intervalMinutes < 60 ? `every ${intervalMinutes}m` : intervalMinutes < 1440 ? `every ${Math.round(intervalMinutes / 60)}h` : intervalMinutes === 1440 ? "daily" : "weekly")),
        triggerPriceUsd: p.triggerPriceUsd ? Number(p.triggerPriceUsd) : undefined,
        targetPct: p.targetPct ? Number(p.targetPct) : undefined,
        nextRunAt:
          p.kind === "dca"
            ? executeImmediately
              ? Date.now() - 1000
              : Date.now() + intervalMinutes * 60_000
            : undefined,
        executionsCount: 0,
        lastStatus: "Active — monitored 24/7 by server worker",
        summary: String(p.summary ?? "Automated Stock Rule"),
        active: true,
        createdAt: Date.now(),
      };

      acc.rules.unshift(rule);
      appendLog(acc, {
        source: "manual",
        level: "info",
        message: `Created rule: ${rule.summary} (24/7 server monitor enabled).`,
      });
      await saveAccountToCloud(acc);

      // If user requested immediate first execution (or dip-buy is already in range), evaluate right away!
      if (executeImmediately || rule.kind === "dip_buy" || rule.kind === "take_profit") {
        await runServerRuleEvaluation({ accountId: acc.accountId, forceDueDca: false });
      }

      const fresh = await loadAccountFromCloud(acc.accountId);
      return NextResponse.json({ account: toPublicAccount(fresh) });
    }

    if (body.action === "REMOVE_RULE") {
      const id = String(p.id ?? "");
      acc.rules = acc.rules.filter((r) => r.id !== id);
      acc.pendingTriggers = acc.pendingTriggers.filter((t) => t.ruleId !== id);
      await saveAccountToCloud(acc);
      return NextResponse.json({ account: toPublicAccount(acc) });
    }

    if (body.action === "APPROVE_TRIGGER") {
      const triggerId = String(p.triggerId ?? "");
      const trg = acc.pendingTriggers.find((t) => t.id === triggerId);
      if (!trg) {
        return NextResponse.json({ error: "NOT_FOUND", message: "Trigger not found." }, { status: 404 });
      }

      if (trg.side === "buy") {
        const guard = evaluateTradeGuardrails({
          amountUsd: trg.amountUsd,
          policy: acc.policy,
          spend: acc.spend,
        });
        if (guard.status === "BLOCKED_FROZEN" || guard.status === "BLOCKED_CAP_EXCEEDED") {
          const msg = `Cannot approve — Hard Guardrail Block: ${guard.reasons.join(" ")}`;
          appendLog(acc, { source: "manual", level: "warn", message: msg });
          await saveAccountToCloud(acc);
          return NextResponse.json({ ok: false, blocked: true, message: msg, account: toPublicAccount(acc) });
        }
      }

      const res = applyPaperOrderOnAccount(acc, {
        side: trg.side,
        symbol: trg.stockSymbol,
        amountUsd: trg.amountUsd,
        priceUsd: trg.livePriceUsd,
        source: "rule_engine",
      });

      if (res.ok) {
        acc.pendingTriggers = acc.pendingTriggers.filter((t) => t.id !== triggerId);
        const rule = acc.rules.find((r) => r.id === trg.ruleId);
        if (rule) {
          rule.executionsCount += 1;
          rule.lastExecutedAt = Date.now();
          if (trg.nextRunAt) rule.nextRunAt = trg.nextRunAt;
          if (trg.deactivateAfterExec) rule.active = false;
          rule.lastStatus = `Human-approved & filled at $${trg.livePriceUsd.toFixed(2)}`;
        }
        appendLog(acc, {
          source: "manual",
          level: "success",
          message: `HitL Approved: ${res.message}`,
        });
        await saveAccountToCloud(acc);
      }

      return NextResponse.json({ ok: res.ok, message: res.message, account: toPublicAccount(acc) });
    }

    if (body.action === "DISMISS_TRIGGER") {
      const triggerId = String(p.triggerId ?? "");
      acc.pendingTriggers = acc.pendingTriggers.filter((t) => t.id !== triggerId);
      await saveAccountToCloud(acc);
      return NextResponse.json({ account: toPublicAccount(acc) });
    }

    if (body.action === "RESET_SANDBOX") {
      const fresh = createDefaultAccount(acc.accountId);
      fresh.agentVault = acc.agentVault; // Preserve provisioned Solana vault!
      fresh.policy = { ...DEFAULT_GUARDRAIL_POLICY };
      await saveAccountToCloud(fresh);
      return NextResponse.json({ account: toPublicAccount(fresh) });
    }

    return NextResponse.json({ error: "UNKNOWN_ACTION", message: "Unknown account action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: "ACCOUNT_ERROR", message: err instanceof Error ? err.message : "Account update failed." },
      { status: 500 }
    );
  }
}
