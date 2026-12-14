from __future__ import annotations

import argparse
import json
import shutil
import signal
import sys
import threading
import time
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

from .alerts import fire_alert, resolve_alerts_by_prefix
from .config import WorkerConfig, load_worker_config
from .db_ops_runner import (
    claim_next_db_ops_job,
    enqueue_scheduled_daily_backup_if_due,
    execute_db_ops_job,
    recover_orphan_db_ops_jobs,
)
from db_ops.job_tracker import get_active_maintenance_lock
from .connectors.catalog_slabx import run_catalog_slabx_incremental
from .connectors.ebay_official import run_ebay_en_incremental
from .connectors.fx_official import run_fx_official
from .connectors.justtcg_licensed import run_justtcg_licensed
from .connectors.media_sync import run_media_oss_sync_and_warm
from .connectors.pop_direct import run_pop_ars, run_pop_cgc, run_pop_gea
from .connectors.pop_gemtracker import run_pop_gemtracker_path_a
from .connectors.psa_official import run_psa_official_quota
from .connectors.snkrdunk_daily import run_snkrdunk_daily
from .connectors.sqlite_dropin import run_sqlite_or_external_dropin
from .pipeline_ctx import RunAwaitingApproval, RunCancelledError, RunContext

LEADER_ADVISORY_LOCK_KEY = 904822
SLOT_LIMITS = {
    "network_api": 2,
    "sqlite_heavy_load": 1,
    "default": 2,
}

CONNECTOR_MAP = {
    "fx_official": run_fx_official,
    "price_snkrdunk_daily": run_snkrdunk_daily,
    "sqlite_handoff_dropin": run_sqlite_or_external_dropin,
    "external_collector_push": run_sqlite_or_external_dropin,
    "pop_cgc": run_pop_cgc,
    "pop_ars": run_pop_ars,
    "pop_gea": run_pop_gea,
    "catalog_slabx_incremental": run_catalog_slabx_incremental,
    "price_ebay_en_incremental": run_ebay_en_incremental,
    "price_justtcg_licensed": run_justtcg_licensed,
    "pop_psa_official_quota": run_psa_official_quota,
    "pop_gemtracker_path_a": run_pop_gemtracker_path_a,
    "media_oss_sync_and_warm": run_media_oss_sync_and_warm,
}


def _safe_zone(tz_name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name or "Asia/Hong_Kong")
    except Exception:
        return ZoneInfo("Asia/Hong_Kong")


def compute_next_run_at(source: dict[str, Any], now_utc: datetime) -> datetime | None:
    if not source.get("schedule_enabled"):
        return None
    stype = source.get("schedule_type")
    if stype == "daily_time":
        hhmm = str(source.get("run_time_hhmm") or "09:30")
        try:
            hh, mm = [int(x) for x in hhmm.split(":", 1)]
        except Exception:
            hh, mm = 9, 30
        tz = _safe_zone(source.get("timezone"))
        local_now = now_utc.astimezone(tz)
        candidate = local_now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if candidate <= local_now:
            candidate = candidate + timedelta(days=1)
        return candidate.astimezone(timezone.utc)
    if stype == "interval_min":
        mins = max(5, int(source.get("interval_minutes") or 60))
        base = source.get("last_run_at") or now_utc
        nxt = base + timedelta(minutes=mins)
        return nxt if nxt > now_utc else now_utc
    return None


