import { NextResponse } from "next/server";
import { MCP_TOOLS, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "@/lib/mcp-schema";
import { isMcpLiveTradingEnabled } from "@/lib/store";

/**
 * Public MCP discovery document (kept strictly off the /api/mcp Streamable HTTP transport
 * and completely independent of private account storage).
 */
export async function GET() {
  return NextResponse.json({
    name: "capdesk-mcp",
    version: "2.1.0",
    transport: "streamable-http",
    endpoint: "/api/mcp",
    supportedProtocolVersions: SUPPORTED_MCP_PROTOCOL_VERSIONS,
    authentication: {
      header: "x-capdesk-api-key",
      defaultScope: "read_only",
      scopes: ["read_only", "paper_trade", "live_trade"],
      liveTradingEnabled: isMcpLiveTradingEnabled(),
    },
    tools: MCP_TOOLS,
  });
}
