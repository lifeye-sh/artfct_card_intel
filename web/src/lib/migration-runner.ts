import "server-only";
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dbQuery, getDatabaseUrl } from "./db";

export type ImportJobMode = "dry-run" | "full" | "incremental-preview" | "incremental-apply";

export function getCardIntelServiceRoot(): string {
  // web/ lives inside services/card-intel/web
  return path.resolve(/* turbopackIgnore: true */ process.cwd(), "..");
}

export function getMigrationScriptPath(): string {
  return path.join(getCardIntelServiceRoot(), "scripts", "migrate_data_v2_to_pg.py");
}

export function getMigrationsDirPath(): string {
  return path.join(getCardIntelServiceRoot(), "migrations");
}

const REQUIRED_DB_GROUPS: ReadonlyArray<{ label: string; candidates: readonly string[] }> = [
  {
    label: "01_catalog/artfct_catalog[_staging].sqlite",
    candidates: [
      path.join("01_catalog", "artfct_catalog_staging.sqlite"),
      path.join("01_catalog", "artfct_catalog.sqlite"),
    ],
  },
  {
    label: "02_price_engine/artfct_prices[_preview].sqlite",
    candidates: [
      path.join("02_price_engine", "artfct_prices_preview.sqlite"),
      path.join("02_price_engine", "artfct_prices.sqlite"),
    ],
  },
  {
    label: "03_grading_intel/artfct_grading_intel.sqlite",
    candidates: [path.join("03_grading_intel", "artfct_grading_intel.sqlite")],
  },
];

export function validateHandoffDataDir(rawDir: string): {
  ok: boolean;
  resolvedDir: string;
  missing: string[];
} {
  const candidate = path.resolve(rawDir.trim());
  const checkDir = (dir: string): string[] =>
    REQUIRED_DB_GROUPS.filter((g) => !g.candidates.some((rel) => fs.existsSync(path.join(dir, rel)))).map(
      (g) => g.label,
    );

  const directMissing = checkDir(candidate);
  if (directMissing.length === 0) {
    return { ok: true, resolvedDir: candidate, missing: [] };
  }

  // Handle ZIPs that wrap files in a single top-level folder (e.g. handoff_2026-12-07_data_v2/)
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      const subdirs = fs
        .readdirSync(candidate, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(candidate, d.name));
      for (const sub of subdirs) {
        if (checkDir(sub).length === 0) {
          return { ok: true, resolvedDir: sub, missing: [] };
        }
      }
    }
  } catch {
    // fall through
  }

  return { ok: false, resolvedDir: candidate, missing: directMissing };
}

export async function stageUploadedZipOrSqlite(file: File): Promise<{
  stageDir: string;
  resolvedDataDir: string;
}> {
  const uploadId = crypto.randomUUID();
  const baseTmp = path.resolve(/* turbopackIgnore: true */ process.cwd(), "tmp-uploads", uploadId);
  fs.mkdirSync(baseTmp, { recursive: true });

  const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, "_");
  const savedFile = path.join(baseTmp, safeName);
  const buf = Buffer.from(await file.arrayBuffer());
  fs.writeFileSync(savedFile, buf);

  if (safeName.toLowerCase().endsWith(".zip")) {
    const extractDir = path.join(baseTmp, "extracted");
    fs.mkdirSync(extractDir, { recursive: true });
    // Safe zip extraction with explicit zip-slip traversal check via Python stdlib
    const pyExtract = [
      "import sys, os, zipfile",
      "zf_path, out_dir = sys.argv[1], os.path.abspath(sys.argv[2])",
      "with zipfile.ZipFile(zf_path, 'r') as zf:",
      "    for m in zf.infolist():",
      "        target = os.path.abspath(os.path.join(out_dir, m.filename))",
      "        if not (target == out_dir or target.startswith(out_dir + os.sep)):",
      "            raise RuntimeError('Zip-slip path traversal detected: ' + m.filename)",
      "    zf.extractall(out_dir)",
    ].join("\n");
    execFileSync("python", ["-c", pyExtract, savedFile, extractDir], { timeout: 60_000 });
    const check = validateHandoffDataDir(extractDir);
    if (!check.ok) {
      throw new Error(`上传 ZIP 缺少必需 SQLite 文件：${check.missing.join(", ")}`);
    }
    return { stageDir: baseTmp, resolvedDataDir: check.resolvedDir };
  }

  throw new Error("网页上传目前请上传包含 01_catalog / 02_price_engine / 03_grading_intel 的完整 .zip 压缩包，或使用服务器目录路径模式");
}

