import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ sealedId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const { sealedId } = await context.params;
  const body = (await request.json().catch(() => null)) as {
    patch?: Record<string, unknown>;
    note?: string;
    lockFields?: boolean;
  } | null;

  if (!body?.patch || typeof body.patch !== "object") {
    return NextResponse.json({ ok: false, error: "缺少有效的 patch 字段" }, { status: 400 });
  }

  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "catalog",
      tableName: "sealed_products",
      pkValue: decodeURIComponent(sealedId),
      patch: body.patch,
      lockFields: body.lockFields !== false,
      lockReason: "catalog_wysiwyg_sealed_edit",
      note: body.note,
    });
    return NextResponse.json({ ok: true, ...res }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(error) },
      { status: 400 },
    );
  }
}
