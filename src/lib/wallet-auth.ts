import crypto from "crypto";
import { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";

export const SESSION_COOKIE_NAME = "capdesk_session";
export const NONCE_COOKIE_NAME = "capdesk_nonce";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function isRealSolanaWallet(accountId: string): boolean {
  const clean = (accountId || "").trim();
  if (!clean || clean === "paper-demo" || clean.startsWith("guest_")) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(clean)) return false;
  try {
    const pk = new PublicKey(clean);
    return pk.toBytes().length === 32;
  } catch {
    return false;
  }
}

function getSessionSecret(): Buffer {
  const secret =
    process.env.CAPDESK_SESSION_SECRET?.trim() ||
    process.env.VEIL_VAULT_SECRET?.trim() ||
    "";
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("VEIL_VAULT_SECRET or CAPDESK_SESSION_SECRET must be set in production.");
    }
    return crypto.createHash("sha256").update("capdesk-local-dev-session-secret").digest();
  }
  return crypto.createHash("sha256").update(`session:${secret}`).digest();
}

function signPayload(payloadObj: Record<string, unknown>): string {
  const b64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(b64).digest("base64url");
  return `${b64}.${sig}`;
}

function verifySignedToken<T extends { exp?: number }>(token: string | undefined): T | null {
  if (!token || !token.includes(".")) return null;
  const [b64, sig] = token.split(".");
  if (!b64 || !sig) return null;
  try {
    const expected = crypto.createHmac("sha256", getSessionSecret()).update(b64).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as T;
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function createNonceToken(params: { wallet: string; host: string }): {
  nonce: string;
  message: string;
  cookieToken: string;
} {
  const nonce = crypto.randomBytes(16).toString("hex");
  const issuedAt = new Date().toISOString();
  const exp = Date.now() + 5 * 60_000; // 5 minutes
  const message = [
    `Sign in to CapDesk (${params.host})`,
    `Wallet: ${params.wallet}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    "This signature proves wallet ownership for your CapDesk session and never authorizes a transaction.",
  ].join("\n");

  const cookieToken = signPayload({ wallet: params.wallet, nonce, host: params.host, message, exp });
  return { nonce, message, cookieToken };
}

export function verifyNonceCookie(token: string | undefined): {
  wallet: string;
  nonce: string;
  host: string;
  message: string;
  exp: number;
} | null {
  return verifySignedToken(token);
}

export function createSessionToken(wallet: string): string {
  const exp = Date.now() + 12 * 60 * 60_000; // 12 hours
  return signPayload({ wallet, exp });
}

export function verifySolanaEd25519Signature(params: {
  walletBase58: string;
  message: string;
  signatureBase64: string;
}): boolean {
  try {
    const pkBytes = Buffer.from(new PublicKey(params.walletBase58).toBytes());
    if (pkBytes.length !== 32) return false;
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, pkBytes]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    const msgBytes = Buffer.from(params.message, "utf8");
    const sigBytes = Buffer.from(params.signatureBase64, "base64");
    if (sigBytes.length !== 64) return false;
    return crypto.verify(null, msgBytes, keyObj, sigBytes);
  } catch {
    return false;
  }
}

export function getVerifiedSessionWallet(req: NextRequest): string | null {
  const raw = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const parsed = verifySignedToken<{ wallet?: string; exp?: number }>(raw);
  if (!parsed?.wallet || !isRealSolanaWallet(parsed.wallet)) return null;
  return parsed.wallet;
}

export function resolveAuthorizedAccount(
  req: NextRequest,
  requestedAccountId?: string
):
  | { ok: true; accountId: string; isVerifiedWallet: boolean }
  | { ok: false; status: number; error: string; message: string } {
  const sessionWallet = getVerifiedSessionWallet(req);
  const reqId = (requestedAccountId || "").trim();

  if (reqId && isRealSolanaWallet(reqId)) {
    if (!sessionWallet || sessionWallet !== reqId) {
      return {
        ok: false,
        status: 401,
        error: "WALLET_AUTH_REQUIRED",
        message: "Sign the one-time CapDesk wallet challenge to verify ownership of this Solana wallet.",
      };
    }
    return { ok: true, accountId: sessionWallet, isVerifiedWallet: true };
  }

  if (sessionWallet && (!reqId || reqId === "paper-demo")) {
    return { ok: true, accountId: sessionWallet, isVerifiedWallet: true };
  }

  // Isolated guest paper sandbox (never allowed on /api/vault or live mode)
  if (reqId.startsWith("guest_") && reqId.length >= 10 && reqId.length <= 48) {
    return { ok: true, accountId: reqId, isVerifiedWallet: false };
  }

  return { ok: true, accountId: "paper-demo", isVerifiedWallet: false };
}

export function hashMcpApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey.trim()).digest("hex");
}