export async function createAndLaunchMigrationJob(params: {
  actor: string;
  mode: ImportJobMode;
  sourceType: "path" | "upload";
  dataDir: string;
  slangJsonPath?: string;
  ossEnabled?: boolean;
  forceOverrideLocked?: boolean;
  truncateFirst?: boolean;
}): Promise<string> {
  const validation = validateHandoffDataDir(params.dataDir);
  if (!validation.ok) {
    throw new Error(`目录缺少必需的 SQLite 数据文件：${validation.missing.join(", ")}`);
  }

  const dbUrl = getDatabaseUrl();
  if (!dbUrl) {
    throw new Error("未配置 CARD_INTEL_DATABASE_URL，无法启动迁移任务");
  }

  const jobId = crypto.randomUUID();
  await dbQuery(
    `
    INSERT INTO admin_ops.import_jobs (
      job_id, mode, source_type, source_path, oss_enabled, force_override_locked,
      status, created_by, created_at
    )
    VALUES ($1::uuid, $2, $3, $4, $5, $6, 'running', $7, NOW())
    `,
    [
      jobId,
      params.mode,
      params.sourceType,
      validation.resolvedDir,
      Boolean(params.ossEnabled),
      Boolean(params.forceOverrideLocked),
      params.actor,
    ],
  );

  const scriptPath = getMigrationScriptPath();
  const migrationsDir = getMigrationsDirPath();
  const cliMode = params.mode === "full" ? "apply" : params.mode;

  const args: string[] = [
    scriptPath,
    "--mode",
    cliMode,
    "--data-dir",
    validation.resolvedDir,
    "--migrations-dir",
    migrationsDir,
    "--database-url",
    dbUrl,
    "--job-id",
    jobId,
  ];
  if (!params.ossEnabled) {
    args.push("--skip-oss");
  }
  if (params.slangJsonPath?.trim() && fs.existsSync(params.slangJsonPath.trim())) {
    args.push("--slang-json", params.slangJsonPath.trim());
  }
  if (params.mode === "full" && params.truncateFirst) {
    args.push("--truncate");
  }
  if (params.mode === "incremental-apply" && params.forceOverrideLocked) {
    args.push("--force-override-locked");
  }

  const child = spawn("python", args, {
    cwd: getCardIntelServiceRoot(),
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdoutBuf += chunk.toString("utf8");
    if (stdoutBuf.length > 2_000_000) stdoutBuf = stdoutBuf.slice(-1_000_000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
    if (stderrBuf.length > 100_000) stderrBuf = stderrBuf.slice(-50_000);
  });

  child.on("close", async (code) => {
    try {
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(stdoutBuf.trim()) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      if (code === 0 && parsed) {
        const preflight = parsed.preflight ?? null;
        const inc = (parsed.incremental as Record<string, unknown> | undefined) ?? null;
        const app = (parsed.apply as Record<string, unknown> | undefined) ?? null;
        const diffSummary = inc?.diff_summary ?? null;
        const verification = app?.qa_report ?? inc?.qa_report ?? null;
        const nextStatus =
          params.mode === "dry-run" || params.mode === "incremental-preview"
            ? "preflight_ready"
            : "succeeded";

        await dbQuery(
          `
          UPDATE admin_ops.import_jobs
          SET status = $2,
              preflight_json = COALESCE($3::jsonb, preflight_json),
              diff_summary_json = COALESCE($4::jsonb, diff_summary_json),
              verification_json = COALESCE($5::jsonb, verification_json),
              finished_at = NOW()
          WHERE job_id = $1::uuid
          `,
          [
            jobId,
            nextStatus,
            preflight ? JSON.stringify(preflight) : null,
            diffSummary ? JSON.stringify(diffSummary) : null,
            verification ? JSON.stringify(verification) : null,
          ],
        );
      } else {
        const errText = (stderrBuf || stdoutBuf || `迁移脚本非零退出 (exit=${code})`)
          .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://***:***@")
          .slice(-2000);
        await dbQuery(
          `
          UPDATE admin_ops.import_jobs
          SET status = 'failed',
              error_message = $2,
              log_tail = COALESCE(log_tail, '') || E'\n' || $2,
              finished_at = NOW()
          WHERE job_id = $1::uuid
          `,
          [jobId, errText],
        );
      }
    } catch {
      // ignore post-close db error
    }
  });

  return jobId;
}