class PipelineWorker:
    def __init__(self, cfg: WorkerConfig) -> None:
        self.cfg = cfg
        self.stop_event = threading.Event()
        self.active_lock = threading.Lock()
        self.active_slots: dict[str, int] = {}
        self.active_count = 0
        self.executor = ThreadPoolExecutor(max_workers=cfg.max_concurrency, thread_name_prefix="ci-worker")
        self.db_ops_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ci-dbops")
        self.db_ops_active = False
        self.futures: set[Future[Any]] = set()
        self._last_scheduler_tick = 0.0
        self._last_heartbeat = 0.0
        self._last_ttl_cleanup = 0.0
        self._last_maint_log = 0.0

    def _connect(self) -> psycopg.Connection:
        return psycopg.connect(self.cfg.database_url, autocommit=False)

    def register_heartbeat(self, status: str = "online") -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO admin_ops.worker_nodes (
                        worker_id, hostname, pid, version, capabilities,
                        max_concurrency, active_runs, status, last_heartbeat_at, started_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW())
                    ON CONFLICT (worker_id) DO UPDATE SET
                        hostname = EXCLUDED.hostname,
                        pid = EXCLUDED.pid,
                        version = EXCLUDED.version,
                        max_concurrency = EXCLUDED.max_concurrency,
                        active_runs = EXCLUDED.active_runs,
                        status = EXCLUDED.status,
                        last_heartbeat_at = NOW()
                    """,
                    (
                        self.cfg.worker_id,
                        self.cfg.hostname,
                        self.cfg.pid,
                        self.cfg.version,
                        list(CONNECTOR_MAP.keys()) + ["db_ops"],
                        self.cfg.max_concurrency,
                        self.active_count + (1 if self.db_ops_active else 0),
                        status,
                    ),
                )
            conn.commit()

    def recover_orphan_runs(self) -> int:
        recovered = 0
        with self._connect() as conn:
            with conn.cursor(row_factory=dict_row) as cur:
                # Mark stale worker nodes offline (> 60s without heartbeat)
                cur.execute(
                    """
                    UPDATE admin_ops.worker_nodes
                    SET status = 'offline'
                    WHERE status <> 'offline'
                      AND last_heartbeat_at < NOW() - INTERVAL '60 seconds'
                    """
                )
                # Find orphaned running tasks whose lease expired
                cur.execute(
                    """
                    SELECT run_id, source_key, current_stage, retry_count, worker_id
                    FROM admin_ops.pipeline_runs
                    WHERE status = 'running'
                      AND lease_expires_at IS NOT NULL
                      AND lease_expires_at < NOW()
                    FOR UPDATE SKIP LOCKED
                    """
                )
                orphans = cur.fetchall()
                for row in orphans:
                    rid = str(row["run_id"])
                    stage = str(row["current_stage"])
                    retries = int(row["retry_count"] or 0)
                    if stage in ("collect", "stage", "diff_gate") and retries < 3:
                        cur.execute(
                            """
                            UPDATE admin_ops.pipeline_runs
                            SET status = 'queued',
                                worker_id = NULL,
                                lease_expires_at = NULL,
                                retry_count = retry_count + 1,
                                error_message = %s
                            WHERE run_id = %s::uuid
                            """,
                            (
                                f"原 Worker ({row['worker_id']}) 心跳超时，已自动断点续跑重新入队（第 {retries + 1} 次）",
                                rid,
                            ),
                        )
                        cur.execute(
                            """
                            INSERT INTO admin_ops.pipeline_run_logs (
                                run_id, stage_name, level, event_code, message
                            )
                            VALUES (%s::uuid, %s, 'WARN', 'ORPHAN_REQUEUED', %s)
                            """,
                            (rid, stage, f"检测到租约过期（原 {row['worker_id']}），自动保留断点并重新入队"),
                        )
                    else:
                        cur.execute(
                            """
                            UPDATE admin_ops.pipeline_runs
                            SET status = 'failed',
                                worker_id = NULL,
                                lease_expires_at = NULL,
                                finished_at = NOW(),
                                error_message = %s
                            WHERE run_id = %s::uuid
                            """,
                            (
                                f"Worker ({row['worker_id']}) 失联于 {stage} 阶段且超过自动重试条件，请人工核查后断点续跑",
                                rid,
                            ),
                        )
                        fire_alert(
                            conn,
                            dedup_key=f"worker_lost:{row['source_key']}:{rid}",
                            severity="P0",
                            category="worker_lost",
                            title="Worker 失联导致写库阶段任务中断",
                            message=f"批次 {rid[:8]} ({row['source_key']}) 在 {stage} 阶段失去心跳。",
                            source_key=row["source_key"],
                            run_id=rid,
                        )
                    recovered += 1
                recovered += recover_orphan_db_ops_jobs(conn)
            conn.commit()
        return recovered

    def scan_dropin_dir(self, conn: psycopg.Connection) -> int:
        queued = 0
        watch_root = self.cfg.dropin_dir / "sqlite_handoff_dropin"
        if not watch_root.exists():
            return 0
        for ready_file in sorted(watch_root.glob("*.ready")):
            try:
                manifest = json.loads(ready_file.read_text(encoding="utf-8"))
            except Exception:
                manifest = {}
            target_rel = manifest.get("artifact_path") or ready_file.stem
            artifact_path = Path(target_rel)
            if not artifact_path.is_absolute():
                artifact_path = (watch_root / artifact_path).resolve()
            if not artifact_path.exists():
                continue

            run_id = str(uuid.uuid4())
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO admin_ops.pipeline_runs (
                        run_id, source_key, trigger_type, triggered_by,
                        status, current_stage, artifact_path, artifact_sha256, params_json
                    )
                    VALUES (%s::uuid, 'sqlite_handoff_dropin', 'watch_dir', 'dropin_watcher',
                            'queued', 'collect', %s, %s, %s::jsonb)
                    """,
                    (
                        run_id,
                        str(artifact_path),
                        manifest.get("sha256"),
                        json.dumps({"manifest": manifest, "ready_file": ready_file.name}, ensure_ascii=False),
                    ),
                )
            conn.commit()
            processed_marker = ready_file.with_suffix(".processed")
            ready_file.replace(processed_marker)
            queued += 1
        return queued

    def run_leader_scheduler_tick(self) -> None:
        now_utc = datetime.now(timezone.utc)
        with self._connect() as conn:
            with conn.cursor(row_factory=dict_row) as cur:
                cur.execute("SELECT pg_try_advisory_lock(%s) AS locked", (LEADER_ADVISORY_LOCK_KEY,))
                if not cur.fetchone()["locked"]:
                    return
                try:
                    cur.execute("SELECT * FROM admin_ops.pipeline_sources ORDER BY source_key")
                    sources = cur.fetchall()

                    for src in sources:
                        skey = src["source_key"]
                        # 1. Update next_run_at display
                        next_at = compute_next_run_at(src, now_utc)
                        cur.execute(
                            "UPDATE admin_ops.pipeline_sources SET next_run_at = %s WHERE source_key = %s",
                            (next_at, skey),
                        )

                        # 2. Scheduled enqueue for managed_worker sources
                        if (
                            src["execution_mode"] == "managed_worker"
                            and src["schedule_enabled"]
                            and src["circuit_state"] != "open_paused"
                        ):
                            slot_key: str | None = None
                            if src["schedule_type"] == "daily_time" and src["run_time_hhmm"]:
                                tz = _safe_zone(src["timezone"])
                                local_now = now_utc.astimezone(tz)
                                current_hhmm = local_now.strftime("%H:%M")
                                if current_hhmm >= str(src["run_time_hhmm"]):
                                    slot_key = f"daily:{local_now.strftime('%Y-%m-%d')}:{src['run_time_hhmm']}"
                            elif src["schedule_type"] == "interval_min" and src["interval_minutes"]:
                                mins = max(5, int(src["interval_minutes"]))
                                last_at = src["last_run_at"]
                                if last_at is None or (now_utc - last_at).total_seconds() >= mins * 60:
                                    bucket = int(now_utc.timestamp() // (mins * 60))
                                    slot_key = f"interval:{mins}:{bucket}"

                            if slot_key:
                                # Avoid enqueuing if already running/queued or slot already ran
                                cur.execute(
                                    """
                                    SELECT 1 FROM admin_ops.pipeline_runs
                                    WHERE source_key = %s
                                      AND (scheduled_slot = %s OR status IN ('queued', 'running'))
                                    LIMIT 1
                                    """,
                                    (skey, slot_key),
                                )
                                if not cur.fetchone():
                                    new_run_id = str(uuid.uuid4())
                                    cur.execute(
                                        """
                                        INSERT INTO admin_ops.pipeline_runs (
                                            run_id, source_key, trigger_type, scheduled_slot,
                                            triggered_by, status, current_stage, checkpoint_json
                                        )
                                        VALUES (%s::uuid, %s, 'scheduled', %s, 'scheduler', 'queued', 'collect', %s::jsonb)
                                        ON CONFLICT DO NOTHING
                                        """,
                                        (
                                            new_run_id,
                                            skey,
                                            slot_key,
                                            json.dumps(src["checkpoint_json"] or {}, ensure_ascii=False),
                                        ),
                                    )

                        # 3. Freshness SLA check
                        if src["schedule_enabled"] and src["last_success_at"] is not None:
                            age_hours = (now_utc - src["last_success_at"]).total_seconds() / 3600.0
                            sla_h = int(src["sla_freshness_hours"] or 24)
                            if age_hours > sla_h:
                                fire_alert(
                                    conn,
                                    dedup_key=f"sla:{skey}",
                                    severity="P1",
                                    category="sla_breach",
                                    title=f"数据源新鲜度 SLA 超期 ({skey})",
                                    message=f"{src['display_name']} 距离上次成功已 {age_hours:.1f} 小时（SLA 阈值 {sla_h} 小时）。",
                                    source_key=skey,
                                    detail={"age_hours": round(age_hours, 2), "sla_hours": sla_h},
                                )

                    # 4. Watch-dir drop-in scan
                    self.scan_dropin_dir(conn)

                    # 4b. Daily scheduled full database backup (03:00 Asia/Hong_Kong by default)
                    try:
                        bkp_job_id = enqueue_scheduled_daily_backup_if_due(
                            conn,
                            database_url=self.cfg.database_url,
                            service_root=self.cfg.service_root,
                            now_utc=now_utc,
                        )
                        if bkp_job_id:
                            print(
                                f"[card-intel-worker] enqueued scheduled daily DB backup job={bkp_job_id[:8]}",
                                flush=True,
                            )
                    except Exception as exc:
                        print(f"[card-intel-worker] daily backup schedule warn: {exc}", file=sys.stderr, flush=True)

                    # 5. Periodic TTL cleanup (once per hour)
                    if time.monotonic() - self._last_ttl_cleanup > 3600:
                        self._last_ttl_cleanup = time.monotonic()
                        cur.execute(
                            """
                            DELETE FROM admin_ops.pipeline_run_logs
                            WHERE created_at < NOW() - INTERVAL '30 days'
                            """
                        )
                        self._cleanup_failed_payload_files(days=14)

                    conn.commit()
                finally:
                    cur.execute("SELECT pg_advisory_unlock(%s)", (LEADER_ADVISORY_LOCK_KEY,))
                    conn.commit()

    def _cleanup_failed_payload_files(self, days: int = 14) -> None:
        cutoff = time.time() - days * 86400
        if not self.cfg.failed_payloads_dir.exists():
            return
        for child in self.cfg.failed_payloads_dir.iterdir():
            try:
                if child.stat().st_mtime < cutoff:
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                    else:
                        child.unlink(missing_ok=True)
            except Exception:
                pass

    def claim_next_run(self) -> tuple[dict[str, Any], dict[str, Any]] | None:
        # Graceful maintenance-lock deferral: pause ingestion writes without failing or tripping breakers
        active_lock = get_active_maintenance_lock(self.cfg.database_url)
        if active_lock:
            now_m = time.monotonic()
            if now_m - self._last_maint_log >= 60.0:
                self._last_maint_log = now_m
                print(
                    f"[card-intel-worker] maintenance lock active (reason={active_lock.get('reason')}), "
                    "gracefully deferring regular pipeline ingestion runs.",
                    flush=True,
                )
            return None

        with self.active_lock:
            if self.active_count >= self.cfg.max_concurrency:
                return None
            busy_slots = [
                slot
                for slot, cnt in self.active_slots.items()
                if cnt >= SLOT_LIMITS.get(slot, SLOT_LIMITS["default"])
            ]

        with self._connect() as conn:
            with conn.cursor(row_factory=dict_row) as cur:
                cur.execute(
                    """
                    SELECT r.*, s.concurrency_slot
                    FROM admin_ops.pipeline_runs r
                    JOIN admin_ops.pipeline_sources s ON s.source_key = r.source_key
                    WHERE r.status IN ('queued', 'approved')
                      AND (COALESCE(array_length(%s::text[], 1), 0) = 0 OR NOT (s.concurrency_slot = ANY(%s::text[])))
                    ORDER BY r.priority DESC, r.created_at ASC
                    FOR UPDATE OF r SKIP LOCKED
                    LIMIT 1
                    """,
                    (busy_slots, busy_slots),
                )
                row = cur.fetchone()
                if not row:
                    return None
                rid = str(row["run_id"])
                was_approved = row["status"] == "approved"
                cur.execute(
                    """
                    UPDATE admin_ops.pipeline_runs
                    SET status = 'running',
                        worker_id = %s,
                        started_at = COALESCE(started_at, NOW()),
                        lease_expires_at = NOW() + (%s || ' seconds')::interval
                    WHERE run_id = %s::uuid
                    RETURNING *
                    """,
                    (self.cfg.worker_id, str(self.cfg.lease_duration_sec), rid),
                )
                claimed = cur.fetchone()
                if was_approved:
                    claimed["approved_at"] = claimed.get("approved_at") or datetime.now(timezone.utc)
                cur.execute(
                    "SELECT * FROM admin_ops.pipeline_sources WHERE source_key = %s",
                    (claimed["source_key"],),
                )
                source = cur.fetchone()
            conn.commit()
            return dict(claimed), dict(source)

    def _execute_run(self, run_row: dict[str, Any], source_row: dict[str, Any]) -> None:
        slot = str(source_row.get("concurrency_slot") or "default")
        run_id = str(run_row["run_id"])
        source_key = str(run_row["source_key"])
        try:
            with self._connect() as conn:
                ctx = RunContext(conn, self.cfg, run_row, source_row)
                ctx.ensure_stages_initialized()
                handler = CONNECTOR_MAP.get(source_key)
                if not handler:
                    raise RuntimeError(f"未注册的采集连接器：{source_key}")

                ctx.log("collect", f"Worker {self.cfg.worker_id} 开始执行批次 {run_id[:8]}", event_code="RUN_STARTED")
                result = handler(ctx)
                final_status = str(result.get("status") or "succeeded")
                qa_report = result.get("qa_report")

                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_runs
                        SET status = %s,
                            progress_pct = 100,
                            qa_report_json = COALESCE(%s::jsonb, qa_report_json),
                            metrics_json = %s::jsonb,
                            checkpoint_json = %s::jsonb,
                            worker_id = NULL,
                            lease_expires_at = NULL,
                            finished_at = NOW()
                        WHERE run_id = %s::uuid
                        """,
                        (
                            final_status,
                            json.dumps(qa_report, ensure_ascii=False) if qa_report is not None else None,
                            json.dumps(ctx.metrics, ensure_ascii=False),
                            json.dumps(ctx.checkpoint, ensure_ascii=False),
                            run_id,
                        ),
                    )
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_sources
                        SET last_run_id = %s::uuid,
                            last_run_status = %s,
                            last_run_at = NOW(),
                            last_success_at = CASE WHEN %s IN ('succeeded', 'partial') THEN NOW() ELSE last_success_at END,
                            consecutive_failures = 0,
                            circuit_state = 'closed',
                            circuit_reason = NULL,
                            updated_at = NOW()
                        WHERE source_key = %s
                        """,
                        (run_id, final_status, final_status, source_key),
                    )
                conn.commit()
                resolve_alerts_by_prefix(
                    conn,
                    dedup_key=f"run_failed:{source_key}",
                    resolution_note=f"数据源 {source_key} 批次 {run_id[:8]} 已执行成功并恢复",
                    run_id=run_id,
                )

        except RunAwaitingApproval as pause:
            with self._connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_runs
                        SET status = 'awaiting_approval',
                            approval_reason = %s,
                            diff_summary_json = %s::jsonb,
                            worker_id = NULL,
                            lease_expires_at = NULL
                        WHERE run_id = %s::uuid
                        """,
                        (pause.reason, json.dumps(pause.diff_summary, ensure_ascii=False), run_id),
                    )
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_sources
                        SET last_run_id = %s::uuid,
                            last_run_status = 'awaiting_approval',
                            last_run_at = NOW(),
                            updated_at = NOW()
                        WHERE source_key = %s
                        """,
                        (run_id, source_key),
                    )
                conn.commit()

        except RunCancelledError as cancel:
            with self._connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_runs
                        SET status = 'cancelled',
                            error_message = %s,
                            worker_id = NULL,
                            lease_expires_at = NULL,
                            finished_at = NOW()
                        WHERE run_id = %s::uuid
                        """,
                        (str(cancel), run_id),
                    )
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_sources
                        SET last_run_id = %s::uuid,
                            last_run_status = 'cancelled',
                            last_run_at = NOW(),
                            updated_at = NOW()
                        WHERE source_key = %s
                        """,
                        (run_id, source_key),
                    )
                conn.commit()

        except Exception as exc:
            err_msg = str(exc)
            with self._connect() as conn:
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_runs
                        SET status = 'failed',
                            error_message = %s,
                            worker_id = NULL,
                            lease_expires_at = NULL,
                            finished_at = NOW()
                        WHERE run_id = %s::uuid
                        """,
                        (err_msg[:2000], run_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO admin_ops.pipeline_run_logs (
                            run_id, stage_name, level, event_code, message
                        )
                        VALUES (%s::uuid, (SELECT current_stage FROM admin_ops.pipeline_runs WHERE run_id = %s::uuid), 'ERROR', 'RUN_FAILED', %s)
                        """,
                        (run_id, run_id, err_msg[:2000]),
                    )
                    cur.execute(
                        """
                        UPDATE admin_ops.pipeline_sources
                        SET last_run_id = %s::uuid,
                            last_run_status = 'failed',
                            last_run_at = NOW(),
                            consecutive_failures = consecutive_failures + 1,
                            updated_at = NOW()
                        WHERE source_key = %s
                        RETURNING consecutive_failures, breaker_config_json, circuit_state
                        """,
                        (run_id, source_key),
                    )
                    s_state = cur.fetchone()
                    max_fail = int(((s_state or {}).get("breaker_config_json") or {}).get("max_consecutive_failures", 3))
                    if s_state and int(s_state["consecutive_failures"]) >= max_fail and s_state["circuit_state"] != "open_paused":
                        cur.execute(
                            """
                            UPDATE admin_ops.pipeline_sources
                            SET circuit_state = 'open_paused',
                                circuit_opened_at = NOW(),
                                circuit_reason = %s
                            WHERE source_key = %s
                            """,
                            (f"连续失败 {s_state['consecutive_failures']} 次自动熔断：{err_msg[:240]}", source_key),
                        )
                conn.commit()
                fire_alert(
                    conn,
                    dedup_key=f"run_failed:{source_key}",
                    severity="P1",
                    category="run_failed",
                    title=f"数据源运行失败 ({source_key})",
                    message=err_msg[:600],
                    source_key=source_key,
                    run_id=run_id,
                )
        finally:
            with self.active_lock:
                self.active_count = max(0, self.active_count - 1)
                self.active_slots[slot] = max(0, self.active_slots.get(slot, 1) - 1)

    def _run_db_ops_job_wrapper(self, job_row: dict[str, Any]) -> None:
        try:
            execute_db_ops_job(
                database_url=self.cfg.database_url,
                service_root=self.cfg.service_root,
                job_row=job_row,
                worker_id=self.cfg.worker_id,
            )
        finally:
            with self.active_lock:
                self.db_ops_active = False

    def dispatch_db_ops(self) -> int:
        with self.active_lock:
            if self.db_ops_active:
                return 0
        with self._connect() as conn:
            claimed = claim_next_db_ops_job(conn, self.cfg.worker_id)
            conn.commit()
        if not claimed:
            return 0
        with self.active_lock:
            self.db_ops_active = True
        fut = self.db_ops_executor.submit(self._run_db_ops_job_wrapper, claimed)
        self.futures.add(fut)
        fut.add_done_callback(lambda f: self.futures.discard(f))
        return 1

    def dispatch_available(self) -> int:
        dispatched = self.dispatch_db_ops()
        while not self.stop_event.is_set():
            claimed = self.claim_next_run()
            if not claimed:
                break
            run_row, source_row = claimed
            slot = str(source_row.get("concurrency_slot") or "default")
            with self.active_lock:
                self.active_count += 1
                self.active_slots[slot] = self.active_slots.get(slot, 0) + 1
            fut = self.executor.submit(self._execute_run, run_row, source_row)
            self.futures.add(fut)
            fut.add_done_callback(lambda f: self.futures.discard(f))
            dispatched += 1
        return dispatched

    def run_once(self) -> None:
        self.register_heartbeat("online")
        recovered = self.recover_orphan_runs()
        self.run_leader_scheduler_tick()
        dispatched = self.dispatch_available()
        for fut in list(self.futures):
            fut.result()
        self.register_heartbeat("offline")
        print(
            f"[card-intel-worker] once complete: worker_id={self.cfg.worker_id}, "
            f"recovered_orphans={recovered}, dispatched={dispatched}",
            flush=True,
        )

    def run_forever(self) -> None:
        print(
            f"[card-intel-worker] starting daemon worker_id={self.cfg.worker_id} "
            f"(max_concurrency={self.cfg.max_concurrency})",
            flush=True,
        )
        self.register_heartbeat("online")
        try:
            while not self.stop_event.is_set():
                now_m = time.monotonic()
                if now_m - self._last_heartbeat >= self.cfg.heartbeat_interval_sec:
                    self._last_heartbeat = now_m
                    try:
                        self.register_heartbeat("online")
                        self.recover_orphan_runs()
                    except Exception as exc:
                        print(f"[card-intel-worker] heartbeat/orphan warn: {exc}", file=sys.stderr, flush=True)

                if now_m - self._last_scheduler_tick >= self.cfg.scheduler_interval_sec:
                    self._last_scheduler_tick = now_m
                    try:
                        self.run_leader_scheduler_tick()
                    except Exception as exc:
                        print(f"[card-intel-worker] scheduler warn: {exc}", file=sys.stderr, flush=True)

                try:
                    self.dispatch_available()
                except Exception as exc:
                    print(f"[card-intel-worker] dispatch warn: {exc}", file=sys.stderr, flush=True)

                self.stop_event.wait(self.cfg.poll_interval_sec)
        finally:
            print(f"[card-intel-worker] draining active runs ({self.active_count})...", flush=True)
            try:
                self.register_heartbeat("draining")
            except Exception:
                pass
            self.executor.shutdown(wait=True)
            self.db_ops_executor.shutdown(wait=True)
            try:
                self.register_heartbeat("offline")
            except Exception:
                pass
            print("[card-intel-worker] shutdown cleanly.", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="ARTFCT Card-Intel Pipeline Orchestration Worker")
    parser.add_argument("--once", action="store_true", help="Run one scheduler + queue drain cycle and exit")
    args = parser.parse_args()

    cfg = load_worker_config()
    worker = PipelineWorker(cfg)

    def _handle_signal(signum: int, _frame: Any) -> None:
        print(f"[card-intel-worker] received signal {signum}, stopping...", flush=True)
        worker.stop_event.set()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    if args.once:
        worker.run_once()
    else:
        worker.run_forever()


if __name__ == "__main__":
    main()
