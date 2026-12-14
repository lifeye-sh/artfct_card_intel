import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { unlockManualOverrides } from "@/lib/audit";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

const UnlockSchema = z.object({
  targets: z
    .array(
      z.object({
        schemaName: z.string().min(1),
        tableName: z.string().min(1),
        recordPk: z.string().min(1),
        fieldName: z.string().min(1),
      }),
    )
    .min(1, "请至少选择一条锁定记录"),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const raw = await request.json().catch(() => null);
  const parsed = UnlockSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "参数格式不正确" },
      { status: 400 },
    );
  }
  try {
    const unlockedCount = await unlockManualOverrides(parsed.data.targets);
    return NextResponse.json({ ok: true, unlockedCount }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(error) },
      { status: 500 },
    );
  }
}
