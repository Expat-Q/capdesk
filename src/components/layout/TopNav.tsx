"use client";

import React from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Snowflake, Lock } from "lucide-react";
import { useVeilAgent } from "@/context/VeilAgentContext";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

export function TopNav() {
  const pathname = usePathname();
  const { executionMode, setExecutionMode, isWalletConnected, policy, paperCashUsd } = useVeilAgent();

  return (
    <header className="sticky top-0 z-30 border-b border-borderSubtle bg-panel/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-4 min-w-0">
          <Link href="/" className="flex items-center gap-2.5 shrink-0">
            <img
              src="/capdesk-logo.jpg"
              alt="CapDesk"
              className="h-7 w-7 rounded-md border border-borderSubtle object-cover shrink-0"
            />
            <span className="font-mono text-[15px] sm:text-[16px] font-bold tracking-tight uppercase text-ink">
              CapDesk
            </span>
          </Link>

          <nav className="flex items-center gap-1 sm:gap-2">
            <Link
              href="/terminal"
              className={`rounded-control px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                pathname === "/terminal"
                  ? "bg-panelAlt text-emeraldAccent"
                  : "text-inkMuted hover:text-ink"
              }`}
            >
              Terminal
            </Link>
            <Link
              href="/guardrails"
              className={`rounded-control px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                pathname === "/guardrails"
                  ? "bg-panelAlt text-emeraldAccent"
                  : "text-inkMuted hover:text-ink"
              }`}
            >
              Guardrails &amp; MCP
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          {policy.isFrozen && (
            <span className="hidden items-center gap-1 rounded-control border border-dangerRed/40 bg-dangerBg px-2 py-1 font-mono text-[11px] font-semibold text-dangerRed sm:inline-flex">
              <Snowflake className="h-3 w-3" />
              FROZEN
            </span>
          )}

          <div className="hidden rounded-control border border-borderSubtle bg-obsidian p-0.5 font-mono text-[11px] md:inline-flex">
            <button
              type="button"
              onClick={() => setExecutionMode("paper")}
              className={`rounded-[3px] px-2.5 py-1 font-semibold uppercase transition-colors ${
                executionMode === "paper"
                  ? "bg-panelAlt text-skyAccent"
                  : "text-inkMuted hover:text-ink"
              }`}
            >
              {executionMode === "paper"
                ? `Paper $${Math.round(paperCashUsd).toLocaleString()}`
                : "Paper"}
            </button>
            <button
              type="button"
              disabled={!isWalletConnected}
              title={
                isWalletConnected
                  ? "Switch to Live Solana Mainnet execution"
                  : "Connect your Solana wallet first to enable Live Solana mode"
              }
              onClick={() => setExecutionMode("live")}
              className={`inline-flex items-center gap-1 rounded-[3px] px-2.5 py-1 font-semibold uppercase transition-colors ${
                executionMode === "live"
                  ? "bg-emeraldAccent text-[#06140F]"
                  : isWalletConnected
                  ? "text-inkMuted hover:text-ink"
                  : "text-inkMuted/45 cursor-not-allowed"
              }`}
            >
              {!isWalletConnected && <Lock className="h-3 w-3" />}
              Live Solana
            </button>
          </div>

          <WalletMultiButton />
        </div>
      </div>
    </header>
  );
}
