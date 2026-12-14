import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { formatDbErrorMessage } from "@/lib/db";
import {
  ensureFxSchedulerStarted,
  getFxSyncSchedule,
  updateFxSyncSchedule,
} from "@/lib/fx-sync";

export const runtime = "nodejs";

const UpdateScheduleSchema = z.object({
  enabled: z.boolean().optional(),
  runTimeHhmm: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "时间格式须为 HH:MM（如 09:30）")
    .optional(),
  timezone: z.string().min(2).max(64).optional(),
  sourceProvider: z.enum(["auto", "hkma", "ecb_frankfurter", "open_er"]).optional(),
  currencies: z.array(z.string().min(3).max(8)).min(1).optional(),
  autoRefreshSummary: z.boolean().optional(),
});

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  try {
    ensureFxSchedulerStarted();
    const schedule = await getFxSyncSchedule();
    return NextResponse.json(
      { ok: true, schedule },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = UpdateScheduleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "定时配置参数无效" },
      { status: 400 },
    );
  }

  try {
    const schedule = await updateFxSyncSchedule(parsed.data, session.sub);
    return NextResponse.json({ ok: true, schedule }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
