"""DB-backed job progress tracker, real-time sanitized log stream, and maintenance lock manager."""
from __future__ import annotations

import json
import sys
import uuid
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .constants import DEFAULT_LOCK_TTL_SEC, MAINTENANCE_LOCK_KEY
from .crypto import sanitize_log_text


class JobCancelledError(RuntimeError):
    """Raised when an operator requests cancellation of a running DB Ops job."""


class JobTracker:
    """Tracks job lifecycle & appends real-time sanitized logs into admin_ops.db_ops_jobs/logs."""

    def __init__(
        self,
        database_url: str | None = None,
        job_id: str | None = None,
        echo_stdout: bool = True,
    ) -> None:
        self.database_url = database_url
        self.job_id = job_id
        self.echo_stdout = echo_stdout
        self._seq = 0
        self._db_enabled = bool(database_url and job_id)
        if self._db_enabled:
            self._init_seq()

    def _init_seq(self) -> None:
        if not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=5) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT COALESCE(MAX(seq), 0) FROM admin_ops.db_ops_job_logs WHERE job_id = %s",
                        (self.job_id,),
                    )
                    row = cur.fetchone()
                    self._seq = int(row[0]) if row else 0
        except Exception:
            self._db_enabled = False

    @classmethod
    def create_and_start(
        cls,
        database_url: str,
        job_type: str,
        trigger_source: str = "cli",
        params: dict[str, Any] | None = None,
        created_by: str = "cli",
        echo_stdout: bool = True,
    ) -> "JobTracker":
        job_id = str(uuid.uuid4())
        safe_params = json.loads(sanitize_log_text(json.dumps(params or {}, ensure_ascii=False)))
        try:
            with psycopg.connect(database_url, autocommit=True, connect_timeout=8) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO admin_ops.db_ops_jobs (
                            job_id, job_type, status, trigger_source, params_json,
                            progress_pct, current_stage, created_by, started_at, heartbeat_at
                        )
                        VALUES (%s, %s, 'running', %s, %s::jsonb, 1, 'initializing', %s, NOW(), NOW())
                        """,
                        (job_id, job_type, trigger_source, json.dumps(safe_params, ensure_ascii=False), created_by),
                    )
            return cls(database_url=database_url, job_id=job_id, echo_stdout=echo_stdout)
        except Exception:
            # Target DB might be empty (e.g. cold-boot empty_full before Migration 0010 exists)
            return cls(database_url=None, job_id=job_id, echo_stdout=echo_stdout)

    def log(
        self,
        message: str,
        level: str = "INFO",
        stage: str = "general",
        meta: dict[str, Any] | None = None,
    ) -> None:
        safe_msg = sanitize_log_text(message)
        lvl = level.upper()
        if lvl not in ("INFO", "WARN", "ERROR"):
            lvl = "INFO"
        safe_meta_str = sanitize_log_text(json.dumps(meta or {}, ensure_ascii=False))
        self._seq += 1

        if self.echo_stdout:
            ts = datetime.now(timezone.utc).strftime("%H:%M:%S")
            print(f"[{ts}] [{lvl}] [{stage}] {safe_msg}", file=sys.stderr, flush=True)

        if not self._db_enabled or not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=5) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO admin_ops.db_ops_job_logs (job_id, seq, level, stage, message, meta_json)
                        VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                        ON CONFLICT (job_id, seq) DO NOTHING
                        """,
                        (self.job_id, self._seq, lvl, stage, safe_msg, safe_meta_str),
                    )
        except Exception:
            pass

    def update_stage(
        self,
        stage: str,
        progress_pct: int,
        details: dict[str, Any] | None = None,
    ) -> None:
        pct = max(0, min(100, int(progress_pct)))
        if not self._db_enabled or not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=5) as conn:
                with conn.cursor() as cur:
                    if details is not None:
                        safe_details = sanitize_log_text(json.dumps(details, ensure_ascii=False))
                        cur.execute(
                            """
                            UPDATE admin_ops.db_ops_jobs
                            SET current_stage = %s,
                                progress_pct = %s,
                                stage_details_json = stage_details_json || %s::jsonb,
                                heartbeat_at = NOW()
                            WHERE job_id = %s
                            """,
                            (stage, pct, safe_details, self.job_id),
                        )
                    else:
                        cur.execute(
                            """
                            UPDATE admin_ops.db_ops_jobs
                            SET current_stage = %s,
                                progress_pct = %s,
                                heartbeat_at = NOW()
                            WHERE job_id = %s
                            """,
                            (stage, pct, self.job_id),
                        )
        except Exception:
            pass

    def check_cancelled(self) -> None:
        if not self._db_enabled or not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=5) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT cancel_requested FROM admin_ops.db_ops_jobs WHERE job_id = %s",
                        (self.job_id,),
                    )
                    row = cur.fetchone()
                    if row and bool(row[0]):
                        raise JobCancelledError("Job cancelled by operator")
        except JobCancelledError:
            raise
        except Exception:
            pass

    def complete(
        self,
        artifact_path: str | None = None,
        download_filename: str | None = None,
        artifact_size_bytes: int | None = None,
        artifact_sha256: str | None = None,
        remote_key: str | None = None,
        pre_restore_backup_id: str | None = None,
        qa_report: dict[str, Any] | None = None,
        diff_summary: dict[str, Any] | None = None,
    ) -> None:
        if not self._db_enabled or not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=8) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.db_ops_jobs
                        SET status = 'succeeded',
                            progress_pct = 100,
                            current_stage = 'completed',
                            artifact_path = COALESCE(%s, artifact_path),
                            download_filename = COALESCE(%s, download_filename),
                            artifact_size_bytes = COALESCE(%s, artifact_size_bytes),
                            artifact_sha256 = COALESCE(%s, artifact_sha256),
                            remote_key = COALESCE(%s, remote_key),
                            pre_restore_backup_id = COALESCE(%s, pre_restore_backup_id),
                            qa_report_json = COALESCE(%s::jsonb, qa_report_json),
                            diff_summary_json = COALESCE(%s::jsonb, diff_summary_json),
                            finished_at = NOW(),
                            heartbeat_at = NOW()
                        WHERE job_id = %s
                        """,
                        (
                            artifact_path,
                            download_filename,
                            artifact_size_bytes,
                            artifact_sha256,
                            remote_key,
                            pre_restore_backup_id,
                            json.dumps(qa_report, ensure_ascii=False) if qa_report is not None else None,
                            json.dumps(diff_summary, ensure_ascii=False) if diff_summary is not None else None,
                            self.job_id,
                        ),
                    )
        except Exception:
            pass

    def fail(
        self,
        error_message: str,
        cancelled: bool = False,
        pre_restore_backup_id: str | None = None,
        qa_report: dict[str, Any] | None = None,
    ) -> None:
        safe_err = sanitize_log_text(error_message)
        self.log(safe_err, level="WARN" if cancelled else "ERROR", stage="failed")
        if not self._db_enabled or not self.database_url or not self.job_id:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=8) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.db_ops_jobs
                        SET status = %s,
                            current_stage = %s,
                            error_message = %s,
                            pre_restore_backup_id = COALESCE(%s, pre_restore_backup_id),
                            qa_report_json = COALESCE(%s::jsonb, qa_report_json),
                            finished_at = NOW(),
                            heartbeat_at = NOW()
                        WHERE job_id = %s
                        """,
                        (
                            "cancelled" if cancelled else "failed",
                            "cancelled" if cancelled else "failed",
                            safe_err,
                            pre_restore_backup_id,
                            json.dumps(qa_report, ensure_ascii=False) if qa_report is not None else None,
                            self.job_id,
                        ),
                    )
        except Exception:
            pass


