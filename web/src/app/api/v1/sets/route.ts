import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { queryV1Sets } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const brand = searchParams.get("brand") ?? undefined;
  const lang = searchParams.get("lang") ?? undefined;
  const wantsAdmin =
    searchParams.get("includeAdminMeta") === "1" || searchParams.get("includeEmpty") === "1";

  let isAdmin = false;
  if (wantsAdmin) {
    const session = await getCurrentAdminSession();
    isAdmin = Boolean(session);
  }

  try {
    const result = await queryV1Sets({
      brand,
      lang,
      includeEmpty: isAdmin && searchParams.get("includeEmpty") === "1",
      includeAdminMeta: isAdmin && searchParams.get("includeAdminMeta") === "1",
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": isAdmin ? "no-store" : "public, max-age=30" },
    });
  } catch (error) {
    return NextResponse.json(
      {
        dbAvailable: false,
        source: "unavailable",
        sets: [],
        eras: [],
        error: formatDbErrorMessage(error),
      },
      { status: 200 },
    );
  }
}
