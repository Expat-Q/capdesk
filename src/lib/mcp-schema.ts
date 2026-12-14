export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const DEFAULT_MCP_PROTOCOL_VERSION = "2025-11-25";

export const MCP_TOOLS = [
  {
    name: "capdesk_list_stocks",
    description:
      "List all 8 verified Solana tokenized U.S. stocks (xStocks) with live CoinGecko USD prices, 24h change, and SPL mint addresses.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "capdesk_analyze_stock",
    description:
      "Analyze a verified Solana tokenized U.S. stock using CoinGecko OHLCV candles, computing live RSI-14, SMA-20, trend, and 24h volatility risk.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        symbol: { type: "string", description: "Verified xStock symbol e.g. NVDAx, SPYx, AAPLx, TSLAx" },
        days: { type: "integer", enum: [1, 7, 30, 90], description: "OHLC lookback days (1, 7, 30, or 90)" },
      },
      required: ["symbol"],
    },
  },
  {
    name: "capdesk_get_portfolio",
    description:
      "Read the authenticated account's separated Paper Sandbox and Live Vault portfolios, active rules, guardrail caps, and rolling spend. Requires a valid x-capdesk-api-key (read_only or higher).",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "capdesk_quote_trade",
    description:
      "Fetch a live Solana Jupiter Swap buy or sell quote with expiry, minimum receive, price impact, 2-way CoinGecko spread verdict, and optional policy-aware guardrail context.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        symbol: { type: "string", description: "Verified xStock symbol e.g. SPYx, NVDAx" },
        side: { type: "string", enum: ["buy", "sell"], description: "Trade side (default: buy)" },
        amountUsd: { type: "number", minimum: 1, description: "Order notional in USD (>= 1)" },
        slippageBps: { type: "integer", minimum: 10, maximum: 500, description: "Slippage tolerance in bps (default: 100)" },
        mode: { type: "string", enum: ["paper", "live"], description: "Mode for guardrail evaluation" },
      },
      required: ["symbol", "amountUsd"],
    },
  },
  {
    name: "capdesk_execute_trade",
    description:
      "Execute a guarded buy or sell of a verified Solana xStock with durable idempotency and atomic spend reservation. Requires paper_trade (for mode='paper') or live_trade (for mode='live', disabled by default).",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        symbol: { type: "string", description: "Verified xStock symbol e.g. SPYx, NVDAx" },
        side: { type: "string", enum: ["buy", "sell"] },
        amountUsd: { type: "number", minimum: 1, description: "Order notional in USD (>= 1)" },
        mode: { type: "string", enum: ["paper", "live"], description: "Explicit execution mode (required)" },
        idempotencyKey: {
          type: "string",
          minLength: 4,
          maxLength: 128,
          description: "Required stable caller-supplied idempotency key for safe retries",
        },
      },
      required: ["symbol", "side", "amountUsd", "mode", "idempotencyKey"],
    },
  },
  {
    name: "capdesk_create_rule",
    description:
      "Create a scheduled DCA, Dip-Buy, or Take-Profit rule bound permanently to the authenticated account and explicit execution mode. Requires paper_trade (for mode='paper') or live_trade (for mode='live').",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["dca", "dip_buy", "take_profit"] },
        symbol: { type: "string", description: "Verified xStock symbol" },
        mode: { type: "string", enum: ["paper", "live"], description: "Explicit execution mode (required)" },
        amountUsd: { type: "number", minimum: 1 },
        intervalMinutes: { type: "integer", minimum: 1, maximum: 43200, description: "Required for dca (e.g. 5, 20, 60, 1440, 10080)" },
        triggerPriceUsd: { type: "number", exclusiveMinimum: 0, description: "Required for dip_buy" },
        targetPct: { type: "number", exclusiveMinimum: 0, description: "Required for take_profit" },
      },
      required: ["kind", "symbol", "mode", "amountUsd"],
    },
  },
] as const;
