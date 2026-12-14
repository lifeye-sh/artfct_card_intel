import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";
import { sanitizePopSnapshotPatch, type PopPatchInput } from "@/lib/grading-guard";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const agency = (searchParams.get("agency") ?? "").trim().toUpperCase();
  const status = (searchParams.get("status") ?? "").trim();
  const q = (searchParams.get("q") ?? "").trim();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const where: string[] = [];
    const vals: unknown[] = [];
    if (agency) {
      vals.push(agency);
      where.push(`grading_company = $${vals.length}`);
    }
    if (status) {
      vals.push(status);
      where.push(`pop_availability_status = $${vals.length}`);
    }
    if (q) {
      vals.push(`%${q}%`);
      where.push(`canonical_id ILIKE $${vals.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM grading_intel.card_population_snapshots ${whereSql}`, vals),
      dbQuery(
        `
        SELECT snapshot_id, canonical_id, grading_company, pop_availability_status,
               total_graded, pop_grade_10_pristine, pop_grade_10_gem, pop_grade_9_5,
               pop_grade_9, pop_grade_8_and_below, gem_rate, snapshot_date::text, data_origin
        FROM grading_intel.card_population_snapshots
        ${whereSql}
        ORDER BY snapshot_date DESC, snapshot_id DESC
        LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
        `,
        [...vals, limit, offset],
      ),
    ]);
    return NextResponse.json(
      { ok: true, total: Number(countRes.rows[0]?.cnt ?? 0), items: res.rows },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), total: 0, items: [] }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    snapshotId?: number;
    data?: PopPatchInput;
  } | null;

  if (!body?.snapshotId || !body.data) {
    return NextResponse.json({ ok: false, error: "缺少 snapshotId 或 data" }, { status: 400 });
  }

  const sanitized = sanitizePopSnapshotPatch(body.data);
  if (!sanitized.ok) {
    return NextResponse.json({ ok: false, error: sanitized.error }, { status: 400 });
  }

  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "grading_intel",
      tableName: "card_population_snapshots",
      pkValue: Number(body.snapshotId),
      patch: sanitized.patch,
      lockFields: true,
      lockReason: "pop_manual_override",
      note: "后台修正 POP 快照（已过防假零闸门）",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
