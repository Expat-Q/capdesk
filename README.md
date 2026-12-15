<p align="center">
  <img src="public/capdesk-logo.jpg" alt="CapDesk Logo" width="96" />
</p>

<h1 align="center">CapDesk</h1>

<p align="center">
  <strong>Hard-Capped Autonomous U.S. Stocks Trading Desk on Solana — Powered by CoinGecko API</strong>
</p>

<p align="center">
  <a href="https://capdesk.expatq.lol/"><img src="https://img.shields.io/badge/Live_App-capdesk.expatq.lol-10B981?style=for-the-badge" alt="Live App" /></a>
  <a href="https://x.com/Zanny_Q/status/2132117113825300552?a=9qejPyPaQbDqsl1-nCY&s=20"><img src="https://img.shields.io/badge/Demo_Video-Watch_on_X-0F172A?style=for-the-badge&logo=x" alt="Demo Video" /></a>
  <img src="https://img.shields.io/badge/Track-AI_Agents_(CoinGecko_×_Solana)-2563EB?style=for-the-badge" alt="Hackathon Track" />
  <img src="https://img.shields.io/badge/Vitest-19%2F19_Passing-10B981?style=for-the-badge" alt="Tests Passing" />
</p>

> **Long Tail: A CoinGecko API Hackathon on Solana — AI Agents Track**
>
> **CapDesk** lets global users trade **13 verified tokenized U.S. stocks (`xStocks`)** autonomously 24/7 on Solana **in their own local currency** — **without ever handing an AI agent custody of their main wallet keys**. CoinGecko Multi-Currency OHLCV, Spot, and On-Chain DEX Pool APIs act as a deterministic safety oracle in front of server-enforced spend caps, a wallet-bound Scoped Ed25519 Agent Vault, a 24/7 DCA/Dip-Buy worker, and an authenticated Streamable HTTP MCP server (`capdesk_*`).

---

## Quick Links

