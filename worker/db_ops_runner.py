"""Standalone Worker executor & daily scheduler for ARTFCT Card-Intel Pure-DB Ops (`admin_ops.db_ops_jobs`)."""
from __future__ import annotations

import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

from db_ops.backup_manager import (
    dr_restore_from_remote,
    prune_expired_backups,
    restore_backup,
    run_full_backup,
    run_verify_drill,
)
from db_ops.biz_exchange import export_biz_data, import_biz_data
from db_ops.bundle import export_bundle
from db_ops.constants import MAINTENANCE_LOCK_KEY, resolve_master_secret
from db_ops.crypto import decrypt_setting_value, sanitize_log_text
from db_ops.importer import import_bundle, rollback_restore
from db_ops.job_tracker import JobCancelledError, JobTracker

from .alerts import fire_alert, resolve_alerts_by_prefix

HK_TZ = ZoneInfo("Asia/Hong_Kong")
ORPHAN_HEARTBEAT_SEC = 180


def _table_exists(conn: psycopg.Connection, regclass_name: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass(%s) IS NOT NULL", (regclass_name,))
        row = cur.fetchone()
        return bool(row and row[0])


def enqueue_scheduled_daily_backup_if_due(
    conn: psycopg.Connection,
    database_url: str,
    service_root: Path,
    now_utc: datetime | None = None,
) -> str | None:
    """
    Leader-only daily scheduled full backup enqueuer (runs inside LEADER_ADVISORY_LOCK_KEY).
    Checks `BACKUP_SCHEDULE_ENABLED` & `BACKUP_SCHEDULE_TIME` (default 03:00 Asia/Hong_Kong).
    Idempotent per calendar day via `params_json->>'scheduled_slot'`.
    """
    if not _table_exists(conn, "admin_ops.db_ops_jobs"):
        return None

    from db_ops.storage import load_backup_policy_config

    policy = load_backup_policy_config(database_url=database_url, service_root=service_root)
    if not policy.schedule_enabled:
        return None

    now = now_utc or datetime.now(timezone.utc)
    local_now = now.astimezone(HK_TZ)
    target_hhmm = (policy.schedule_time or "03:00").strip()
    if len(target_hhmm) != 5 or ":" not in target_hhmm:
        target_hhmm = "03:00"

    if local_now.strftime("%H:%M") < target_hhmm:
        return None

    slot = f"daily:{local_now.strftime('%Y-%m-%d')}:{target_hhmm}"
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1
            FROM admin_ops.db_ops_jobs
            WHERE job_type = 'backup_full'
              AND (
                  params_json->>'scheduled_slot' = %s
                  OR status IN ('queued', 'running')
              )
            LIMIT 1
            """,
            (slot,),
        )
        if cur.fetchone():
            return None

        job_id = str(uuid.uuid4())
        params = {
            "scheduled_slot": slot,
            "trigger_type": "scheduled_daily",
            "upload_remote": bool(policy.remote_configured),
            "auto_prune_after": True,
            "note": f"Daily scheduled full backup ({slot})",
        }
        cur.execute(
            """
            INSERT INTO admin_ops.db_ops_jobs (
                job_id, job_type, status, trigger_source, params_json,
                progress_pct, current_stage, created_by
            )
            VALUES (%s::uuid, 'backup_full', 'queued', 'schedule', %s::jsonb, 0, 'queued', 'scheduler')
            """,
            (job_id, json.dumps(params, ensure_ascii=False)),
        )
        return job_id


def recover_orphan_db_ops_jobs(conn: psycopg.Connection) -> int:
    """Mark crashed DB Ops jobs (stale heartbeat > 180s) failed, release their locks, and alert."""
    if not _table_exists(conn, "admin_ops.db_ops_jobs"):
        return 0
    recovered = 0
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT job_id::text AS job_id, job_type, current_stage
            FROM admin_ops.db_ops_jobs
            WHERE status = 'running'
              AND heartbeat_at IS NOT NULL
              AND heartbeat_at < NOW() - (%s || ' seconds')::interval
            FOR UPDATE SKIP LOCKED
            """,
            (str(ORPHAN_HEARTBEAT_SEC),),
        )
        orphans = cur.fetchall()
        for row in orphans:
            jid = row["job_id"]
            jtype = row["job_type"]
            stage = row["current_stage"]
            msg = f"Worker 心跳超时（>{ORPHAN_HEARTBEAT_SEC}s），DB Ops 任务 {jtype} 在 {stage} 阶段中断，已自动释放维护锁。"
            cur.execute(
                """
                UPDATE admin_ops.db_ops_jobs
                SET status = 'failed',
                    current_stage = 'failed',
                    error_message = %s,
                    finished_at = NOW(),
                    params_json = params_json - 'passphrase_enc'
                WHERE job_id = %s::uuid
                """,
                (msg, jid),
            )
            cur.execute(
                """
                UPDATE admin_ops.maintenance_locks
                SET released_at = NOW()
                WHERE holder_job_id = %s::uuid
                  AND released_at IS NULL
                """,
                (jid,),
            )
            fire_alert(
                conn,
                dedup_key=f"db_ops_lost:{jtype}:{jid}",
                severity="P1",
                category="worker_lost",
                title=f"数据库运维任务心跳中断 ({jtype})",
                message=msg,
                source_key="db_ops",
                run_id=jid,
            )
            recovered += 1
    return recovered


