import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function POST() {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  try {
    const res = await dbQuery<{ cards_summarized: string; sets_updated: string }>(
      "SELECT cards_summarized, sets_updated FROM price_engine.refresh_card_price_summary()",
    );
    const row = res.rows[0];
    return NextResponse.json({
      ok: true,
      cardsSummarized: Number(row?.cards_summarized ?? 0),
      setsUpdated: Number(row?.sets_updated ?? 0),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(error) },
      { status: 500 },
    );
  }
}
