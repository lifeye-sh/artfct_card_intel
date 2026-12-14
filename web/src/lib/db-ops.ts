import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dbQuery } from "@/lib/db";
import { listIntegrationSettingsForUi } from "@/lib/integration-settings";
import { encryptSecretValue } from "@/lib/integration-settings-core";

export const DB_OPS_JOB_TYPES = [
  "export_bundle",
  "import_bundle",
  "biz_export",
  "biz_import",
  "backup_full",
  "restore_backup",
  "dr_restore",
  "verify_drill",
  "rollback_restore",
  "retention_prune",
] as const;

export type DbOpsJobType = (typeof DB_OPS_JOB_TYPES)[number];

export const DB_DOMAINS = [
  { id: "catalog", label: "主卡库 (catalog)", desc: "游戏、系列、卡片、变体、别名与俗称字典" },
  { id: "price_engine", label: "价格引擎 (price_engine)", desc: "成交记录、走势曲线、汇率、合作店与汇总" },
  { id: "grading_intel", label: "评级情报 (grading_intel)", desc: "7 机构标准、费率、POP 快照与刷新配额" },
  { id: "governance", label: "核心治理与配置 (governance)", desc: "人工修订锁、采集源、告警通道、AI 提示词与设置" },
  { id: "ops_logs", label: "运行与审计日志 (ops_logs)", desc: "OCR 识别记录、遥测、审计与历史批次日志" },
] as const;

export function resolveServiceRoot(): string {
  // Next.js runs inside services/card-intel/web (or /app/web in Docker)
  const cwd = process.cwd();
  if (fs.existsSync(path.join(/* turbopackIgnore: true */ cwd, "db_ops", "cli.py"))) {
    return cwd;
  }
  const parent = path.resolve(/* turbopackIgnore: true */ cwd, "..");
  if (fs.existsSync(path.join(/* turbopackIgnore: true */ parent, "db_ops", "cli.py"))) {
    return parent;
  }
  return parent;
}

export function resolveDbOpsDir(): string {
  const configured = (process.env.CARD_INTEL_DB_OPS_DIR ?? "").trim();
  const base = configured || path.join(/* turbopackIgnore: true */ resolveServiceRoot(), ".db-ops");
  for (const sub of ["backups", "exports", "uploads", "pre_restore", "biz", "tmp"]) {
    fs.mkdirSync(path.join(/* turbopackIgnore: true */ base, sub), { recursive: true });
  }
  return path.resolve(/* turbopackIgnore: true */ base);
}

export function assertPathInsideDbOps(filePath: string): string {
  const base = resolveDbOpsDir();
  const resolved = path.resolve(/* turbopackIgnore: true */ filePath);
  const normBase = process.platform === "win32" ? base.toLowerCase() : base;
  const normTarget = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  if (normTarget !== normBase && !normTarget.startsWith(normBase + path.sep)) {
    throw new Error("文件路径超出受控 /data/db-ops 白名单目录，已拒绝访问");
  }
  return resolved;
}

export function resolveTargetDbName(): string {
  const url = (process.env.CARD_INTEL_DATABASE_URL ?? "").trim();
  if (!url) return "artfct_card_intel";
  try {
    const parsed = new URL(url);
    return parsed.pathname.replace(/^\/+/, "") || "artfct_card_intel";
  } catch {
    return "artfct_card_intel";
  }
}

function resolveMasterSecret(): string {
  return (
    (process.env.CARD_INTEL_SETTINGS_MASTER_KEY ?? "").trim() ||
    (process.env.CARD_INTEL_SESSION_SECRET ?? "").trim() ||
    ((process.env.CARD_INTEL_ADMIN_PASSWORD ?? "").trim()
      ? `card-intel-local-session-v1:${(process.env.CARD_INTEL_ADMIN_PASSWORD ?? "").trim()}`
      : "")
  );
}

export function encryptPassphraseForJob(passphrase: string): string {
  const clean = passphrase.trim();
  if (!clean) return "";
  const master = resolveMasterSecret();
  if (!master) {
    throw new Error("服务端未配置 CARD_INTEL_SETTINGS_MASTER_KEY，无法加密透传一次性口令");
  }
  return encryptSecretValue(clean, master);
}

function resolvePythonBin(): string {
  const configured = (process.env.CARD_INTEL_PYTHON_BIN ?? "").trim();
  if (configured) return configured;
  return process.platform === "win32" ? "python" : "python3";
}

