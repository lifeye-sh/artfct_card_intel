import { NextResponse } from "next/server";
import { getAuthConfigStatus, getCurrentAdminSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET() {
  const [session, cfg] = await Promise.all([
    getCurrentAdminSession(),
    Promise.resolve(getAuthConfigStatus()),
  ]);
  return NextResponse.json(
    {
      ok: true,
      authenticated: Boolean(session),
      actor: session?.sub ?? null,
      authConfigured: cfg.configured,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
