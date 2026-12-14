import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  try {
    const res = await dbQuery(`
      SELECT grading_company, base_fee_hkd, shipping_insurance_hkd,
             declared_value_tiers_json, partner_discount_hkd,
             turnaround_label, is_estimated, notes, updated_at::text
      FROM grading_intel.agency_fee_schedules
      ORDER BY CASE grading_company
        WHEN 'PSA' THEN 1 WHEN 'BGS' THEN 2 WHEN 'CGC' THEN 3
        WHEN 'TAG' THEN 4 WHEN 'ACE' THEN 5 WHEN 'ARS' THEN 6 ELSE 7
      END
    `);
    return NextResponse.json({ ok: true, items: res.rows }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), items: [] }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    gradingCompany?: string;
    patch?: Record<string, unknown>;
  } | null;
  if (!body?.gradingCompany || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 gradingCompany 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "grading_intel",
      tableName: "agency_fee_schedules",
      pkValue: body.gradingCompany.trim().toUpperCase(),
      patch: body.patch,
      lockFields: false,
      note: "更新 7 机构 HK 送评 EV 费率表",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
