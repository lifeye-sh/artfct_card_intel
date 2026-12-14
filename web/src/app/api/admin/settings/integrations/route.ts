import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import {
  listIntegrationSettingsForUi,
  saveIntegrationSettings,
  testIntegrationConnection,
} from "@/lib/integration-settings";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const items = await listIntegrationSettingsForUi();
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取集成配置失败" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      values?: Record<string, string | null | undefined>;
      clearKeys?: string[];
    };
    const res = await saveIntegrationSettings({
      values: body.values ?? {},
      clearKeys: Array.isArray(body.clearKeys) ? body.clearKeys : [],
      actor: auth.session.actor,
    });
    const items = await listIntegrationSettingsForUi();
    return NextResponse.json({ ok: true, ...res, items });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存集成配置失败" },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      target?: "oss" | "ebay" | "psa" | "catalog_api" | "ocr_ai";
    };
    const target = body.target;
    if (!target || !["oss", "ebay", "psa", "catalog_api", "ocr_ai"].includes(target)) {
      return NextResponse.json({ ok: false, error: "无效的连通性测试目标" }, { status: 400 });
    }
    const result = await testIntegrationConnection(target);
    return NextResponse.json({ ok: result.ok, result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "执行连通性测试失败" },
      { status: 500 },
    );
  }
}
