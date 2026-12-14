import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { executeGuardedTrade } from "@/lib/execution-service";
import { resolveAuthorizedAccount } from "@/lib/wallet-auth";

/**
 * Server-enforced Paper-Only Playground endpoint for /guardrails UI.
 * Hard-coded to mode="paper" — can NEVER reach the live Solana signer or Agent Vault!
 */
export async function POST(req: NextRequest) {
  const auth = resolveAuthorizedAccount(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error, message: auth.message }, { status: auth.status });
  }

  try {
    const body = (await req.json()) as {
      symbol?: string;
      side?: "buy" | "sell";
      amountUsd?: number;
    };
    const symbol = typeof body.symbol === "string" ? body.symbol.trim() : "SPYx";
    const side = body.side === "sell" ? "sell" : "buy";
    const amountUsd = Number(body.amountUsd ?? 10);

    const outcome = await executeGuardedTrade({
      accountId: auth.accountId,
      mode: "paper", // Strictly server-enforced paper-only!
      source: "manual",
      symbol,
      side,
      amountUsd,
      idempotencyKey: `playground_${crypto.randomBytes(8).toString("hex")}`,
    });

    return NextResponse.json({
      playgroundMode: "paper-only",
      ok: outcome.ok,
      executionId: outcome.execution.executionId,
      status: outcome.execution.status,
      mode: outcome.execution.mode,
      filledShares: outcome.execution.filledShares ?? null,
      effectivePriceUsd: outcome.execution.effectivePriceUsd ?? null,
      guardrail: outcome.guardrail ?? null,
      message: outcome.message,
    });
  } catch (err) {
    return NextResponse.json(
      { error: "PLAYGROUND_ERROR", message: err instanceof Error ? err.message : "Playground test failed." },
      { status: 400 }
    );
  }
}
