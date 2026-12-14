import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord, recordAuditLog } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

const CreateStoreSchema = z.object({
  storeId: z.string().min(2).max(64),
  storeName: z.string().min(1).max(160),
  storeType: z.string().min(1).max(32).default("lgs"),
  regionCode: z.string().min(2).max(16).default("HK"),
  district: z.string().max(64).nullable().optional(),
  ingestionMethod: z.enum(["quick_log", "csv_upload", "pos_api", "o2o_merchant"]).default("quick_log"),
  trustWeight: z.number().min(0.1).max(5).default(1.0),
  status: z.enum(["active", "paused", "disabled"]).default("active"),
});

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  try {
    const res = await dbQuery(`
      SELECT s.store_id, s.store_name, s.store_type, s.region_code, s.district,
             s.ingestion_method, s.trust_weight, s.status, s.created_at::text,
             (SELECT COUNT(*) FROM price_engine.partner_store_sales ps WHERE ps.partner_store_id = s.store_id) AS sales_count
      FROM price_engine.partner_stores s
      ORDER BY s.region_code, s.store_id
    `);
    return NextResponse.json({ ok: true, items: res.rows }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), items: [] }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const parsed = CreateStoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" }, { status: 400 });
  }
  try {
    const d = parsed.data;
    const row = await withTransaction(async (client) => {
      const ins = await client.query<Record<string, unknown>>(
        `
        INSERT INTO price_engine.partner_stores (
          store_id, store_name, store_type, region_code, district,
          ingestion_method, trust_weight, status, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        RETURNING *
        `,
        [
          d.storeId.trim(),
          d.storeName.trim(),
          d.storeType,
          d.regionCode.trim().toUpperCase(),
          d.district ?? null,
          d.ingestionMethod,
          d.trustWeight,
          d.status,
        ],
      );
      await recordAuditLog(client, {
        actor: session.sub,
        action: "create",
        schemaName: "price_engine",
        tableName: "partner_stores",
        recordPk: d.storeId.trim(),
        beforeJson: null,
        afterJson: ins.rows[0],
        changedFields: ["store_name", "region_code", "ingestion_method", "trust_weight", "status"],
        note: "新增合作实体店",
      });
      return ins.rows[0];
    });
    return NextResponse.json({ ok: true, item: row }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { storeId?: string; patch?: Record<string, unknown> } | null;
  if (!body?.storeId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 storeId 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "price_engine",
      tableName: "partner_stores",
      pkValue: body.storeId,
      patch: body.patch,
      lockFields: true,
      lockReason: "partner_store_admin_edit",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
