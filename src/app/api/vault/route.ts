import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  exportVaultPrivateKeyBase58,
  fetchVaultOnChainBalances,
  provisionScopedAgentVault,
  sweepVaultSolToOwner,
} from "@/lib/agent-vault";
import { executeGuardedTrade } from "@/lib/execution-service";
import {
  appendLog,
  loadAccountFromCloud,
  saveAccountToCloud,
  toPublicAccount,
} from "@/lib/store";
import { getVerifiedSessionWallet } from "@/lib/wallet-auth";
import { findStock } from "@/lib/stocks";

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
    const walletBalances = await fetchVaultOnChainBalances(sessionWallet);
    if (!acc.agentVault) {
      return NextResponse.json({
        provisioned: false,
        balances: null,
        walletBalances,
      });
    }

    const balances = await fetchVaultOnChainBalances(acc.agentVault.publicKey);
    return NextResponse.json({
      provisioned: true,
      publicKey: acc.agentVault.publicKey,
      createdAt: acc.agentVault.createdAt,
      balances,
      walletBalances,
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
      idempotencyKey?: string;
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
      const stock = findStock(String(body.symbol ?? ""));
      const side = body.side === "sell" ? "sell" : "buy";
      const amountUsd = Number(body.amountUsd ?? 0);
      if (!stock) {
        return NextResponse.json({ error: "INVALID_STOCK", message: "Unknown stock symbol." }, { status: 400 });
      }
      if (!Number.isFinite(amountUsd) || amountUsd < 1) {
        return NextResponse.json({ error: "INVALID_AMOUNT", message: "amountUsd must be >= 1." }, { status: 400 });
      }

      const idempotencyKey =
        typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
          ? body.idempotencyKey.trim()
          : `vault_${crypto.randomBytes(8).toString("hex")}`;

      const outcome = await executeGuardedTrade({
        accountId,
        mode: "live",
        source: "vault",
        symbol: stock.symbol,
        side,
        amountUsd,
        idempotencyKey,
        allowLiveFlagBypass: true, // Direct verified owner vault swap
      });

      const refreshed = await loadAccountFromCloud(accountId);
      if (!outcome.ok) {
        return NextResponse.json(
          {
            error: outcome.conflict ? "IDEMPOTENCY_CONFLICT" : "EXECUTION_NOT_CONFIRMED",
            message: outcome.message,
            execution: outcome.execution,
            guardrail: outcome.guardrail,
            account: toPublicAccount(refreshed),
          },
          { status: outcome.conflict ? 409 : outcome.execution.status === "blocked" ? 403 : 202 }
        );
      }

      return NextResponse.json({
        txSig: outcome.execution.txSig,
        shares: outcome.execution.filledShares ?? 0,
        routeLabel: outcome.execution.routeLabel ?? "Jupiter",
        execution: outcome.execution,
        account: toPublicAccount(refreshed),
      });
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
