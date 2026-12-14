export const SESSION_COOKIE_NAME = "card_intel_admin_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export interface AdminSessionPayload {
  sub: string;
  role: "admin";
  iat: number;
  exp: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function signHmacSha256(message: string, secret: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return new Uint8Array(sig);
}

export function resolveSessionSecret(): string | null {
  const explicit = (process.env.CARD_INTEL_SESSION_SECRET ?? "").trim();
  if (explicit.length >= 16) return explicit;
  const pwd = (process.env.CARD_INTEL_ADMIN_PASSWORD ?? "").trim();
  if (pwd.length > 0) {
    // Derive a deterministic local signing secret from env password when explicit secret is omitted
    return `card-intel-local-session-v1:${pwd}`;
  }
  return null;
}

export async function createSessionToken(
  username: string,
  secret: string,
  nowEpochSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const payload: AdminSessionPayload = {
    sub: username,
    role: "admin",
    iat: nowEpochSec,
    exp: nowEpochSec + SESSION_TTL_SECONDS,
  };
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigBytes = await signHmacSha256(payloadB64, secret);
  const sigB64 = bytesToBase64Url(sigBytes);
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionToken(
  token: string | undefined | null,
  secret: string | null,
  nowEpochSec = Math.floor(Date.now() / 1000),
): Promise<AdminSessionPayload | null> {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const providedSig = base64UrlToBytes(sigB64);
  if (!providedSig) return null;

  const expectedSig = await signHmacSha256(payloadB64, secret);
  if (!constantTimeEqual(providedSig, expectedSig)) return null;

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<AdminSessionPayload>;
    if (
      typeof parsed.sub !== "string" ||
      !parsed.sub.trim() ||
      parsed.role !== "admin" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowEpochSec
    ) {
      return null;
    }
    return parsed as AdminSessionPayload;
  } catch {
    return null;
  }
}