def claim_next_db_ops_job(conn: psycopg.Connection, worker_id: str) -> dict[str, Any] | None:
    """
    Claim at most ONE queued job from admin_ops.db_ops_jobs using FOR UPDATE SKIP LOCKED.
    If another db_ops job is already running anywhere, defers cleanly to guarantee strict serialization.
    """
    if not _table_exists(conn, "admin_ops.db_ops_jobs"):
        return None

    with conn.cursor(row_factory=dict_row) as cur:
        # Serialize DB Ops jobs globally so two heavy dumps/restores never compete
        cur.execute("SELECT 1 FROM admin_ops.db_ops_jobs WHERE status = 'running' LIMIT 1")
        if cur.fetchone():
            return None

        # Cancel any queued jobs whose cancel_requested is already true
        cur.execute(
            """
            UPDATE admin_ops.db_ops_jobs
            SET status = 'cancelled',
                current_stage = 'cancelled',
                error_message = '任务排队期间已被管理员取消',
                finished_at = NOW(),
                params_json = params_json - 'passphrase_enc'
            WHERE status = 'queued' AND cancel_requested = TRUE
            """
        )

        cur.execute(
            """
            SELECT *
            FROM admin_ops.db_ops_jobs
            WHERE status = 'queued'
              AND cancel_requested = FALSE
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
            """
        )
        row = cur.fetchone()
        if not row:
            return None

        jid = str(row["job_id"])
        cur.execute(
            """
            UPDATE admin_ops.db_ops_jobs
            SET status = 'running',
                current_stage = 'starting',
                progress_pct = 2,
                started_at = COALESCE(started_at, NOW()),
                heartbeat_at = NOW(),
                stage_details_json = stage_details_json || %s::jsonb
            WHERE job_id = %s::uuid
            RETURNING *
            """,
            (json.dumps({"worker_id": worker_id}, ensure_ascii=False), jid),
        )
        claimed = cur.fetchone()
        return dict(claimed) if claimed else None


