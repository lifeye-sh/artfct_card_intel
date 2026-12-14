"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  HardDrive,
  Lock,
  Pin,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  Unlock,
  Upload,
  XCircle,
} from "lucide-react";
import { DbOpsMonitorTab } from "@/components/DbOpsMonitorTab";
import { MigrationsCenterClient } from "@/components/MigrationsCenterClient";

type TabId = "exchange" | "backup" | "dr" | "monitor" | "legacy_sqlite";

interface PolicyItem {
  key: string;
  label: string;
  description: string;
  isSecret: boolean;
  configured: boolean;
  value: string | null;
  hint: string | null;
  placeholder?: string;
}

interface OverviewData {
  targetDbName: string;
  dbOpsDir: string;
  domains: Array<{ id: string; label: string; desc: string }>;
  maintenanceLock: {
    lock_key: string;
    holder_job_id: string | null;
    holder_actor: string;
    reason: string;
    acquired_at: string;
    expires_at: string;
  } | null;
  dbOpsWorkerOnline: boolean;
  jobsSummary: { active_count: number; queued_count: number };
  latestBackup: {
    backup_id: string;
    trigger_type: string;
    size_bytes: string;
    encrypted: boolean;
    local_status: string;
    remote_status: string;
    verify_status: string | null;
    created_at: string;
  } | null;
  backupCounts: {
    total_backups: number;
    local_present: number;
    remote_uploaded: number;
    pinned_count: number;
  };
  remoteConfigured: boolean;
  passphraseConfigured: boolean;
  policyItems: PolicyItem[];
}

interface BackupRecordRow {
  backup_id: string;
  job_id: string | null;
  trigger_type: string;
  domains: string[];
  schema_version: string;
  pg_version: string;
  encrypted: boolean;
  includes_secrets: boolean;
  size_bytes: string;
  sha256: string;
  local_path: string | null;
  local_status: string;
  local_file_exists: boolean;
  remote_driver: string | null;
  remote_bucket: string | null;
  remote_key: string | null;
  remote_status: string;
  is_pinned: boolean;
  note: string | null;
  last_verified_at: string | null;
  verify_status: string | null;
  created_by: string;
  created_at: string;
  expires_local_at: string | null;
  expires_remote_at: string | null;
}

interface RemoteBackupMeta {
  backup_id: string;
  filename: string;
  created_at: string;
  schema_version: string;
  pg_version: string;
  size_bytes: number;
  sha256: string;
  encrypted: boolean;
  includes_secrets: boolean;
  cards_count?: number;
  sets_count?: number;
  remote_key?: string;
  remote_bucket?: string;
  remote_driver?: string;
  note?: string;
}

interface LocalFileEntry {
  category: string;
  filename: string;
  fullPath: string;
  sizeBytes: number;
  mtimeIso: string;
}

