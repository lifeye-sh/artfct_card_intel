import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

const BatchSchema = z.object({
  canonicalIds: z.array(z.string().min(1)).min(1).max(200),
  patch: z
    .object({
      rarity: z.string().nullable().optional(),
      card_type: z.string().nullable().optional(),
      set_id: z.string().min(1).optional(),
    })
    .refine((p) => Object.keys(p).length > 0, "请至少指定一个批量修改字段"),
  note: z.string().max(300).optional(),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const raw = await request.json().catch(() => null);
  const parsed = BatchSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "批量更新参数无效" },
      { status: 400 },
    );
  }

  try {
    let updatedCount = 0;
    let lockedFieldsTotal = 0;
    for (const cid of parsed.data.canonicalIds) {
      const res = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "cards",
        pkValue: cid,
        patch: parsed.data.patch,
        action: "batch_update",
        lockFields: true,
        lockReason: "catalog_batch_edit",
        note: parsed.data.note ?? "批量编辑主卡字段",
      });
      if (res.changedFields.length > 0) {
        updatedCount += 1;
        lockedFieldsTotal += res.lockedCount;
      }
    }
    return NextResponse.json({ ok: true, updatedCount, lockedFieldsTotal }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
