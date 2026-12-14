"""Storage backend contract & backup policy configuration resolver (DB encrypted settings + env fallback)."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Protocol

import psycopg
from psycopg.rows import dict_row

from ..constants import resolve_env_value, resolve_master_secret, resolve_service_root
from ..crypto import decrypt_setting_value


@dataclass(frozen=True)
class RemoteObjectInfo:
    key: str
    size_bytes: int
    etag: str
    last_modified: str


@dataclass(frozen=True)
class BackupPolicyConfig:
    schedule_enabled: bool
    schedule_time: str  # HH:MM in Asia/Hong_Kong
    local_retention_days: int
    remote_retention_days: int
    remote_driver: str  # none | aliyun_oss | s3_compatible
    remote_endpoint: str
    remote_region: str
    remote_bucket: str
    remote_prefix: str
    remote_path_style: str  # auto | true | false
    remote_access_key_id: str
    remote_access_key_secret: str
    backup_passphrase: str

    @property
    def remote_configured(self) -> bool:
        return (
            self.remote_driver in ("aliyun_oss", "s3_compatible")
            and bool(self.remote_endpoint)
            and bool(self.remote_bucket)
            and bool(self.remote_access_key_id)
            and bool(self.remote_access_key_secret)
        )


class RemoteStorageBackend(Protocol):
    driver: str
    bucket: str

    def test_connection(self) -> dict[str, Any]: ...

    def put_bytes(self, remote_key: str, data: bytes, content_type: str = "application/octet-stream") -> dict[str, Any]: ...

    def upload_file(
        self,
        local_path: Path,
        remote_key: str,
        content_type: str = "application/octet-stream",
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> dict[str, Any]: ...

    def get_bytes(self, remote_key: str) -> bytes: ...

    def download_file(
        self,
        remote_key: str,
        local_path: Path,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> dict[str, Any]: ...

    def list_objects(self, prefix: str = "") -> list[RemoteObjectInfo]: ...

    def delete_object(self, remote_key: str) -> bool: ...


_DB_BACKUP_ENV_MAP: dict[str, str] = {
    "BACKUP_SCHEDULE_ENABLED": "CARD_INTEL_BACKUP_SCHEDULE_ENABLED",
    "BACKUP_SCHEDULE_TIME": "CARD_INTEL_BACKUP_SCHEDULE_TIME",
    "BACKUP_LOCAL_RETENTION_DAYS": "CARD_INTEL_BACKUP_LOCAL_RETENTION_DAYS",
    "BACKUP_REMOTE_RETENTION_DAYS": "CARD_INTEL_BACKUP_REMOTE_RETENTION_DAYS",
    "BACKUP_REMOTE_DRIVER": "CARD_INTEL_BACKUP_REMOTE_DRIVER",
    "BACKUP_REMOTE_ENDPOINT": "CARD_INTEL_BACKUP_REMOTE_ENDPOINT",
    "BACKUP_REMOTE_REGION": "CARD_INTEL_BACKUP_REMOTE_REGION",
    "BACKUP_REMOTE_BUCKET": "CARD_INTEL_BACKUP_REMOTE_BUCKET",
    "BACKUP_REMOTE_PREFIX": "CARD_INTEL_BACKUP_REMOTE_PREFIX",
    "BACKUP_REMOTE_PATH_STYLE": "CARD_INTEL_BACKUP_REMOTE_PATH_STYLE",
    "BACKUP_REMOTE_ACCESS_KEY_ID": "CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID",
    "BACKUP_REMOTE_ACCESS_KEY_SECRET": "CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET",
    "BACKUP_ENCRYPTION_PASSPHRASE": "CARD_INTEL_BACKUP_PASSPHRASE",
}


def _load_db_backup_settings(
    database_url: str | None,
    master_secret: str,
) -> dict[str, str]:
    if not database_url:
        return {}
    out: dict[str, str] = {}
    try:
        with psycopg.connect(database_url, connect_timeout=8) as conn:
            with conn.cursor(row_factory=dict_row) as cur:
                cur.execute("SELECT to_regclass('admin_ops.integration_settings') AS tbl")
                if not (cur.fetchone() or {}).get("tbl"):
                    return {}
                cur.execute(
                    """
                    SELECT setting_key, is_secret, value_plain, value_encrypted
                    FROM admin_ops.integration_settings
                    WHERE category = 'db_backup'
                    """
                )
                for row in cur.fetchall():
                    key = str(row["setting_key"])
                    if row["is_secret"]:
                        if row["value_encrypted"] and master_secret:
                            try:
                                val = decrypt_setting_value(str(row["value_encrypted"]), master_secret).strip()
                                if val:
                                    out[key] = val
                            except Exception:
                                pass
                    else:
                        val = str(row["value_plain"] or "").strip()
                        if val:
                            out[key] = val
    except Exception:
        return {}
    return out


def _as_int(raw: str, default: int, min_val: int = 1, max_val: int = 3650) -> int:
    try:
        v = int(str(raw).strip())
        return max(min_val, min(max_val, v))
    except Exception:
        return default


def load_backup_policy_config(
    database_url: str | None = None,
    service_root: Path | None = None,
    master_secret: str | None = None,
    overrides: dict[str, Any] | None = None,
) -> BackupPolicyConfig:
    """Resolve backup policy & remote bucket settings: overrides > DB (encrypted) > env/.env."""
    root = service_root or resolve_service_root()
    eff_master = resolve_master_secret(master_secret, service_root=root)
    db_vals = _load_db_backup_settings(database_url, eff_master)
    ov = overrides or {}

    def _get(setting_key: str, default: str = "") -> str:
        if setting_key in ov and ov[setting_key] is not None and str(ov[setting_key]).strip() != "":
            return str(ov[setting_key]).strip()
        if setting_key in db_vals and db_vals[setting_key] != "":
            return db_vals[setting_key]
        env_key = _DB_BACKUP_ENV_MAP.get(setting_key, setting_key)
        return resolve_env_value(env_key, service_root=root, default=default)

    enabled_raw = _get("BACKUP_SCHEDULE_ENABLED", "true").lower()
    schedule_enabled = enabled_raw in ("1", "true", "yes", "on")
    driver = _get("BACKUP_REMOTE_DRIVER", "none").lower()
    if driver not in ("none", "aliyun_oss", "s3_compatible"):
        driver = "none"

    prefix = _get("BACKUP_REMOTE_PREFIX", "card-intel-db-backups").strip("/")

    return BackupPolicyConfig(
        schedule_enabled=schedule_enabled,
        schedule_time=_get("BACKUP_SCHEDULE_TIME", "03:00"),
        local_retention_days=_as_int(_get("BACKUP_LOCAL_RETENTION_DAYS", "7"), 7),
        remote_retention_days=_as_int(_get("BACKUP_REMOTE_RETENTION_DAYS", "30"), 30),
        remote_driver=driver,
        remote_endpoint=_get("BACKUP_REMOTE_ENDPOINT", "").rstrip("/"),
        remote_region=_get("BACKUP_REMOTE_REGION", "auto"),
        remote_bucket=_get("BACKUP_REMOTE_BUCKET", ""),
        remote_prefix=prefix,
        remote_path_style=_get("BACKUP_REMOTE_PATH_STYLE", "auto").lower(),
        remote_access_key_id=_get("BACKUP_REMOTE_ACCESS_KEY_ID", ""),
        remote_access_key_secret=_get("BACKUP_REMOTE_ACCESS_KEY_SECRET", ""),
        backup_passphrase=_get("BACKUP_ENCRYPTION_PASSPHRASE", ""),
    )