function fmtBytes(raw: string | number | null | undefined): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function DbOpsCenterClient() {
  const [activeTab, setActiveTab] = useState<TabId>("exchange");
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [backups, setBackups] = useState<BackupRecordRow[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalFileEntry[]>([]);
  const [remoteBackups, setRemoteBackups] = useState<RemoteBackupMeta[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Instant QA panel state
  const [qaRunning, setQaRunning] = useState(false);
  const [instantQa, setInstantQa] = useState<{
    passed: boolean;
    passed_count: number;
    total_count: number;
    checks: Array<{ gate_id: string; title: string; passed: boolean; detail: string }>;
  } | null>(null);

  // Tab 1: System export state
  const [expDomains, setExpDomains] = useState<string[]>([
    "catalog",
    "price_engine",
    "grading_intel",
    "governance",
  ]);
  const [expEncrypt, setExpEncrypt] = useState(false);
  const [expSecrets, setExpSecrets] = useState(false);
  const [expPassphrase, setExpPassphrase] = useState("");
  const [expNote, setExpNote] = useState("");

  // Tab 1: System import state
  const [impBundlePath, setImpBundlePath] = useState("");
  const [impPassphrase, setImpPassphrase] = useState("");
  const [impMode, setImpMode] = useState<"locked_merge" | "empty_full" | "force_overwrite">("locked_merge");
  const [impConfirmDb, setImpConfirmDb] = useState("");
  const [impUploading, setImpUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    target: "bundle" | "biz";
    filename: string;
    loaded: number;
    total: number;
  } | null>(null);
  const [impVerifying, setImpVerifying] = useState(false);
  const [impVerifyResult, setImpVerifyResult] = useState<Record<string, unknown> | null>(null);

  // Tab 1: Business detail CSV/JSONL state
  const [bizEntity, setBizEntity] = useState<"cards" | "search_aliases" | "manual_overrides" | "partner_store_sales">("cards");
  const [bizFormat, setBizFormat] = useState<"csv" | "jsonl">("csv");
  const [bizIp, setBizIp] = useState("");
  const [bizLang, setBizLang] = useState("");
  const [bizSetCode, setBizSetCode] = useState("");
  const [bizLimit, setBizLimit] = useState("");
  const [bizFilePath, setBizFilePath] = useState("");
  const [bizImportMode, setBizImportMode] = useState<"upsert_respect_locks" | "skip_existing">("upsert_respect_locks");
  const [bizDryRun, setBizDryRun] = useState<Record<string, unknown> | null>(null);
  const [bizBusy, setBizBusy] = useState(false);

  // Tab 2: Backup policy form state
  const [policyDraft, setPolicyDraft] = useState<Record<string, string>>({});
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [testingRemote, setTestingRemote] = useState(false);
  const [remoteTestMsg, setRemoteTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [bkpNote, setBkpNote] = useState("");

  // Restore / DR Modal state
  const [restoreModal, setRestoreModal] = useState<{
    kind: "restore_backup" | "dr_restore" | "verify_drill";
    backupId: string;
    encrypted: boolean;
  } | null>(null);
  const [modalMode, setModalMode] = useState<"force_overwrite" | "locked_merge" | "empty_full">("force_overwrite");
  const [modalPassphrase, setModalPassphrase] = useState("");
  const [modalConfirmDb, setModalConfirmDb] = useState("");

  // Tab 3: Remote scan state
  const [scanningRemote, setScanningRemote] = useState(false);

  const notify = (kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
  };

  const loadAll = useCallback(async () => {
    const [ovRes, bkpRes, upRes] = await Promise.all([
      fetch("/api/admin/db-ops/overview", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/admin/db-ops/backups?limit=60", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/admin/db-ops/uploads", { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (ovRes.ok) {
      setOverview(ovRes);
      setPolicyDraft((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        const init: Record<string, string> = {};
        for (const it of ovRes.policyItems ?? []) {
          init[it.key] = it.isSecret ? "" : (it.value ?? "");
        }
        return init;
      });
    }
    if (bkpRes.ok) setBackups(bkpRes.items ?? []);
    if (upRes.ok) setLocalFiles(upRes.files ?? []);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const enqueueAndMonitor = async (
    jobType: string,
    params: Record<string, unknown>,
    passphrase?: string,
    successText?: string,
  ) => {
    const res = await fetch("/api/admin/db-ops/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobType, params, passphrase }),
    });
    const data = await res.json();
    if (!data.ok) {
      notify("err", data.error || "提交任务失败");
      return false;
    }
    notify("ok", successText || `任务已入队 (${data.job.job_id.slice(0, 8)})，已切换至实时执行监控`);
    setSelectedJobId(data.job.job_id);
    setRefreshNonce((n) => n + 1);
    setActiveTab("monitor");
    void loadAll();
    return true;
  };

  const handleUploadFile = async (file: File, target: "bundle" | "biz") => {
    if (file.size <= 0) {
      notify("err", "不能上传空文件");
      return;
    }
    if (target === "bundle") setImpUploading(true);
    else setBizBusy(true);
    setUploadProgress({ target, filename: file.name, loaded: 0, total: file.size });

    const CHUNK_THRESHOLD = 4 * 1024 * 1024; // 4 MiB
    let activeUploadId: string | null = null;

    try {
      let data: {
        ok?: boolean;
        error?: string;
        uploadPath?: string;
        originalFilename?: string;
        sizeBytes?: number;
        sha256?: string;
      };

      if (file.size > CHUNK_THRESHOLD) {
        // Chunked streaming upload (4 MiB/part): immune to proxy 10MB/100MB caps & shows real progress
        const initRes = await fetch("/api/admin/db-ops/uploads?chunked=init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, totalSize: file.size }),
        });
        const initData = (await initRes.json()) as {
          ok?: boolean;
          error?: string;
          uploadId?: string;
          chunkSize?: number;
        };
        if (!initRes.ok || !initData.ok || !initData.uploadId) {
          notify("err", initData.error || "初始化分片上传失败");
          return;
        }
        activeUploadId = initData.uploadId;
        const chunkSize = initData.chunkSize || CHUNK_THRESHOLD;

        let offset = 0;
        while (offset < file.size) {
          const end = Math.min(offset + chunkSize, file.size);
          const slice = file.slice(offset, end);
          const partRes = await fetch(
            `/api/admin/db-ops/uploads?chunked=part&uploadId=${encodeURIComponent(activeUploadId)}&offset=${offset}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Expected-Size": String(slice.size),
              },
              body: slice,
            },
          );
          const partData = (await partRes.json()) as {
            ok?: boolean;
            error?: string;
            receivedBytes?: number;
          };
          if (!partRes.ok || !partData.ok) {
            throw new Error(partData.error || `分片上传失败（offset=${offset}）`);
          }
          offset = end;
          setUploadProgress({ target, filename: file.name, loaded: offset, total: file.size });
        }

        const finishRes = await fetch("/api/admin/db-ops/uploads?chunked=finish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ uploadId: activeUploadId }),
        });
        data = await finishRes.json();
        activeUploadId = null;
      } else {
        const res = await fetch(`/api/admin/db-ops/uploads?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name),
            "X-Expected-Size": String(file.size),
          },
          body: file,
        });
        data = await res.json();
        setUploadProgress({ target, filename: file.name, loaded: file.size, total: file.size });
      }

      if (!data.ok || !data.uploadPath) {
        notify("err", data.error || "文件上传失败");
        return;
      }
      if (typeof data.sizeBytes === "number" && data.sizeBytes !== file.size) {
        notify("err", `上传字节数不一致（本地 ${fmtBytes(file.size)}，服务器 ${fmtBytes(data.sizeBytes)}），请重试`);
        return;
      }
      if (target === "bundle") {
        setImpBundlePath(data.uploadPath);
        setImpVerifyResult(null);
      } else {
        setBizFilePath(data.uploadPath);
        setBizDryRun(null);
      }
      notify("ok", `已完整上传 ${data.originalFilename}（${fmtBytes(data.sizeBytes)}，SHA256=${String(data.sha256).slice(0, 12)}...）`);
      void loadAll();
    } catch (err) {
      if (activeUploadId) {
        void fetch(`/api/admin/db-ops/uploads?chunked=abort&uploadId=${encodeURIComponent(activeUploadId)}`, {
          method: "POST",
        }).catch(() => {});
      }
      notify("err", err instanceof Error ? err.message : "文件上传异常");
    } finally {
      setUploadProgress(null);
      if (target === "bundle") setImpUploading(false);
      else setBizBusy(false);
    }
  };

  const handleVerifyBundle = async () => {
    if (!impBundlePath) {
      notify("err", "请先上传或选择一个便携包文件");
      return;
    }
    setImpVerifying(true);
    setImpVerifyResult(null);
    try {
      const res = await fetch("/api/admin/db-ops/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "bundle", bundlePath: impBundlePath, passphrase: impPassphrase }),
      });
      const data = await res.json();
      if (!data.ok) {
        notify("err", data.error || "便携包校验失败");
        return;
      }
      setImpVerifyResult(data.verification);
      notify("ok", "便携包 SHA-256 与目标库兼容性校验通过！");
    } finally {
      setImpVerifying(false);
    }
  };

  const handleBizDryRun = async () => {
    if (!bizFilePath) {
      notify("err", "请先上传 CSV / JSONL 业务文件");
      return;
    }
    setBizBusy(true);
    setBizDryRun(null);
    try {
      const res = await fetch("/api/admin/db-ops/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "biz_dry_run", entity: bizEntity, filePath: bizFilePath }),
      });
      const data = await res.json();
      if (!data.ok) {
        notify("err", data.error || "Dry-run 预检失败");
        return;
      }
      setBizDryRun(data.preview);
      notify("ok", "Dry-run 预检完成，请核对下方新增/更新/锁定保护/错误行明细");
    } finally {
      setBizBusy(false);
    }
  };

  const handleSavePolicy = async () => {
    setSavingPolicy(true);
    try {
      const values: Record<string, string> = {};
      for (const it of overview?.policyItems ?? []) {
        const val = policyDraft[it.key];
        if (it.isSecret) {
          if (val && val.trim()) values[it.key] = val.trim();
        } else if (val !== undefined) {
          values[it.key] = val.trim();
        }
      }
      const res = await fetch("/api/admin/db-ops/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_policy", values }),
      });
      const data = await res.json();
      if (!data.ok) {
        notify("err", data.error || "保存策略失败");
        return;
      }
      setOverview(data);
      // Clear secret inputs after save
      setPolicyDraft((prev) => ({
        ...prev,
        BACKUP_REMOTE_ACCESS_KEY_ID: "",
        BACKUP_REMOTE_ACCESS_KEY_SECRET: "",
        BACKUP_ENCRYPTION_PASSPHRASE: "",
      }));
      notify("ok", "备份策略与异地私有桶配置已加密保存！");
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleTestRemote = async () => {
    setTestingRemote(true);
    setRemoteTestMsg(null);
    try {
      const res = await fetch("/api/admin/db-ops/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_remote", draft: policyDraft }),
      });
      const data = await res.json();
      if (data.ok) {
        setRemoteTestMsg({
          ok: true,
          text: `连通正常：${data.result?.driver}://${data.result?.bucket}（读写删探针 ${data.result?.latency_ms}ms）`,
        });
      } else {
        setRemoteTestMsg({ ok: false, text: data.error || "连通性测试失败" });
      }
    } finally {
      setTestingRemote(false);
    }
  };

  const handleRunInstantQa = async () => {
    setQaRunning(true);
    try {
      const res = await fetch("/api/admin/db-ops/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_qa", noRefresh: true }),
      });
      const data = await res.json();
      if (data.qaReport) {
        setInstantQa(data.qaReport);
        notify(
          data.qaReport.passed ? "ok" : "err",
          `10 项纯库 QA 完成：${data.qaReport.passed_count}/${data.qaReport.total_count} 通过`,
        );
      } else {
        notify("err", data.error || "执行 QA 失败");
      }
    } finally {
      setQaRunning(false);
    }
  };

  const handleScanRemote = async () => {
    setScanningRemote(true);
    try {
      const res = await fetch("/api/admin/db-ops/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan_remote" }),
      });
      const data = await res.json();
      if (!data.ok) {
        notify("err", data.error || "扫描异地桶失败");
        return;
      }
      setRemoteBackups(data.backups ?? []);
      notify("ok", `异地私有桶扫描完成，共发现 ${data.count ?? 0} 个可恢复灾备点`);
    } finally {
      setScanningRemote(false);
    }
  };

  const handleTogglePin = async (backupId: string) => {
    const res = await fetch("/api/admin/db-ops/backups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle_pin", backupId }),
    });
    const data = await res.json();
    if (data.ok) {
      notify("ok", `${backupId} ${data.is_pinned ? "已开启 Pin 永久保留" : "已取消 Pin 永久保留"}`);
      void loadAll();
    } else {
      notify("err", data.error || "操作失败");
    }
  };

  const handleDeleteLocal = async (backupId: string) => {
    if (!window.confirm(`确认删除备份 ${backupId} 的本地文件？（异地云端副本不受影响）`)) return;
    const res = await fetch("/api/admin/db-ops/backups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_local", backupId }),
    });
    const data = await res.json();
    if (data.ok) {
      notify("ok", `已清理 ${backupId} 的本地文件`);
      void loadAll();
    } else {
      notify("err", data.error || "删除失败");
    }
  };

  const handleReleaseLock = async () => {
    if (!window.confirm("确认强制释放数据库写入维护锁？请确保当前无正在运行的导入/还原任务！")) return;
    const res = await fetch("/api/admin/db-ops/overview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release_lock", lockKey: overview?.maintenanceLock?.lock_key ?? "db_write" }),
    });
    const data = await res.json();
    if (data.ok) {
      setOverview(data);
      notify("ok", "维护锁已强制释放");
    } else {
      notify("err", data.error || "释放失败");
    }
  };

  const handleConfirmModalSubmit = async () => {
    if (!restoreModal) return;
    if (restoreModal.kind === "verify_drill") {
      const ok = await enqueueAndMonitor(
        "verify_drill",
        { backup_id: restoreModal.backupId },
        modalPassphrase,
        `已发起隔离库还原演练 (${restoreModal.backupId})`,
      );
      if (ok) setRestoreModal(null);
      return;
    }
    const ok = await enqueueAndMonitor(
      restoreModal.kind,
      {
        backup_id: restoreModal.backupId,
        mode: modalMode,
        confirm_target_db: modalMode === "force_overwrite" ? modalConfirmDb : undefined,
      },
      modalPassphrase,
      `已发起${restoreModal.kind === "dr_restore" ? "异地拉取恢复" : "备份还原"} (${restoreModal.backupId})`,
    );
    if (ok) {
      setRestoreModal(null);
      setModalPassphrase("");
      setModalConfirmDb("");
    }
  };

  const drLinuxCmd = [
    `export CARD_INTEL_BACKUP_REMOTE_DRIVER="${policyDraft.BACKUP_REMOTE_DRIVER || "aliyun_oss"}"`,
    `export CARD_INTEL_BACKUP_REMOTE_ENDPOINT="${policyDraft.BACKUP_REMOTE_ENDPOINT || "https://oss-cn-hongkong.aliyuncs.com"}"`,
    `export CARD_INTEL_BACKUP_REMOTE_REGION="${policyDraft.BACKUP_REMOTE_REGION || "cn-hongkong"}"`,
    `export CARD_INTEL_BACKUP_REMOTE_BUCKET="${policyDraft.BACKUP_REMOTE_BUCKET || "your-private-backup-bucket"}"`,
    `export CARD_INTEL_BACKUP_REMOTE_PREFIX="${policyDraft.BACKUP_REMOTE_PREFIX || "card-intel-db-backups"}"`,
    `export CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID="<YOUR_AK>"`,
    `export CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET="<YOUR_SK>"`,
    `# 执行后会交互式提示输入灾备恢复口令（零明文留存历史命令）`,
    `./deploy/dr-restore.sh --mode empty_full`,
  ].join("\n");

  const drWinCmd = [
    `$env:CARD_INTEL_BACKUP_REMOTE_DRIVER="${policyDraft.BACKUP_REMOTE_DRIVER || "aliyun_oss"}"`,
    `$env:CARD_INTEL_BACKUP_REMOTE_ENDPOINT="${policyDraft.BACKUP_REMOTE_ENDPOINT || "https://oss-cn-hongkong.aliyuncs.com"}"`,
    `$env:CARD_INTEL_BACKUP_REMOTE_REGION="${policyDraft.BACKUP_REMOTE_REGION || "cn-hongkong"}"`,
    `$env:CARD_INTEL_BACKUP_REMOTE_BUCKET="${policyDraft.BACKUP_REMOTE_BUCKET || "your-private-backup-bucket"}"`,
    `$env:CARD_INTEL_BACKUP_REMOTE_PREFIX="${policyDraft.BACKUP_REMOTE_PREFIX || "card-intel-db-backups"}"`,
    `.\\deploy\\dr-restore.ps1 -Mode empty_full`,
  ].join("\n");

  const tabs: Array<{ id: TabId; label: string; icon: typeof Database; badge?: string }> = [
    { id: "exchange", label: "数据导入导出", icon: FileSpreadsheet },
    { id: "backup", label: "备份策略与还原", icon: HardDrive, badge: overview ? String(overview.backupCounts.total_backups) : undefined },
    { id: "dr", label: "异地恢复与演练", icon: CloudDownload },
    {
      id: "monitor",
      label: "执行监控与实时日志",
      icon: Terminal,
      badge:
        overview && overview.jobsSummary.active_count + overview.jobsSummary.queued_count > 0
          ? `${overview.jobsSummary.active_count + overview.jobsSummary.queued_count} 进行中`
          : undefined,
    },
    { id: "legacy_sqlite", label: "历史 3-SQLite 迁入", icon: Database },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">数据导入导出、备份还原与异地灾备中心</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            纯 PostgreSQL 18 六大独立 Schema 数据运维平台（不含图片文件）· 支持 5 域便携包、CSV/JSONL 业务交换、本地+异地加密双副本、实时脱敏日志与一键回滚
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleRunInstantQa()}
            disabled={qaRunning}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
          >
            <ShieldCheck className={`h-3.5 w-3.5 ${qaRunning ? "animate-pulse" : ""}`} />
            {qaRunning ? "QA 检测中..." : "立即 10 项纯库 QA"}
          </button>
          <button
            onClick={() => {
              void loadAll();
              setRefreshNonce((n) => n + 1);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新状态
          </button>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200"
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="ml-4 opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Persistent Global Health Banner */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>异步 Worker 托管</span>
            <Activity className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                overview?.dbOpsWorkerOnline ? "bg-emerald-500" : "bg-rose-500"
              }`}
            />
            <span className="text-sm font-semibold">
              {overview?.dbOpsWorkerOnline ? "在线（支持 db_ops）" : "未检测到 db_ops Worker"}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            运行中 {overview?.jobsSummary.active_count ?? 0} · 排队 {overview?.jobsSummary.queued_count ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>维护锁状态</span>
            {overview?.maintenanceLock ? (
              <Lock className="h-4 w-4 text-amber-500" />
            ) : (
              <Unlock className="h-4 w-4 text-emerald-500" />
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">
              {overview?.maintenanceLock ? "写入锁定（采集礼让中）" : "正常开放"}
            </span>
            {overview?.maintenanceLock && (
              <button
                onClick={() => void handleReleaseLock()}
                className="rounded border border-rose-500/40 px-2 py-0.5 text-[10px] text-rose-600 hover:bg-rose-500/10"
              >
                强制解锁
              </button>
            )}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 truncate">
            {overview?.maintenanceLock
              ? overview.maintenanceLock.reason
              : `目标库：${overview?.targetDbName ?? "-"}`}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>最近全量备份</span>
            <HardDrive className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 text-sm font-semibold truncate">
            {overview?.latestBackup ? overview.latestBackup.backup_id : "尚无记录"}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {overview?.latestBackup
              ? `${fmtBytes(overview.latestBackup.size_bytes)} · ${new Date(overview.latestBackup.created_at).toLocaleString()}`
              : "可点击备份 Tab 立即创建"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>异地私有桶双副本</span>
            <Cloud className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-1.5 text-sm font-semibold">
            {overview?.remoteConfigured ? "已配置（加密上传）" : "仅本地模式"}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            本地现存 {overview?.backupCounts.local_present ?? 0} · 异地已传 {overview?.backupCounts.remote_uploaded ?? 0} · Pin {overview?.backupCounts.pinned_count ?? 0}
          </div>
        </div>
      </div>

      {/* Instant QA Result Drawer */}
      {instantQa && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-semibold">
              实时 10 项纯库一致性 QA 结果（{instantQa.passed_count}/{instantQa.total_count}）
            </div>
            <button onClick={() => setInstantQa(null)} className="text-xs text-slate-400 hover:text-slate-600">
              收起
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {instantQa.checks.map((c) => (
              <div
                key={c.gate_id}
                className={`rounded-lg border p-2 text-[11px] ${
                  c.passed ? "border-emerald-500/25 bg-emerald-500/5" : "border-rose-500/40 bg-rose-500/10"
                }`}
              >
                <div className="flex items-center gap-1 font-medium">
                  {c.passed ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                  )}
                  <span className="truncate">{c.title}</span>
                </div>
                <div className="mt-1 text-slate-500 dark:text-slate-400 line-clamp-2">{c.detail}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5-Tab Bar */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 dark:border-slate-800">
        {tabs.map((t) => {
          const Icon = t.icon;
          const isActive = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
                isActive
                  ? "bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950"
                  : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              {t.badge && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    isActive
                      ? "bg-white/20 text-white dark:bg-slate-950/20 dark:text-slate-950"
                      : "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200"
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ================= TAB 1: DATA IMPORT & EXPORT ================= */}
      {activeTab === "exchange" && (
        <div className="space-y-5">
          {/* System-level 5-Domain Export & Import */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* System Export Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
              <div>
                <h2 className="text-sm font-semibold">1. 系统级 5 域便携包导出（DB Bundle v2）</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  导出 PG18 选中业务域（纯数据库不含图片），默认剥离敏感密钥但保留 AI 提示词与非敏感配置；完成后可在监控页直接流式下载。
                </p>
              </div>
              <div className="space-y-2">
                {(overview?.domains ?? []).map((dom) => {
                  const checked = expDomains.includes(dom.id);
                  return (
                    <label
                      key={dom.id}
                      className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 text-xs cursor-pointer hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setExpDomains((prev) =>
                            checked ? prev.filter((x) => x !== dom.id) : [...prev, dom.id],
                          )
                        }
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-medium">{dom.label}</div>
                        <div className="text-[11px] text-slate-500">{dom.desc}</div>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={expEncrypt}
                    onChange={(e) => setExpEncrypt(e.target.checked)}
                  />
                  <span>静态加密打包 (.artfctdb.enc)</span>
                </label>
                <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={expSecrets}
                    onChange={(e) => setExpSecrets(e.target.checked)}
                  />
                  <span>携密信封（重加密 API 密钥）</span>
                </label>
              </div>

              {(expEncrypt || expSecrets) && (
                <div>
                  <label className="block text-xs font-medium mb-1">一次性加密 / 信封口令（&ge; 6 位）</label>
                  <input
                    type="password"
                    value={expPassphrase}
                    onChange={(e) => setExpPassphrase(e.target.value)}
                    placeholder="目标环境导入时凭此口令解封，不落库明文"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium mb-1">导出备注（可选）</label>
                <input
                  value={expNote}
                  onChange={(e) => setExpNote(e.target.value)}
                  placeholder="例如：发版前预发同步包"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <button
                onClick={() =>
                  void enqueueAndMonitor(
                    "export_bundle",
                    {
                      domains: expDomains,
                      encrypt_container: expEncrypt,
                      include_secrets: expSecrets,
                      note: expNote,
                    },
                    expEncrypt || expSecrets ? expPassphrase : undefined,
                    "系统级便携包导出任务已提交",
                  )
                }
                disabled={expDomains.length === 0}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950"
              >
                <Download className="h-3.5 w-3.5" />
                发起便携包导出
              </button>
            </div>

            {/* System Import Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
              <div>
                <h2 className="text-sm font-semibold">2. 系统级便携包校验与三模式导入</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  支持浏览器流式上传或选择本机已有包，先执行 SHA-256 与目标库行数对比预检，再安全导入（自动加维护锁 + 操作前保护快照）。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300">
                  <Upload className="h-3.5 w-3.5" />
                  {impUploading ? "流式上传中..." : "上传便携包 (.tar.gz / .artfctdb.enc)"}
                  <input
                    type="file"
                    accept=".gz,.enc"
                    className="hidden"
                    disabled={impUploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadFile(f, "bundle");
                      e.target.value = "";
                    }}
                  />
                </label>

                <select
                  value={impBundlePath}
                  onChange={(e) => {
                    setImpBundlePath(e.target.value);
                    setImpVerifyResult(null);
                  }}
                  className="flex-1 min-w-[200px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="">或选择服务器已有便携包 / 备份...</option>
                  {localFiles
                    .filter((f) => f.filename.endsWith(".tar.gz") || f.filename.endsWith(".artfctdb.enc"))
                    .map((f) => (
                      <option key={f.fullPath} value={f.fullPath}>
                        [{f.category}] {f.filename} ({fmtBytes(f.sizeBytes)})
                      </option>
                    ))}
                </select>
              </div>

              {uploadProgress && uploadProgress.target === "bundle" && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between text-sky-700 dark:text-sky-300">
                    <span className="truncate pr-2">
                      正在分片上传：{uploadProgress.filename}
                    </span>
                    <span className="font-mono shrink-0">
                      {Math.min(100, Math.round((uploadProgress.loaded / Math.max(1, uploadProgress.total)) * 100))}% ·{" "}
                      {fmtBytes(uploadProgress.loaded)} / {fmtBytes(uploadProgress.total)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-sky-200/70 dark:bg-sky-900/50">
                    <div
                      className="h-full bg-sky-500 transition-all duration-150"
                      style={{
                        width: `${Math.min(100, Math.round((uploadProgress.loaded / Math.max(1, uploadProgress.total)) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium mb-1">解密 / 信封口令（若加密）</label>
                  <input
                    type="password"
                    value={impPassphrase}
                    onChange={(e) => setImpPassphrase(e.target.value)}
                    placeholder="明文脱敏包可留空"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">导入冲突模式</label>
                  <select
                    value={impMode}
                    onChange={(e) => setImpMode(e.target.value as typeof impMode)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="locked_merge">人工锁保护合并 (locked_merge · 推荐)</option>
                    <option value="empty_full">空库整量恢复 (empty_full)</option>
                    <option value="force_overwrite">强覆写选中域 (force_overwrite)</option>
                  </select>
                </div>
              </div>

              {impMode === "force_overwrite" && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs">
                  <div className="font-semibold text-rose-700 dark:text-rose-300">
                    强覆写高危二次确认：请输入目标库名 <code className="font-mono">{overview?.targetDbName}</code>
                  </div>
                  <input
                    value={impConfirmDb}
                    onChange={(e) => setImpConfirmDb(e.target.value)}
                    placeholder={overview?.targetDbName ?? "artfct_card_intel"}
                    className="mt-2 w-full rounded border border-rose-400 bg-white px-2.5 py-1.5 text-xs dark:bg-slate-950"
                  />
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={() => void handleVerifyBundle()}
                  disabled={!impBundlePath || impVerifying}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {impVerifying ? "校验中..." : "① 校验与差异预览"}
                </button>
                <button
                  onClick={() =>
                    void enqueueAndMonitor(
                      "import_bundle",
                      {
                        bundle_path: impBundlePath,
                        mode: impMode,
                        confirm_target_db: impMode === "force_overwrite" ? impConfirmDb : undefined,
                      },
                      impPassphrase || undefined,
                      "系统级便携包导入任务已提交",
                    )
                  }
                  disabled={!impBundlePath}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950"
                >
                  <Play className="h-3.5 w-3.5" />
                  ② 执行导入
                </button>
              </div>

              {impVerifyResult && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-[11px] space-y-1.5">
                  <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                    校验通过 · bundle={String(impVerifyResult.bundle_id)} · 文件数={String(impVerifyResult.verified_inner_files)}
                  </div>
                  <pre className="max-h-40 overflow-auto rounded bg-slate-950 p-2 text-[10px] text-slate-200">
                    {JSON.stringify(impVerifyResult.target_compatibility ?? impVerifyResult, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          </div>

          {/* Business-level CSV / JSONL Exchange */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
            <div>
              <h2 className="text-sm font-semibold">3. 关键业务明细筛选导出与 Dry-run 预检导入（CSV / JSONL）</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                支持卡片目录、搜索别名、人工修订锁与合作店实单（严守匿名红线，绝不导出合作店真实店名）。导入支持先跑 Dry-run 预检后再落库。
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Biz Export */}
              <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800 space-y-3">
                <div className="text-xs font-semibold">筛选导出业务明细</div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={bizEntity}
                    onChange={(e) => setBizEntity(e.target.value as typeof bizEntity)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="cards">卡片目录 (catalog.cards)</option>
                    <option value="search_aliases">搜索别名 (search_aliases)</option>
                    <option value="manual_overrides">人工修订锁 (manual_overrides)</option>
                    <option value="partner_store_sales">合作店实单 (匿名脱敏)</option>
                  </select>
                  <select
                    value={bizFormat}
                    onChange={(e) => setBizFormat(e.target.value as typeof bizFormat)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="csv">CSV（UTF-8 BOM / Excel 友好）</option>
                    <option value="jsonl">JSONL（每行 JSON）</option>
                  </select>
                  <input
                    value={bizIp}
                    onChange={(e) => setBizIp(e.target.value)}
                    placeholder="IP 筛选（如 PTCG / OPCG）"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                  <input
                    value={bizLang}
                    onChange={(e) => setBizLang(e.target.value)}
                    placeholder="语言筛选（JP / EN / TC / SC）"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                  <input
                    value={bizSetCode}
                    onChange={(e) => setBizSetCode(e.target.value)}
                    placeholder="系列代码（如 SV2a / OP05）"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                  <input
                    value={bizLimit}
                    onChange={(e) => setBizLimit(e.target.value)}
                    placeholder="最大条数（留空全量）"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <button
                  onClick={() =>
                    void enqueueAndMonitor(
                      "biz_export",
                      {
                        entity: bizEntity,
                        format: bizFormat,
                        game_code: bizIp.trim() || undefined,
                        language: bizLang.trim() || undefined,
                        set_code: bizSetCode.trim() || undefined,
                        limit: bizLimit.trim() ? Number(bizLimit.trim()) : undefined,
                      },
                      undefined,
                      `业务明细导出 (${bizEntity}) 已入队`,
                    )
                  }
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-amber-500 dark:text-slate-950"
                >
                  <Download className="h-3.5 w-3.5" />
                  发起业务明细导出
                </button>
              </div>

              {/* Biz Import */}
              <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800 space-y-3">
                <div className="text-xs font-semibold">上传业务明细并预检导入（当前实体：{bizEntity}）</div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300">
                    <Upload className="h-3.5 w-3.5" />
                    上传 CSV / JSONL
                    <input
                      type="file"
                      accept=".csv,.jsonl,.ndjson"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadFile(f, "biz");
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <select
                    value={bizImportMode}
                    onChange={(e) => setBizImportMode(e.target.value as typeof bizImportMode)}
                    className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="upsert_respect_locks">遵循人工锁更新/新增 (upsert_respect_locks)</option>
                    <option value="skip_existing">仅新增跳过已有 (skip_existing)</option>
                  </select>
                </div>
                {bizFilePath && (
                  <div className="truncate rounded bg-slate-100 px-2.5 py-1 font-mono text-[11px] dark:bg-slate-800">
                    {bizFilePath}
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => void handleBizDryRun()}
                    disabled={!bizFilePath || bizBusy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    ① Dry-run 预检
                  </button>
                  <button
                    onClick={() =>
                      void enqueueAndMonitor(
                        "biz_import",
                        { entity: bizEntity, file_path: bizFilePath, mode: bizImportMode },
                        undefined,
                        `业务明细导入 (${bizEntity}) 已入队`,
                      )
                    }
                    disabled={!bizFilePath || !bizDryRun}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950"
                  >
                    <Play className="h-3.5 w-3.5" />
                    ② 确认落库导入
                  </button>
                </div>
                {bizDryRun && (
                  <pre className="max-h-36 overflow-auto rounded bg-slate-950 p-2 text-[10px] text-slate-200">
                    {JSON.stringify(bizDryRun, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 2: BACKUP POLICY & RESTORE ================= */}
      {activeTab === "backup" && (
        <div className="space-y-5">
          {/* Manual Trigger Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <input
                value={bkpNote}
                onChange={(e) => setBkpNote(e.target.value)}
                placeholder="手工备份备注（可选，例如：大版本升级前快照）"
                className="min-w-[240px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <button
                onClick={() =>
                  void enqueueAndMonitor(
                    "backup_full",
                    { trigger_type: "manual", upload_remote: true, note: bkpNote || "手工全量备份（本地+异地）" },
                    undefined,
                    "手工全量备份任务（本地+异地双副本）已入队",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-amber-500 dark:text-slate-950"
              >
                <Cloud className="h-3.5 w-3.5" />
                立即全量备份（本地+异地）
              </button>
              <button
                onClick={() =>
                  void enqueueAndMonitor(
                    "backup_full",
                    { trigger_type: "manual", upload_remote: false, encrypt_local: false, note: bkpNote || "手工仅本地快照" },
                    undefined,
                    "仅本地快速快照任务已入队",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <HardDrive className="h-3.5 w-3.5" />
                仅本地快照
              </button>
              <button
                onClick={() =>
                  void enqueueAndMonitor(
                    "retention_prune",
                    { dry_run: false },
                    undefined,
                    "过期备份清理任务已入队（保留 Pin 与最新副本）",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                立即清理过期副本
              </button>
            </div>
          </div>

          {/* Backup Ledger Table */}
          <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold dark:border-slate-800">
              备份台账（本地与异地双副本 · 支持直接流式下载备份包 / SHA-256、一键还原与演练验活）
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-4 py-2.5">备份 ID / 触发</th>
                    <th className="px-3 py-2.5">时间 / 体积</th>
                    <th className="px-3 py-2.5">安全 / Schema</th>
                    <th className="px-3 py-2.5">双副本状态</th>
                    <th className="px-3 py-2.5">验活</th>
                    <th className="px-4 py-2.5 text-right">手工操作与下载</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {backups.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        暂无备份记录，请点击上方「立即全量备份」或等待每日定时任务执行
                      </td>
                    </tr>
                  )}
                  {backups.map((b) => (
                    <tr key={b.backup_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5 font-mono font-medium">
                          {b.is_pinned && <Pin className="h-3 w-3 text-amber-500" />}
                          {b.backup_id}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {b.trigger_type} {b.note ? `· ${b.note}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div>{new Date(b.created_at).toLocaleString()}</div>
                        <div className="text-[11px] text-slate-500">
                          {fmtBytes(b.size_bytes)} · <span className="font-mono">{b.sha256.slice(0, 10)}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div>{b.encrypted ? "🔒 AES-256-GCM 加密" : "明文压缩包"}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{b.schema_version}</div>
                      </td>
                      <td className="px-3 py-3 space-y-1">
                        <div className="text-[11px]">
                          本地：
                          <span className={b.local_file_exists ? "text-emerald-600 font-medium" : "text-slate-400"}>
                            {b.local_file_exists ? "现存" : b.local_status}
                          </span>
                        </div>
                        <div className="text-[11px]">
                          异地：
                          <span className={b.remote_status === "uploaded" ? "text-indigo-600 font-medium" : "text-slate-400"}>
                            {b.remote_status}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        {b.verify_status === "passed" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" /> 通过
                          </span>
                        ) : b.verify_status === "failed" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-700">
                            <XCircle className="h-3 w-3" /> 失败
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">未演练</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {(b.local_file_exists || b.remote_status === "uploaded") && (
                            <>
                              <a
                                href={`/api/admin/db-ops/downloads/backup/${encodeURIComponent(b.backup_id)}`}
                                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                title={b.local_file_exists ? "流式下载本地备份文件" : "通过后端从异地私有桶流式代理下载"}
                              >
                                <Download className="h-3 w-3" />
                                下载
                              </a>
                              <a
                                href={`/api/admin/db-ops/downloads/backup-sha256/${encodeURIComponent(b.backup_id)}`}
                                className="rounded border border-slate-200 px-1.5 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700"
                              >
                                .sha256
                              </a>
                              <button
                                onClick={() => {
                                  setRestoreModal({ kind: "restore_backup", backupId: b.backup_id, encrypted: b.encrypted });
                                  setModalMode("force_overwrite");
                                  setModalPassphrase("");
                                  setModalConfirmDb("");
                                }}
                                className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                              >
                                <RotateCcw className="h-3 w-3" />
                                还原
                              </button>
                              <button
                                onClick={() => {
                                  setRestoreModal({ kind: "verify_drill", backupId: b.backup_id, encrypted: b.encrypted });
                                  setModalPassphrase("");
                                }}
                                className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                              >
                                <ShieldCheck className="h-3 w-3" />
                                演练
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => void handleTogglePin(b.backup_id)}
                            className={`rounded border px-2 py-1 text-[11px] ${
                              b.is_pinned
                                ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : "border-slate-200 hover:bg-slate-50 dark:border-slate-700"
                            }`}
                          >
                            {b.is_pinned ? "已 Pin" : "Pin"}
                          </button>
                          {b.local_file_exists && !b.is_pinned && (
                            <button
                              onClick={() => void handleDeleteLocal(b.backup_id)}
                              className="rounded border border-rose-500/30 px-1.5 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10"
                              title="仅删除本地磁盘文件（保留异地云副本）"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Policy & Off-site Storage Config Form */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">每日定时策略与异地私有对象存储配置（AES-256-GCM 加密存库）</h2>
                <p className="text-xs text-slate-500">
                  支持阿里云 OSS V4 与任意 S3 兼容私有桶（R2 / AWS S3 / COS / MinIO）；异地备份强制使用灾备恢复口令客户端静态加密。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleTestRemote()}
                  disabled={testingRemote}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  {testingRemote ? "测试中..." : "测试异地桶读写连通"}
                </button>
                <button
                  onClick={() => void handleSavePolicy()}
                  disabled={savingPolicy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-amber-500 dark:text-slate-950"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingPolicy ? "保存中..." : "保存策略"}
                </button>
              </div>
            </div>

            {remoteTestMsg && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  remoteTestMsg.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                }`}
              >
                {remoteTestMsg.text}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {(overview?.policyItems ?? []).map((it) => (
                <div key={it.key} className="space-y-1">
                  <label className="flex items-center justify-between text-xs font-medium">
                    <span>{it.label}</span>
                    {it.isSecret && it.configured && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                        已加密 {it.hint || "***"}
                      </span>
                    )}
                  </label>
                  {it.key === "BACKUP_SCHEDULE_ENABLED" ? (
                    <select
                      value={policyDraft[it.key] ?? "true"}
                      onChange={(e) => setPolicyDraft((p) => ({ ...p, [it.key]: e.target.value }))}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="true">开启 (true)</option>
                      <option value="false">关闭 (false)</option>
                    </select>
                  ) : it.key === "BACKUP_REMOTE_DRIVER" ? (
                    <select
                      value={policyDraft[it.key] ?? "none"}
                      onChange={(e) => setPolicyDraft((p) => ({ ...p, [it.key]: e.target.value }))}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="none">仅本地（不上传异地）</option>
                      <option value="aliyun_oss">阿里云 OSS 异地域私有桶 (OSS V4)</option>
                      <option value="s3_compatible">S3 兼容存储 (R2 / AWS S3 / COS / MinIO)</option>
                    </select>
                  ) : it.key === "BACKUP_REMOTE_PATH_STYLE" ? (
                    <select
                      value={policyDraft[it.key] ?? "auto"}
                      onChange={(e) => setPolicyDraft((p) => ({ ...p, [it.key]: e.target.value }))}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="auto">自动适配 (auto)</option>
                      <option value="true">Path-Style (true)</option>
                      <option value="false">Virtual-Hosted (false)</option>
                    </select>
                  ) : (
                    <input
                      type={it.isSecret ? "password" : "text"}
                      value={policyDraft[it.key] ?? ""}
                      onChange={(e) => setPolicyDraft((p) => ({ ...p, [it.key]: e.target.value }))}
                      placeholder={it.isSecret && it.configured ? "留空保持现有密钥不变，输入新值即覆盖" : it.placeholder || ""}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    />
                  )}
                  <div className="text-[10px] text-slate-400">{it.description}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 3: OFF-SITE DR & VERIFY DRILLS ================= */}
      {activeTab === "dr" && (
        <div className="space-y-5">
          {/* Remote Bucket Live Scanner */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">异地私有桶灾备点实时浏览（无状态读取 `.meta.json`）</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  直接扫描异地私有桶全部加密备份点（即便本机是全新部署空库也能发现全部历史灾备点），支持 Web 端发起异地拉取恢复、后端流式代理下载（不暴露 AK/SK）与隔离库演练。
                </p>
              </div>
              <button
                onClick={() => void handleScanRemote()}
                disabled={scanningRemote}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-amber-500 dark:text-slate-950"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningRemote ? "animate-spin" : ""}`} />
                {scanningRemote ? "扫描异地桶中..." : "刷新异地灾备点"}
              </button>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-4 py-2">灾备点 ID</th>
                    <th className="px-3 py-2">拍摄时间 / 体积</th>
                    <th className="px-3 py-2">卡库规模 / Schema</th>
                    <th className="px-4 py-2 text-right">异地恢复与演练</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {remoteBackups.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        点击右上角「刷新异地灾备点」扫描远端私有桶（需先在 Tab 2 配置异地存储并至少上传 1 份备份）
                      </td>
                    </tr>
                  )}
                  {remoteBackups.map((rb) => (
                    <tr key={rb.backup_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-medium">{rb.backup_id}</div>
                        <div className="text-[11px] text-slate-500">{rb.filename}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div>{new Date(rb.created_at).toLocaleString()}</div>
                        <div className="text-[11px] text-slate-500">{fmtBytes(rb.size_bytes)}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div>
                          卡片 {rb.cards_count?.toLocaleString() ?? "-"} · 系列 {rb.sets_count?.toLocaleString() ?? "-"}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">{rb.schema_version}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex flex-wrap gap-1.5">
                          <a
                            href={`/api/admin/db-ops/downloads/remote-backup/${encodeURIComponent(rb.backup_id)}`}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                          >
                            <Download className="h-3 w-3" />
                            代理下载
                          </a>
                          <button
                            onClick={() => {
                              setRestoreModal({ kind: "verify_drill", backupId: rb.backup_id, encrypted: true });
                              setModalPassphrase("");
                            }}
                            className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300"
                          >
                            <ShieldCheck className="h-3 w-3" />
                            隔离库演练
                          </button>
                          <button
                            onClick={() => {
                              setRestoreModal({ kind: "dr_restore", backupId: rb.backup_id, encrypted: true });
                              setModalMode("force_overwrite");
                              setModalPassphrase("");
                              setModalConfirmDb("");
                            }}
                            className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                          >
                            <CloudDownload className="h-3 w-3" />
                            拉取并恢复
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Bare-Metal Cold-Boot DR Command Generator */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
            <div>
              <h2 className="text-sm font-semibold">异地全新裸机一键冷恢复脚本指引（零 Web 依赖救灾）</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                当原生产主机彻底失联时，在异地全新服务器拉起空 PG18 后直接运行以下命令即可 5~15 分钟自动拉取最新加密备份、自动前滚迁移并按新机主密钥重加密全部配置。
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span>Linux / macOS (`deploy/dr-restore.sh`)</span>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(drLinuxCmd);
                      notify("ok", "已复制 Linux 异地冷恢复命令模板");
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline"
                  >
                    <Copy className="h-3 w-3" /> 复制
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                  {drLinuxCmd}
                </pre>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span>Windows PowerShell (`deploy/dr-restore.ps1`)</span>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(drWinCmd);
                      notify("ok", "已复制 Windows 异地冷恢复命令模板");
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline"
                  >
                    <Copy className="h-3 w-3" /> 复制
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                  {drWinCmd}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 4: LIVE MONITOR & LOGS ================= */}
      {activeTab === "monitor" && (
        <DbOpsMonitorTab
          selectedJobId={selectedJobId}
          onSelectJob={setSelectedJobId}
          refreshNonce={refreshNonce}
          onTriggerRollback={(targetJobId, preBackupId) => {
            if (!window.confirm(`确认使用操作前保护快照 ${preBackupId} 一键回滚任务 ${targetJobId.slice(0, 8)}？`)) {
              return;
            }
            void enqueueAndMonitor(
              "rollback_restore",
              { target_job_id: targetJobId, backup_id: preBackupId },
              undefined,
              `一键回滚任务（目标快照 ${preBackupId}）已入队`,
            );
          }}
        />
      )}

      {/* ================= TAB 5: LEGACY 3-SQLITE MIGRATION ================= */}
      {activeTab === "legacy_sqlite" && <MigrationsCenterClient />}

      {/* Restore / DR / Drill Confirmation Modal */}
      {restoreModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold">
                  {restoreModal.kind === "verify_drill"
                    ? "启动隔离库还原验活演练"
                    : restoreModal.kind === "dr_restore"
                      ? "确认从异地私有桶拉取并恢复"
                      : "确认执行备份还原"}
                </h3>
                <p className="mt-0.5 font-mono text-xs text-slate-500">{restoreModal.backupId}</p>
              </div>
              <button onClick={() => setRestoreModal(null)} className="text-slate-400 hover:text-slate-600">
                ✕
              </button>
            </div>

            {restoreModal.kind !== "verify_drill" ? (
              <>
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    执行前将自动开启维护锁暂停定时采集，并自动拍摄本地「操作前保护快照」，异常可一键回滚。
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">恢复模式</label>
                  <select
                    value={modalMode}
                    onChange={(e) => setModalMode(e.target.value as typeof modalMode)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="force_overwrite">强覆写全库（还原到该备份时刻）</option>
                    <option value="locked_merge">人工锁保护合并（保留当前人工精修与合作店实单）</option>
                    <option value="empty_full">空库冷启动恢复（仅当目标 6 Schema 为空）</option>
                  </select>
                </div>
                {modalMode === "force_overwrite" && (
                  <div>
                    <label className="block text-xs font-medium mb-1 text-rose-600">
                      二次确认：请输入目标库名 <code className="font-mono">{overview?.targetDbName}</code>
                    </label>
                    <input
                      value={modalConfirmDb}
                      onChange={(e) => setModalConfirmDb(e.target.value)}
                      placeholder={overview?.targetDbName}
                      className="w-full rounded-lg border border-rose-400 bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800"
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-800 dark:text-sky-200">
                将在 PG18 自动创建临时隔离库 <code>artfct_drill_*</code> 执行真实解密还原、迁移对齐与 10 项 QA 检验，完成后立即删库零残留，不影响线上业务。
              </div>
            )}

            {restoreModal.encrypted && (
              <div>
                <label className="block text-xs font-medium mb-1">
                  灾备恢复口令（若后台策略已保存可留空自动复用）
                </label>
                <input
                  type="password"
                  value={modalPassphrase}
                  onChange={(e) => setModalPassphrase(e.target.value)}
                  placeholder={overview?.passphraseConfigured ? "留空复用后台已保存口令，或输入指定口令" : "请输入灾备恢复口令"}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setRestoreModal(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700"
              >
                取消
              </button>
              <button
                onClick={() => void handleConfirmModalSubmit()}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-amber-500 dark:text-slate-950"
              >
                确认提交异步任务
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
