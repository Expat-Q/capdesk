import { NextRequest, NextResponse } from "next/server";

const RPC_UPSTREAMS = [
  process.env.SOLANA_RPC_URL?.trim(),
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
].filter((u): u is string => Boolean(u));

export async function POST(req: NextRequest) {
  try {
    const body = await req.text();
    let lastError = "All Solana RPC upstreams failed.";

    for (const url of RPC_UPSTREAMS) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(10000),
        });
        if (res.ok) {
          const text = await res.text();
          return new NextResponse(text, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        lastError = `RPC ${res.status} from ${url}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : "RPC fetch failed";
      }
    }

    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: lastError }, id: null },
      { status: 502 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        error: { code: -32603, message: err instanceof Error ? err.message : "Invalid RPC request" },
        id: null,
      },
      { status: 400 }
    );
  }
}
