import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord, recordAuditLog } from "@/lib/audit";
import { formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

const CreateVariantSchema = z.object({
  variantCanonicalId: z.string().min(3).max(64),
  variantLabel: z.string().min(1).max(128),
  variantName: z.string().max(200).nullable().optional(),
  finish: z.string().max(64).nullable().optional(),
  printEdition: z.string().max(64).nullable().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ canonicalId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const { canonicalId } = await context.params;
  const baseCid = decodeURIComponent(canonicalId);
  const parsed = CreateVariantSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "变体参数无效" },
      { status: 400 },
    );
  }

  try {
    const d = parsed.data;
    const created = await withTransaction(async (client) => {
      const ins = await client.query<Record<string, unknown>>(
        `
        INSERT INTO catalog.card_variants (
          variant_canonical_id, base_canonical_id, variant_label, variant_name,
          finish, print_edition, image_path, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NULL, NOW())
        RETURNING *
        `,
        [
          d.variantCanonicalId.trim(),
          baseCid,
          d.variantLabel.trim(),
          d.variantName ?? null,
          d.finish ?? null,
          d.printEdition ?? null,
        ],
      );
      await recordAuditLog(client, {
        actor: session.sub,
        action: "create",
        schemaName: "catalog",
        tableName: "card_variants",
        recordPk: d.variantCanonicalId.trim(),
        beforeJson: null,
        afterJson: ins.rows[0],
        changedFields: ["variant_label", "variant_name", "finish", "print_edition"],
        note: `为 ${baseCid} 新增工艺变体`,
      });
      return ins.rows[0];
    });
    return NextResponse.json({ ok: true, variant: created }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    variantId?: string;
    patch?: Record<string, unknown>;
  } | null;
  if (!body?.variantId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 variantId 或 patch" }, { status: 400 });
  }

  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "catalog",
      tableName: "card_variants",
      pkValue: body.variantId,
      patch: body.patch,
      lockFields: true,
      lockReason: "catalog_variant_edit",
    });
    return NextResponse.json({ ok: true, ...res }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const variantId = (searchParams.get("variantId") ?? "").trim();
  if (!variantId) {
    return NextResponse.json({ ok: false, error: "缺少 variantId" }, { status: 400 });
  }

  try {
    await withTransaction(async (client) => {
      const del = await client.query<Record<string, unknown>>(
        `DELETE FROM catalog.card_variants WHERE variant_canonical_id = $1 RETURNING *`,
        [variantId],
      );
      if (del.rowCount === 0) throw new Error("未找到对应变体记录");
      await recordAuditLog(client, {
        actor: session.sub,
        action: "delete",
        schemaName: "catalog",
        tableName: "card_variants",
        recordPk: variantId,
        beforeJson: del.rows[0],
        afterJson: null,
        changedFields: [],
        note: "删除工艺变体",
      });
    });
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
