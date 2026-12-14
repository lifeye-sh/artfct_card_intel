import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

const FxUpsertSchema = z.object({
  rateDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  baseCurrency: z.string().min(3).max(8),
  rate: z.number().positive(),
  sourceCode: z.string().min(1).max(32).default("admin_manual"),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = FxUpsertSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "汇率格式错误" }, { status: 400 });
  }
  try {
    const d = parsed.data;
    await dbQuery(
      `
      INSERT INTO price_engine.fx_daily_rates (rate_date, base_currency, quote_currency, rate, source_code, captured_at)
      VALUES ($1::date, $2, 'HKD', $3, $4, NOW())
      ON CONFLICT (rate_date, base_currency, quote_currency) DO UPDATE SET
        rate = EXCLUDED.rate,
        source_code = EXCLUDED.source_code,
        captured_at = NOW()
      `,
      [d.rateDate, d.baseCurrency.trim().toUpperCase(), d.rate, d.sourceCode],
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
