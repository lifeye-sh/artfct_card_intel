import { NextResponse } from "next/server";
import { z } from "zod";
import { issueAdminSessionCookie, verifyAdminCredentials } from "@/lib/auth";

export const runtime = "nodejs";

const LoginSchema = z.object({
  username: z.string().min(1, "请输入管理员账号"),
  password: z.string().min(1, "请输入登录口令"),
});

export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = LoginSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "请求参数格式不正确" },
      { status: 400 },
    );
  }

  const check = verifyAdminCredentials(parsed.data.username, parsed.data.password);
  if (!check.ok) {
    if (check.reason === "not_configured") {
      return NextResponse.json(
        {
          ok: false,
          error: "服务端未配置 CARD_INTEL_ADMIN_PASSWORD，请在 .env.local 中配置后重启服务",
        },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: false, error: "管理员账号或口令错误" }, { status: 401 });
  }

  await issueAdminSessionCookie(check.actor!);
  return NextResponse.json({ ok: true, actor: check.actor }, { status: 200 });
}
