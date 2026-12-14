import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const agency = (searchParams.get("agency") ?? "").trim().toUpperCase();

  try {
    const vals: unknown[] = [];
    const whereSql = agency ? (vals.push(agency), "WHERE grading_company = $1") : "";
    const res = await dbQuery(
      `
      SELECT standard_id, grading_company, grade_code, grade_label, numeric_rank, scale_system,
             front_lr_max_ratio, front_tb_max_ratio, back_centering_max_ratio,
             corners_tolerance, edges_tolerance, surface_tolerance,
             subgrade_cap_rule, centering_weight_policy, official_pop_public, rule_confidence, notes
      FROM grading_intel.grading_agency_standards
      ${whereSql}
      ORDER BY grading_company, numeric_rank DESC
      `,
      vals,
    );
    return NextResponse.json({ ok: true, items: res.rows }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), items: [] }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { standardId?: number; patch?: Record<string, unknown> } | null;
  if (!body?.standardId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 standardId 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "grading_intel",
      tableName: "grading_agency_standards",
      pkValue: Number(body.standardId),
      patch: body.patch,
      lockFields: true,
      lockReason: "grading_standard_edit",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
