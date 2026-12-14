import { NextRequest, NextResponse } from "next/server";
import {
  createGuestSessionToken,
  getVerifiedGuestSession,
  GUEST_SESSION_COOKIE_NAME,
} from "@/lib/wallet-auth";

/**
 * Issues a server-signed HttpOnly guest session cookie for isolated Paper Sandbox usage.
 * Guest sessions are strictly paper-only and can never access /api/vault or live trading.
 */
export async function POST(req: NextRequest) {
  const existing = getVerifiedGuestSession(req);
  if (existing) {
    return NextResponse.json({ authenticated: true, guestId: existing, mode: "paper" });
  }

  const { guestId, token } = createGuestSessionToken();
  const res = NextResponse.json({ authenticated: true, guestId, mode: "paper" });
  res.cookies.set(GUEST_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 24 * 60 * 60,
  });
  return res;
}
