"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  Copy,
  Check,
  KeyRound,
  RefreshCw,
  ArrowDownToLine,
  ArrowUpFromLine,
  Eye,
  X,
  AlertTriangle,
  QrCode,
  Lock,
} from "lucide-react";
import { useVeilAgent } from "@/context/VeilAgentContext";
import { USDC_MINT } from "@/lib/stocks";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

function deriveAta(owner: PublicKey, mint: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

function buildCreateAtaIdempotentIx(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // 1 = CreateIdempotent
  });
}

function buildSplTransferIx(
  sourceAta: PublicKey,
  destAta: PublicKey,
  owner: PublicKey,
  rawAmount: bigint
): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 3; // 3 = Transfer
  data.writeBigUInt64LE(rawAmount, 1);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: sourceAta, isSigner: false, isWritable: true },
      { pubkey: destAta, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

export function AgentVaultPanel() {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const {
    accountId,
    isWalletVerified,
    verifyingWallet,
    verifyWalletOwnership,
    agentVault,
    vaultBalances,
    provisionVault,
    refreshVaultBalances,
    sweepVaultSol,
  } = useVeilAgent();

  const [busy, setBusy] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [depositAsset, setDepositAsset] = useState<"USDC" | "SOL">("USDC");
  const [depositAmount, setDepositAmount] = useState("25");
  const [msg, setMsg] = useState<string | null>(null);

  // Private key export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportedKey, setExportedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [showQr, setShowQr] = useState(false);

  useEffect(() => {
    if (agentVault?.publicKey) {
      refreshVaultBalances();
    }
  }, [agentVault?.publicKey, refreshVaultBalances]);

  async function handleProvision() {
    setBusy(true);
    setMsg(null);
    try {
      await provisionVault();
      setMsg("Scoped Agent Vault created (standard Solana Ed25519 keypair, AES-256-GCM encrypted).");
    } finally {
      setBusy(false);
    }
  }

  async function handleDepositFromWallet() {
    if (!connected || !publicKey || !agentVault?.publicKey) {
      setMsg("Connect Phantom / Solflare in the top bar first to deposit into your Agent Vault.");
      return;
    }
    const amt = Number(depositAmount) || 0;
    if (amt <= 0) return;

    setBusy(true);
    setMsg(null);
    try {
      const vaultPub = new PublicKey(agentVault.publicKey);
      const tx = new Transaction();

      if (depositAsset === "SOL") {
        tx.add(
          SystemProgram.transfer({
            fromPubkey: publicKey,
            toPubkey: vaultPub,
            lamports: Math.floor(amt * 1e9),
          })
        );
      } else {
        const usdcMint = new PublicKey(USDC_MINT);
        const sourceAta = deriveAta(publicKey, usdcMint);
        const destAta = deriveAta(vaultPub, usdcMint);
        tx.add(buildCreateAtaIdempotentIx(publicKey, destAta, vaultPub, usdcMint));
        tx.add(buildSplTransferIx(sourceAta, destAta, publicKey, BigInt(Math.floor(amt * 1e6))));
      }

      const sig = await sendTransaction(tx, connection);
      setMsg(`Deposited ${amt} ${depositAsset} to Agent Vault (${sig.slice(0, 8)}...).`);
      setTimeout(refreshVaultBalances, 3500);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Deposit cancelled or failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevealPrivateKey() {
    setBusy(true);
    try {
      const res = await fetch("/api/vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          action: "EXPORT_KEY",
          confirmExport: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.privateKeyBase58) {
        throw new Error(json.message || "Failed to export private key.");
      }
      setExportedKey(json.privateKeyBase58 as string);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Export failed.");
      setExportOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleSweep() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await sweepVaultSol();
      setMsg(res.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 p-4">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-emeraldAccent">
          <KeyRound className="h-3.5 w-3.5" />
          Scoped Solana Agent Vault
        </div>
        <p className="text-[12px] leading-relaxed text-inkMuted">
          Dedicated Ed25519 sub-wallet for <strong className="text-ink">24/7 Jupiter swaps</strong>{" "}
          and <strong className="text-ink">MCP</strong>. Deposit only your chosen allowance —
          export to Phantom/Solflare or sweep back anytime.
        </p>
      </div>

      {!connected || !publicKey ? (
        <div className="rounded-control border border-amberWarn/35 bg-obsidian p-4 space-y-2 text-center">
          <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-amberWarn">
            <Lock className="h-3.5 w-3.5" />
            Solana Wallet Required
          </div>
          <p className="text-[12px] leading-relaxed text-inkMuted">
            Connect your <strong className="text-ink">Phantom, Solflare, or Backpack</strong> wallet
            in the top bar to provision your personal Scoped Agent Vault. Your vault is bound 1:1 to
            your Solana wallet so funds can never be lost or shared.
          </p>
        </div>
      ) : !isWalletVerified ? (
        <div className="rounded-control border border-emeraldAccent/40 bg-obsidian p-4 space-y-3 text-center">
          <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-emeraldAccent">
            <KeyRound className="h-3.5 w-3.5" />
            Verify Wallet Ownership
          </div>
          <p className="text-[12px] leading-relaxed text-inkMuted">
            Sign a free, one-time off-chain message to prove you own{" "}
            <span className="font-mono text-ink">
              {publicKey.toBase58().slice(0, 6)}…{publicKey.toBase58().slice(-4)}
            </span>{" "}
            before accessing your Agent Vault.
          </p>
          <button
            type="button"
            disabled={verifyingWallet}
            onClick={() => verifyWalletOwnership()}
            className="h-10 w-full rounded-control bg-emeraldAccent font-mono text-[12px] font-bold uppercase text-[#06140F] hover:bg-emerald-400 disabled:opacity-50"
          >
            {verifyingWallet ? "Waiting for Signature..." : "Sign In With Solana Wallet"}
          </button>
        </div>
      ) : !agentVault ? (
        <button
          type="button"
          disabled={busy}
          onClick={handleProvision}
          className="h-11 w-full rounded-control bg-emeraldAccent font-mono text-[12px] font-bold uppercase text-[#06140F] hover:bg-emerald-400"
        >
          {busy ? "Provisioning..." : "Provision Scoped Agent Vault"}
        </button>
      ) : (
        <div className="space-y-3.5">
          {/* Vault Address */}
          <div className="rounded-control border border-borderSubtle bg-obsidian p-3 space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase text-inkMuted">
              <span>Agent Solana Address</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(agentVault.publicKey);
                  setCopiedAddr(true);
                  setTimeout(() => setCopiedAddr(false), 1800);
                }}
                className="inline-flex items-center gap-1 text-emeraldAccent hover:underline"
              >
                {copiedAddr ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedAddr ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="font-mono text-[11px] text-ink break-all">{agentVault.publicKey}</div>
          </div>

          {/* Live Mainnet Balances */}
          <div className="rounded-control border border-borderSubtle bg-obsidian p-3 space-y-1.5 font-mono text-[12px]">
            <div className="flex items-center justify-between text-[10px] uppercase text-inkMuted">
              <span>Live Mainnet Balances</span>
              <button
                type="button"
                onClick={refreshVaultBalances}
                className="inline-flex items-center gap-1 text-skyAccent hover:underline"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>
            <div className="flex justify-between">
              <span className="text-inkMuted">USDC (Trading)</span>
              <span className="text-emeraldAccent tabular-nums">
                ${vaultBalances ? vaultBalances.usdc.toFixed(2) : "0.00"} USDC
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-inkMuted">SOL (Gas)</span>
              <span className="text-ink tabular-nums">
                {vaultBalances ? vaultBalances.sol.toFixed(4) : "0.0000"} SOL
              </span>
            </div>
            {vaultBalances && Object.keys(vaultBalances.stocks).length > 0 && (
              <div className="border-t border-borderSubtle pt-1.5 space-y-1">
                {Object.entries(vaultBalances.stocks).map(([sym, qty]) => (
                  <div key={sym} className="flex justify-between text-[11px]">
                    <span className="text-inkMuted">{sym}</span>
                    <span className="text-ink">{qty.toFixed(5)} sh</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 1-Click Deposit USDC or SOL */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-inkMuted">Deposit from Connected Wallet</span>
              <div className="inline-flex rounded-control border border-borderSubtle bg-obsidian p-0.5 font-mono text-[10px]">
                {(["USDC", "SOL"] as const).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => {
                      setDepositAsset(a);
                      setDepositAmount(a === "USDC" ? "25" : "0.02");
                    }}
                    className={`rounded-[2px] px-2 py-0.5 font-semibold ${
                      depositAsset === a
                        ? "bg-emeraldAccent text-[#06140F]"
                        : "text-inkMuted hover:text-ink"
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="number"
                step={depositAsset === "SOL" ? "0.01" : "5"}
                min={depositAsset === "SOL" ? "0.01" : "1"}
                value={depositAmount}
                onChange={(e) => setDepositAmount(e.target.value)}
                className="h-9 w-24 rounded-control border border-borderSubtle bg-obsidian px-2.5 font-mono text-[13px] text-ink focus:border-emeraldAccent focus:outline-none"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleDepositFromWallet}
                className="inline-flex flex-1 h-9 items-center justify-center gap-1.5 rounded-control bg-emeraldAccent font-mono text-[11px] font-bold uppercase text-[#06140F] hover:bg-emerald-400"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" /> Deposit {depositAsset}
              </button>
            </div>
          </div>

          {/* Export Key, Solana Pay QR & Sweep Actions */}
          <div className="grid grid-cols-3 gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setShowQr((v) => !v)}
              className="inline-flex h-9 items-center justify-center gap-1 rounded-control border border-borderSubtle bg-obsidian font-mono text-[10px] font-semibold uppercase text-emeraldAccent hover:border-emeraldAccent"
            >
              <QrCode className="h-3.5 w-3.5" /> Pay QR
            </button>
            <button
              type="button"
              onClick={() => {
                setExportedKey(null);
                setExportOpen(true);
              }}
              className="inline-flex h-9 items-center justify-center gap-1 rounded-control border border-borderSubtle bg-obsidian font-mono text-[10px] font-semibold uppercase text-ink hover:border-skyAccent hover:text-skyAccent"
            >
              <Eye className="h-3.5 w-3.5" /> Export
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleSweep}
              className="inline-flex h-9 items-center justify-center gap-1 rounded-control border border-borderSubtle bg-obsidian font-mono text-[10px] font-semibold uppercase text-inkMuted hover:border-amberWarn hover:text-amberWarn"
            >
              <ArrowUpFromLine className="h-3.5 w-3.5" /> Sweep
            </button>
          </div>

          {showQr && (() => {
            const amt = Math.max(0.01, Number(depositAmount) || 25);
            const solanaPayUri =
              depositAsset === "USDC"
                ? `solana:${agentVault.publicKey}?amount=${amt}&spl-token=${USDC_MINT}&label=CapDesk+Agent+Vault`
                : `solana:${agentVault.publicKey}?amount=${amt}&label=CapDesk+Agent+Vault`;
            const qrImg = `https://api.qrserver.com/v1/create-qr-code/?size=176x176&margin=8&data=${encodeURIComponent(
              solanaPayUri
            )}`;
            return (
              <div className="rounded-control border border-emeraldAccent/30 bg-obsidian p-3 text-center space-y-2">
                <div className="font-mono text-[10px] font-semibold uppercase text-emeraldAccent">
                  Solana Pay QR ({amt} {depositAsset})
                </div>
                <img
                  src={qrImg}
                  alt="Solana Pay Deposit QR"
                  className="mx-auto h-36 w-36 rounded bg-white p-1"
                />
                <a
                  href={solanaPayUri}
                  className="inline-block font-mono text-[10px] text-skyAccent underline break-all"
                >
                  Open in Phantom / Solflare Mobile
                </a>
              </div>
            );
          })()}
        </div>
      )}

      {msg && (
        <div className="rounded-control border border-borderSubtle bg-obsidian p-2.5 text-[11px] text-skyAccent break-words">
          {msg}
        </div>
      )}

      {/* Export Private Key Confirmation Modal (Portaled to document.body above all charts/sticky layers) */}
      {exportOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 backdrop-blur-[2px]">
            <div className="w-full max-w-[460px] rounded-panel border border-borderSubtle bg-panel p-5 space-y-4 shadow-2xl">
              <div className="flex items-center justify-between border-b border-borderSubtle pb-3">
                <div className="flex items-center gap-2 font-mono text-[12px] font-bold uppercase text-amberWarn">
                  <AlertTriangle className="h-4 w-4" />
                  Export Agent Vault Private Key
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setExportedKey(null);
                    setExportOpen(false);
                  }}
                  className="text-inkMuted hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="text-[12px] leading-relaxed text-inkMuted">
                Import this <strong className="text-ink">Base58 Solana Private Key</strong> directly
                into <strong className="text-ink">Phantom</strong> or{" "}
                <strong className="text-ink">Solflare</strong> (Add Wallet → Import Private Key) to
                control your Agent Vault externally at any time. Never share it with anyone.
              </p>

              {!exportedKey ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRevealPrivateKey}
                  className="h-10 w-full rounded-control bg-amberWarn font-mono text-[12px] font-bold uppercase text-[#1A1202] hover:bg-amber-400"
                >
                  {busy ? "Decrypting..." : "Reveal Base58 Private Key"}
                </button>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-control border border-amberWarn/40 bg-obsidian p-3 font-mono text-[11px] text-amber-200 break-all select-all">
                    {exportedKey}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(exportedKey);
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 1800);
                      }}
                      className="inline-flex flex-1 h-9 items-center justify-center gap-1.5 rounded-control bg-emeraldAccent font-mono text-[11px] font-bold uppercase text-[#06140F]"
                    >
                      {copiedKey ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedKey ? "Copied Key" : "Copy Private Key"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExportedKey(null);
                        setExportOpen(false);
                      }}
                      className="h-9 rounded-control border border-borderSubtle px-4 font-mono text-[11px] uppercase text-inkMuted hover:text-ink"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
