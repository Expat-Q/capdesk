import { NextRequest, NextResponse } from "next/server";
import { fetchJupiterQuote } from "@/lib/jupiter";

export async function GET(req: NextRequest) {
  try {
    const inputMint = req.nextUrl.searchParams.get("inputMint");
    const outputMint = req.nextUrl.searchParams.get("outputMint");
    const amount = req.nextUrl.searchParams.get("amount");
    const slippageBps = Number(req.nextUrl.searchParams.get("slippageBps") ?? "100");

    if (!inputMint || !outputMint || !amount) {
      return NextResponse.json(
        { error: "INVALID_PARAMS", message: "inputMint, outputMint, and amount are required." },
        { status: 400 }
      );
    }

    const quote = await fetchJupiterQuote({ inputMint, outputMint, amount, slippageBps });
    return NextResponse.json(quote);
  } catch (err) {
    return NextResponse.json(
      {
        error: "QUOTE_FAILED",
        message: err instanceof Error ? err.message : "Failed to fetch Jupiter quote.",
      },
      { status: 502 }
    );
  }
}
