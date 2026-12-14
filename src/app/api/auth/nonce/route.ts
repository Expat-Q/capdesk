import { NextRequest, NextResponse } from "next/server";
import {
  createNonceToken,
  isRealSolanaWallet,
  NONCE_COOKIE_NAME,
} from "@/lib/wallet-auth";

export async function GET(req: NextRequest) {
  const wallet = (req.nextUrl.searchParams.get("wallet") || "").trim();
  if (!isRealSolanaWallet(wallet)) {
    return NextResponse.json(
      { error: "INVALID_WALLET", message: "A valid Solana wallet address is required." },
      { status: 400 }
    );
  }

  const host = req.headers.get("host") || "capdesk.expatq.lol";
  const { nonce, message, cookieToken } = createNonceToken({ wallet, host });

  const res = NextResponse.json({ wallet, nonce, message });
  res.cookies.set(NONCE_COOKIE_NAME, cookieToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 300,
  });
  return res;
}
