import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { formatDbErrorMessage } from "@/lib/db";
import { executeFxSyncNow, getFxSyncSchedule } from "@/lib/fx-sync";

export const runtime = "nodejs";

const SyncRequestSchema = z
  .object({
    sourceProvider: z.enum(["auto", "hkma", "ecb_frankfurter", "open_er"]).optional(),
    refreshSummary: z.boolean().optional(),
  })
  .optional();

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const rawBody = await request.json().catch(() => ({}));
  const parsed = SyncRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "同步参数无效" },
      { status: 400 },
    );
  }

  try {
    const result = await executeFxSyncNow({
      actor: session.sub,
      trigger: "manual",
      providerOverride: parsed.data?.sourceProvider,
      refreshSummaryOverride: parsed.data?.refreshSummary,
    });
    const schedule = await getFxSyncSchedule();
    return NextResponse.json({ ...result, schedule }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}
