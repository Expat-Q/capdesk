import crypto from "crypto";
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { parseFastPathIntent } from "../ai-copilot";
import { evaluateActiveRules } from "../rule-evaluator";
import { DEFAULT_GUARDRAIL_POLICY } from "../guardrails";
import {
  computeRollingSpend,
  createDefaultAccount,
  recordSpendEntry,
  rotateAccountMcpKey,
  toPublicAccount,
} from "../store";
import { verifySolanaEd25519Signature } from "../wallet-auth";

describe("CapDesk Security & Reliability Regression Suite", () => {
  it("verifies real Solana Ed25519 wallet signatures and rejects tampered messages", () => {
    const kp = Keypair.generate();
    const message = "Sign in to CapDesk\nNonce: abc123";
    // Build PKCS8 private key for Node crypto.sign from the 32-byte Ed25519 seed
    const seed = Buffer.from(kp.secretKey.slice(0, 32));
    const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
    const privKey = crypto.createPrivateKey({
      key: Buffer.concat([pkcs8Prefix, seed]),
      format: "der",
      type: "pkcs8",
    });
    const sigBase64 = crypto.sign(null, Buffer.from(message, "utf8"), privKey).toString("base64");

    expect(
      verifySolanaEd25519Signature({
        walletBase58: kp.publicKey.toBase58(),
        message,
        signatureBase64: sigBase64,
      })
    ).toBe(true);

    expect(
      verifySolanaEd25519Signature({
        walletBase58: kp.publicKey.toBase58(),
        message: "Tampered message",
        signatureBase64: sigBase64,
      })
    ).toBe(false);
  });

  it("strips MCP credentials and encrypted vault keys from public account serializer", () => {
    const acc = createDefaultAccount("guest_test_12345");
    const freshKey = rotateAccountMcpKey(acc);
    expect(freshKey.startsWith("cdsk_")).toBe(true);

    const pub = toPublicAccount(acc) as unknown as Record<string, unknown>;
    expect(pub.mcpApiKey).toBeUndefined();
    expect(pub.mcpApiKeyHash).toBeUndefined();
    expect(pub.hasMcpKey).toBe(true);
    expect(JSON.stringify(pub)).not.toContain(freshKey);
  });

  it("preserves original DCA cadence anchor without cumulative drift on delayed ticks", () => {
    const t0 = 1_700_000_000_000;
    const fiveMin = 5 * 60_000;
    const scheduledDue = t0;
    const delayedTickNow = t0 + 45_000; // tick arrived 45s late

    const decisions = evaluateActiveRules({
      rules: [
        {
          id: "r1",
          kind: "dca",
          stockSymbol: "SPYx",
          stockId: "sp500-xstock",
          amountUsd: 20,
          intervalMinutes: 5,
          nextRunAt: scheduledDue,
          active: true,
        },
      ],
      tickers: [{ symbol: "SPYx", priceUsd: 600, change24hPct: 0.4 }],
      holdingsBySymbol: {},
      policy: DEFAULT_GUARDRAIL_POLICY,
      spend: { dailySpentUsd: 0, weeklySpentUsd: 0 },
      nowMs: delayedTickNow,
    });

    expect(decisions).toHaveLength(1);
    expect(decisions[0].outcome).toBe("EXECUTE");
    // Must stay anchored to scheduledDue + 5m (NOT delayedTickNow + 5m!)
    expect(decisions[0].nextRunAt).toBe(scheduledDue + fiveMin);
  });

  it("parses explicit local currency symbols independently of displayCurrency and never misprices missing FX", () => {
    // ₦27,000 in USD mode WITHOUT NGN rate must NOT become $27,000
    const missingRate = parseFastPathIntent("DCA ₦27,000 into NVDAx every 20 mins", {
      currencyCode: "USD",
      fxRate: 1,
    });
    expect(missingRate.kind).toBe("HELP");

    // ₦27,000 in USD mode WITH server-resolved NGN rate (1500) becomes $18.00
    const withNgnRate = parseFastPathIntent("DCA ₦27,000 into NVDAx every 20 mins", {
      currencyCode: "USD",
      fxRate: 1,
      fxRatesByCode: { NGN: 1500 },
    });
    expect(withNgnRate.kind).toBe("DCA_RULE");
    if (withNgnRate.kind === "DCA_RULE") {
      expect(withNgnRate.amountUsd).toBe(18);
    }

    // €20 in NGN mode uses EUR rate (0.92), NOT NGN rate (1500)
    const eurInNgnMode = parseFastPathIntent("Buy €20 SPYx now", {
      currencyCode: "NGN",
      fxRate: 1500,
      fxRatesByCode: { NGN: 1500, EUR: 0.92 },
    });
    expect(eurInNgnMode.kind).toBe("TRADE");
    if (eurInNgnMode.kind === "TRADE") {
      expect(eurInNgnMode.amountUsd).toBeCloseTo(21.74, 1);
    }
  });

  it("separates paper vs live spend counters and rolls over 24h windows automatically", () => {
    const acc = createDefaultAccount("guest_spend_test");
    const now = 1_700_100_000_000;
    const thirtyHoursAgo = now - 30 * 60 * 60_000;

    recordSpendEntry(acc, { amountUsd: 100, mode: "paper", nowMs: thirtyHoursAgo });
    recordSpendEntry(acc, { amountUsd: 25, mode: "paper", nowMs: now - 1000 });
    recordSpendEntry(acc, { amountUsd: 40, mode: "live", nowMs: now - 1000 });

    const paperSpend = computeRollingSpend(acc, "paper", now);
    const liveSpend = computeRollingSpend(acc, "live", now);

    // 30h-old paper trade expired from 24h daily window, still counts in 7d weekly window
    expect(paperSpend.dailySpentUsd).toBe(25);
    expect(paperSpend.weeklySpentUsd).toBe(125);
    // Live spend is completely isolated from paper spend
    expect(liveSpend.dailySpentUsd).toBe(40);
    expect(liveSpend.weeklySpentUsd).toBe(40);
  });
});