class MaintenanceLock:
    """Context manager acquiring admin_ops.maintenance_locks if the table exists."""

    def __init__(
        self,
        database_url: str,
        reason: str,
        holder_job_id: str | None = None,
        holder_actor: str = "system",
        lock_key: str = MAINTENANCE_LOCK_KEY,
        ttl_sec: int = DEFAULT_LOCK_TTL_SEC,
        tracker: JobTracker | None = None,
    ) -> None:
        self.database_url = database_url
        self.reason = reason
        self.holder_job_id = holder_job_id
        self.holder_actor = holder_actor
        self.lock_key = lock_key
        self.ttl_sec = max(60, int(ttl_sec))
        self.tracker = tracker
        self.acquired = False

    def __enter__(self) -> "MaintenanceLock":
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=8) as conn:
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute("SELECT to_regclass('admin_ops.maintenance_locks') AS tbl")
                    if not (cur.fetchone() or {}).get("tbl"):
                        return self
                    cur.execute(
                        """
                        SELECT lock_key, holder_job_id, holder_actor, reason, expires_at
                        FROM admin_ops.maintenance_locks
                        WHERE lock_key = %s
                          AND released_at IS NULL
                          AND expires_at > NOW()
                        """,
                        (self.lock_key,),
                    )
                    existing = cur.fetchone()
                    if existing and str(existing.get("holder_job_id") or "") != str(self.holder_job_id or ""):
                        raise RuntimeError(
                            f"Maintenance lock '{self.lock_key}' is currently held by {existing['holder_actor']} "
                            f"(reason: {existing['reason']}, expires_at: {existing['expires_at']})"
                        )
                    # Only attach holder_job_id if it actually exists in admin_ops.db_ops_jobs
                    fk_job_id = None
                    if self.holder_job_id:
                        cur.execute(
                            "SELECT 1 FROM admin_ops.db_ops_jobs WHERE job_id = %s",
                            (self.holder_job_id,),
                        )
                        if cur.fetchone():
                            fk_job_id = self.holder_job_id
                    cur.execute(
                        """
                        INSERT INTO admin_ops.maintenance_locks (
                            lock_key, holder_job_id, holder_actor, reason, acquired_at, expires_at, released_at
                        )
                        VALUES (%s, %s, %s, %s, NOW(), NOW() + (%s || ' seconds')::interval, NULL)
                        ON CONFLICT (lock_key) DO UPDATE SET
                            holder_job_id = EXCLUDED.holder_job_id,
                            holder_actor = EXCLUDED.holder_actor,
                            reason = EXCLUDED.reason,
                            acquired_at = NOW(),
                            expires_at = EXCLUDED.expires_at,
                            released_at = NULL
                        """,
                        (self.lock_key, fk_job_id, self.holder_actor, self.reason, str(self.ttl_sec)),
                    )
                    self.acquired = True
                    if self.tracker:
                        self.tracker.log(
                            f"Acquired maintenance lock '{self.lock_key}' (TTL={self.ttl_sec}s)",
                            stage="maintenance_lock",
                        )
        except RuntimeError:
            raise
        except Exception:
            # Empty target DB or lock table not yet created — proceed safely
            self.acquired = False
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        if not self.acquired:
            return
        try:
            with psycopg.connect(self.database_url, autocommit=True, connect_timeout=8) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.maintenance_locks
                        SET released_at = NOW()
                        WHERE lock_key = %s
                          AND released_at IS NULL
                        """,
                        (self.lock_key,),
                    )
            if self.tracker:
                self.tracker.log(
                    f"Released maintenance lock '{self.lock_key}'",
                    stage="maintenance_lock",
                )
        except Exception:
            pass


def get_active_maintenance_lock(database_url: str, lock_key: str = MAINTENANCE_LOCK_KEY) -> dict[str, Any] | None:
    try:
        with psycopg.connect(database_url, connect_timeout=5) as conn:
            with conn.cursor(row_factory=dict_row) as cur:
                cur.execute("SELECT to_regclass('admin_ops.maintenance_locks') AS tbl")
                if not (cur.fetchone() or {}).get("tbl"):
                    return None
                cur.execute(
                    """
                    SELECT lock_key, holder_job_id::text AS holder_job_id, holder_actor, reason,
                           acquired_at, expires_at
                    FROM admin_ops.maintenance_locks
                    WHERE lock_key = %s
                      AND released_at IS NULL
                      AND expires_at > NOW()
                    """,
                    (lock_key,),
                )
                row = cur.fetchone()
                return dict(row) if row else None
    except Exception:
        return None
