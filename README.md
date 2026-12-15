<p align="center">
  <img src="public/capdesk-logo.jpg" alt="CapDesk Logo" width="88" />
</p>

# CapDesk — Hard-Capped Autonomous U.S. Stocks Agent on Solana

> **Long Tail: A CoinGecko API Hackathon on Solana — AI Agents Track**
>
> Trade fractional U.S. stocks (`xStocks`) autonomously 24/7 on Solana **in your own local currency** — **without giving an AI agent custody of your main wallet keys**. Powered by **CoinGecko Multi-Currency OHLCV, Spot & On-Chain DEX Pools** as a deterministic safety oracle, **Gemini 2.5 Flash**, **Server-Enforced Hard Spend Caps**, **Scoped Ed25519 Agent Vaults**, **24/7 Server DCA Workers**, **Upstash Redis Cloud Persistence**, **Jupiter Swap v1**, **Authenticated MCP (`capdesk_*`)**, and **`x402` Solana Micropayments**.

- **Live App:** [https://capdesk.expatq.lol/](https://capdesk.expatq.lol/)
- **GitHub Repository:** [https://github.com/whale3il/Capdesk](https://github.com/whale3il/Capdesk)
- **Demo Video (X):** [https://x.com/Zanny_Q/status/2132117113825300552](https://x.com/Zanny_Q/status/2132117113825300552?a=9qejPyPaQbDqsl1-nCY&s=20)

---

## The Problem (Why Solana AI Trading Agents Fly Blind)

Users want 24/7 autonomous U.S. stock trading on Solana in a currency they actually understand, but today face two broken failure modes:

1. **Data Blindness (Raw USD DEX Quotes Aren't Enough):** An agent reading raw DEX quotes alone cannot detect extreme 24h stock volatility spikes, toxic execution spreads versus true global spot price, or shallow liquidity across Raydium, Orca, and Meteora pools — and USD-only terminals alienate global users outside the U.S.
2. **Main-Wallet Key Custody Risk:** Handing your main Phantom/Solflare wallet keys to an LLM agent means a single bad candle, toxic pool quote, or prompt hallucination can drain your entire portfolio while you sleep.

---

## The Solution & Architecture

**CapDesk** uses **CoinGecko's Multi-Currency OHLCV, Spot, and On-Chain DEX Pool APIs** as a **deterministic safety oracle** — paired with a **non-custodial Scoped Agent Vault** and **server-enforced hard spend caps** that the LLM can never bypass:

```text
CoinGecko Analyst & On-Chain APIs (Deterministic Safety Oracle + 10-Currency Feed)
  ├── GET /api/v3/coins/{id}/ohlc?vs_currency={fiat}  → Live 10-Currency Candles, RSI-14, SMA-20 & Volatility Quarantine
  ├── GET /api/v3/coins/markets + /simple/price       → Live Local FX + Spot vs. Jupiter Spread Guardrail (> 2.5% blocked)
  └── GET /api/v3/onchain/.../tokens/{mint}/pools     → Multi-DEX Liquidity Radar (Raydium, Orca, Meteora)
       │
       ▼
CapDesk Server-Side Safety Engine — evaluateTradeGuardrails()
  ├── HARD STOPS (Never Bypassed): Emergency Freeze • Daily Spend Cap • Weekly Spend Cap → BLOCKED_CAP_EXCEEDED
  └── SOFT HITL QUARANTINE: Per-Tx Ceiling ($25/$35) • CoinGecko 24h Volatility Spike   → Amber Human Approval Card
       │
       ├──► Full App-Wide 10-Currency UX (USD, NGN, EUR, GBP, INR, BRL, ARS, TRY, PHP, MXN)
       ├──► Hybrid AI Copilot (Local-Currency FastPath + Gemini 2.5 Flash LLM)
       ├──► 24/7 Server DCA & Dip-Buy Worker (src/instrumentation.ts + /api/cron/evaluate-rules)
       ├──► Zero-Dependency Upstash Redis (KV_REST_API) Cloud Persistence + Local Fallback
       ├──► Scoped Ed25519 Solana Agent Vault (AES-256-GCM • Deposit USDC/SOL • Solana Pay QR • Sweep • Base58 Export)
       └──► Agent Standards: Authenticated /api/mcp (capdesk_*) • /api/x402/signal ($0.01 USDC) • /.well-known/agent.json
```

---

## Core Capabilities

1. **App-Wide 10-Currency Mode & Local-Currency Execution (`USD`, `NGN ₦`, `EUR €`, `GBP £`, `INR ₹`, `BRL R$`, `ARS`, `TRY ₺`, `PHP ₱`, `MXN`):**
   - Switch currencies once in `/terminal` and the **entire app updates immediately** via live CoinGecko FX: native CoinGecko OHLCV candlesticks, `SMA-20`, `24h Vol`, Portfolio Strip (`Available Cash`, `Invested`, `Total Equity`, `24h Cap`), `Set Caps`, Manual/24/7 DCA inputs (with live `≈ $XX.XX USDC` conversion), and AI Copilot quick prompts (`"Buy ₦27,000 SPYx now"`, `"DCA ₦27,000 into NVDAx every 20 mins"`).
2. **Non-Custodial Main Wallet Protection (`Scoped Solana Agent Vault`):**
   - Provisions a dedicated Solana Ed25519 sub-wallet encrypted server-side with `AES-256-GCM` (`VEIL_VAULT_SECRET`). Deposit only your chosen trading allowance (`USDC` + gas `SOL`) — your main Phantom/Solflare wallet keys are **never exposed**.
   - Supports **1-click USDC/SOL deposits** (via server-side `/api/rpc` failover proxy), **Solana Pay QR**, **1-click SOL sweep back**, and **gated Base58 Private Key Export**.
3. **Server-Enforced Hard Spend Caps vs. Soft HitL Quarantine (`/terminal` & `/guardrails`):**
   - Enforced uniformly across **Manual Trades, Gemini Copilot, 24/7 Server Worker, and External MCP Calls**:
     - **Hard Stops:** `Emergency Freeze` (`BLOCKED_FROZEN`), `Daily Spend Cap` (`BLOCKED_CAP_EXCEEDED`), and `Weekly Spend Cap` immediately reject over-limit orders.
     - **Soft Quarantine:** Orders above your `Per-Tx Auto-Approve Ceiling` or during a CoinGecko `24h Volatility Spike` pause in an **Amber Approval Card** for human sign-off.
4. **Hybrid AI Copilot (Local-Currency FastPath + Gemini 2.5 Flash):**
   - **FastPath:** Instant deterministic parsing for USD or local-currency commands (`"Buy ₦25,000 NVDAx now"`, `"Buy €20 SPYx now"`, `"DCA $20 into NVDAx every 20 mins"`, `"Freeze wallet"`).
   - **Gemini 2.5 Flash:** Conversational market comparisons grounded in live CoinGecko prices, 24h volume, `RSI-14`, and `SMA-20`.
5. **24/7 Autonomous Server Worker + Upstash Redis Cloud Persistence:**
   - Minute-level DCA intervals (`5m`, `20m`, `1h`, `Daily`, `Weekly`), Dip-Buy triggers, and Take-Profit rules persist across Vercel serverless cold starts via **Upstash Redis (`KV_REST_API_URL` / `KV_REST_API_TOKEN`)** (or local `.veilsol-data/accounts.json` in dev) and auto-evaluate via `src/instrumentation.ts` and `/api/cron/evaluate-rules`.
   - **External Scheduler Setup (1-Minute Pinger):** On Vercel Hobby (`vercel.json` runs daily), configure an external 1-minute scheduler (e.g., `cron-job.org`) to call `GET https://<your-domain>/api/cron/evaluate-rules` with header `Authorization: Bearer <CRON_SECRET>` (or `?secret=<CRON_SECRET>` when `CRON_SECRET` is set in Vercel env). Leave `CAPDESK_ENABLE_MCP_LIVE_TRADING` unset to keep live MCP trading disabled by default.
6. **External AI Agent Standards (Streamable HTTP `/api/mcp`, `/api/mcp/discovery`, `/api/x402/signal`, `/.well-known/agent.json`):**
   - **Streamable HTTP MCP (`POST /api/mcp`, discovery at `GET /api/mcp/discovery`):** Supports protocol negotiation (`2025-11-25`–`2024-11-05`), `ping`, `notifications/initialized` (`202`), Origin validation, and 6 typed tools. Keys are **SHA-256 hashed**, individually revocable & expiring, and **default to `read_only`** (`paper_trade` for Paper Sandbox; `live_trade` is **disabled by default** via `CAPDESK_ENABLE_MCP_LIVE_TRADING`).
   - **Read-Only MCP Client Setup (Recommended First):** Issue a `read_only` key in `/guardrails`, point your MCP client at `POST /api/mcp` with header `x-capdesk-api-key: <YOUR_KEY>`, and call `capdesk_list_stocks`, `capdesk_analyze_stock`, `capdesk_get_portfolio`, or `capdesk_quote_trade` with zero mutation risk.
   - **`x402` HTTP 402 Challenge Demo (`/api/x402/signal`):** Spec-compliant `HTTP 402` challenge demo unlockable with a valid owner MCP key (live external `X-PAYMENT` settlement requires an x402 Solana facilitator).

---

## Screenshots

| Gemini Copilot + Live CoinGecko Chart | 24/7 Autonomous DCA & Dip-Buy Rules |
| :---: | :---: |
| ![CapDesk AI Copilot](docs/screenshots/01-copilot-terminal.png) | ![CapDesk 24/7 DCA Rules](docs/screenshots/02-24x7-dca-rules.png) |

| Scoped Ed25519 Solana Agent Vault | Guardrails, Authenticated MCP & x402 |
| :---: | :---: |
| ![CapDesk Scoped Agent Vault](docs/screenshots/03-scoped-agent-vault.png) | ![CapDesk Guardrails MCP x402](docs/screenshots/04-guardrails-mcp-x402.png) |

---

## How CoinGecko API Is Used

| CoinGecko Endpoint | Purpose in CapDesk |
|---|---|
| `GET /api/v3/coins/{id}/ohlc?vs_currency={fiat}&days={1\|7\|30\|90}` | Powers the TradingView `lightweight-charts` candlestick terminal in **10 currencies** (`USD`, `NGN`, `EUR`, `GBP`, `INR`, `BRL`, `ARS`, `TRY`, `PHP`, `MXN`) plus real-time **RSI-14** & **SMA-20** |
| `GET /api/v3/coins/markets?vs_currency=usd&ids=...` & `/simple/price` | Live spot prices, local FX conversion for portfolio/trade inputs, 24h % volatility quarantine checks, and 24/7 rule evaluation across 8 Solana `xStocks` (`NVDAx`, `SPYx`, `AAPLx`, `TSLAx`, `MSFTx`, `AMZNx`, `GOOGLx`, `METAx`) |
| `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` | Powers the live **Solana DEX Pool Radar** (`Raydium CLMM`, `Orca`, `Meteora`) with TVL & 24h volume alongside the **CoinGecko Spot vs. Jupiter Execution Spread Guardrail** |

*Market and on-chain pool data provided by [CoinGecko API](https://www.coingecko.com/en/api?utm_source=capdesk&utm_medium=referral).*

---

## How Solana Is Used

1. **Scoped Solana Ed25519 Agent Vault:** Generates a dedicated, server-encrypted (`AES-256-GCM`) Solana sub-wallet per user so autonomous 24/7 trades never touch or expose the user's main Phantom/Solflare private key. Supports 1-click `USDC`/`SOL` deposits via `/api/rpc`, **Solana Pay QR**, **1-click SOL Sweep**, and **Base58 key export**.
2. **Jupiter Swap API v1 Mainnet Execution + Spread Guardrail:** Routes fractional `xStocks` swaps on Solana Mainnet while comparing live Jupiter execution quotes against CoinGecko Spot in real time (blocking toxic spreads `> 2.5%`).
3. **Solana On-Chain DEX Pool Radar:** Streams live Solana pool liquidity and 24h volume across **Raydium CLMM**, **Orca Whirlpools**, and **Meteora DLMM**.
4. **`x402` Solana USDC Micropayments & Agent Registry:** Implements `HTTP 402 Payment Required` (`/api/x402/signal`) for `$0.01 USDC` on-chain signal payments on Solana alongside a machine-readable `/.well-known/agent.json` discovery card.

---

## What Was Built From 1 Dec Onwards (CoinGecko × Solana Hackathon)

CapDesk was inspired by an earlier NEAR-based concept (`VeilX-Agent`), and **the entire Solana + CoinGecko codebase in this repository was built from scratch from 1 Dec onwards** specifically for the **Long Tail: CoinGecko API Hackathon on Solana**, including:
- Complete **CoinGecko Analyst & On-Chain API** engine (`coins/markets`, 10-currency `coins/{id}/ohlc`, `simple/price` FX conversion, `RSI-14`/`SMA-20`, volatility quarantine, and Solana DEX pool radar for Raydium/Orca/Meteora)
- **Full App-Wide 10-Currency Mode** (charts, portfolio strip, spend caps, manual/DCA inputs, and local-currency AI Copilot execution)
- **Live CoinGecko Spot vs. Jupiter DEX Execution Spread Guardrail**
- **Server-side `evaluateTradeGuardrails()` engine** enforcing Hard Spend Caps (`BLOCKED_CAP_EXCEEDED`, `BLOCKED_FROZEN`), mode-separated rolling 24h/7d spend windows, live `2.5%` CoinGecko Spot vs. Jupiter spread gating, and on-chain Solana tx confirmation (`12/12` Vitest tests)
- **24/7 Server-Side Autonomous DCA & Dip-Buy Worker** (`src/instrumentation.ts` + `/api/cron/evaluate-rules` + `vercel.json`) with **Upstash Redis (`KV_REST_API`)** cloud persistence
- **Scoped Solana Ed25519 Agent Vault** (`AES-256-GCM`, 1-click USDC/SOL deposits via `/api/rpc`, Solana Pay QR, SOL sweep, gated Base58 export)
- **Authenticated MCP JSON-RPC 2.0 (`/api/mcp` with `capdesk_*` tools)** (SHA-256 hashed keys, `ping` & `notifications/initialized`, atomic Redis locks, idempotency keys), **SIWS Ed25519 wallet sessions**, **OpenAPI 3.0**, **`x402` HTTP 402 challenge demo (`/api/x402/signal`)**, and **`/.well-known/agent.json`**

---

## Launch Locally (Under 60 Seconds)

### Prerequisites
- **Node.js 20+** and **npm**
- A **CoinGecko API Key** ([coingecko.com/en/api](https://www.coingecko.com/en/api))
- A **Gemini API Key** ([aistudio.google.com](https://aistudio.google.com/)) for conversational LLM analysis

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/whale3il/Capdesk.git
cd capdesk
npm install
```

### 2. Configure `.env.local`
```bash
cp .env.example .env.local
```
```env
COINGECKO_API_KEY=your_coingecko_api_key_here
COINGECKO_API_BASE=https://pro-api.coingecko.com/api/v3
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
VEIL_VAULT_SECRET=any_long_random_32_plus_char_secret
SOLANA_RPC_URL=https://solana-rpc.publicnode.com

# Optional (auto-injected by Vercel Upstash Redis integration for serverless persistence)
# KV_REST_API_URL=
# KV_REST_API_TOKEN=
```

### 3. Run Unit Tests (`12/12` Vitest Passing) & Start
```bash
npm run test
npm run dev
```
Open **[http://localhost:3000/terminal](http://localhost:3000/terminal)** and **[http://localhost:3000/guardrails](http://localhost:3000/guardrails)**.

---

## Quick Judge Walkthrough (2 Minutes)

1. **Multi-Currency CoinGecko OHLCV + Spread Guardrail (`/terminal`):** Switch between `USD`, `NGN (₦)`, `EUR (€)`, or `INR (₹)` and watch the candlesticks, `SMA-20`, Portfolio Strip, Spend Caps, and quick prompts update live via CoinGecko API alongside the **On-Chain Spread Guardrail** and **Raydium/Orca/Meteora DEX Pools**.
2. **Test Hard Caps & Local-Currency Execution (`AI Copilot`):**
   - Click a localized quick prompt (e.g., `"Buy ₦27,000 SPYx now"` or `"Buy $20 NVDAx now"`) → executes immediately and updates **Available Cash** & **24H Cap**.
   - Type `"Buy $200 TSLAx now"` → instantly hard-blocked (`BLOCKED_CAP_EXCEEDED`).
3. **24/7 Autonomous DCA (`Trade & Rules`):** Enter an order amount in your local currency (shows live `≈ $XX.XX USDC` conversion) and click **START 24/7 DCA** — persists via Upstash Redis and runs on the server worker even when the tab is closed.
4. **Scoped Agent Vault (`Agent Vault`):** View the dedicated Ed25519 sub-wallet (`DEPOSIT USDC/SOL`, `PAY QR`, `SWEEP`, gated `EXPORT`).
5. **MCP & `x402` (`/guardrails`):** Run `Test capdesk_execute_trade($10 SPYx)`, `Test HTTP 402 Challenge`, click `Unlock Live Signal (Owner Key)` (`HTTP 200`), and inspect `/.well-known/agent.json`.

---

## Tech Stack
- **Framework:** Next.js 15 (App Router, TypeScript), Tailwind CSS, Vitest (`12/12` security, guardrail & worker tests)
- **Market Data:** CoinGecko API (10-currency `coins/{id}/ohlc`, `coins/markets`, `simple/price` FX, On-Chain Solana DEX pools)
- **Persistence:** Zero-dependency Upstash Redis REST (`KV_REST_API_*`) on Vercel Serverless + local JSON store fallback
- **AI & Agent Standards:** Gemini 2.5 Flash, Model Context Protocol (`/api/mcp`), OpenAPI 3.0, `x402` HTTP 402 Micropayments, `/.well-known/agent.json`
- **On-Chain Execution:** Solana Mainnet, Jupiter Swap API v1, AES-256-GCM Scoped Ed25519 Agent Vault, TradingView `lightweight-charts`
