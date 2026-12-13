import { NextRequest, NextResponse } from "next/server";
import { ensureBackgroundWorkerStarted, runServerRuleEvaluation } from "@/lib/background-worker";
import {
  ensureCloudStoreHydrated,
  flushCloudStore,
  getOrCreateAccount,
  toPublicAccount,
} from "@/lib/store";

// GET: called by Vercel Cron / Render cron-job.org every minute to evaluate all accounts 24/7
export async function GET() {
  await ensureCloudStoreHydrated();
  ensureBackgroundWorkerStarted();
  try {
    const summary = await runServerRuleEvaluation();
    await flushCloudStore();
    return NextResponse.json({ ok: true, evaluatedAt: Date.now(), ...summary });
  } catch (err) {
    return NextResponse.json(
      { ok: false, message: err instanceof Error ? err.message : "Cron evaluation failed." },
      { status: 502 }
    );
  }
}

// POST: called by UI ("Check Prices Now" / "Run Due DCA Now") for a specific account
export async function POST(req: NextRequest) {
  await ensureCloudStoreHydrated();
  ensureBackgroundWorkerStarted();
  try {
    const body = (await req.json()) as {
      accountId?: string;
      forceDueDca?: boolean;
    };
    const accountId = body.accountId || "paper-demo";
    const summary = await runServerRuleEvaluation({
      accountId,
      forceDueDca: Boolean(body.forceDueDca),
    });
    await flushCloudStore();
    const acc = getOrCreateAccount(accountId);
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
