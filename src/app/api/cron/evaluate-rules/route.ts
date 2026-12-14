import { NextRequest, NextResponse } from "next/server";
import { ensureBackgroundWorkerStarted, runServerRuleEvaluation } from "@/lib/background-worker";
import {
  ensureCloudStoreHydrated,
  loadAccountFromCloud,
  toPublicAccount,
} from "@/lib/store";
import { resolveAuthorizedAccount } from "@/lib/wallet-auth";

// GET: called by authenticated Vercel Cron / external 1-min pinger to evaluate all accounts 24/7
export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = req.headers.get("authorization") || "";
    const querySecret = req.nextUrl.searchParams.get("secret") || "";
    if (authHeader !== `Bearer ${cronSecret}` && querySecret !== cronSecret) {
      return NextResponse.json({ ok: false, error: "UNAUTHORIZED_CRON" }, { status: 401 });
    }
  }

  await ensureCloudStoreHydrated();
  ensureBackgroundWorkerStarted();
  try {
    const summary = await runServerRuleEvaluation();
    return NextResponse.json({ ok: true, evaluatedAt: Date.now(), ...summary });
  } catch (err) {
    return NextResponse.json(
      { ok: false, message: err instanceof Error ? err.message : "Cron evaluation failed." },
      { status: 502 }
    );
  }
}

// POST: called by UI ("Check Prices Now" / "Run Due DCA Now") for the authenticated caller's account
export async function POST(req: NextRequest) {
  ensureBackgroundWorkerStarted();
  try {
    const body = (await req.json()) as {
      accountId?: string;
      forceDueDca?: boolean;
    };
    const auth = resolveAuthorizedAccount(req, body.accountId);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error, message: auth.message }, { status: auth.status });
    }
    const accountId = auth.accountId;
    const summary = await runServerRuleEvaluation({
      accountId,
      forceDueDca: Boolean(body.forceDueDca),
    });
    const acc = await loadAccountFromCloud(accountId);
    return NextResponse.json({
      ok: true,
      evaluatedAt: Date.now(),
      ...summary,
      account: toPublicAccount(acc),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, message: err instanceof Error ? err.message : "Rule evaluation failed." },
      { status: 502 }
    );
  }
}
