"""Constants, domain definitions, and environment resolvers for ARTFCT Card-Intel DB Ops."""
from __future__ import annotations

import os
from pathlib import Path

ISOLATED_SCHEMAS: tuple[str, ...] = (
    "catalog",
    "price_engine",
    "grading_intel",
    "ocr_ops",
    "telemetry",
    "admin_ops",
)

ALL_DOMAINS: tuple[str, ...] = (
    "catalog",
    "price_engine",
    "grading_intel",
    "governance",
    "ops_logs",
)

DEFAULT_EXPORT_DOMAINS: tuple[str, ...] = (
    "catalog",
    "price_engine",
    "grading_intel",
    "governance",
)

# Tables inside admin_ops belonging to the `governance` domain (excluding integration_settings,
# which is exported/re-encrypted via config/settings_*.json, and excluding ephemeral db_ops runtime tables).
ADMIN_OPS_GOVERNANCE_TABLES: tuple[str, ...] = (
    "manual_overrides",
    "pipeline_sources",
    "fx_sync_schedules",
    "alert_channels",
    "schema_migrations",
)

# Tables inside admin_ops belonging to the `ops_logs` domain.
ADMIN_OPS_LOG_TABLES: tuple[str, ...] = (
    "audit_logs",
    "import_jobs",
    "pipeline_runs",
    "pipeline_run_stages",
    "pipeline_run_logs",
    "pipeline_data_items",
    "alert_events",
    "worker_nodes",
)

# Runtime control-plane tables inside admin_ops that are NEVER overwritten/truncated by domain restore
# so live Web monitoring, job logs, backup ledger, and active maintenance locks stay intact.
ADMIN_OPS_CONTROL_PLANE_TABLES: frozenset[str] = frozenset(
    {
        "integration_settings",
        "db_ops_jobs",
        "db_ops_job_logs",
        "db_backup_records",
        "maintenance_locks",
    }
)

# Append-only business transaction tables protected during locked_merge (never overwrite/delete existing sales).
APPEND_ONLY_TABLES: frozenset[tuple[str, str]] = frozenset(
    {
        ("price_engine", "partner_store_sales"),
        ("price_engine", "owned_artfct_sales"),
    }
)

# Natural-key unique conflict columns for tables whose PK is a synthetic BIGSERIAL/IDENTITY column
# so locked_merge performs clean idempotent upsert/append without PK collisions.
TABLE_MERGE_NATURAL_KEYS: dict[tuple[str, str], tuple[str, ...]] = {
    ("price_engine", "owned_external_sales"): ("source_platform", "source_tx_id"),
    ("price_engine", "partner_store_sales"): ("partner_store_id", "store_tx_ref"),
    ("price_engine", "owned_artfct_sales"): ("order_id",),
}

DOMAIN_DESCRIPTIONS: dict[str, str] = {
    "catalog": "主卡库、系列、稀有度、变体、别名、俗称与字典表 (catalog.*)",
    "price_engine": "价格成交、历史曲线、汇率、合作店实单与价格汇总 (price_engine.*)",
    "grading_intel": "7 机构评级标准、费率、POP 快照、刷新队列与配额 (grading_intel.*)",
    "governance": "人工修订锁、采集源配置、汇率调度、告警通道与 AI 提示词/配置 (admin_ops 核心治理)",
    "ops_logs": "OCR 识别日志、遥测事件、审计与采集历史运行日志 (ocr_ops.*, telemetry.*, admin_ops 日志)",
}

ENC_MAGIC = b"ARTFCTDB2\x00"
DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024  # 4 MiB streaming AES-256-GCM chunks
MAINTENANCE_LOCK_KEY = "db_write"
DEFAULT_LOCK_TTL_SEC = 1800


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        if k:
            values[k] = v
    return values


def resolve_service_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _load_merged_env(service_root: Path) -> dict[str, str]:
    merged: dict[str, str] = {}
    # Lowest precedence first, overridden by higher precedence files, then process env.
    for candidate in (
        service_root / ".env",
        service_root / "web" / ".env.local",
        service_root / "deploy" / ".env.prod",
    ):
        merged.update(parse_env_file(candidate))
    return merged


def resolve_env_value(key: str, service_root: Path | None = None, default: str = "") -> str:
    root = service_root or resolve_service_root()
    env_val = (os.environ.get(key) or "").strip()
    if env_val:
        return env_val
    file_env = _load_merged_env(root)
    return (file_env.get(key) or default).strip()


def resolve_database_url(cli_url: str | None = None, service_root: Path | None = None) -> str:
    if cli_url and cli_url.strip():
        return cli_url.strip()
    url = resolve_env_value("CARD_INTEL_DATABASE_URL", service_root=service_root)
    if not url:
        raise RuntimeError(
            "CARD_INTEL_DATABASE_URL is not configured (pass --database-url, set env var, or configure .env.prod / web/.env.local)."
        )
    return url


def resolve_master_secret(explicit: str | None = None, service_root: Path | None = None) -> str:
    if explicit and explicit.strip():
        return explicit.strip()
    root = service_root or resolve_service_root()
    val = resolve_env_value("CARD_INTEL_SETTINGS_MASTER_KEY", service_root=root)
    if val:
        return val
    sess = resolve_env_value("CARD_INTEL_SESSION_SECRET", service_root=root)
    if len(sess) >= 16:
        return sess
    pwd = resolve_env_value("CARD_INTEL_ADMIN_PASSWORD", service_root=root)
    if pwd:
        return f"card-intel-local-session-v1:{pwd}"
    return ""


def resolve_db_ops_dir(explicit: str | Path | None = None, service_root: Path | None = None) -> Path:
    root = service_root or resolve_service_root()
    if explicit:
        base = Path(explicit)
    else:
        configured = resolve_env_value("CARD_INTEL_DB_OPS_DIR", service_root=root)
        base = Path(configured) if configured else (root / ".db-ops")
    for sub in ("backups", "exports", "uploads", "pre_restore", "biz", "tmp"):
        (base / sub).mkdir(parents=True, exist_ok=True)
    return base


def normalize_domains(domains: list[str] | tuple[str, ...] | None, default_all: bool = False) -> list[str]:
    if not domains:
        return list(ALL_DOMAINS if default_all else DEFAULT_EXPORT_DOMAINS)
    cleaned: list[str] = []
    for raw in domains:
        for item in str(raw).split(","):
            name = item.strip().lower()
            if not name:
                continue
            if name not in ALL_DOMAINS:
                raise ValueError(f"Unsupported domain '{name}'. Valid domains: {', '.join(ALL_DOMAINS)}")
            if name not in cleaned:
                cleaned.append(name)
    if not cleaned:
        return list(ALL_DOMAINS if default_all else DEFAULT_EXPORT_DOMAINS)
    # Return in canonical dependency order
    return [d for d in ALL_DOMAINS if d in cleaned]