| Resource | Link |
| :--- | :--- |
| **Live Production App** | [https://capdesk.expatq.lol/](https://capdesk.expatq.lol/) |
| **3-Minute Demo Video** | [Watch on X](https://x.com/Zanny_Q/status/2132117113825300552?a=9qejPyPaQbDqsl1-nCY&s=20) |
| **GitHub Repository** | [https://github.com/whale3il/Capdesk](https://github.com/whale3il/Capdesk) |
| **MCP Discovery Endpoint** | `GET https://capdesk.expatq.lol/api/mcp/discovery` |
| **Agent Card (`agent.json`)** | `GET https://capdesk.expatq.lol/.well-known/agent.json` |
| **OpenAPI 3.0 Spec** | `GET https://capdesk.expatq.lol/api/openapi.json` |

---

## The Problem vs. Our Solution

Autonomous crypto trading agents fail real users for two concrete reasons:

| Failure Mode Today | How CapDesk Solves It |
| :--- | :--- |
| **1. Data Blindness & USD-Only Terminals:** Agents reading raw on-chain DEX quotes alone miss 24h stock volatility spikes, toxic spread deviations against global spot, and thin DEX pool depth — while USD-only UX locks out savers earning in Naira, Rupees, Euros, or Pesos. | **CoinGecko Deterministic Safety Oracle + 10-Currency UX:** Streams CoinGecko OHLCV, RSI-14, SMA-20, 24h volatility, Raydium/Orca/Meteora pool liquidity, and live FX across **10 global currencies** (`USD`, `NGN`, `EUR`, `GBP`, `INR`, `BRL`, `ARS`, `TRY`, `PHP`, `MXN`). Live buys automatically check **CoinGecko Spot vs. Jupiter Execution Spread (`> 2.5%` blocked)**. |
| **2. Unbounded Key Custody:** Giving an LLM agent your main Phantom/Solflare wallet key means a single prompt hallucination, stale quote, or overlapping cron retry can drain your entire account. | **Scoped Agent Vault + Server-Enforced Hard Caps:** Each verified wallet provisions a dedicated `AES-256-GCM` encrypted Ed25519 sub-wallet funded only with your chosen allowance. Hard **Emergency Freeze**, **Rolling 24h/7d Spend Caps**, **Per-Tx Human-in-the-Loop Quarantine**, **atomic owner-checked locks**, and **durable idempotency keys** are enforced server-side before any transaction signs. |

---

## System Architecture & Execution Safety Flow

```mermaid
flowchart TD
    U["User / External AI Agent (Claude, Cursor, Copilot)"] --> AUTH["Auth Layer: SIWS Ed25519 Session OR Scoped SHA-256 MCP Key"]
    AUTH --> ORCH["Shared Execution & Policy Service (execution-service.ts)"]

    CG["CoinGecko Analyst & On-Chain APIs"] -->|OHLCV + RSI-14 + SMA-20 + 10-Currency FX| ORCH
    CG -->|Raydium / Orca / Meteora Pool Liquidity| ORCH
    JUP["Jupiter Swap API v1"] -->|Fresh Quote + lastValidBlockHeight| ORCH

    ORCH --> GATE{"evaluateTradeGuardrails()"}
    GATE -->|Frozen / Cap Exceeded / Spread > 2.5%| BLOCK["Hard Reject (No Broadcast)"]
    GATE -->|Over Per-Tx Ceiling or Volatility Spike| QUAR["Amber HitL Quarantine (Actionable Approval)"]
    GATE -->|Within Policy| LOCK["Atomic Owner-Checked Redis Lock + Spend Reservation"]

    LOCK --> MODE{"Execution Mode"}
    MODE -->|Paper Default| PAPER["Isolated Paper Ledger (Separate Cash & Holdings)"]
    MODE -->|Live Opt-In| VAULT["Scoped Ed25519 Agent Vault (AES-256-GCM)"]
    VAULT --> SOL["Solana Mainnet Broadcast + Reconciliation (confirmed / expired / outcome_unknown)"]
```

---

## Product Screenshots

| Gemini Copilot + Live Multi-Currency CoinGecko Chart | 24/7 Autonomous DCA & Dip-Buy Rules |
| :---: | :---: |
| ![CapDesk AI Copilot](docs/screenshots/01-copilot-terminal.png) | ![CapDesk 24/7 DCA Rules](docs/screenshots/02-24x7-dca-rules.png) |

| Scoped Ed25519 Solana Agent Vault | Guardrails, Authenticated MCP & x402 |
| :---: | :---: |
| ![CapDesk Scoped Agent Vault](docs/screenshots/03-scoped-agent-vault.png) | ![CapDesk Guardrails MCP x402](docs/screenshots/04-guardrails-mcp-x402.png) |

---

## How CoinGecko API Is Used

Every CoinGecko call is server-proxied with TTL caching so API keys never reach the browser.

| CoinGecko Endpoint | What It Drives Inside CapDesk |
| :--- | :--- |
| `GET /api/v3/coins/{id}/ohlc?vs_currency={fiat}&days={1\|7\|30\|90}` | Renders TradingView `lightweight-charts` candlesticks across **10 native currencies** (`USD`, `NGN`, `EUR`, `GBP`, `INR`, `BRL`, `ARS`, `TRY`, `PHP`, `MXN`) and computes server-side **RSI-14** & **SMA-20**. |
| `GET /api/v3/coins/markets?vs_currency=usd&ids=...` | Live spot prices, 24h volume, 24h volatility quarantine thresholds, and 24/7 rule evaluation across all **13 Solana `xStocks`**. |
| `GET /api/v3/simple/price?ids=usd-coin&vs_currencies={fiat}` | Real-time local FX rates driving app-wide currency formatting, compact cap meters, manual/DCA inputs, and explicit local-currency Copilot parsing (`"Buy ₦27,000 SPYx"`). |
| `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` | Powers the live **Solana DEX Pool Radar** (`Raydium CLMM`, `Orca`, `Meteora`) showing live TVL, 24h pool volume, and **CoinGecko Spot vs. Jupiter Spread Protection**. |

*Market data and on-chain DEX pool intelligence provided by [CoinGecko API](https://www.coingecko.com/en/api?utm_source=capdesk&utm_medium=referral).*

---

## How Solana Is Used

1. **13 Verified Solana Mainnet Tokenized Equities (`xStocks`):** Live pricing, technical analysis, search, and Jupiter routing across 13 SPL equity mints.
2. **Wallet-Bound Scoped Ed25519 Agent Vault:** Provisions an `AES-256-GCM` encrypted sub-wallet per verified Solana wallet (`VEIL_VAULT_SECRET`, fail-closed in production). Supports 1-click `USDC`/`SOL` deposits via server-proxied `/api/rpc`, Solana Pay QR, 1-click SOL sweep back to owner, and owner-verified Base58 export.
3. **Separate Paper vs. Live Mode:** Switching to **Live Solana** hides all paper balances and displays real on-chain **Main Wallet** (`USDC` + `SOL`), **Scoped Agent Vault** (`USDC` + `SOL`), and reconciled on-chain **xStock** holdings.
4. **Jupiter Swap API v1 + Exact-Quote Spread Guardrail:** Fetches fresh quotes with `lastValidBlockHeight`, enforces CoinGecko Spot vs. executable spread protection, and reconciles confirmed vault token deltas & fees.
5. **`x402` HTTP 402 Challenge Demo (`/api/x402/signal`) & `/.well-known/agent.json`:** Demonstrates machine-readable agent discovery and `HTTP 402` payment challenges (unlockable with an owner MCP key; external `X-PAYMENT` settlement requires an x402 Solana facilitator).

### Supported Verified Solana Mainnet `xStocks` (13 Assets)

| Stock / ETF | Symbol | CoinGecko ID | Verified Solana SPL Mint | Decimals |
| :--- | :--- | :--- | :--- | :---: |
| NVIDIA | `NVDAx` | `nvidia-xstock` | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh` | 8 |
| S&P 500 Index | `SPYx` | `sp500-xstock` | `XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W` | 8 |
| Nasdaq 100 ETF | `QQQx` | `nasdaq-xstock` | `Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ` | 8 |
| Apple | `AAPLx` | `apple-xstock` | `XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp` | 8 |
| Tesla | `TSLAx` | `tesla-xstock` | `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB` | 8 |
| Microsoft | `MSFTx` | `microsoft-xstock` | `XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX` | 8 |
| Amazon | `AMZNx` | `amazon-xstock` | `Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg` | 8 |
| Alphabet (Google) | `GOOGLx` | `alphabet-xstock` | `XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN` | 8 |
| Meta | `METAx` | `meta-xstock` | `Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu` | 8 |
| Coinbase | `COINx` | `coinbase-xstock` | `Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu` | 8 |
| Strategy (MicroStrategy) | `MSTRx` | `microstrategy-xstock` | `XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ` | 8 |
| Circle | `CRCLx` | `circle-xstock` | `XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1` | 8 |
| Gold Trust ETF | `GLDx` | `gold-xstock` | `Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re` | 8 |

---

## Security & Trade Integrity Guarantees

CapDesk underwent multiple security & execution-integrity hardening passes:

- **Account Isolation & SIWS Wallet Auth:** Every private read/mutation derives the account from a verified Ed25519 Solana wallet session cookie (`/api/auth/nonce` → `/api/auth/verify`) or an authenticated guest paper session (`/api/auth/guest`). Caller-supplied foreign account IDs are rejected.
- **Scoped, Expiring, Revocable MCP Keys (`read_only` Default):** Keys are stored strictly as SHA-256 hashes (raw secret shown once at issuance, redacted everywhere else). Scopes are `read_only` (default), `paper_trade`, and `live_trade` (requires explicit owner opt-in + server env `CAPDESK_ENABLE_MCP_LIVE_TRADING=true`, **disabled by default**). Paper keys and paper rules never silently upgrade to live when an account toggles mode.
- **Durable Idempotency & Atomic Locking:** `capdesk_execute_trade` requires a stable `idempotencyKey` (4–128 chars). Matching retries return/reconcile the original execution; conflicting payload reuse is rejected. Concurrency uses Redis `SET NX EX` with Lua owner-checked lock release and pre-write lock fencing.
- **Ambiguous Broadcast Reconciliation:** Before broadcasting a live transaction, CapDesk persists the execution record with the signed transaction's actual `recentBlockhash` and Jupiter's `lastValidBlockHeight`. RPC send timeouts transition to `outcome_unknown` (retaining the spend reservation and preventing any replacement broadcast) until chain reconciliation confirms, fails, or establishes `currentBlockHeight > lastValidBlockHeight` expiry.
- **Scheduled Rule Origin & Toggle Recheck:** Before executing any MCP-created live rule, the worker re-verifies the originating key's validity, scope, bound account/mode, and the global live MCP toggle — pausing the rule without advancing `nextRunAt` if the toggle is off.
- **Paper-Only Guardrails Playground:** The `/guardrails` test action runs through `/api/playground/test-trade` (server-enforced dry-run / paper-only) and can never reach the live signer.

---

## Public Agent & MCP Endpoints (`curl` Ready)

### 1. Discover Tools & Capabilities (No Auth Required)
```bash
curl -s https://capdesk.expatq.lol/api/mcp/discovery | jq .
curl -s https://capdesk.expatq.lol/.well-known/agent.json | jq .
```

### 2. Call Streamable HTTP MCP (`POST /api/mcp`) — Read-Only Setup First
Issue a `read_only` key in `/guardrails`, then connect any MCP-compliant client (verified with the official `@modelcontextprotocol/sdk`):
```bash
# Handshake
curl -s -X POST https://capdesk.expatq.lol/api/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"judge-cli","version":"1.0.0"}}}'

# Analyze NVDAx using live CoinGecko indicators (public read tool)
curl -s -X POST https://capdesk.expatq.lol/api/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"capdesk_analyze_stock","arguments":{"symbol":"NVDAx","days":30,"currency":"NGN"}}}'

# Authenticated portfolio read (scoped read_only key)
curl -s -X POST https://capdesk.expatq.lol/api/mcp \
  -H "Content-Type: application/json" \
  -H "x-capdesk-api-key: capdesk_YOUR_READ_ONLY_KEY" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"capdesk_get_portfolio","arguments":{}}}'
```

### 3. `x402` HTTP 402 Payment Challenge Demo
```bash
# Returns HTTP 402 Payment Required with Solana USDC challenge headers
curl -i "https://capdesk.expatq.lol/api/x402/signal?symbol=NVDAx"
```

---

## What Was Built From 1 Dec Onwards

CapDesk was inspired by an earlier NEAR concept (`VeilX-Agent`); **the entire Solana + CoinGecko codebase in this repository was written from scratch from 1 Dec onwards** specifically for the **Long Tail: CoinGecko API Hackathon on Solana**:
- Full CoinGecko Analyst & On-Chain API engine (`coins/{id}/ohlc`, `coins/markets`, `simple/price`, Solana DEX pools, RSI-14/SMA-20, 10-currency FX) across **13 verified Solana xStocks**
- Server-side `evaluateTradeGuardrails()`, shared `execution-service.ts`, durable idempotency, atomic Lua Redis locking, and ambiguous-send reconciliation
- Wallet-bound `AES-256-GCM` Scoped Ed25519 Agent Vault + Live Wallet & Vault balance tracking
- 24/7 Server DCA / Dip-Buy / Take-Profit worker + authenticated `/api/cron/evaluate-rules`
- Streamable HTTP MCP (`/api/mcp` + `/api/mcp/discovery`), OpenAPI 3.0, `x402` demo, `/.well-known/agent.json`, and **19 automated Vitest tests**

---

## Local Setup & Automated Verification (Under 60 Seconds)

### Prerequisites
- **Node.js 20+** and **npm**
- A **CoinGecko API Key** ([coingecko.com/en/api](https://www.coingecko.com/en/api))
- A **Gemini API Key** ([aistudio.google.com](https://aistudio.google.com/)) for conversational LLM responses

### 1. Clone, Install & Configure
```bash
git clone https://github.com/whale3il/Capdesk.git
cd Capdesk
npm ci
cp .env.example .env.local
```

```env
COINGECKO_API_KEY=your_coingecko_api_key_here
COINGECKO_API_BASE=https://pro-api.coingecko.com/api/v3
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
VEIL_VAULT_SECRET=replace_with_a_long_random_32_plus_char_secret
SOLANA_RPC_URL=https://solana-rpc.publicnode.com

# Optional — Upstash Redis (KV) for serverless persistence & atomic distributed locks
# KV_REST_API_URL=
# KV_REST_API_TOKEN=
# CRON_SECRET=replace_with_a_random_cron_secret
# CAPDESK_ENABLE_MCP_LIVE_TRADING=false   # Disabled by default for safety
```

### 2. Run Automated Tests (Zero Secrets Required — Broadcasting Hard-Blocked)
```bash
npm test                                  # 3 files, 19/19 Vitest tests passing
npx tsc --noEmit --incremental false      # 0 TypeScript errors
npm run build                             # Production Next.js build (27 routes)
npm run dev                               # http://localhost:3000/terminal
```

---

## 2-Minute Judge Walkthrough

1. **10-Currency Terminal & 13 xStocks (`/terminal`):** Open the stock selector (search across 13 xStocks) and switch currencies (`USD` → `NGN`, `EUR`, or `INR`) using the custom currency dropdown. Watch candlesticks, `SMA-20`, portfolio metrics, and spend caps convert cleanly with zero text overflow.
2. **Hard Spend Caps & Copilot (`AI Copilot` tab):**
   - Run `"Buy ₦27,000 SPYx now"` (or `"Buy $20 NVDAx now"`) → auto-approves under cap and updates rolling 24h spend.
   - Run `"Buy $200 TSLAx now"` → immediately hard-blocked (`BLOCKED_CAP_EXCEEDED`).
3. **24/7 Autonomous DCA (`Trade & Rules` tab):** Create a 5m or 20m DCA rule in local currency (`≈ $XX.XX USDC`) and click **Run Due DCA Now** to watch deterministic execution & activity logging.
4. **Live Mode Separation & Scoped Vault (`Agent Vault` tab):** Connect Phantom/Solflare, toggle **Live Solana**, and verify paper balances disappear — replaced by real on-chain **Main Wallet**, **Scoped Agent Vault**, and reconciled **Live xStocks**.
5. **MCP & `x402` (`/guardrails`):** Issue a `read_only` MCP key, run the server-enforced paper-only **Test Trade** button, trigger the `HTTP 402` signal challenge, and inspect `/api/mcp/discovery`.

---

## Deployment & Operational Notes

- **External 1-Minute Scheduler:** Vercel Hobby's `vercel.json` cron runs once daily. For minute-level `5m`/`20m` DCA rules in production, configure an external 1-minute scheduler (e.g., `cron-job.org`) to ping `GET https://<your-domain>/api/cron/evaluate-rules` with header `Authorization: Bearer <CRON_SECRET>`.
- **Live MCP Guard:** `CAPDESK_ENABLE_MCP_LIVE_TRADING` is intentionally disabled by default (`false`). Paper sandbox and read-only MCP work out of the box without exposing live signing keys.

---

## Tech Stack
- **Frontend & API:** Next.js 15 (App Router, TypeScript), Tailwind CSS, TradingView `lightweight-charts`
- **Market Data:** CoinGecko API (`coins/{id}/ohlc`, `coins/markets`, `simple/price`, On-Chain Solana DEX pools)
- **Solana & Execution:** `@solana/web3.js`, `@solana/wallet-adapter-react`, Jupiter Swap API v1, `AES-256-GCM` Ed25519 Agent Vault
- **AI & Protocols:** Gemini 2.5 Flash, Streamable HTTP MCP (`2025-11-25`), OpenAPI 3.0, `x402`, `/.well-known/agent.json`
- **Persistence & Testing:** Upstash Redis REST (`KV_REST_API_*`) with Lua owner-checked locking, Vitest (`19/19` tests)