def _wipe_passphrase_enc(database_url: str, job_id: str) -> None:
    """Immediately scrub ephemeral encrypted passphrase from params_json once read into memory."""
    try:
        with psycopg.connect(database_url, autocommit=True, connect_timeout=8) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE admin_ops.db_ops_jobs
                    SET params_json = params_json - 'passphrase_enc'
                    WHERE job_id = %s::uuid
                    """,
                    (job_id,),
                )
    except Exception:
        pass


def _start_heartbeat_thread(
    database_url: str,
    job_id: str,
    stop_event: threading.Event,
    interval_sec: float = 15.0,
) -> threading.Thread:
    def _loop() -> None:
        while not stop_event.wait(interval_sec):
            try:
                with psycopg.connect(database_url, autocommit=True, connect_timeout=5) as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE admin_ops.db_ops_jobs SET heartbeat_at = NOW() WHERE job_id = %s::uuid AND status = 'running'",
                            (job_id,),
                        )
                        cur.execute(
                            """
                            UPDATE admin_ops.maintenance_locks
                            SET expires_at = NOW() + INTERVAL '30 minutes'
                            WHERE lock_key = %s
                              AND holder_job_id = %s::uuid
                              AND released_at IS NULL
                            """,
                            (MAINTENANCE_LOCK_KEY, job_id),
                        )
            except Exception:
                pass

    th = threading.Thread(target=_loop, name=f"dbops-hb-{job_id[:8]}", daemon=True)
    th.start()
    return th


def execute_db_ops_job(
    database_url: str,
    service_root: Path,
    job_row: dict[str, Any],
    worker_id: str,
) -> None:
    """Execute a claimed admin_ops.db_ops_jobs row end-to-end with live logs, heartbeat & alerts."""
    job_id = str(job_row["job_id"])
    job_type = str(job_row["job_type"])
    actor = str(job_row.get("created_by") or "web")
    params = dict(job_row.get("params_json") or {})

    # Extract ephemeral encrypted passphrase into memory and scrub from DB immediately
    passphrase: str | None = None
    enc_pass = str(params.pop("passphrase_enc", "") or "").strip()
    if enc_pass:
        _wipe_passphrase_enc(database_url, job_id)
        master = resolve_master_secret(service_root=service_root)
        if master:
            try:
                passphrase = decrypt_setting_value(enc_pass, master)
            except Exception as exc:
                tracker_err = JobTracker(database_url=database_url, job_id=job_id, echo_stdout=True)
                tracker_err.fail(f"Failed to decrypt job passphrase envelope: {exc}")
                return

    tracker = JobTracker(database_url=database_url, job_id=job_id, echo_stdout=True)
    hb_stop = threading.Event()
    hb_thread = _start_heartbeat_thread(database_url, job_id, hb_stop)

    tracker.log(f"Worker {worker_id} claimed DB Ops job {job_id[:8]} (type={job_type})", stage="starting")

    try:
        tracker.check_cancelled()

        if job_type == "export_bundle":
            res = export_bundle(
                database_url=database_url,
                domains=params.get("domains"),
                bundle_kind="export",
                encrypt_container=bool(params.get("encrypt_container")),
                include_secrets=bool(params.get("include_secrets")),
                passphrase=passphrase,
                note=str(params.get("note") or ""),
                service_root=service_root,
                tracker=tracker,
            )
            tracker.complete(
                artifact_path=res["artifact_path"],
                download_filename=res["download_filename"],
                artifact_size_bytes=res["size_bytes"],
                artifact_sha256=res["sha256"],
                diff_summary={"bundle_id": res["bundle_id"], "domains": res["domains"], "meta": res["meta"]},
            )

        elif job_type == "import_bundle":
            res = import_bundle(
                database_url=database_url,
                bundle_path=str(params["bundle_path"]),
                mode=str(params.get("mode") or "locked_merge"),
                domains=params.get("domains"),
                passphrase=passphrase,
                confirm_target_db=params.get("confirm_target_db"),
                skip_pre_restore_snapshot=bool(params.get("skip_pre_restore_snapshot")),
                actor=actor,
                service_root=service_root,
                tracker=tracker,
            )
            if res["ok"]:
                tracker.complete(
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                    diff_summary=res.get("diff_summary"),
                )
            else:
                tracker.fail(
                    "Post-import 10-gate QA failed",
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                )
                _fire_db_ops_alert(database_url, job_id, job_type, "qa_failed", "导入后 10 项纯库 QA 未通过，可使用操作前快照一键回滚")

        elif job_type == "biz_export":
            res = export_biz_data(
                database_url=database_url,
                entity=str(params["entity"]),
                fmt=str(params.get("format") or "csv"),
                game_code=params.get("game_code"),
                language=params.get("language"),
                set_code=params.get("set_code"),
                since=params.get("since"),
                until=params.get("until"),
                limit=params.get("limit"),
                service_root=service_root,
                tracker=tracker,
            )
            tracker.complete(
                artifact_path=res["artifact_path"],
                download_filename=res["download_filename"],
                artifact_size_bytes=res["size_bytes"],
                artifact_sha256=res["sha256"],
                diff_summary={"entity": res["entity"], "row_count": res["row_count"], "filters": res["filters"]},
            )

        elif job_type == "biz_import":
            res = import_biz_data(
                database_url=database_url,
                entity=str(params["entity"]),
                file_path=str(params["file_path"]),
                mode=str(params.get("mode") or "dry_run"),
                fmt=params.get("format"),
                actor=actor,
                service_root=service_root,
                tracker=tracker,
            )
            err_csv = res.get("error_csv_path")
            tracker.complete(
                artifact_path=err_csv,
                download_filename=Path(err_csv).name if err_csv else None,
                diff_summary=res,
            )

        elif job_type == "backup_full":
            res = run_full_backup(
                database_url=database_url,
                trigger_type=str(params.get("trigger_type") or ("scheduled_daily" if job_row.get("trigger_source") == "schedule" else "manual")),
                upload_remote=bool(params.get("upload_remote", True)),
                encrypt_local=params.get("encrypt_local"),
                passphrase=passphrase,
                note=str(params.get("note") or ""),
                created_by=actor,
                service_root=service_root,
                tracker=tracker,
            )
            prune_res = None
            if params.get("auto_prune_after"):
                tracker.update_stage("retention_prune", 96)
                prune_res = prune_expired_backups(
                    database_url=database_url,
                    dry_run=False,
                    service_root=service_root,
                    tracker=tracker,
                )
            tracker.complete(
                artifact_path=res["artifact_path"],
                download_filename=res["download_filename"],
                artifact_size_bytes=res["size_bytes"],
                artifact_sha256=res["sha256"],
                remote_key=res.get("remote_key"),
                diff_summary={"backup": res, "prune": prune_res},
            )
            _resolve_db_ops_alert(database_url, job_id, job_type)

        elif job_type == "restore_backup":
            res = restore_backup(
                database_url=database_url,
                backup_id=str(params["backup_id"]),
                mode=str(params.get("mode") or "force_overwrite"),
                domains=params.get("domains"),
                passphrase=passphrase,
                confirm_target_db=params.get("confirm_target_db"),
                actor=actor,
                service_root=service_root,
                tracker=tracker,
            )
            if res["ok"]:
                tracker.complete(
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                    diff_summary=res.get("diff_summary"),
                )
            else:
                tracker.fail(
                    "Post-restore 10-gate QA failed",
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                )
                _fire_db_ops_alert(database_url, job_id, job_type, "qa_failed", "备份还原后 10 项 QA 未通过，请检查并视情况一键回滚")

        elif job_type == "dr_restore":
            res = dr_restore_from_remote(
                database_url=database_url,
                backup_id=params.get("backup_id"),
                mode=str(params.get("mode") or "empty_full"),
                passphrase=passphrase,
                confirm_target_db=params.get("confirm_target_db"),
                actor=actor,
                service_root=service_root,
                tracker=tracker,
            )
            if res["ok"]:
                tracker.complete(
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                    diff_summary=res.get("diff_summary"),
                    remote_key=res.get("dr_remote_key"),
                )
            else:
                tracker.fail(
                    "Post-DR-restore 10-gate QA failed",
                    pre_restore_backup_id=res.get("pre_restore_backup_id"),
                    qa_report=res.get("qa_report"),
                )
                _fire_db_ops_alert(database_url, job_id, job_type, "qa_failed", "异地恢复后 10 项 QA 未通过")

        elif job_type == "verify_drill":
            res = run_verify_drill(
                database_url=database_url,
                backup_id=params.get("backup_id"),
                bundle_path=params.get("bundle_path"),
                passphrase=passphrase,
                service_root=service_root,
                tracker=tracker,
            )
            if res["ok"]:
                tracker.complete(qa_report=res.get("qa_report"), diff_summary=res.get("diff_summary"))
            else:
                tracker.fail("Verify drill QA failed", qa_report=res.get("qa_report"))
                _fire_db_ops_alert(database_url, job_id, job_type, "qa_failed", f"备份 {params.get('backup_id')} 隔离库演练验活未通过")

        elif job_type == "rollback_restore":
            res = rollback_restore(
                database_url=database_url,
                job_id=params.get("target_job_id"),
                backup_id=params.get("backup_id"),
                actor=actor,
                service_root=service_root,
                tracker=tracker,
            )
            if res["ok"]:
                tracker.complete(qa_report=res.get("qa_report"), diff_summary=res.get("diff_summary"))
            else:
                tracker.fail("Post-rollback QA failed", qa_report=res.get("qa_report"))
                _fire_db_ops_alert(database_url, job_id, job_type, "qa_failed", "一键回滚后 10 项 QA 未通过")

        elif job_type == "retention_prune":
            res = prune_expired_backups(
                database_url=database_url,
                dry_run=bool(params.get("dry_run", False)),
                service_root=service_root,
                tracker=tracker,
            )
            tracker.complete(diff_summary=res)

        else:
            raise ValueError(f"Unsupported db_ops job_type: {job_type}")

    except JobCancelledError as exc:
        tracker.fail(str(exc), cancelled=True)
    except Exception as exc:
        safe_err = sanitize_log_text(str(exc))
        tracker.fail(safe_err)
        _fire_db_ops_alert(database_url, job_id, job_type, "run_failed", safe_err[:600])
    finally:
        hb_stop.set()
        hb_thread.join(timeout=2.0)
        _wipe_passphrase_enc(database_url, job_id)


def _fire_db_ops_alert(
    database_url: str,
    job_id: str,
    job_type: str,
    category: str,
    message: str,
) -> None:
    try:
        sev = "P0" if job_type in ("restore_backup", "dr_restore", "rollback_restore") else "P1"
        with psycopg.connect(database_url, autocommit=False, connect_timeout=8) as conn:
            fire_alert(
                conn,
                dedup_key=f"db_ops:{job_type}",
                severity=sev,
                category=category,
                title=f"数据库灾备/迁移任务失败 ({job_type})",
                message=message,
                source_key="db_ops",
                run_id=job_id,
            )
    except Exception:
        pass


def _resolve_db_ops_alert(database_url: str, job_id: str, job_type: str) -> None:
    try:
        with psycopg.connect(database_url, autocommit=False, connect_timeout=8) as conn:
            resolve_alerts_by_prefix(
                conn,
                dedup_key=f"db_ops:{job_type}",
                resolution_note=f"数据库任务 {job_type} ({job_id[:8]}) 已执行成功并恢复正常",
                run_id=job_id,
            )
    except Exception:
        pass
