import { NextRequest, NextResponse } from "next/server";
import {
  createSessionToken,
  isRealSolanaWallet,
  NONCE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  verifyNonceCookie,
  verifySolanaEd25519Signature,
} from "@/lib/wallet-auth";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      wallet?: string;
      signatureBase64?: string;
    };

    const wallet = (body.wallet || "").trim();
    const signatureBase64 = (body.signatureBase64 || "").trim();
    if (!isRealSolanaWallet(wallet) || !signatureBase64) {
      return NextResponse.json(
        { error: "INVALID_REQUEST", message: "Wallet address and base64 signature are required." },
        { status: 400 }
      );
    }

    const noncePayload = verifyNonceCookie(req.cookies.get(NONCE_COOKIE_NAME)?.value);
    if (!noncePayload || noncePayload.wallet !== wallet) {
      return NextResponse.json(
        { error: "NONCE_EXPIRED", message: "Wallet challenge expired or mismatched. Please retry." },
        { status: 401 }
      );
    }

    const valid = verifySolanaEd25519Signature({
      walletBase58: wallet,
      message: noncePayload.message,
      signatureBase64,
    });
    if (!valid) {
      return NextResponse.json(
        { error: "INVALID_SIGNATURE", message: "Solana wallet signature verification failed." },
        { status: 401 }
      );
    }

    const sessionToken = createSessionToken(wallet);
    const res = NextResponse.json({ authenticated: true, wallet });
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 12 * 60 * 60,
    });
    res.cookies.delete(NONCE_COOKIE_NAME);
    return res;
  } catch (err) {
    return NextResponse.json(
      { error: "AUTH_ERROR", message: err instanceof Error ? err.message : "Authentication failed." },
      { status: 500 }
    );
  }
}
