import { NextResponse } from "next/server";
import { NONCE_COOKIE_NAME, SESSION_COOKIE_NAME } from "@/lib/wallet-auth";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE_NAME);
  res.cookies.delete(NONCE_COOKIE_NAME);
  return res;
}
