import { NextRequest, NextResponse } from "next/server";
import {
  executeAutonomousVaultSwap,
  exportVaultPrivateKeyBase58,
  fetchVaultOnChainBalances,
  provisionScopedAgentVault,
  sweepVaultSolToOwner,
} from "@/lib/agent-vault";
import {
  appendLog,
  computeRollingSpend,
  loadAccountFromCloud,
  recordSpendEntry,
  saveAccountToCloud,
  toPublicAccount,
} from "@/lib/store";
import { getVerifiedSessionWallet } from "@/lib/wallet-auth";
import { evaluateTradeGuardrails } from "@/lib/guardrails";
import { fetchStockMarketSnapshot } from "@/lib/coingecko";
import { findStock, USDC_MINT } from "@/lib/stocks";

export async function GET(req: NextRequest) {
  try {
    const sessionWallet = getVerifiedSessionWallet(req);
    if (!sessionWallet) {
      return NextResponse.json(
        { error: "WALLET_AUTH_REQUIRED", message: "Sign in with your Solana wallet to read your Agent Vault." },
        { status: 401 }
      );
    }
    const acc = await loadAccountFromCloud(sessionWallet);
    if (!acc.agentVault) {
      return NextResponse.json({ provisioned: false, balances: null });
    }

    const balances = await fetchVaultOnChainBalances(acc.agentVault.publicKey);
    return NextResponse.json({
      provisioned: true,
      publicKey: acc.agentVault.publicKey,
      createdAt: acc.agentVault.createdAt,
      balances,
    });
  } catch (err) {
    return NextResponse.json(
      { error: "VAULT_READ_FAILED", message: err instanceof Error ? err.message : "Failed to read vault." },
      { status: 502 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      accountId?: string;
      action?: "PROVISION" | "EXECUTE_SWAP" | "SWEEP_SOL" | "EXPORT_KEY";
      symbol?: string;
      side?: "buy" | "sell";
      amountUsd?: number;
      destinationAddress?: string;
      confirmExport?: boolean;
    };

    const sessionWallet = getVerifiedSessionWallet(req);
    if (!sessionWallet) {
      return NextResponse.json(
        {
          error: "WALLET_AUTH_REQUIRED",
          message: "Sign the one-time wallet ownership challenge first to operate your Agent Vault.",
        },
        { status: 401 }
      );
    }
    const accountId = sessionWallet;
    const acc = await loadAccountFromCloud(accountId);

    if (body.action === "PROVISION") {
      if (!acc.agentVault) {
        acc.agentVault = provisionScopedAgentVault();
        appendLog(acc, {
          source: "vault",
          level: "success",
          message: `Provisioned encrypted Scoped Agent Vault: ${acc.agentVault.publicKey.slice(0, 8)}...${acc.agentVault.publicKey.slice(-6)}`,
        });
        await saveAccountToCloud(acc);
      }
      const balances = await fetchVaultOnChainBalances(acc.agentVault.publicKey);
      return NextResponse.json({
        provisioned: true,
        publicKey: acc.agentVault.publicKey,
        createdAt: acc.agentVault.createdAt,
        balances,
        account: toPublicAccount(acc),
      });
    }

    if (!acc.agentVault) {
      return NextResponse.json(
        { error: "NO_VAULT", message: "Provision your Scoped Agent Vault first." },
        { status: 400 }
      );
    }

    if (body.action === "EXECUTE_SWAP") {
      const stock = findStock(String(body.symbol ?? "SPYx"));
      const side = body.side === "sell" ? "sell" : "buy";
      const amountUsd = Math.max(1, Number(body.amountUsd ?? 5));
      if (!stock) {
        return NextResponse.json({ error: "INVALID_STOCK", message: "Unknown stock symbol." }, { status: 400 });
      }

      const snap = await fetchStockMarketSnapshot(stock, 30);
      const guard = evaluateTradeGuardrails({
        amountUsd,
        change24hPct: snap.change24hPct,
        policy: acc.policy,
        spend: computeRollingSpend(acc, "live"),
      });

      if (guard.status !== "AUTO_APPROVED") {
        return NextResponse.json(
          { error: "GUARDRAIL_BLOCKED", message: guard.reasons.join(" "), guardrail: guard },
          { status: 403 }
        );
      }

      const inputMint = side === "buy" ? USDC_MINT : stock.mint;
      const outputMint = side === "buy" ? stock.mint : USDC_MINT;
      const rawAmount =
        side === "buy"
          ? String(Math.floor(amountUsd * 1e6))
          : String(Math.floor((amountUsd / snap.priceUsd) * 10 ** stock.decimals));

      const res = await executeAutonomousVaultSwap({
        encryptedSecretKey: acc.agentVault.encryptedSecretKey,
        inputMint,
        outputMint,
        rawAmount,
        expectedSpotUsd: snap.priceUsd,
        outputDecimals: stock.decimals,
        maxSpreadPct: 2.5,
      });

      const shares =
        side === "buy" ? Number(res.outAmount) / 10 ** stock.decimals : amountUsd / snap.priceUsd;
      if (side === "buy") {
        recordSpendEntry(acc, { amountUsd, mode: "live" });
      }
      acc.orders.unshift({
        id: `vault_${Date.now()}`,
        mode: "live",
        side,
        symbol: stock.symbol,
        amountUsd,
        shares,
        priceUsd: snap.priceUsd,
        txSig: res.txSig,
        source: "copilot",
        timestamp: Date.now(),
      });
      appendLog(acc, {
        source: "vault",
        level: "success",
        message: `Autonomous Vault Swap: ${side.toUpperCase()} $${amountUsd} ${stock.symbol} via ${res.routeLabel} (${res.txSig.slice(0, 8)}...).`,
      });
      await saveAccountToCloud(acc);

      return NextResponse.json({ ...res, shares, account: toPublicAccount(acc) });
    }

    if (body.action === "EXPORT_KEY") {
      if (!body.confirmExport) {
        return NextResponse.json(
          { error: "CONFIRM_REQUIRED", message: "Explicit export confirmation is required." },
          { status: 400 }
        );
      }
      const privateKeyBase58 = exportVaultPrivateKeyBase58(acc.agentVault.encryptedSecretKey);
      appendLog(acc, {
        source: "vault",
        level: "warn",
        message: "User exported Scoped Agent Vault private key (Base58) for external wallet import.",
      });
      await saveAccountToCloud(acc);
      return NextResponse.json({
        publicKey: acc.agentVault.publicKey,
        privateKeyBase58,
      });
    }

    if (body.action === "SWEEP_SOL") {
      // Strictly restrict SOL sweep destination to the verified session wallet owner
      const dest = sessionWallet;
      if (!dest) {
        return NextResponse.json(
          { error: "NO_DEST", message: "Connect your main Solana wallet to sweep funds back." },
          { status: 400 }
        );
      }
      const swept = await sweepVaultSolToOwner({
        encryptedSecretKey: acc.agentVault.encryptedSecretKey,
        destinationAddress: dest,
      });
      appendLog(acc, {
        source: "vault",
        level: "info",
        message: `Swept ${swept.sweptSol.toFixed(4)} SOL from Agent Vault back to ${dest.slice(0, 6)}... (${swept.txSig.slice(0, 8)}...).`,
      });
      await saveAccountToCloud(acc);
      return NextResponse.json({ ...swept, account: toPublicAccount(acc) });
    }

    return NextResponse.json({ error: "UNKNOWN_ACTION", message: "Unknown vault action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: "VAULT_ERROR", message: err instanceof Error ? err.message : "Vault operation failed." },
      { status: 500 }
    );
  }
}