export async function runPythonDbOpsCli<T = Record<string, unknown>>(
  args: string[],
  options?: {
    extraEnv?: Record<string, string | undefined>;
    timeoutMs?: number;
  },
): Promise<{ ok: boolean; exitCode: number; data: T | null; stdout: string; stderr: string }> {
  const serviceRoot = resolveServiceRoot();
  const py = resolvePythonBin();
  const timeoutMs = options?.timeoutMs ?? 90_000;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    CARD_INTEL_DB_OPS_DIR: resolveDbOpsDir(),
  };
  for (const [k, v] of Object.entries(options?.extraEnv ?? {})) {
    if (v !== undefined && v !== "") {
      env[k] = v;
    }
  }

  return await new Promise((resolve) => {
    const child = spawn(py, ["-u", "-m", "db_ops.cli", ...args, "--json"], {
      cwd: serviceRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const exitCode = timedOut ? 124 : (code ?? 1);
      let data: T | null = null;
      const trimmed = stdout.trim();
      if (trimmed) {
        try {
          data = JSON.parse(trimmed) as T;
        } catch {
          // Try extracting last JSON block if warnings preceded JSON
          const idx = trimmed.indexOf("{");
          if (idx >= 0) {
            try {
              data = JSON.parse(trimmed.slice(idx)) as T;
            } catch {
              data = null;
            }
          }
        }
      }
      resolve({
        ok: exitCode === 0 && !timedOut,
        exitCode,
        data,
        stdout: trimmed,
        stderr: timedOut ? `命令执行超时 (${timeoutMs}ms)` : stderr.trim(),
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: 1,
        data: null,
        stdout: "",
        stderr: `无法启动 Python db_ops CLI (${py}): ${err.message}`,
      });
    });
  });
}

export async function enqueueDbOpsJob(input: {
  jobType: DbOpsJobType;
  params: Record<string, unknown>;
  createdBy: string;
  passphrase?: string | null;
}): Promise<{ job_id: string; job_type: string; status: string; created_at: string }> {
  const jobId = crypto.randomUUID();
  const storedParams: Record<string, unknown> = { ...input.params };
  delete storedParams.passphrase;
  if (input.passphrase && input.passphrase.trim()) {
    storedParams.passphrase_enc = encryptPassphraseForJob(input.passphrase);
  }

  const res = await dbQuery<{
    job_id: string;
    job_type: string;
    status: string;
    created_at: string;
  }>(
    `
    INSERT INTO admin_ops.db_ops_jobs (
      job_id, job_type, status, trigger_source, params_json,
      progress_pct, current_stage, created_by
    )
    VALUES ($1::uuid, $2, 'queued', 'web', $3::jsonb, 0, 'queued', $4)
    RETURNING job_id::text, job_type, status, created_at::text
    `,
    [jobId, input.jobType, JSON.stringify(storedParams), input.createdBy],
  );
  return res.rows[0];
}

export function scrubJobRow(row: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...row };
  if (copy.params_json && typeof copy.params_json === "object") {
    const p = { ...(copy.params_json as Record<string, unknown>) };
    delete p.passphrase_enc;
    delete p.passphrase;
    copy.params_json = p;
  }
  return copy;
}

