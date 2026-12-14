import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  createSessionToken,
  resolveSessionSecret,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  verifySessionToken,
  type AdminSessionPayload,
} from "./session-token";

export interface AuthConfigStatus {
  configured: boolean;
  adminUser: string;
}

export function getAuthConfigStatus(): AuthConfigStatus {
  const adminUser = (process.env.CARD_INTEL_ADMIN_USER ?? "admin").trim() || "admin";
  const adminPassword = (process.env.CARD_INTEL_ADMIN_PASSWORD ?? "").trim();
  return {
    configured: adminPassword.length > 0,
    adminUser,
  };
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyAdminCredentials(username: string, password: string): {
  ok: boolean;
  reason?: "not_configured" | "invalid_credentials";
  actor?: string;
} {
  const expectedUser = (process.env.CARD_INTEL_ADMIN_USER ?? "admin").trim() || "admin";
  const expectedPwd = (process.env.CARD_INTEL_ADMIN_PASSWORD ?? "").trim();
  if (!expectedPwd) {
    return { ok: false, reason: "not_configured" };
  }
  const userOk = safeStringEqual(username.trim(), expectedUser);
  const pwdOk = safeStringEqual(password, expectedPwd);
  if (!userOk || !pwdOk) {
    return { ok: false, reason: "invalid_credentials" };
  }
  return { ok: true, actor: expectedUser };
}

export async function issueAdminSessionCookie(actor: string): Promise<void> {
  const secret = resolveSessionSecret();
  if (!secret) {
    throw new Error("CARD_INTEL_ADMIN_PASSWORD or CARD_INTEL_SESSION_SECRET is not configured");
  }
  const token = await createSessionToken(actor, secret);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearAdminSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function getCurrentAdminSession(): Promise<AdminSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token, resolveSessionSecret());
}

export async function requireAdminApiSession(): Promise<
  { ok: true; session: AdminSessionPayload & { actor: string } } | { ok: false; response: NextResponse }
> {
  const session = await getCurrentAdminSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "未登录或会话已失效，请重新登录内网管理后台" },
        { status: 401 },
      ),
    };
  }
  return { ok: true, session: { ...session, actor: session.sub } };
}
