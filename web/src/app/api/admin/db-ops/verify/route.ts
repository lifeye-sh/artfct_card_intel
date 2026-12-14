import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { assertPathInsideDbOps, runPythonDbOpsCli } from "@/lib/db-ops";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = String(body.kind ?? "bundle").trim();

    if (kind === "bundle") {
      const bundlePath = String(body.bundlePath ?? "").trim();
      if (!bundlePath) {
        return NextResponse.json({ ok: false, error: "缺少 bundlePath" }, { status: 400 });
      }
      const safePath = assertPathInsideDbOps(bundlePath);
      const passphrase = typeof body.passphrase === "string" ? body.passphrase.trim() : "";

      const res = await runPythonDbOpsCli(["verify", "--bundle", safePath], {
        extraEnv: passphrase ? { CARD_INTEL_BACKUP_PASSPHRASE: passphrase } : undefined,
        timeoutMs: 300_000,
      });
      if (!res.ok || !res.data) {
        return NextResponse.json(
          { ok: false, error: res.stderr || res.stdout || "便携包校验失败（请检查文件完整性或解密口令）" },
          { status: 400 },
        );
      }
      return NextResponse.json({ ok: true, verification: res.data }, { status: 200 });
    }

    if (kind === "biz_dry_run") {
      const entity = String(body.entity ?? "").trim();
      const filePath = String(body.filePath ?? "").trim();
      if (!entity || !filePath) {
        return NextResponse.json({ ok: false, error: "缺少 entity 或 filePath" }, { status: 400 });
      }
      const safePath = assertPathInsideDbOps(filePath);
      const res = await runPythonDbOpsCli(
        ["biz-import", "--entity", entity, "--file", safePath, "--mode", "dry_run"],
        { timeoutMs: 300_000 },
      );
      if (!res.data) {
        return NextResponse.json(
          { ok: false, error: res.stderr || res.stdout || "业务明细 Dry-run 预检失败" },
          { status: 400 },
        );
      }
      return NextResponse.json({ ok: true, preview: res.data }, { status: 200 });
    }

    return NextResponse.json({ ok: false, error: `不支持的校验类型: ${kind}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "校验失败" },
      { status: 500 },
    );
  }
}
