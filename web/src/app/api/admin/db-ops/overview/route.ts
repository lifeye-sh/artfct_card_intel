import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { getDbOpsOverview, runPythonDbOpsCli } from "@/lib/db-ops";
import { saveIntegrationSettings } from "@/lib/integration-settings";
import { INTEGRATION_SETTING_DEFS } from "@/lib/integration-settings-core";

export const runtime = "nodejs";

const DB_BACKUP_KEYS = new Set(
  INTEGRATION_SETTING_DEFS.filter((d) => d.category === "db_backup").map((d) => d.key),
);

function validateBackupPolicyValues(values: Record<string, string | null | undefined>): string | null {
  if (values.BACKUP_SCHEDULE_TIME !== undefined && values.BACKUP_SCHEDULE_TIME !== null) {
    const t = String(values.BACKUP_SCHEDULE_TIME).trim();
    if (t && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) {
      return "每日定时备份时间格式必须为 HH:MM（例如 03:00）";
    }
  }
  for (const [k, label] of [
    ["BACKUP_LOCAL_RETENTION_DAYS", "本地保留天数"],
    ["BACKUP_REMOTE_RETENTION_DAYS", "异地保留天数"],
  ] as const) {
    const raw = values[k];
    if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
      const n = Number(String(raw).trim());
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        return `${label} (${k}) 必须为 1–3650 之间的整数`;
      }
    }
  }
  if (values.BACKUP_REMOTE_DRIVER !== undefined && values.BACKUP_REMOTE_DRIVER !== null) {
    const d = String(values.BACKUP_REMOTE_DRIVER).trim();
    if (d && !["none", "aliyun_oss", "s3_compatible"].includes(d)) {
      return "异地存储驱动仅支持 none / aliyun_oss / s3_compatible";
    }
  }
  if (values.BACKUP_REMOTE_ENDPOINT !== undefined && values.BACKUP_REMOTE_ENDPOINT !== null) {
    const ep = String(values.BACKUP_REMOTE_ENDPOINT).trim();
    if (ep && !/^https?:\/\/.+/i.test(ep)) {
      return "异地存储 Endpoint 必须以 http:// 或 https:// 开头";
    }
  }
  if (values.BACKUP_ENCRYPTION_PASSPHRASE !== undefined && values.BACKUP_ENCRYPTION_PASSPHRASE !== null) {
    const p = String(values.BACKUP_ENCRYPTION_PASSPHRASE).trim();
    if (p && p.length < 6) {
      return "异地灾备静态加密口令至少需要 6 个字符";
    }
  }
  return null;
}

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const overview = await getDbOpsOverview();
    return NextResponse.json({ ok: true, ...overview }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取灾备总览失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "").trim();

    if (action === "save_policy") {
      const rawValues = (body.values ?? {}) as Record<string, string | null | undefined>;
      const filtered: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(rawValues)) {
        if (DB_BACKUP_KEYS.has(k)) {
          filtered[k] = v === undefined ? null : v;
        }
      }
      const errMsg = validateBackupPolicyValues(filtered);
      if (errMsg) {
        return NextResponse.json({ ok: false, error: errMsg }, { status: 400 });
      }
      await saveIntegrationSettings({
        values: filtered,
        actor: auth.session.actor,
      });
      const overview = await getDbOpsOverview();
      return NextResponse.json({ ok: true, ...overview }, { status: 200 });
    }

    if (action === "test_remote") {
      const draft = (body.draft ?? {}) as Record<string, string | undefined>;
      const cliArgs = ["test-remote"];
      const extraEnv: Record<string, string | undefined> = {};
      if (draft.BACKUP_REMOTE_DRIVER && draft.BACKUP_REMOTE_DRIVER !== "none") {
        cliArgs.push("--remote-driver", draft.BACKUP_REMOTE_DRIVER);
      }
      if (draft.BACKUP_REMOTE_ENDPOINT) cliArgs.push("--remote-endpoint", draft.BACKUP_REMOTE_ENDPOINT);
      if (draft.BACKUP_REMOTE_REGION) cliArgs.push("--remote-region", draft.BACKUP_REMOTE_REGION);
      if (draft.BACKUP_REMOTE_BUCKET) cliArgs.push("--remote-bucket", draft.BACKUP_REMOTE_BUCKET);
      if (draft.BACKUP_REMOTE_PREFIX) cliArgs.push("--remote-prefix", draft.BACKUP_REMOTE_PREFIX);
      if (draft.BACKUP_REMOTE_PATH_STYLE) cliArgs.push("--remote-path-style", draft.BACKUP_REMOTE_PATH_STYLE);
      if (draft.BACKUP_REMOTE_ACCESS_KEY_ID) extraEnv.CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID = draft.BACKUP_REMOTE_ACCESS_KEY_ID;
      if (draft.BACKUP_REMOTE_ACCESS_KEY_SECRET) extraEnv.CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET = draft.BACKUP_REMOTE_ACCESS_KEY_SECRET;
      // Pass unsaved AK/SK via CLI args only if provided as draft override so DB doesn't override draft
      if (draft.BACKUP_REMOTE_ACCESS_KEY_ID) cliArgs.push("--remote-ak", draft.BACKUP_REMOTE_ACCESS_KEY_ID);
      if (draft.BACKUP_REMOTE_ACCESS_KEY_SECRET) cliArgs.push("--remote-sk", draft.BACKUP_REMOTE_ACCESS_KEY_SECRET);

      const res = await runPythonDbOpsCli(cliArgs, { extraEnv, timeoutMs: 30_000 });
      if (!res.ok) {
        return NextResponse.json(
          { ok: false, error: res.stderr || res.stdout || "异地存储连通性测试失败" },
          { status: 400 },
        );
      }
      return NextResponse.json({ ok: true, result: res.data }, { status: 200 });
    }

    if (action === "run_qa") {
      const noRefresh = body.noRefresh !== false;
      const args = noRefresh ? ["qa", "--no-refresh"] : ["qa"];
      const res = await runPythonDbOpsCli(args, { timeoutMs: 60_000 });
      return NextResponse.json(
        { ok: Boolean(res.data), qaReport: res.data, error: res.ok ? null : res.stderr || null },
        { status: res.data ? 200 : 500 },
      );
    }

    if (action === "release_lock") {
      const lockKey = String(body.lockKey ?? "db_write").trim() || "db_write";
      await dbQuery(
        `
        UPDATE admin_ops.maintenance_locks
        SET released_at = NOW()
        WHERE lock_key = $1 AND released_at IS NULL
        `,
        [lockKey],
      );
      await dbQuery(
        `
        INSERT INTO admin_ops.audit_logs (
          actor, action, schema_name, table_name, record_pk, after_json, changed_fields, note
        )
        VALUES ($1, 'update', 'admin_ops', 'maintenance_locks', $2, '{"released":true}'::jsonb, ARRAY['released_at'], 'Web 管理员强制释放数据库维护锁')
        `,
        [auth.session.actor, lockKey],
      ).catch(() => undefined);
      const overview = await getDbOpsOverview();
      return NextResponse.json({ ok: true, ...overview }, { status: 200 });
    }

    return NextResponse.json({ ok: false, error: `未知操作: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "执行操作失败" },
      { status: 500 },
    );
  }
}
