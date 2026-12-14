import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { queryV1Cards } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

function csvCell(val: unknown): string {
  const s = val == null ? "" : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  try {
    const res = await queryV1Cards({
      setId: searchParams.get("set") ?? undefined,
      brand: searchParams.get("brand") ?? undefined,
      lang: searchParams.get("lang") ?? undefined,
      q: searchParams.get("q") ?? undefined,
      sort: "number",
      limit: 300,
    });
    const header = [
      "canonical_id",
      "game_code",
      "language",
      "set_id",
      "set_code",
      "card_number",
      "name_tc",
      "name_sc",
      "name_jp",
      "name_en",
      "rarity",
      "card_type",
      "illustrator",
      "image_path",
      "raw_price_hkd",
      "graded_price_hkd",
    ];
    const lines = [
      header.join(","),
      ...res.cards.map((c) =>
        [
          c.canonicalId,
          c.gameCode,
          c.language,
          c.setId,
          c.setCode,
          c.cardNumber,
          c.nameTc,
          c.nameSc,
          c.nameJp,
          c.nameEn,
          c.rarity,
          c.cardType,
          c.illustrator,
          c.imagePath,
          c.rawPriceHKD,
          c.gradedPriceHKD,
        ]
          .map(csvCell)
          .join(","),
      ),
    ];

    return new NextResponse(`\uFEFF${lines.join("\n")}`, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="artfct-cards-${Date.now()}.csv"`,
      },
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}