export async function getDbOpsOverview() {
  const [allSettings, lockRes, workerRes, runningRes, latestBackupRes, countsRes] = await Promise.all([
    listIntegrationSettingsForUi(),
    dbQuery<{
      lock_key: string;
      holder_job_id: string | null;
      holder_actor: string;
      reason: string;
      acquired_at: string;
      expires_at: string;
    }>(
      `
      SELECT lock_key, holder_job_id::text, holder_actor, reason,
             acquired_at::text, expires_at::text
      FROM admin_ops.maintenance_locks
      WHERE released_at IS NULL AND expires_at > NOW()
      ORDER BY acquired_at DESC
      LIMIT 1
      `,
    ).catch(() => ({ rows: [] })),
    dbQuery<{
      worker_id: string;
      status: string;
      active_runs: number;
      last_heartbeat_at: string;
      has_db_ops: boolean;
    }>(
      `
      SELECT worker_id, status, active_runs, last_heartbeat_at::text,
             ('db_ops' = ANY(capabilities)) AS has_db_ops
      FROM admin_ops.worker_nodes
      WHERE status <> 'offline'
        AND last_heartbeat_at > NOW() - INTERVAL '90 seconds'
      ORDER BY last_heartbeat_at DESC
      `,
    ).catch(() => ({ rows: [] })),
    dbQuery<{ active_count: number; queued_count: number }>(
      `
      SELECT
        COUNT(*) FILTER (WHERE status = 'running')::int AS active_count,
        COUNT(*) FILTER (WHERE status = 'queued')::int AS queued_count
      FROM admin_ops.db_ops_jobs
      `,
    ).catch(() => ({ rows: [{ active_count: 0, queued_count: 0 }] })),
    dbQuery<{
      backup_id: string;
      trigger_type: string;
      size_bytes: string;
      encrypted: boolean;
      local_status: string;
      remote_status: string;
      verify_status: string | null;
      created_at: string;
    }>(
      `
      SELECT backup_id, trigger_type, size_bytes::text, encrypted,
             local_status, remote_status, verify_status, created_at::text
      FROM admin_ops.db_backup_records
      WHERE trigger_type IN ('scheduled_daily', 'manual')
      ORDER BY created_at DESC
      LIMIT 1
      `,
    ).catch(() => ({ rows: [] })),
    dbQuery<{
      total_backups: number;
      local_present: number;
      remote_uploaded: number;
      pinned_count: number;
    }>(
      `
      SELECT
        COUNT(*)::int AS total_backups,
        COUNT(*) FILTER (WHERE local_status = 'present')::int AS local_present,
        COUNT(*) FILTER (WHERE remote_status = 'uploaded')::int AS remote_uploaded,
        COUNT(*) FILTER (WHERE is_pinned = TRUE)::int AS pinned_count
      FROM admin_ops.db_backup_records
      `,
    ).catch(() => ({ rows: [{ total_backups: 0, local_present: 0, remote_uploaded: 0, pinned_count: 0 }] })),
  ]);

  const policyItems = allSettings.filter((it) => it.category === "db_backup");
  const getVal = (k: string) => {
    const found = policyItems.find((i) => i.key === k);
    return found?.value ?? "";
  };
  const hasSecret = (k: string) => Boolean(policyItems.find((i) => i.key === k)?.configured);

  const remoteDriver = getVal("BACKUP_REMOTE_DRIVER") || "none";
  const remoteConfigured =
    (remoteDriver === "aliyun_oss" || remoteDriver === "s3_compatible") &&
    Boolean(getVal("BACKUP_REMOTE_ENDPOINT")) &&
    Boolean(getVal("BACKUP_REMOTE_BUCKET")) &&
    hasSecret("BACKUP_REMOTE_ACCESS_KEY_ID") &&
    hasSecret("BACKUP_REMOTE_ACCESS_KEY_SECRET");

  return {
    targetDbName: resolveTargetDbName(),
    dbOpsDir: resolveDbOpsDir(),
    domains: DB_DOMAINS,
    maintenanceLock: lockRes.rows[0] ?? null,
    workers: workerRes.rows,
    dbOpsWorkerOnline: workerRes.rows.some((w) => w.has_db_ops),
    jobsSummary: runningRes.rows[0] ?? { active_count: 0, queued_count: 0 },
    latestBackup: latestBackupRes.rows[0] ?? null,
    backupCounts: countsRes.rows[0] ?? { total_backups: 0, local_present: 0, remote_uploaded: 0, pinned_count: 0 },
    remoteConfigured,
    passphraseConfigured: hasSecret("BACKUP_ENCRYPTION_PASSPHRASE"),
    policyItems,
  };
}

export function listLocalSelectableFiles(): Array<{
  category: "exports" | "uploads" | "backups" | "biz";
  filename: string;
  fullPath: string;
  sizeBytes: number;
  mtimeIso: string;
}> {
  const base = resolveDbOpsDir();
  const out: Array<{
    category: "exports" | "uploads" | "backups" | "biz";
    filename: string;
    fullPath: string;
    sizeBytes: number;
    mtimeIso: string;
  }> = [];
  for (const cat of ["uploads", "exports", "backups", "biz"] as const) {
    const dir = path.join(base, cat);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (
        entry.endsWith(".tmp") ||
        entry.endsWith(".building") ||
        entry.endsWith(".downloading") ||
        entry.endsWith(".sha256") ||
        entry.endsWith(".meta.json")
      ) {
        continue;
      }
      const fp = path.join(dir, entry);
      try {
        const st = fs.statSync(fp);
        if (!st.isFile()) continue;
        out.push({
          category: cat,
          filename: entry,
          fullPath: fp,
          sizeBytes: st.size,
          mtimeIso: st.mtime.toISOString(),
        });
      } catch {
        // ignore vanished file
      }
    }
  }
  out.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  return out.slice(0, 100);
}
