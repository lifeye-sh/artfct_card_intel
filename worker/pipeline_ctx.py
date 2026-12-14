from __future__ import annotations

import json
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import psycopg
from psycopg.rows import dict_row

from .config import WorkerConfig

STAGES_ORDER = ("collect", "stage", "diff_gate", "load", "post_hook", "qa")


class RunCancelledError(Exception):
    """Raised when an operator cancels a running pipeline batch."""


class RunAwaitingApproval(Exception):
    """Raised when diff_gate pauses a batch for human approval."""

    def __init__(self, reason: str, diff_summary: dict[str, Any] | None = None):
        super().__init__(reason)
        self.reason = reason
        self.diff_summary = diff_summary or {}


class RunContext:
    def __init__(
        self,
        conn: psycopg.Connection,
        cfg: WorkerConfig,
        run_row: dict[str, Any],
        source_row: dict[str, Any],
    ) -> None:
        self.conn = conn
        self.cfg = cfg
        self.run_id = str(run_row["run_id"])
        self.source_key = str(run_row["source_key"])
        self.run = run_row
        self.source = source_row
        self.metrics: dict[str, Any] = dict(run_row.get("metrics_json") or {})
        self.checkpoint: dict[str, Any] = dict(run_row.get("checkpoint_json") or {})
        self._last_lease_renew = time.monotonic()

    def ensure_stages_initialized(self) -> None:
        with self.conn.cursor() as cur:
            for stage in STAGES_ORDER:
                cur.execute(
                    """
                    INSERT INTO admin_ops.pipeline_run_stages (run_id, stage_name, status)
                    VALUES (%s::uuid, %s, 'pending')
                    ON CONFLICT (run_id, stage_name) DO NOTHING
                    """,
                    (self.run_id, stage),
                )
        self.conn.commit()

    def log(
        self,
        stage_name: str,
        message: str,
        *,
        level: str = "INFO",
        event_code: str = "LOG",
        context: dict[str, Any] | None = None,
    ) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO admin_ops.pipeline_run_logs (
                    run_id, stage_name, level, event_code, message, context_json
                )
                VALUES (%s::uuid, %s, %s, %s, %s, %s::jsonb)
                """,
                (
                    self.run_id,
                    stage_name,
                    level,
                    event_code,
                    message,
                    json.dumps(context, ensure_ascii=False) if context is not None else None,
                ),
            )
        self.conn.commit()

    def renew_lease_and_check_cancel(self, progress_pct: int | None = None) -> None:
        now_m = time.monotonic()
        if progress_pct is None and (now_m - self._last_lease_renew) < 8.0:
            return
        self._last_lease_renew = now_m
        with self.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                UPDATE admin_ops.pipeline_runs
                SET lease_expires_at = NOW() + (%s || ' seconds')::interval,
                    progress_pct = COALESCE(%s, progress_pct),
                    metrics_json = %s::jsonb,
                    checkpoint_json = %s::jsonb
                WHERE run_id = %s::uuid
                RETURNING cancel_requested
                """,
                (
                    str(self.cfg.lease_duration_sec),
                    progress_pct,
                    json.dumps(self.metrics, ensure_ascii=False),
                    json.dumps(self.checkpoint, ensure_ascii=False),
                    self.run_id,
                ),
            )
            row = cur.fetchone()
        self.conn.commit()
        if row and row["cancel_requested"]:
            raise RunCancelledError("管理员请求取消任务")

    def save_checkpoint(self, checkpoint: dict[str, Any], *, persist_to_source: bool = True) -> None:
        self.checkpoint.update(checkpoint)
        with self.conn.cursor() as cur:
            cur.execute(
                """
                UPDATE admin_ops.pipeline_runs
                SET checkpoint_json = %s::jsonb,
                    metrics_json = %s::jsonb
                WHERE run_id = %s::uuid
                """,
                (
                    json.dumps(self.checkpoint, ensure_ascii=False),
                    json.dumps(self.metrics, ensure_ascii=False),
                    self.run_id,
                ),
            )
            if persist_to_source:
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_sources
                    SET checkpoint_json = %s::jsonb,
                        updated_at = NOW()
                    WHERE source_key = %s
                    """,
                    (json.dumps(self.checkpoint, ensure_ascii=False), self.source_key),
                )
        self.conn.commit()

    def record_data_item(
        self,
        *,
        target_schema: str,
        target_table: str,
        record_pk: str,
        item_type: str,
        canonical_id: str | None = None,
        before_json: dict[str, Any] | None = None,
        after_json: dict[str, Any] | None = None,
        reason: str | None = None,
        resolution_status: str = "pending",
        raw_payload_ref: str | None = None,
    ) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO admin_ops.pipeline_data_items (
                    run_id, target_schema, target_table, record_pk, canonical_id,
                    item_type, before_json, after_json, reason, resolution_status, raw_payload_ref
                )
                VALUES (%s::uuid, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s)
                """,
                (
                    self.run_id,
                    target_schema,
                    target_table,
                    record_pk,
                    canonical_id,
                    item_type,
                    json.dumps(before_json, ensure_ascii=False) if before_json is not None else None,
                    json.dumps(after_json, ensure_ascii=False) if after_json is not None else None,
                    reason,
                    resolution_status,
                    raw_payload_ref,
                ),
            )
        self.conn.commit()

    def save_failed_payload(self, filename: str, content: str | bytes) -> str:
        run_dir = self.cfg.failed_payloads_dir / self.run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in filename)
        target = run_dir / safe
        if isinstance(content, bytes):
            target.write_bytes(content)
        else:
            target.write_text(content, encoding="utf-8")
        return str(target.relative_to(self.cfg.service_root))

    def mark_stage_skipped(self, stage_name: str, note: str = "") -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO admin_ops.pipeline_run_stages (
                    run_id, stage_name, status, summary_json, started_at, finished_at, duration_ms
                )
                VALUES (%s::uuid, %s, 'skipped', %s::jsonb, NOW(), NOW(), 0)
                ON CONFLICT (run_id, stage_name) DO UPDATE SET
                    status = 'skipped',
                    summary_json = EXCLUDED.summary_json,
                    finished_at = NOW(),
                    duration_ms = 0
                """,
                (self.run_id, stage_name, json.dumps({"note": note}, ensure_ascii=False)),
            )
        self.conn.commit()

    @contextmanager
    def stage(self, stage_name: str, *, progress_start: int, progress_end: int) -> Iterator[dict[str, Any]]:
        self.renew_lease_and_check_cancel(progress_pct=progress_start)
        started = time.monotonic()
        with self.conn.cursor() as cur:
            cur.execute(
                """
                UPDATE admin_ops.pipeline_runs
                SET current_stage = %s,
                    progress_pct = %s,
                    lease_expires_at = NOW() + (%s || ' seconds')::interval
                WHERE run_id = %s::uuid
                """,
                (stage_name, progress_start, str(self.cfg.lease_duration_sec), self.run_id),
            )
            cur.execute(
                """
                INSERT INTO admin_ops.pipeline_run_stages (
                    run_id, stage_name, status, started_at
                )
                VALUES (%s::uuid, %s, 'running', NOW())
                ON CONFLICT (run_id, stage_name) DO UPDATE SET
                    status = 'running',
                    started_at = NOW(),
                    finished_at = NULL
                """,
                (self.run_id, stage_name),
            )
        self.conn.commit()

        stats: dict[str, Any] = {
            "records_in": 0,
            "records_out": 0,
            "records_error": 0,
            "summary": {},
            "status": "succeeded",
        }
        try:
            yield stats
            duration_ms = int((time.monotonic() - started) * 1000)
            with self.conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_run_stages
                    SET status = %s,
                        records_in = %s,
                        records_out = %s,
                        records_error = %s,
                        duration_ms = %s,
                        summary_json = %s::jsonb,
                        finished_at = NOW()
                    WHERE run_id = %s::uuid AND stage_name = %s
                    """,
                    (
                        stats.get("status", "succeeded"),
                        int(stats.get("records_in", 0)),
                        int(stats.get("records_out", 0)),
                        int(stats.get("records_error", 0)),
                        duration_ms,
                        json.dumps(stats.get("summary", {}), ensure_ascii=False),
                        self.run_id,
                        stage_name,
                    ),
                )
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_runs
                    SET progress_pct = %s,
                        metrics_json = %s::jsonb
                    WHERE run_id = %s::uuid
                    """,
                    (progress_end, json.dumps(self.metrics, ensure_ascii=False), self.run_id),
                )
            self.conn.commit()
        except RunAwaitingApproval as pause:
            duration_ms = int((time.monotonic() - started) * 1000)
            with self.conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_run_stages
                    SET status = 'awaiting_approval',
                        records_in = %s,
                        records_out = %s,
                        records_error = %s,
                        duration_ms = %s,
                        summary_json = %s::jsonb,
                        finished_at = NOW()
                    WHERE run_id = %s::uuid AND stage_name = %s
                    """,
                    (
                        int(stats.get("records_in", 0)),
                        int(stats.get("records_out", 0)),
                        int(stats.get("records_error", 0)),
                        duration_ms,
                        json.dumps(
                            {**(stats.get("summary", {})), "approval_reason": pause.reason},
                            ensure_ascii=False,
                        ),
                        self.run_id,
                        stage_name,
                    ),
                )
            self.conn.commit()
            raise
        except Exception as exc:
            self.conn.rollback()
            duration_ms = int((time.monotonic() - started) * 1000)
            with self.conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_run_stages
                    SET status = 'failed',
                        records_in = %s,
                        records_out = %s,
                        records_error = %s,
                        duration_ms = %s,
                        summary_json = %s::jsonb,
                        finished_at = NOW()
                    WHERE run_id = %s::uuid AND stage_name = %s
                    """,
                    (
                        int(stats.get("records_in", 0)),
                        int(stats.get("records_out", 0)),
                        int(stats.get("records_error", 0)) + 1,
                        duration_ms,
                        json.dumps({"error": str(exc)}, ensure_ascii=False),
                        self.run_id,
                        stage_name,
                    ),
                )
            self.conn.commit()
            raise

    def stage_dir(self) -> Path:
        p = self.cfg.staging_dir / self.run_id
        p.mkdir(parents=True, exist_ok=True)
        return p


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()
