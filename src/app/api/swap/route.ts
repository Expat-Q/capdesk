import { NextRequest, NextResponse } from "next/server";
import { buildJupiterSwapTx, fetchJupiterQuote } from "@/lib/jupiter";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      account?: string;
      inputMint?: string;
      outputMint?: string;
      amount?: string;
      slippageBps?: number;
    };

    if (!body.account || !body.inputMint || !body.outputMint || !body.amount) {
      return NextResponse.json(
        { error: "INVALID_BODY", message: "account, inputMint, outputMint, and amount are required." },
        { status: 400 }
      );
    }

    const quote = await fetchJupiterQuote({
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      amount: body.amount,
      slippageBps: body.slippageBps ?? 100,
    });

    const transaction = await buildJupiterSwapTx({
      userPublicKey: body.account,
      quoteResponse: quote.rawQuoteResponse,
    });

    return NextResponse.json({ transaction, quote });
  } catch (err) {
    return NextResponse.json(
      {
        error: "SWAP_BUILD_FAILED",
        message: err instanceof Error ? err.message : "Failed to build Jupiter swap transaction.",
      },
      { status: 502 }
    );
  }
}
