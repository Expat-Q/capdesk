import crypto from "crypto";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { SOLANA_STOCKS, SOL_MINT, USDC_MINT } from "./stocks";
import { buildJupiterSwapTx, fetchJupiterQuote } from "./jupiter";

const SOLANA_RPC =
  process.env.SOLANA_RPC_URL?.trim() || "https://solana-rpc.publicnode.com";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let leadingZeros = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) {
    leadingZeros += "1";
  }
  return leadingZeros + digits.reverse().map((d) => BASE58_ALPHABET[d]).join("");
}

export function exportVaultPrivateKeyBase58(encryptedSecretKey: string): string {
  const secret = decryptSecretKey(encryptedSecretKey);
  return encodeBase58(secret);
}

function getEncryptionKey(): Buffer {
  const secret =
    process.env.VEIL_VAULT_SECRET?.trim() ||
    process.env.COINGECKO_API_KEY?.trim() ||
    "capdesk-local-dev-vault-key-change-in-prod";
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptSecretKey(secretKey: Uint8Array): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(secretKey)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecretKey(payload: string): Uint8Array {
  const [ivHex, tagHex, dataHex] = payload.split(":");
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error("Invalid encrypted vault key format.");
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(ivHex, "hex")
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return new Uint8Array(decrypted);
}

export function provisionScopedAgentVault(): {
  publicKey: string;
  encryptedSecretKey: string;
  createdAt: number;
} {
  const kp = Keypair.generate();
  return {
    publicKey: kp.publicKey.toBase58(),
    encryptedSecretKey: encryptSecretKey(kp.secretKey),
    createdAt: Date.now(),
  };
}

export interface VaultBalances {
  sol: number;
  usdc: number;
  stocks: Record<string, number>;
}

export async function fetchVaultOnChainBalances(vaultPublicKey: string): Promise<VaultBalances> {
  const conn = new Connection(SOLANA_RPC, "confirmed");
  const owner = new PublicKey(vaultPublicKey);
  const stocks: Record<string, number> = {};
  let sol = 0;
  let usdc = 0;

  try {
    const lamports = await conn.getBalance(owner, "confirmed");
    sol = lamports / 1e9;
  } catch {
    // Non-fatal
  }

  try {
    const parsed = await conn.getParsedTokenAccountsByOwner(owner, {
      programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    });
    const stockByMint = new Map(SOLANA_STOCKS.map((s) => [s.mint, s.symbol]));

    for (const acc of parsed.value) {
      const info = acc.account.data.parsed?.info;
      const mint = info?.mint as string | undefined;
      const uiAmount = Number(info?.tokenAmount?.uiAmount ?? 0);
      if (!mint || uiAmount <= 0) continue;
      if (mint === USDC_MINT) usdc += uiAmount;
      const stockSym = stockByMint.get(mint);
      if (stockSym) stocks[stockSym] = (stocks[stockSym] ?? 0) + uiAmount;
    }
  } catch {
    // Non-fatal
  }

  return { sol, usdc, stocks };
}

export async function executeAutonomousVaultSwap(params: {
  encryptedSecretKey: string;
  inputMint: string;
  outputMint: string;
  rawAmount: string;
  slippageBps?: number;
}): Promise<{ txSig: string; outAmount: string; routeLabel: string }> {
  const secret = decryptSecretKey(params.encryptedSecretKey);
  const kp = Keypair.fromSecretKey(secret);
  const conn = new Connection(SOLANA_RPC, "confirmed");

  const quote = await fetchJupiterQuote({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.rawAmount,
    slippageBps: params.slippageBps ?? 100,
  });

  const swapB64 = await buildJupiterSwapTx({
    userPublicKey: kp.publicKey.toBase58(),
    quoteResponse: quote.rawQuoteResponse,
  });

  const tx = VersionedTransaction.deserialize(Buffer.from(swapB64, "base64"));
  tx.sign([kp]);

  const txSig = await conn.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    maxRetries: 2,
  });

  return {
    txSig,
    outAmount: quote.outAmount,
    routeLabel: quote.routeLabel,
  };
}

export async function sweepVaultSolToOwner(params: {
  encryptedSecretKey: string;
  destinationAddress: string;
}): Promise<{ txSig: string; sweptSol: number }> {
  const secret = decryptSecretKey(params.encryptedSecretKey);
  const kp = Keypair.fromSecretKey(secret);
  const conn = new Connection(SOLANA_RPC, "confirmed");
  const dest = new PublicKey(params.destinationAddress);

  const balance = await conn.getBalance(kp.publicKey, "confirmed");
  const feeReserve = 10_000; // 0.00001 SOL fee buffer
  if (balance <= feeReserve) {
    throw new Error("Vault has insufficient SOL balance to sweep.");
  }

  const sendLamports = balance - feeReserve;
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: kp.publicKey,
      toPubkey: dest,
      lamports: sendLamports,
    })
  );
  const latest = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = kp.publicKey;
  tx.sign(kp);

  const txSig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  return { txSig, sweptSol: sendLamports / 1e9 };
}

export { SOL_MINT };
